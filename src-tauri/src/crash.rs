use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_CRASH_LOG_BYTES: u64 = 256 * 1024;
pub const DIAGNOSTICS_ERROR: &str = "진단 정보를 불러오지 못했어요";
const LOG_NAME: &str = "crash.log";
static CRASH_DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

pub fn set_crash_log_dir(dir: PathBuf) {
    *CRASH_DIR
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(dir);
}

pub fn install_panic_hook() {
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            // Do not wait on a panicking thread, or acquire the library store.
            if let Some(dir) = CRASH_DIR.get()
                && let Ok(guard) = dir.try_lock()
                && let Some(dir) = guard.as_ref()
            {
                let location = info
                    .location()
                    .map(|loc| (loc.file(), loc.line(), loc.column()));
                let timestamp = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis();
                let payload = info
                    .payload()
                    .downcast_ref::<&str>()
                    .copied()
                    .or_else(|| info.payload().downcast_ref::<String>().map(String::as_str));
                let entry = crash_entry(timestamp, location, payload);
                if fs::create_dir_all(dir).is_ok() {
                    let _ = append_crash(&dir.join(LOG_NAME), &entry);
                }
            }
            previous(info);
        }));
    });
}

fn crash_entry(
    timestamp: u128,
    location: Option<(&str, u32, u32)>,
    payload: Option<&str>,
) -> String {
    // Panic payloads can interpolate clipboard data, paths and user text.
    // Retain only a known reason; even a single-line literal can be private.
    let message = match payload {
        Some(message) if message.starts_with("assertion") => "assertion failed",
        Some(message) if message.starts_with("index out of bounds") => "index out of bounds",
        Some(message) if message.starts_with("called `Option::unwrap()`") => "unexpected None",
        Some(message) if message.starts_with("called `Result::unwrap()`") => "unexpected Err",
        Some(message) if message.starts_with("error while running tauri application") => {
            "Tauri runtime failure"
        }
        _ => "Rust panic",
    };
    let location = location.map_or_else(
        || "unknown".into(),
        |(file, line, column)| {
            let basename = file.rsplit(['/', '\\']).next().unwrap_or("");
            let file = if basename.len() <= 128
                && basename.ends_with(".rs")
                && basename
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            {
                basename
            } else {
                "unknown"
            };
            format!("{file}:{line}:{column}")
        },
    );
    format!(
        "[{timestamp}] version={} location={location} message={message}\n",
        env!("CARGO_PKG_VERSION")
    )
}

pub fn append_crash(path: &Path, entry: &str) -> io::Result<()> {
    // Keep a line terminator even if an oversized record ends in a multibyte character.
    let newline = entry.ends_with('\n');
    let body = entry.strip_suffix('\n').unwrap_or(entry);
    let max_body = MAX_CRASH_LOG_BYTES as usize - usize::from(newline);
    let body = &body[..body.floor_char_boundary(max_body.min(body.len()))];
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(path)?;
    let len = body.len() as u64 + u64::from(newline);
    if file.metadata()?.len() > MAX_CRASH_LOG_BYTES - len {
        file.set_len(0)?;
    } else {
        file.seek(SeekFrom::End(0))?;
    }
    file.write_all(body.as_bytes())?;
    if newline {
        file.write_all(b"\n")?;
    }
    file.sync_data()
}

pub fn crash_log_summary(dir: &Path) -> Result<(bool, u64, Option<String>), String> {
    let mut file = match File::open(dir.join(LOG_NAME)) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok((false, 0, None)),
        Err(_) => return Err(DIAGNOSTICS_ERROR.into()),
    };
    let meta = file.metadata().map_err(|_| DIAGNOSTICS_ERROR)?;
    if !meta.is_file() {
        return Err(DIAGNOSTICS_ERROR.into());
    }
    let size = meta.len();
    let length = size.min(MAX_CRASH_LOG_BYTES);
    file.seek(SeekFrom::Start(size - length))
        .map_err(|_| DIAGNOSTICS_ERROR)?;
    let mut tail = vec![0; length as usize];
    file.read_exact(&mut tail).map_err(|_| DIAGNOSTICS_ERROR)?;
    // The writer terminates every complete record with LF. A partial write may
    // already contain a timestamp or end in the middle of a UTF-8 character.
    let timestamp = tail
        .rsplit(|&b| b == b'\n')
        .skip(1)
        .find_map(record_timestamp);
    Ok((true, size, timestamp))
}

