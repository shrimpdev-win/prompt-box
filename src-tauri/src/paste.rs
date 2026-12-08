//! Pasting into the app that was in front before the quick popup opened:
//! remember its window, bring it back and send Ctrl+V.
//!
//! Win32 only. When a paste target is unavailable, the caller reports the
//! failure and the user can still paste the clipboard contents manually.
//! The key sequence and the "is this window a paste target" rules are plain
//! functions, unit-tested on every platform.

/// The window that was in front when the popup opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PasteTarget {
    /// Win32 `HWND` as an integer (`HWND` is a raw pointer, not `Send`).
    pub hwnd: isize,
    /// Its title bar text ("" when it has none).
    pub title: String,
}

/// Virtual-key codes used by the paste sequence (`VK_*` in `winuser.h`).
pub mod vk {
    pub const CONTROL: u16 = 0x11;
    pub const V: u16 = 0x56;
    pub const LSHIFT: u16 = 0xA0;
    pub const RSHIFT: u16 = 0xA1;
    pub const LCONTROL: u16 = 0xA2;
    pub const RCONTROL: u16 = 0xA3;
    pub const LMENU: u16 = 0xA4;
    pub const RMENU: u16 = 0xA5;
    pub const LWIN: u16 = 0x5B;
    pub const RWIN: u16 = 0x5C;
    /// Unassigned code tapped before releasing Alt/Win so that the release
    /// is not "Alt alone" (menu bar) or "Win alone" (Start menu).
    pub const MASK: u16 = 0xE8;
}

/// Modifiers the user may still be holding (e.g. Alt from `Alt+1`, Shift
/// from the shortcut) that would turn Ctrl+V into something else.
pub const MODIFIERS: [u16; 8] = [
    vk::LSHIFT,
    vk::RSHIFT,
    vk::LCONTROL,
    vk::RCONTROL,
    vk::LMENU,
    vk::RMENU,
    vk::LWIN,
    vk::RWIN,
];

/// One synthetic key event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Key {
    pub vk: u16,
    pub up: bool,
}

const fn down(vk: u16) -> Key {
    Key { vk, up: false }
}

const fn up(vk: u16) -> Key {
    Key { vk, up: true }
}

/// The keys to send given the modifiers currently `held`: release them
/// (behind a mask tap when Alt or Win is among them), then Ctrl down, V down,
/// V up, Ctrl up.
pub fn paste_sequence(held: &[u16]) -> Vec<Key> {
    let held: Vec<u16> = MODIFIERS
        .iter()
        .copied()
        .filter(|m| held.contains(m))
        .collect();
    let mut keys = Vec::with_capacity(held.len() + 6);
    if held
        .iter()
        .any(|&m| matches!(m, vk::LMENU | vk::RMENU | vk::LWIN | vk::RWIN))
    {
        keys.extend([down(vk::MASK), up(vk::MASK)]);
    }
    keys.extend(held.iter().map(|&m| up(m)));
    keys.extend([down(vk::CONTROL), down(vk::V), up(vk::V), up(vk::CONTROL)]);
    keys
}

/// Keys that need `KEYEVENTF_EXTENDEDKEY` (right Ctrl/Alt, both Win keys).
pub fn is_extended(key: u16) -> bool {
    matches!(key, vk::RCONTROL | vk::RMENU | vk::LWIN | vk::RWIN)
}

/// Shell windows that come to the front when the user clicks the taskbar,
/// the tray or the desktop; pasting there makes no sense.
const SHELL_CLASSES: [&str; 6] = [
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "NotifyIconOverflowWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "Progman",
    "WorkerW",
];

/// Whether a foreground window may become the paste target: not one of
/// ours (`window_pid` = `own_pid`), not a shell window, and a real process.
pub fn is_paste_target(window_pid: u32, own_pid: u32, class: &str) -> bool {
    window_pid != 0 && window_pid != own_pid && !SHELL_CLASSES.contains(&class)
}

/// Text from a Win32 UTF-16 buffer (already cut at the copied length).
pub fn utf16_text(buffer: &[u16]) -> String {
    String::from_utf16_lossy(buffer).trim().to_string()
}

/// The window in front right now, if it can be pasted into.
#[cfg(windows)]
pub fn capture_foreground() -> Option<PasteTarget> {
    win32::foreground()
}

#[cfg(not(windows))]
pub fn capture_foreground() -> Option<PasteTarget> {
    None
}

/// Waits for the original target to regain focus and checks it again immediately
/// before sending Ctrl+V.
#[cfg(windows)]
pub async fn paste_into(
    target: &PasteTarget,
    session_current: impl Fn() -> bool + Send + 'static,
) -> Result<(), String> {
    use std::time::{Duration, Instant};

    let hwnd = target.hwnd;
    win32::check_paste_permission(hwnd)?;
    if !win32::activate(hwnd) {
        return Err("붙여넣을 창을 찾을 수 없어요.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let deadline = Instant::now() + Duration::from_millis(300);
        while !win32::is_in_front(hwnd) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() || !session_current() {
                return Err("붙여넣을 창이 바뀌었어요.".to_owned());
            }
            std::thread::sleep(remaining.min(Duration::from_millis(15)));
        }
        std::thread::sleep(Duration::from_millis(35));
        let keys = paste_sequence(&win32::held_modifiers());
        if !session_current() || !win32::is_in_front(hwnd) {
            return Err("붙여넣을 창이 바뀌었어요.".to_owned());
        }
        if !win32::send(&keys) {
            return Err("이전 창에 붙여넣지 못했어요.".to_owned());
        }
        Ok(())
    })
    .await
    .map_err(|_| "이전 창에 붙여넣지 못했어요.".to_owned())?
}

#[cfg(not(windows))]
pub async fn paste_into(
    _target: &PasteTarget,
    _: impl Fn() -> bool + Send + 'static,
) -> Result<(), String> {
    Err("붙여넣을 창을 찾을 수 없어요.".into())
}