fn record_timestamp(line: &[u8]) -> Option<String> {
    let (stamp, fields) = std::str::from_utf8(line)
        .ok()?
        .strip_prefix('[')?
        .split_once("] version=")?;
    let (version, rest) = fields.split_once(" location=")?;
    let (location, message) = rest.split_once(" message=")?;
    if version.is_empty()
        || location.is_empty()
        || message.is_empty()
        || !stamp.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    Some(stamp.parse::<u64>().ok()?.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn installed_hook_records_one_redacted_line_and_chains_the_previous_hook() {
        // The hook is process-global. Exercise it in its own test process.
        const TEST_DIR: &str = "PROMPTBOX_TEST_PANIC_HOOK_DIR";
        if let Some(path) = std::env::var_os(TEST_DIR) {
            use std::sync::atomic::{AtomicBool, Ordering};
            static CHAINED: AtomicBool = AtomicBool::new(false);
            std::panic::set_hook(Box::new(|_| CHAINED.store(true, Ordering::Relaxed)));
            install_panic_hook();
            install_panic_hook();
            set_crash_log_dir(PathBuf::from(path));
            let panic = std::panic::catch_unwind(|| panic!("private fixture text\nsecond line"));
            assert!(panic.is_err() && CHAINED.load(Ordering::Relaxed));
            return;
        }
        let dir = tempdir().unwrap();
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "crash::tests::installed_hook_records_one_redacted_line_and_chains_the_previous_hook"])
            .env(TEST_DIR, dir.path())
            .output().unwrap();
        assert!(result.status.success(), "{:?}", result);
        let saved = fs::read_to_string(dir.path().join(LOG_NAME)).unwrap();
        assert_eq!(saved.lines().count(), 1);
        assert!(saved.contains("location=crash.rs:"));
        assert!(saved.ends_with("message=Rust panic\n"));
        assert!(!saved.contains("private fixture"));
    }

    #[test]
    fn appends_and_exposes_only_latest_epoch_and_size() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(LOG_NAME);
        assert_eq!(crash_log_summary(dir.path()).unwrap(), (false, 0, None));
        let first = crash_entry(
            12,
            Some((r"C:\Users\private\app.rs", 3, 4)),
            Some("secret\nclipboard"),
        );
        let last = crash_entry(34, None, Some("assertion failed: private prompt"));
        assert!(first.contains("location=app.rs:3:4 message=Rust panic"));
        assert!(!first.contains("private") && !first.contains("clipboard"));
        assert!(!last.contains("private"));
        append_crash(&path, &first).unwrap();
        append_crash(&path, &last).unwrap();
        let expected = first + &last;
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
        assert_eq!(
            crash_log_summary(dir.path()).unwrap(),
            (true, expected.len() as u64, Some("34".into()))
        );
        fs::write(&path, "[private] version=test message=private\n").unwrap();
        assert_eq!(crash_log_summary(dir.path()).unwrap().2, None);
    }

    #[test]
    fn summary_recovers_latest_complete_record_within_the_tail() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(LOG_NAME);
        fs::write(&path, []).unwrap();
        assert_eq!(crash_log_summary(dir.path()).unwrap(), (true, 0, None));
        let mut bytes = (crash_entry(12, None, None) + &crash_entry(34, None, None)).into_bytes();
        bytes.extend_from_slice(
            b"[57] version=broken\n[58] version=1 location=unknown message=\xf0\x9f",
        );
        fs::write(&path, &bytes).unwrap();
        assert_eq!(
            crash_log_summary(dir.path()).unwrap(),
            (true, bytes.len() as u64, Some("34".into()))
        );
        bytes.extend(std::iter::repeat_n(b'x', MAX_CRASH_LOG_BYTES as usize));
        fs::write(&path, bytes).unwrap();
        assert_eq!(crash_log_summary(dir.path()).unwrap().2, None);
    }

    #[test]
    fn directory_in_place_of_log_is_a_private_diagnostics_error() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join(LOG_NAME)).unwrap();
        assert_eq!(
            crash_log_summary(dir.path()).unwrap_err(),
            DIAGNOSTICS_ERROR
        );
    }

    #[cfg(windows)]
    #[test]
    fn locked_log_is_a_private_diagnostics_error() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempdir().unwrap();
        let _locked = OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .open(dir.path().join(LOG_NAME))
            .unwrap();
        assert_eq!(
            crash_log_summary(dir.path()).unwrap_err(),
            DIAGNOSTICS_ERROR
        );
    }

    #[test]
    fn rotates_only_when_next_record_exceeds_limit() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(LOG_NAME);
        append_crash(&path, &"a".repeat(MAX_CRASH_LOG_BYTES as usize - 1)).unwrap();
        append_crash(&path, "\n").unwrap();
        assert_eq!(fs::metadata(&path).unwrap().len(), MAX_CRASH_LOG_BYTES);
        append_crash(&path, "next\n").unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "next\n");
    }

    #[test]
    fn oversized_record_retains_valid_utf8_and_newline() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(LOG_NAME);
        let entry = format!("{}\n", "🙂".repeat(MAX_CRASH_LOG_BYTES as usize / 4 + 1));
        append_crash(&path, &entry).unwrap();
        let saved = fs::read_to_string(path).unwrap();
        assert_eq!(saved.len(), MAX_CRASH_LOG_BYTES as usize - 3);
        assert!(saved.ends_with("🙂\n"));
    }

    #[test]
    fn unwritable_path_returns_an_error() {
        let dir = tempdir().unwrap();
        assert!(append_crash(dir.path(), "test\n").is_err());
    }
}