/// The Win32 calls. Every `unsafe` block is a single FFI call whose
/// arguments are plain values or pointers to local buffers sized as passed.
#[cfg(windows)]
mod win32 {
    use std::io;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, HANDLE, HWND};
    use windows_sys::Win32::Security::{
        GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY,
        KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, MapVirtualKeyW, SendInput,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
        IsWindow, SW_RESTORE, SetForegroundWindow, ShowWindow,
    };

    use super::{Key, MODIFIERS, PasteTarget, is_extended, is_paste_target, utf16_text};

    pub fn foreground() -> Option<PasteTarget> {
        // SAFETY: no arguments; returns null when no window is in front.
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.is_null() {
            return None;
        }
        if !is_paste_target(process_of(hwnd), std::process::id(), &class_name(hwnd)) {
            return None;
        }
        Some(PasteTarget {
            hwnd: hwnd as isize,
            title: title(hwnd),
        })
    }

    /// Id of the process owning `hwnd` (0 for a stale handle).
    fn process_of(hwnd: HWND) -> u32 {
        let mut pid = 0u32;
        // SAFETY: any HWND value is accepted (stale → 0); `pid` is a valid
        // out pointer for the duration of the call.
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        pid
    }

    fn title(hwnd: HWND) -> String {
        let mut buffer = [0u16; 512];
        // SAFETY: the buffer holds `buffer.len()` u16s, the count we pass;
        // the call writes at most that many (with the NUL) and returns the
        // number of characters copied (0 on failure).
        let len = unsafe { GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
        utf16_text(&buffer[..len.clamp(0, buffer.len() as i32) as usize])
    }

    fn class_name(hwnd: HWND) -> String {
        let mut buffer = [0u16; 256];
        // SAFETY: as in `title`.
        let len = unsafe { GetClassNameW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
        utf16_text(&buffer[..len.clamp(0, buffer.len() as i32) as usize])
    }

    fn is_elevated(process: HANDLE) -> io::Result<bool> {
        let mut token = std::ptr::null_mut();
        // SAFETY: process is live and token points to writable handle storage.
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a successful OpenProcessToken transfers ownership to the caller.
        let token = unsafe { OwnedHandle::from_raw_handle(token) };
        let mut info = TOKEN_ELEVATION::default();
        let mut written = 0;
        // SAFETY: the output buffer is exactly the size of the requested structure.
        let ok = unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                TokenElevation,
                (&raw mut info).cast(),
                std::mem::size_of_val(&info) as u32,
                &mut written,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(info.TokenIsElevated != 0)
    }

    const ELEVATED: &str = "관리자 권한 창에는 자동 붙여넣기를 할 수 없어요. 클립보드에 복사해 두었으니 직접 Ctrl+V로 붙여넣어 주세요.";

    fn permission_error(err: io::Error) -> &'static str {
        if err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) {
            ELEVATED
        } else {
            "이전 창에 붙여넣지 못했어요."
        }
    }

    pub fn check_paste_permission(hwnd: isize) -> Result<(), &'static str> {
        let pid = process_of(hwnd as HWND);
        if pid == 0 {
            return Err("붙여넣을 창을 찾을 수 없어요.");
        }
        // SAFETY: query-only access, non-inheritable handle.
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if process.is_null() {
            return Err(permission_error(io::Error::last_os_error()));
        }
        // SAFETY: OpenProcess returned a new owned handle.
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        // SAFETY: GetCurrentProcess takes no arguments and returns a pseudo-handle.
        if is_elevated(process.as_raw_handle()).map_err(permission_error)?
            && !is_elevated(unsafe { GetCurrentProcess() }).map_err(permission_error)?
        {
            return Err(ELEVATED);
        }
        Ok(())
    }

    #[cfg(test)]
    #[test]
    fn elevation_check_handles_protected_and_stale_targets() {
        assert_eq!(
            permission_error(io::Error::from_raw_os_error(ERROR_ACCESS_DENIED as i32)),
            ELEVATED
        );
        assert_eq!(
            check_paste_permission(0),
            Err("붙여넣을 창을 찾을 수 없어요.")
        );
        // SAFETY: the current-process pseudo-handle is valid for the test's lifetime.
        is_elevated(unsafe { GetCurrentProcess() }).expect("current process token is readable");
    }

    /// Restores a minimized target and checks whether Windows accepted activation.
    pub fn activate(hwnd: isize) -> bool {
        let hwnd = hwnd as HWND;
        // SAFETY: IsWindow accepts any value.
        if unsafe { IsWindow(hwnd) } == 0 {
            return false;
        }
        // SAFETY: `hwnd` is a live window handle (checked above; if it dies
        // in between, these calls just fail).
        if unsafe { IsIconic(hwnd) } != 0 {
            unsafe { ShowWindow(hwnd, SW_RESTORE) };
        }
        // SAFETY: as above. Allowed because our process received the last
        // input (the key/click in the popup that asked to paste).
        unsafe { SetForegroundWindow(hwnd) != 0 }
    }

    /// Editors and browsers often host several documents in one process.
    /// Paste only into the foreground window captured when Quick opened.
    pub fn is_in_front(hwnd: isize) -> bool {
        // SAFETY: no arguments.
        let front = unsafe { GetForegroundWindow() };
        !front.is_null() && front == hwnd as HWND
    }

    /// The [`MODIFIERS`] that are physically down right now.
    pub fn held_modifiers() -> Vec<u16> {
        MODIFIERS
            .iter()
            .copied()
            // SAFETY: plain value argument; the high bit means "down".
            .filter(|&key| unsafe { GetAsyncKeyState(i32::from(key)) } < 0)
            .collect()
    }

    /// Sends the keys as one `SendInput` batch; false if any was blocked.
    pub fn send(keys: &[Key]) -> bool {
        let inputs: Vec<INPUT> = keys
            .iter()
            .map(|key| {
                let mut flags = 0;
                if key.up {
                    flags |= KEYEVENTF_KEYUP;
                }
                if is_extended(key.vk) {
                    flags |= KEYEVENTF_EXTENDEDKEY;
                }
                // SAFETY: plain value arguments.
                let scan = unsafe { MapVirtualKeyW(u32::from(key.vk), MAPVK_VK_TO_VSC) };
                INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: key.vk,
                            wScan: scan as u16,
                            dwFlags: flags,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                }
            })
            .collect();
        // SAFETY: `inputs` is a live array of `inputs.len()` INPUT structs,
        // and the size passed is that of one INPUT.
        let sent = unsafe {
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            )
        };
        sent as usize == inputs.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CTRL_V: [Key; 4] = [down(vk::CONTROL), down(vk::V), up(vk::V), up(vk::CONTROL)];

    #[test]
    fn plain_ctrl_v_when_nothing_is_held() {
        assert_eq!(paste_sequence(&[]), CTRL_V);
    }

    #[test]
    fn held_shift_and_ctrl_are_released_first() {
        let keys = paste_sequence(&[vk::RCONTROL, vk::LSHIFT]);
        // MODIFIERS order, then Ctrl+V.
        assert_eq!(keys[..2], [up(vk::LSHIFT), up(vk::RCONTROL)]);
        assert_eq!(keys[2..], CTRL_V);
    }

    #[test]
    fn alt_and_win_are_released_behind_a_mask_tap() {
        for held in [vk::LMENU, vk::RMENU, vk::LWIN, vk::RWIN] {
            let keys = paste_sequence(&[held]);
            assert_eq!(
                keys[..3],
                [down(vk::MASK), up(vk::MASK), up(held)],
                "{held:#x}"
            );
            assert_eq!(keys[3..], CTRL_V);
        }
        // One mask tap for any number of them.
        let keys = paste_sequence(&[vk::LMENU, vk::LWIN, vk::LSHIFT]);
        assert_eq!(
            keys[..5],
            [
                down(vk::MASK),
                up(vk::MASK),
                up(vk::LSHIFT),
                up(vk::LMENU),
                up(vk::LWIN)
            ]
        );
    }

    #[test]
    fn non_modifiers_and_duplicates_are_ignored() {
        assert_eq!(paste_sequence(&[vk::V, 0x41, vk::CONTROL]), CTRL_V);
        assert_eq!(
            paste_sequence(&[vk::LSHIFT, vk::LSHIFT]),
            [&[up(vk::LSHIFT)][..], &CTRL_V].concat()
        );
    }

    #[test]
    fn every_modifier_is_covered_and_right_hand_keys_are_extended() {
        for key in [vk::RCONTROL, vk::RMENU, vk::LWIN, vk::RWIN] {
            assert!(is_extended(key), "{key:#x}");
        }
        for key in [
            vk::CONTROL,
            vk::V,
            vk::LSHIFT,
            vk::RSHIFT,
            vk::LCONTROL,
            vk::LMENU,
            vk::MASK,
        ] {
            assert!(!is_extended(key), "{key:#x}");
        }
        assert_eq!(MODIFIERS.len(), 8);
    }

    #[test]
    fn own_and_shell_windows_are_not_paste_targets() {
        let own = 1234;
        assert!(is_paste_target(42, own, "Notepad"));
        assert!(is_paste_target(42, own, "Chrome_WidgetWin_1"));
        assert!(!is_paste_target(own, own, "Tauri Window"));
        assert!(!is_paste_target(0, own, "Notepad"));
        for shell in SHELL_CLASSES {
            assert!(!is_paste_target(42, own, shell), "{shell}");
        }
    }

    #[test]
    fn window_text_is_decoded_and_trimmed() {
        let buffer: Vec<u16> = " 제목 없음 - 메모장 ".encode_utf16().collect();
        assert_eq!(utf16_text(&buffer), "제목 없음 - 메모장");
        assert_eq!(utf16_text(&[]), "");
        // A lone surrogate does not fail the whole title.
        assert_eq!(utf16_text(&[0xD800, 0x41]), "\u{FFFD}A");
    }
}
