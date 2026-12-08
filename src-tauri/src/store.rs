//! `LibraryStore`: the in-memory library plus its JSON file on disk.
//!
//! Independent of Tauri (it only needs a directory), so it is unit-tested
//! against temp directories. Every mutation runs on a copy of the library,
//! saves that copy and only then swaps it in: a failed save changes nothing,
//! and the caller gets `저장하지 못했어요: …`.
//!
//! Loading never loses the last good copy (docs/ARCHITECTURE.md →
//! "Robustness"): `library.json`, else `library.json.bak`, else the seed.
//! A file that can't be used is renamed aside, never overwritten, and when
//! the files can't be accessed at all the store runs read-only.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Display;
use std::fs::{self, File};
use std::io::{self, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::errors;
use crate::model::{
    Category, CategoryIcon, DeletedPrompts, ImportMode, LIBRARY_VERSION, LanguagePreference,
    Library, Prompt, Settings, SettingsPatch, StoreMode, StoreStatus,
};
use crate::revisions::{self, PromptRevision, editable_fields_differ};
use crate::seed;
use crate::template::{parse_variables, sync_variable_specs};
use crate::text::{char_len, fold_key, trim, trim_in_place};

pub const LIBRARY_FILE: &str = "library.json";
pub const TMP_FILE: &str = "library.json.tmp";
pub const BACKUP_FILE: &str = "library.json.bak";
const REPLACE_JOURNAL: &str = "revisions.replace-journal.json";
const PENDING_BACKUP: &str = "library.json.bak.pending";
const HISTORY_ROLLBACK: &str = "revisions.json.rollback";
const SNAPSHOT_ERROR: &str =
    "이전 버전 스냅샷을 저장하지 못해 복원을 취소했어요. 기존 프롬프트는 그대로 유지돼요.";
pub(super) const BATCH_CONFLICT: &str =
    "선택한 항목이 변경되어 작업을 취소했어요. 목록을 확인한 뒤 다시 실행해 주세요.";
const REPLACE_BACKUP_ERROR: &str = "교체 전 자동 백업에 실패해 기존 라이브러리를 유지했어요. 백업 파일이 다른 프로그램에서 열려 있는지 확인한 뒤 다시 시도해 주세요.";
/// A damaged `library.json` is kept as `library.corrupt-<ms>.json`.
const CORRUPT_PREFIX: &str = "library.corrupt";
/// An unusable `library.json.bak` is kept as `library.bak-corrupt-<ms>.json`.
const CORRUPT_BACKUP_PREFIX: &str = "library.bak-corrupt";

pub const TITLE_MAX_CHARS: usize = 200;
pub const CATEGORY_NAME_MAX_CHARS: usize = 40;
pub const MAX_TAGS: usize = 20;
pub const COPY_SUFFIX: &str = " (사본)";

/// Largest file `import_library` reads (`가져올 파일이 너무 커요. …`).
pub const IMPORT_MAX_BYTES: u64 = 20 * 1024 * 1024;
// Internal backups pair a previously valid primary with its bounded revision map.
const AUTO_BACKUP_MAX_BYTES: u64 =
    IMPORT_MAX_BYTES + revisions::MAX_REVISIONS_FILE_BYTES as u64 + 128;
/// Import content limits; beyond them the file is `가져올 파일 형식이 올바르지 않아요.`
pub const IMPORT_MAX_CATEGORIES: usize = 500;
pub const IMPORT_MAX_PROMPTS: usize = 20_000;
pub const IMPORT_MAX_TEMPLATE_CHARS: usize = 100_000;
/// Every other text field (ids, description, usage note, tags, variable
/// names / options / defaults / descriptions); titles stay at 200.
pub const IMPORT_MAX_TEXT_CHARS: usize = 2_000;
pub const IMPORT_MAX_VARIABLES: usize = 50;
pub const IMPORT_MAX_VARIABLE_OPTIONS: usize = 200;

/// How long file operations keep retrying while another program (antivirus,
/// search indexer, backup or sync tool) briefly holds the file.
const LOCK_RETRY_WINDOW: Duration = Duration::from_millis(1_000);
const LOCK_RETRY_FIRST_DELAY: Duration = Duration::from_millis(10);
const LOCK_RETRY_MAX_DELAY: Duration = Duration::from_millis(200);

/// Source of "now" in epoch milliseconds; injectable for tests.
pub type Clock = Box<dyn Fn() -> i64 + Send + Sync>;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub struct LibraryStore {
    /// The data folder, or (no app data folder at all) the Korean reason.
    dir: Result<PathBuf, String>,
    library: Library,
    clock: Clock,
    mode: StoreMode,
    /// `StoreStatus.message`; empty in `normal` mode.
    message: String,
    /// Files renamed aside while loading (absolute paths).
    preserved: Vec<PathBuf>,
    quarantined_history: RefCell<Vec<PathBuf>>,
    /// Read-only mode: every save fails with this reason, so files nobody
    /// could read are never overwritten.
    save_blocked: Option<String>,
    backup_outdated: Cell<bool>,
    history_warning: Cell<bool>,
    seed_pending: Cell<bool>,
}

enum SaveMode<'a> {
    Ordinary,
    Replace,
    History(&'a [u8]),
    ReplaceWithHistory(&'a [u8]),
}

impl LibraryStore {
    /// Opens the library stored in `dir` (created if needed); see [`load`]
    /// for the recovery order. Never fails: when the folder or a file can't
    /// be accessed, the store serves the seed read-only.
    pub fn open(dir: impl Into<PathBuf>) -> Self {
        Self::open_with_clock(dir, Box::new(now_ms))
    }

    pub fn open_with_clock(dir: impl Into<PathBuf>, clock: Clock) -> Self {
        let dir = dir.into();
        let now = clock();
        let mut preserved = Vec::new();
        let recovery = recover_generation(&dir);
        let loaded = if matches!(recovery, Ok(true)) {
            // A crash can leave preparation files before the journal is published,
            // or after it has been retired. Neither belongs to a pending commit.
            for name in [PENDING_BACKUP, HISTORY_ROLLBACK] {
                let path = dir.join(name);
                if path.is_file() {
                    let _ = remove_optional(&path);
                }
            }
            load(&dir, now, &mut preserved)
        } else {
            // Journal trouble must not displace a valid primary with a read-only seed.
            read_stored(&dir.join(LIBRARY_FILE)).and_then(|stored| match stored {
                Stored::Valid(s, _) => Ok(Loaded {
                    library: s.library,
                    mode: StoreMode::ReadOnly,
                    message: errors::STATUS_READ_ONLY,
                    backup_outdated: s.backup_outdated.as_bool() == Some(true),
                    persist: false,
                    recovered_revisions: BTreeMap::new(),
                }),
                _ => Err(errors::STATUS_READ_ONLY.into()),
            })
        };
        match loaded {
            Ok(mut loaded) => {
                if loaded.persist {
                    // Seeds and recovered backups start a new set of local inputs.
                    loaded.library.input_generation = Some(new_id());
                }
                let mut store = Self {
                    dir: Ok(dir),
                    library: loaded.library,
                    clock,
                    mode: loaded.mode,
                    message: loaded.message.to_string(),
                    preserved,
                    quarantined_history: RefCell::default(),
                    save_blocked: None,
                    backup_outdated: Cell::new(loaded.backup_outdated),
                    history_warning: Cell::new(false),
                    seed_pending: Cell::new(loaded.persist),
                };
                if loaded.persist {
                    // Write `library.json` now: a first run keeps its stamped
                    // seed timestamps, and a recovered or reset library is not
                    // recovered again on the next start. If this fails, every
                    // later save tries again.
                    let has_archive = !loaded.recovered_revisions.is_empty();
                    let saved = if has_archive {
                        restored_history(&store.library, loaded.recovered_revisions).and_then(
                            |bytes| store.persist(&store.library, SaveMode::History(&bytes)),
                        )
                    } else {
                        store.save(&store.library)
                    };
                    if let Err(e) = saved {
                        if has_archive {
                            // Reopen the still-intact backup before making further changes.
                            store.save_blocked = Some(SNAPSHOT_ERROR.into());
                        }
                        eprintln!("[promptbox] could not save the library: {e}");
                        store.mode = StoreMode::ReadOnly;
                        store.message = errors::STATUS_READ_ONLY.to_string();
                    }
                }
                if store.mode != StoreMode::ReadOnly
                    && let Err(error) = store.upgrade_catalog(now)
                {
                    eprintln!("[promptbox] catalog upgrade deferred: {error}");
                    store.mode = StoreMode::ReadOnly;
                    store.message = "기본 프롬프트를 갱신하지 못했어요. 기존 라이브러리를 유지했어요. 저장 공간·파일 접근을 확인한 뒤 다시 실행해 주세요.".into();
                }
                store
            }
            Err(reason) => {
                eprintln!("[promptbox] could not open the library, running read-only: {reason}");
                Self::read_only(Ok(dir), reason, clock, preserved)
            }
        }
    }

    /// The OS reported no app data folder: the seed, read-only.
    /// `get_data_dir` reports `데이터 폴더를 찾을 수 없어요: {detail}`.
    pub fn without_data_dir(detail: impl Display) -> Self {
        let reason = errors::data_dir_unavailable(detail);
        Self::read_only(
            Err(reason),
            errors::STATUS_READ_ONLY.into(),
            Box::new(now_ms),
            Vec::new(),
        )
    }

    fn read_only(
        dir: Result<PathBuf, String>,
        reason: String,
        clock: Clock,
        preserved: Vec<PathBuf>,
    ) -> Self {
        let mut library = seed::seed_library(clock());
        library.input_generation = Some(new_id());
        Self {
            dir,
            library,
            clock,
            mode: StoreMode::ReadOnly,
            message: errors::STATUS_READ_ONLY.to_string(),
            preserved,
            quarantined_history: RefCell::default(),
            save_blocked: Some(reason),
            backup_outdated: Cell::new(false),
            history_warning: Cell::new(false),
            seed_pending: Cell::new(true),
        }
    }

    /// The data folder, or the Korean reason there is none.
    pub fn dir(&self) -> Result<&Path, String> {
        self.dir.as_deref().map_err(Clone::clone)
    }

    pub fn library(&self) -> &Library {
        &self.library
    }

    pub fn settings(&self) -> &Settings {
        &self.library.settings
    }

    /// How the library was loaded (`shortcutError` is the caller's part).
    pub fn status(&self) -> StoreStatus {
        let mut message = self.message.clone();
        let quarantined = self.quarantined_history.borrow();
        if !quarantined.is_empty() {
            if !message.is_empty() {
                message.push('\n');
            }
            message.push_str("저장된 버전 기록 파일이 손상되어 따로 보관하고 새로 시작했어요.");
        }
        if self.backup_outdated.get() {
            if !message.is_empty() {
                message.push('\n');
            }
            message.push_str("변경 사항은 저장했지만 자동 백업을 갱신하지 못했어요. 설정의 데이터에서 백업을 내보내세요.");
        }
        if self.history_warning.get() {
            if !message.is_empty() {
                message.push('\n');
            }
            message.push_str(errors::HISTORY_SAVE_WARNING);
        }
        StoreStatus {
            mode: self.mode,
            message,
            preserved_files: self
                .preserved
                .iter()
                .chain(quarantined.iter())
                .map(|path| path.display().to_string())
                .collect(),
            shortcut_error: String::new(),
        }
    }

    // ----- prompts -------------------------------------------------------

    fn check_targets(&self, ids: &[String], expected: Option<&[Prompt]>) -> Result<(), String> {
        let Some(expected) = expected else {
            return Ok(());
        };
        let selected: HashSet<_> = ids.iter().map(String::as_str).collect();
        let mut required: HashMap<_, _> = expected.iter().map(|p| (p.id.as_str(), p)).collect();
        if required.len() != expected.len() || required.len() != selected.len() {
            return Err(BATCH_CONFLICT.into());
        }
        for p in self
            .library
            .prompts
            .iter()
            .filter(|p| selected.contains(p.id.as_str()))
        {
            if !required
                .remove(p.id.as_str())
                .is_some_and(|e| e.favorite == p.favorite && !editable_fields_differ(e, p))
            {
                return Err(BATCH_CONFLICT.into());
            }
        }
        if !required.is_empty() {
            return Err(BATCH_CONFLICT.into());
        }
        Ok(())
    }

    /// Validate the entire batch, then persist once. Any error leaves all rows unchanged.
    pub fn bulk_prompts(
        &mut self,
        ids: &[String],
        action: crate::model::BulkAction,
        expected: Option<&[Prompt]>,
    ) -> Result<Library, String> {
        use crate::model::BulkAction;
        self.check_targets(ids, expected)?;
        let selected: HashSet<&str> = ids.iter().map(String::as_str).collect();
        if selected.is_empty() {
            return Ok(self.library.clone());
        }
        let merge_history = if matches!(action, BulkAction::Merge) {
            if selected.len() < 2 {
                return Err("합칠 프롬프트를 2개 이상 선택하세요.".into());
            }
            let by_id: HashMap<&str, &Prompt> = self
                .library
                .prompts
                .iter()
                .map(|p| (p.id.as_str(), p))
                .collect();
            if self
                .library
                .prompts
                .iter()
                .filter(|p| selected.contains(p.id.as_str()))
                .count()
                != selected.len()
            {
                return Err(errors::PROMPT_NOT_FOUND.into());
            }
            let mut seen = HashSet::new();
            let ordered_ids: Vec<&str> = ids
                .iter()
                .map(String::as_str)
                .filter(|id| seen.insert(*id))
                .collect();
            let first = by_id[ordered_ids[0]];
            let mut history = self.history_for_update()?;
            let now = (self.clock)();
            let rev_id = history.push_snapshot(first, now)?;
            let removed_set: HashSet<&str> = ordered_ids[1..].iter().copied().collect();
            let live_ids: HashSet<&str> = self
                .library
                .prompts
                .iter()
                .map(|p| p.id.as_str())
                .filter(|id| !removed_set.contains(id))
                .collect();
            Some(history.encode_with_protect(Some(&live_ids), &first.id, &rev_id)?)
        } else {
            None
        };
        self.commit_with_mode(
            merge_history
                .as_deref()
                .map_or(SaveMode::Ordinary, SaveMode::History),
            |lib, now| {
                if lib
                    .prompts
                    .iter()
                    .filter(|p| selected.contains(p.id.as_str()))
                    .count()
                    != selected.len()
                {
                    return Err(errors::PROMPT_NOT_FOUND.into());
                }
                if let BulkAction::Move { category_id } = &action
                    && !lib.categories.iter().any(|c| c.id == *category_id)
                {
                    return Err(errors::CATEGORY_NOT_FOUND.into());
                }
                if matches!(action, BulkAction::Merge) {
                    if selected.len() < 2 {
                        return Err("합칠 프롬프트를 2개 이상 선택하세요.".into());
                    }
                    let by_id: HashMap<&str, &Prompt> =
                        lib.prompts.iter().map(|p| (p.id.as_str(), p)).collect();
                    let mut seen = HashSet::new();
                    let parts: Vec<&Prompt> = ids
                        .iter()
                        .filter(|id| seen.insert(id.as_str()))
                        .map(|id| by_id[id.as_str()])
                        .collect();
                    let mut first = parts[0].clone();
                    first.template = parts
                        .iter()
                        .map(|p| p.template.as_str())
                        .collect::<Vec<_>>()
                        .join("\n\n---\n\n");
                    let specs = parts
                        .iter()
                        .flat_map(|p| p.variables.clone())
                        .collect::<Vec<_>>();
                    first.variables = sync_variable_specs(&first.template, specs);
                    let mut tags_seen = HashSet::new();
                    first.tags = parts
                        .iter()
                        .flat_map(|p| p.tags.iter())
                        .filter(|t| tags_seen.insert(fold_key(t)))
                        .cloned()
                        .collect();
                    if first.tags.len() > MAX_TAGS {
                        return Err("태그는 20개까지 쓸 수 있어요.".into());
                    }
                    validate_prompt(&first, &lib.categories)?;
                    first.updated_at = now;
                    lib.prompts
                        .retain(|p| !selected.contains(p.id.as_str()) || p.id == first.id);
                    let index = find_prompt(lib, &first.id)?;
                    lib.prompts[index] = first;
                } else if matches!(action, BulkAction::Delete) {
                    lib.prompts.retain(|p| !selected.contains(p.id.as_str()));
                } else {
                    for prompt in lib
                        .prompts
                        .iter_mut()
                        .filter(|p| selected.contains(p.id.as_str()))
                    {
                        let mut changed = false;
                        match &action {
                            BulkAction::Favorite { value } => {
                                prompt.favorite = *value;
                                continue;
                            }
                            BulkAction::Move { category_id } => {
                                if prompt.category_id != *category_id {
                                    prompt.category_id = category_id.clone();
                                    changed = true;
                                }
                            }
                            BulkAction::AddTags { tags } => {
                                let before_len = prompt.tags.len();
                                let mut seen: HashSet<String> =
                                    prompt.tags.iter().map(|t| fold_key(t)).collect();
                                for tag in tags {
                                    let tag = trim(tag);
                                    if !tag.is_empty() && seen.insert(fold_key(tag)) {
                                        prompt.tags.push(tag.to_string());
                                    }
                                }
                                if prompt.tags.len() > MAX_TAGS {
                                    return Err("태그는 20개까지 쓸 수 있어요.".into());
                                }
                                changed = prompt.tags.len() != before_len;
                            }
                            BulkAction::RemoveTags { tags } => {
                                let before_len = prompt.tags.len();
                                let removed: HashSet<String> =
                                    tags.iter().map(|t| fold_key(t)).collect();
                                prompt.tags.retain(|t| !removed.contains(&fold_key(t)));
                                changed = prompt.tags.len() != before_len;
                            }
                            BulkAction::Delete | BulkAction::Merge => unreachable!(),
                        }
                        if changed {
                            validate_prompt(prompt, &lib.categories)?;
                            prompt.updated_at = now;
                        }
                    }
                }
                Ok(lib.clone())
            },
        )
    }

    /// Save an editor draft only while its original editable content still matches.
    pub fn save_editor_prompt(
        &mut self,
        mut prompt: Prompt,
        expected: &Prompt,
    ) -> Result<Prompt, String> {
        // Checked under the same store mutex as the subsequent save. Usage and
        // favorite changes are independent of the content edited in the form.
        let current = self.library.prompts.iter().find(|p| p.id == prompt.id);
        let Some(current) =
            current.filter(|p| p.id == expected.id && !editable_fields_differ(p, expected))
        else {
            return Err("다른 창에서 프롬프트가 변경되거나 삭제됐어요. 작성한 내용을 사본으로 저장해 주세요.".into());
        };
        prompt.favorite = current.favorite;
        self.upsert_prompt(prompt)
    }

    /// Creates unknown IDs and replaces existing prompts, preserving current usage statistics.
    pub fn upsert_prompt(&mut self, prompt: Prompt) -> Result<Prompt, String> {
        self.save_prompt(prompt, None)
    }

    fn save_prompt(
        &mut self,
        mut prompt: Prompt,
        history: Option<&[u8]>,
    ) -> Result<Prompt, String> {
        normalize_prompt(&mut prompt);
        // Only a revision selected from the local sidecar supplies history here.
        validate_prompt_with_options(&prompt, Some(&self.library.categories), history.is_some())?;
        if prompt.id.is_empty() {
            prompt.id = new_id();
        }
        let generation =
            if history.is_none() && !self.library.prompts.iter().any(|p| p.id == prompt.id) {
                let mut history = self.history_for_update()?;
                history.start_generation(&prompt.id)?;
                let mut live_ids: HashSet<&str> =
                    self.library.prompts.iter().map(|p| p.id.as_str()).collect();
                live_ids.insert(prompt.id.as_str());
                Some(history.metadata_bytes(Some(&live_ids))?)
            } else {
                None
            };
        let history = history.or(generation.as_deref());
        let (saved, previous) = self.commit_with_mode(
            history.map_or(SaveMode::Ordinary, SaveMode::History),
            |lib, now| {
                let mut prompt = prompt;
                prompt.updated_at = now;
                let existing = lib.prompts.iter_mut().find(|p| p.id == prompt.id);
                let previous = match existing {
                    Some(existing) => {
                        prompt.created_at = existing.created_at;
                        prompt.use_count = existing.use_count;
                        prompt.last_used_at = existing.last_used_at;
                        let previous = std::mem::replace(existing, prompt.clone());
                        (history.is_none() && editable_fields_differ(&previous, &prompt))
                            .then_some(previous)
                    }
                    None => {
                        prompt.created_at = now;
                        lib.prompts.push(prompt.clone());
                        None
                    }
                };
                Ok((prompt, previous))
            },
        )?;
        if let Some(previous) = previous
            && let Ok(dir) = self.dir()
        {
            match require_generation_ready(dir).and_then(|()| {
                revisions::record_snapshot(
                    dir,
                    &previous,
                    saved.updated_at,
                    &self.library.prompts.iter().map(|p| p.id.as_str()).collect(),
                    &mut self.quarantined_history.borrow_mut(),
                )
            }) {
                Ok(()) => self.history_warning.set(false),
                Err(error) => {
                    eprintln!("[promptbox] {error}");
                    self.history_warning.set(true);
                }
            }
        }
        Ok(saved)
    }

    pub fn list_prompt_revisions(&self, prompt_id: &str) -> Result<Vec<PromptRevision>, String> {
        match self.dir() {
            Ok(dir) if !self.seed_pending.get() && recover_generation(dir).unwrap_or(false) => {
                revisions::list(dir, prompt_id, &mut self.quarantined_history.borrow_mut())
            }
            _ => Ok(Vec::new()),
        }
    }

    pub fn restore_prompt_revision(
        &mut self,
        prompt_id: &str,
        revision_id: &str,
        expected: Option<&Prompt>,
    ) -> Result<Prompt, String> {
        let current = &self.library.prompts[find_prompt(&self.library, prompt_id)?];
        if expected.is_some_and(|p| p.id != current.id || editable_fields_differ(p, current)) {
            return Err("다른 창에서 프롬프트가 수정되어 복원하지 못했어요. 최신 내용을 확인한 뒤 다시 시도해 주세요.".into());
        }
        const NOT_FOUND: &str = "복원할 버전을 찾지 못했어요.";
        let revision = self
            .list_prompt_revisions(prompt_id)
            .map_err(|_| SNAPSHOT_ERROR)?
            .into_iter()
            .find(|r| r.id == revision_id)
            .ok_or(NOT_FOUND)?;
        let category_id = if self
            .library
            .categories
            .iter()
            .any(|c| c.id == revision.category_id)
        {
            revision.category_id
        } else {
            current.category_id.clone()
        };
        let restored = Prompt {
            title: revision.title,
            description: revision.description,
            usage_note: revision.usage_note,
            category_id,
            tags: revision.tags,
            variables: sync_variable_specs(&revision.template, revision.variables),
            template: revision.template,
            ..current.clone()
        };
        let history = revisions::snapshot_bytes(
            self.dir()?,
            current,
            (self.clock)(),
            &self.library.prompts.iter().map(|p| p.id.as_str()).collect(),
            &mut self.quarantined_history.borrow_mut(),
        )
        .map_err(|_| SNAPSHOT_ERROR)?;
        self.save_prompt(restored, Some(&history))
    }

    pub fn delete_prompt(&mut self, id: &str) -> Result<(), String> {
        self.commit(|lib, _| {
            let index = find_prompt(lib, id)?;
            lib.prompts.remove(index);
            Ok(())
        })
    }

    /// Return the latest saved contents from the deletion transaction, never a stale UI copy.
    pub fn delete_prompts_checked(
        &mut self,
        ids: &[String],
        expected: Option<&[Prompt]>,
    ) -> Result<DeletedPrompts, String> {
        self.check_targets(ids, expected)?;
        self.delete_prompts(ids)
    }

    pub fn delete_prompts(&mut self, ids: &[String]) -> Result<DeletedPrompts, String> {
        let selected: HashSet<&str> = ids.iter().map(String::as_str).collect();
        if selected.is_empty() {
            return Ok(DeletedPrompts {
                library: self.library.clone(),
                deleted: vec![],
            });
        }
        let deleted: Vec<Prompt> = self
            .library
            .prompts
            .iter()
            .filter(|p| selected.contains(p.id.as_str()))
            .cloned()
            .collect();
        if deleted.len() != selected.len() {
            return Err(errors::PROMPT_NOT_FOUND.into());
        }
        let mut history = self.history_for_update()?;
        for prompt in &deleted {
            history.record_deletion(prompt)?;
        }
        let live_ids: HashSet<&str> = self
            .library
            .prompts
            .iter()
            .map(|p| p.id.as_str())
            .filter(|id| !selected.contains(id))
            .collect();
        let bytes = history.metadata_bytes(Some(&live_ids))?;
        self.commit_with_mode(SaveMode::History(&bytes), |lib, _| {
            lib.prompts.retain(|p| !selected.contains(p.id.as_str()));
            Ok(DeletedPrompts {
                library: lib.clone(),
                deleted,
            })
        })
    }

    /// Restore a batch without overwriting any current prompt or resetting its usage metadata.
    pub fn restore_prompts_checked(
        &mut self,
        prompts: Vec<Prompt>,
        expected_input_generation: Option<&str>,
    ) -> Result<Library, String> {
        if expected_input_generation.is_some_and(|expected| {
            expected != self.library.input_generation.as_deref().unwrap_or("")
        }) {
            return Err(BATCH_CONFLICT.into());
        }
        self.restore_prompts(prompts)
    }

    pub fn restore_prompts(&mut self, mut prompts: Vec<Prompt>) -> Result<Library, String> {
        if prompts.is_empty() {
            return Ok(self.library.clone());
        }
        // Check identities in the same form that loading uses. Otherwise an ID
        // such as " p " can evade the collision check and replace p on restart.
        for prompt in &mut prompts {
            normalize_prompt(prompt);
        }
        let mut ids: HashSet<&str> = self.library.prompts.iter().map(|p| p.id.as_str()).collect();
        for prompt in &prompts {
            if trim(&prompt.id).is_empty() || !ids.insert(prompt.id.as_str()) {
                return Err(
                    "같은 ID의 프롬프트가 있어 복원하지 못했어요. 기존 항목은 그대로 유지했어요."
                        .into(),
                );
            }
            if !self
                .library
                .categories
                .iter()
                .any(|c| c.id == prompt.category_id)
            {
                return Err("원래 카테고리가 없어 복원하지 못했어요.".into());
            }
        }
        let mut history = self.history_for_update()?;
        let mut consumed = false;
        for prompt in &prompts {
            let verified = history.consume_deletion(prompt)?;
            validate_prompt_with_options(prompt, Some(&self.library.categories), verified)?;
            consumed |= verified;
        }
        let live_ids: HashSet<&str> = self
            .library
            .prompts
            .iter()
            .chain(prompts.iter())
            .map(|p| p.id.as_str())
            .collect();
        let bytes = consumed
            .then(|| history.metadata_bytes(Some(&live_ids)))
            .transpose()?;
        self.commit_with_mode(
            bytes
                .as_deref()
                .map_or(SaveMode::Ordinary, SaveMode::History),
            |lib, _| {
                lib.prompts.extend(prompts);
                Ok(lib.clone())
            },
        )
    }

    /// Copies a prompt right after the original: new id, localized title suffix,
    /// fresh timestamps, not a favourite, never used.
    pub fn duplicate_prompt(&mut self, id: &str) -> Result<Prompt, String> {
        self.commit(|lib, now| {
            let index = find_prompt(lib, id)?;
            let original = &lib.prompts[index];
            let copy = Prompt {
                id: new_id(),
                title: copy_title(&original.title, lib.settings.language),
                favorite: false,
                use_count: 0,
                last_used_at: None,
                created_at: now,
                updated_at: now,
                ..original.clone()
            };
            lib.prompts.insert(index + 1, copy.clone());
            Ok(copy)
        })
    }

    /// Toggling the star is not an edit: `updatedAt` is left alone.
    pub fn set_favorite(&mut self, id: &str, favorite: bool) -> Result<Prompt, String> {
        self.update_prompt(id, |prompt, _| prompt.favorite = favorite)
    }

    /// `useCount += 1`, `lastUsedAt = now` (`updatedAt` is left alone).
    pub fn record_prompt_use(&mut self, id: &str) -> Result<Prompt, String> {
        self.update_prompt(id, |prompt, now| {
            prompt.use_count = prompt.use_count.saturating_add(1);
            prompt.last_used_at = Some(now);
        })
    }

    fn update_prompt(
        &mut self,
        id: &str,
        change: impl FnOnce(&mut Prompt, i64),
    ) -> Result<Prompt, String> {
        self.commit(|lib, now| {
            let index = find_prompt(lib, id)?;
            let prompt = &mut lib.prompts[index];
            change(prompt, now);
            Ok(prompt.clone())
        })
    }

    // ----- categories ----------------------------------------------------

    /// Creates the category when its id is empty (a UUID is assigned) or
    /// unknown, with `order = max + 1`; otherwise renames / re-icons it and
    /// keeps its stored `order` (positions change only via
    /// [`reorder_categories`](Self::reorder_categories)). Names are unique
    /// after NFC + case-folding.
    pub fn upsert_category(&mut self, category: Category) -> Result<Category, String> {
        self.commit(|lib, _| {
            let mut category = category;
            trim_in_place(&mut category.id);
            trim_in_place(&mut category.name);
            validate_category_name(&category.name)?;
            if char_len(&category.id) > IMPORT_MAX_TEXT_CHARS {
                return Err(errors::text_too_long("카테고리 ID는"));
            }
            let key = fold_key(&category.name);
            if lib
                .categories
                .iter()
                .any(|c| c.id != category.id && fold_key(&c.name) == key)
            {
                return Err(errors::CATEGORY_NAME_TAKEN.into());
            }
            let existing = if category.id.is_empty() {
                None
            } else {
                lib.categories.iter_mut().find(|c| c.id == category.id)
            };
            match existing {
                Some(existing) => {
                    category.order = existing.order;
                    *existing = category.clone();
                }
                None => {
                    if category.id.is_empty() {
                        category.id = new_id();
                    }
                    category.order = next_order(&lib.categories);
                    lib.categories.push(category.clone());
                }
            }
            Ok(category)
        })
    }

    /// Deletes a category and moves its prompts to `move_to` (their
    /// `updatedAt` becomes `now`, since their `categoryId` changed).
    pub fn delete_category(&mut self, id: &str, move_to: &str) -> Result<Library, String> {
        self.commit(|lib, now| {
            if !lib.categories.iter().any(|c| c.id == id) {
                return Err(errors::CATEGORY_NOT_FOUND.into());
            }
            if lib.categories.len() <= 1 {
                return Err(errors::LAST_CATEGORY.into());
            }
            if move_to == id || !lib.categories.iter().any(|c| c.id == move_to) {
                return Err(errors::INVALID_MOVE_TARGET.into());
            }
            lib.categories.retain(|c| c.id != id);
            for prompt in lib.prompts.iter_mut().filter(|p| p.category_id == id) {
                prompt.category_id = move_to.to_string();
                prompt.updated_at = now;
            }
            Ok(lib.clone())
        })
    }

    /// Sets `order` = position in `ids`. Categories missing from `ids` keep
    /// their relative order after the listed ones; repeated ids are ignored;
    /// an unknown id is an error. Returns all categories in the new order.
    pub fn reorder_categories(&mut self, ids: &[String]) -> Result<Vec<Category>, String> {
        self.commit(|lib, _| {
            let mut remaining = std::mem::take(&mut lib.categories);
            sort_categories(&mut remaining);
            let mut ordered: Vec<Category> = Vec::with_capacity(remaining.len());
            for id in ids {
                if let Some(index) = remaining.iter().position(|c| &c.id == id) {
                    ordered.push(remaining.remove(index));
                } else if !ordered.iter().any(|c| &c.id == id) {
                    return Err(errors::CATEGORY_NOT_FOUND.into());
                }
            }
            ordered.append(&mut remaining);
            for (order, category) in (0_i64..).zip(ordered.iter_mut()) {
                category.order = order;
            }
            lib.categories = ordered.clone();
            Ok(ordered)
        })
    }

    // ----- settings ------------------------------------------------------

    /// Saves the settings (accelerator trimmed). Registering the global
    /// shortcut is the command layer's job.
    pub fn update_settings(
        &mut self,
        settings: Settings,
        patch: Option<SettingsPatch>,
    ) -> Result<Settings, String> {
        self.commit(|lib, _| {
            let settings =
                normalize_settings(patch.map_or(settings, |patch| patch.apply(&lib.settings)));
            lib.settings = settings.clone();
            Ok(settings)
        })
    }

    // ----- import / export -----------------------------------------------

    /// Writes the whole library as pretty JSON, atomically: a temp file next
    /// to `path` is renamed over it, so a failed export leaves an existing
    /// file (perhaps the user's only backup) untouched.
    pub fn export_to(&self, path: &Path) -> Result<(), String> {
        self.check_export_target(path)?;
        let revisions = self
            .dir()
            .map(|dir| {
                revisions::export_revisions(
                    dir,
                    &self.library.prompts.iter().map(|p| p.id.as_str()).collect(),
                )
            })
            .unwrap_or_default();
        let json = to_export_json(&self.library, &revisions).map_err(errors::save_io_failed)?;
        replace_file(path, &json).map_err(errors::save_io_failed)
    }

    pub fn export_selected(&self, path: &Path, ids: &[String]) -> Result<(), String> {
        self.check_export_target(path)?;
        let selected: HashSet<&str> = ids.iter().map(String::as_str).collect();
        if selected.is_empty() {
            return Err("내보낼 프롬프트를 선택하세요.".into());
        }
        let mut library = self.library.clone();
        library.prompts.retain(|p| selected.contains(p.id.as_str()));
        if library.prompts.len() != selected.len() {
            return Err(errors::PROMPT_NOT_FOUND.into());
        }
        let categories: HashSet<&str> = library
            .prompts
            .iter()
            .map(|p| p.category_id.as_str())
            .collect();
        library
            .categories
            .retain(|c| categories.contains(c.id.as_str()));
        let revisions = self
            .dir()
            .map(|dir| revisions::export_revisions(dir, &selected))
            .unwrap_or_default();
        let json = to_export_json(&library, &revisions).map_err(errors::save_io_failed)?;
        replace_file(path, &json).map_err(errors::save_io_failed)
    }

    /// A subset export must never replace the live library or its recovery files.
    fn check_export_target(&self, path: &Path) -> Result<(), String> {
        let Ok(dir) = &self.dir else {
            return Ok(());
        };
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let named = fs::canonicalize(parent)
            .map_err(errors::save_io_failed)?
            .join(path.file_name().ok_or(errors::MISSING_FILE_NAME)?);
        let resolved = match fs::canonicalize(path) {
            Ok(p) => Some(p),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(errors::save_io_failed(e)),
        };
        let data_dir = fs::canonicalize(dir);
        for candidate in std::iter::once(&named).chain(resolved.as_ref()) {
            let name = candidate.file_name().and_then(|n| n.to_str()).unwrap_or("");
            #[cfg(windows)]
            let name = name.trim_end_matches([' ', '.']).to_ascii_lowercase();
            let reserved = [
                LIBRARY_FILE,
                BACKUP_FILE,
                TMP_FILE,
                revisions::REVISIONS_FILE,
                revisions::RESET_PENDING_FILE,
                REPLACE_JOURNAL,
                PENDING_BACKUP,
                HISTORY_ROLLBACK,
            ]
            .iter()
            .any(|&n| name == n || name.strip_prefix(n).is_some_and(|s| s.starts_with(".tmp-")))
                || [
                    "library.before-catalog-v",
                    "library.before-sample-language-",
                    "revisions.corrupt-",
                    "library.corrupt-",
                    "library.bak-corrupt-",
                ]
                .iter()
                .any(|p| name.starts_with(p));
            // If the data directory cannot be resolved, only reserved names fail closed.
            if reserved
                && data_dir.as_ref().map_or(true, |d| {
                    #[cfg(windows)]
                    {
                        candidate.parent().is_some_and(|p| {
                            p.to_string_lossy()
                                .eq_ignore_ascii_case(&d.to_string_lossy())
                        })
                    }
                    #[cfg(not(windows))]
                    {
                        candidate.parent() == Some(d.as_path())
                    }
                })
            {
                return Err("데이터 파일과 자동 백업에는 내보낼 수 없어요. 다른 파일 이름이나 폴더를 선택해 주세요.".into());
            }
        }
        Ok(())
    }

    /// Imports a full Library JSON file (at most 20 MB, within the import
    /// limits). The file is validated as a whole first; nothing changes if
    /// it is rejected. `replace` restores categories and prompts, and marks
    /// them reviewed through at least the bundled catalog revision. `merge`
    /// follows [`merge_into`]. Variables are re-synced to their templates and
    /// category `order` is renumbered 0..n-1. Settings stay with this device.
    pub fn import_from(&mut self, path: &Path, mode: ImportMode) -> Result<Library, String> {
        let bytes = read_import_file(path)?;
        let ImportDocument {
            library: incoming,
            revisions: imported_revisions,
            ..
        } = parse_import_document(&bytes)?;
        let now = (self.clock)();
        let history = match mode {
            ImportMode::Replace => {
                if imported_revisions.is_empty() {
                    None
                } else {
                    let live_ids: HashSet<&str> =
                        incoming.prompts.iter().map(|p| p.id.as_str()).collect();
                    let mut history =
                        revisions::History::from_imported(imported_revisions, &live_ids);
                    Some(history.metadata_bytes(Some(&live_ids))?)
                }
            }
            ImportMode::Merge => {
                let existing_by_id: HashMap<&str, &Prompt> = self
                    .library
                    .prompts
                    .iter()
                    .map(|p| (p.id.as_str(), p))
                    .collect();
                let added_ids: Vec<&str> = incoming
                    .prompts
                    .iter()
                    .map(|p| p.id.as_str())
                    .filter(|id| !existing_by_id.contains_key(id))
                    .collect();
                let overwritten: Vec<&Prompt> = incoming
                    .prompts
                    .iter()
                    .filter_map(|inc| {
                        let cur = existing_by_id.get(inc.id.as_str())?;
                        (inc.updated_at > cur.updated_at && editable_fields_differ(cur, inc))
                            .then_some(*cur)
                    })
                    .collect();
                let added_set: HashSet<&str> = added_ids.iter().copied().collect();
                let has_added_revs = !imported_revisions.is_empty()
                    && imported_revisions
                        .keys()
                        .any(|id| added_set.contains(id.as_str()));
                if !added_ids.is_empty() || !overwritten.is_empty() || has_added_revs {
                    let mut history = self.history_for_update()?;
                    for id in &added_ids {
                        history.start_generation(id)?;
                    }
                    for previous in &overwritten {
                        history.push_snapshot(previous, now)?;
                    }
                    if has_added_revs {
                        history.merge_imported(imported_revisions, &added_set);
                    }
                    let live_ids: HashSet<&str> = self
                        .library
                        .prompts
                        .iter()
                        .chain(incoming.prompts.iter())
                        .map(|p| p.id.as_str())
                        .collect();
                    Some(history.metadata_bytes(Some(&live_ids))?)
                } else {
                    None
                }
            }
        };
        let save_mode = match mode {
            ImportMode::Replace => history
                .as_deref()
                .map_or(SaveMode::Replace, SaveMode::ReplaceWithHistory),
            ImportMode::Merge => history
                .as_deref()
                .map_or(SaveMode::Ordinary, SaveMode::History),
        };
        self.commit_with_mode(save_mode, |lib, _| {
            match mode {
                ImportMode::Replace => {
                    lib.input_generation = Some(new_id());
                    lib.categories = incoming.categories;
                    lib.prompts = incoming.prompts;
                    lib.catalog_revision = incoming
                        .catalog_revision
                        .max(crate::catalog_upgrade::REVISION);
                }
                ImportMode::Merge => merge_into(lib, incoming),
            }
            renumber_categories(&mut lib.categories);
            Ok(lib.clone())
        })
    }

    /// Restores the latest automatic backup (`library.json.bak`) via a safe replace transaction.
    pub fn restore_auto_backup(&mut self) -> Result<Library, String> {
        if let Some(reason) = &self.save_blocked {
            return Err(errors::save_failed(reason));
        }
        let dir = self.dir()?.to_path_buf();
        let backup = dir.join(BACKUP_FILE);
        let bytes = match retry_io(|| read_at_most(&backup, AUTO_BACKUP_MAX_BYTES)) {
            Ok(Some(bytes)) => bytes,
            Ok(None) => return Err(errors::IMPORT_TOO_LARGE.into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                return Err(errors::NO_AUTO_BACKUP.into());
            }
            Err(e) => {
                eprintln!("[promptbox] could not read {}: {e}", backup.display());
                return Err(errors::IMPORT_UNREADABLE.into());
            }
        };
        let (stored, archived) =
            parse_auto_backup(&bytes).map_err(|_| errors::IMPORT_INVALID.to_string())?;
        let mut incoming = stored.library;
        check_import_counts(&incoming, true).map_err(|_| errors::IMPORT_INVALID.to_string())?;
        validate_library_with_options(&mut incoming, true)
            .map_err(|_| errors::IMPORT_INVALID.to_string())?;
        check_import_lengths(&incoming).map_err(|_| errors::IMPORT_INVALID.to_string())?;
        validate_imported_revisions(&archived, true)
            .map_err(|_| errors::IMPORT_INVALID.to_string())?;
        let restored_history = restored_history(&incoming, archived)?;
        self.commit_with_mode(SaveMode::ReplaceWithHistory(&restored_history), |lib, _| {
            lib.input_generation = Some(new_id());
            lib.categories = incoming.categories;
            lib.prompts = incoming.prompts;
            lib.catalog_revision = incoming
                .catalog_revision
                .max(crate::catalog_upgrade::REVISION);
            renumber_categories(&mut lib.categories);
            Ok(lib.clone())
        })
    }

    pub fn clear_all_revisions(&mut self) -> Result<(), String> {
        self.history_for_update()?.clear_snapshots(self.dir()?)?;
        self.history_warning.set(false);
        Ok(())
    }

    // ----- persistence ---------------------------------------------------

    fn history_for_update(&self) -> Result<revisions::History, String> {
        if let Some(reason) = &self.save_blocked {
            return Err(errors::save_failed(reason));
        }
        let dir = self.dir()?;
        require_generation_ready(dir)?;
        if self.seed_pending.get()
            || dir
                .join(revisions::RESET_PENDING_FILE)
                .try_exists()
                .map_err(errors::save_io_failed)?
        {
            return Ok(revisions::History::empty());
        }
        revisions::History::load(dir, &mut self.quarantined_history.borrow_mut())
    }

    /// Applies `change` to a copy, saves the copy, then swaps it in.
    fn commit<T>(
        &mut self,
        change: impl FnOnce(&mut Library, i64) -> Result<T, String>,
    ) -> Result<T, String> {
        self.commit_with_mode(SaveMode::Ordinary, change)
    }

    fn commit_with_mode<T>(
        &mut self,
        mode: SaveMode,
        change: impl FnOnce(&mut Library, i64) -> Result<T, String>,
    ) -> Result<T, String> {
        let now = (self.clock)();
        let mut next = self.library.clone();
        let out = change(&mut next, now)?;
        if next.prompts.len() > IMPORT_MAX_PROMPTS {
            return Err(errors::TOO_MANY_PROMPTS.into());
        }
        if next.categories.len() > IMPORT_MAX_CATEGORIES {
            return Err(errors::TOO_MANY_CATEGORIES.into());
        }
        self.persist(&next, mode)?;
        self.library = next;
        if self.mode == StoreMode::ReadOnly && self.save_blocked.is_none() {
            self.mode = StoreMode::Normal;
            self.message.clear();
        }
        Ok(out)
    }

    fn save(&self, library: &Library) -> Result<(), String> {
        self.persist(library, SaveMode::Ordinary)
    }

    fn persist(&self, library: &Library, mode: SaveMode) -> Result<(), String> {
        if let Some(reason) = &self.save_blocked {
            return Err(errors::save_failed(reason));
        }
        let dir = self.dir()?;
        require_generation_ready(dir)?;
        if !matches!(mode, SaveMode::Ordinary) || self.seed_pending.get() {
            let outdated = write_transaction(dir, library, mode, self.seed_pending.get())?;
            self.seed_pending.set(false);
            self.backup_outdated.set(outdated);
            return Ok(());
        }
        let backup_outdated = write_atomically(dir, library, self.backup_outdated.get())
            .map_err(errors::save_io_failed)?;
        self.backup_outdated.set(backup_outdated);
        Ok(())
    }

    fn upgrade_catalog(&mut self, now: i64) -> Result<(), String> {
        let Some(next) = crate::catalog_upgrade::plan(&self.library, now) else {
            return Ok(());
        };
        if next.prompts.len() > IMPORT_MAX_PROMPTS || next.categories.len() > IMPORT_MAX_CATEGORIES
        {
            return Err("catalog upgrade exceeds library limits".into());
        }
        // Check the complete serialized size before making any change.
        to_json(&next).map_err(errors::save_io_failed)?;
        let dir = self.dir()?;
        let original = fs::read(dir.join(LIBRARY_FILE)).map_err(errors::save_io_failed)?;
        let mut suffix = 0;
        let (path, mut file) = loop {
            let revision = crate::catalog_upgrade::REVISION;
            let path = dir.join(format!(
                "library.before-catalog-v{revision}-{now}-{suffix}.json"
            ));
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(file) => break (path, file),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => suffix += 1,
                Err(error) => return Err(errors::save_io_failed(error)),
            }
        };
        file.write_all(&original)
            .and_then(|_| file.sync_all())
            .map_err(errors::save_io_failed)?;
        drop(file);
        self.preserved.push(path);
        self.save(&next)?;
        self.library = next;
        Ok(())
    }

    pub fn change_sample_language(
        &mut self,
        language: &str,
    ) -> Result<crate::sample_catalog::SampleLanguageResult, String> {
        let result = crate::sample_catalog::plan(&self.library, language)?;
        if result.changed == 0 {
            return Ok(result);
        }
        // Validate size and backup original bytes before publishing anything.
        to_json(&result.library).map_err(errors::save_io_failed)?;
        if let Some(reason) = &self.save_blocked {
            return Err(errors::save_failed(reason));
        }
        let dir = self.dir()?;
        let original = fs::read(dir.join(LIBRARY_FILE)).map_err(errors::save_io_failed)?;
        let now = (self.clock)();
        let mut suffix = 0;
        let (path, mut file) = loop {
            let path = dir.join(format!(
                "library.before-sample-language-{now}-{suffix}.json"
            ));
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(file) => break (path, file),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => suffix += 1,
                Err(error) => return Err(errors::save_io_failed(error)),
            }
        };
        file.write_all(&original)
            .and_then(|_| file.sync_all())
            .map_err(errors::save_io_failed)?;
        drop(file);
        self.preserved.push(path);
        self.save(&result.library)?;
        self.library = result.library.clone();
        Ok(result)
    }
}

// ----- loading -----------------------------------------------------------------

/// A successful [`load`].
struct Loaded {
    library: Library,
    mode: StoreMode,
    message: &'static str,
    backup_outdated: bool,
    /// Write `library.json` right away.
    persist: bool,
    recovered_revisions: RevisionMap,
}

/// What one of the two library files holds.
enum Stored {
    Missing,
    Corrupt(String),
    Valid(StoredLibrary<Library>, RevisionMap),
}

/// Disk-only status travels with the primary save. Exports and IPC still use `Library`.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredLibrary<L> {
    #[serde(flatten)]
    library: L,
    #[serde(default)]
    backup_outdated: serde_json::Value,
}

/// Load order: `library.json` → `library.json.bak` (`recovered`) → the seed
/// (`reset`); neither file existing is a first run (`normal`). Unusable
/// files are renamed aside (their new paths are pushed to `preserved`) so
/// the seed can never overwrite the last good copy. `Err` (→ read-only)
/// when the folder or a file can't be read even after the lock retries, or
/// an unusable file can't be moved aside.
fn load(dir: &Path, now: i64, preserved: &mut Vec<PathBuf>) -> Result<Loaded, String> {
    retry_io(|| fs::create_dir_all(dir)).map_err(|e| describe(dir, &e))?;
    let main_path = dir.join(LIBRARY_FILE);
    let main = read_stored(&main_path)?;
    if let Stored::Valid(stored, _) = main {
        return Ok(Loaded {
            library: stored.library,
            mode: StoreMode::Normal,
            message: "",
            backup_outdated: stored.backup_outdated.as_bool() == Some(true),
            persist: false,
            recovered_revisions: BTreeMap::new(),
        });
    }

    let backup_path = dir.join(BACKUP_FILE);
    match (main, read_stored(&backup_path)?) {
        (Stored::Missing, Stored::Missing) => Ok(Loaded {
            library: seed::seed_library(now),
            mode: StoreMode::Normal,
            message: "",
            backup_outdated: false,
            persist: true,
            recovered_revisions: BTreeMap::new(),
        }),
        (main, Stored::Valid(stored, recovered_revisions)) => {
            let message = if let Stored::Corrupt(reason) = &main {
                let kept = keep_aside(&main_path, CORRUPT_PREFIX, now)?;
                eprintln!(
                    "[promptbox] {} is corrupt ({reason}); kept as {}, recovered from {BACKUP_FILE}",
                    main_path.display(),
                    kept.display()
                );
                preserved.push(kept);
                errors::STATUS_RECOVERED
            } else {
                eprintln!("[promptbox] {LIBRARY_FILE} is missing; recovered from {BACKUP_FILE}");
                errors::STATUS_RECOVERED_MISSING
            };
            Ok(Loaded {
                library: stored.library,
                mode: StoreMode::Recovered,
                message,
                // A marker in the backup describes that file's former life as the primary.
                backup_outdated: false,
                persist: true,
                recovered_revisions,
            })
        }
        (main, backup) => {
            let candidates = [
                (main, &main_path, CORRUPT_PREFIX),
                (backup, &backup_path, CORRUPT_BACKUP_PREFIX),
            ];
            for (stored, path, prefix) in candidates {
                if let Stored::Corrupt(reason) = stored {
                    let kept = keep_aside(path, prefix, now)?;
                    eprintln!(
                        "[promptbox] {} is unusable ({reason}); kept as {}",
                        path.display(),
                        kept.display()
                    );
                    preserved.push(kept);
                }
            }
            eprintln!("[promptbox] no usable library or backup; starting from the seed");
            Ok(Loaded {
                library: seed::seed_library(now),
                mode: StoreMode::Reset,
                message: errors::STATUS_RESET,
                backup_outdated: false,
                persist: true,
                recovered_revisions: BTreeMap::new(),
            })
        }
    }
}

fn read_stored(path: &Path) -> Result<Stored, String> {
    let backup = path.file_name().is_some_and(|name| name == BACKUP_FILE);
    let limit = if backup {
        AUTO_BACKUP_MAX_BYTES
    } else {
        IMPORT_MAX_BYTES
    };
    match retry_io(|| read_at_most(path, limit)) {
        Ok(Some(bytes)) => Ok(
            match if backup {
                parse_auto_backup(&bytes).map(|(mut stored, revisions)| {
                    repair(&mut stored.library);
                    (stored, revisions)
                })
            } else {
                parse_stored(&bytes).map(|s| (s, BTreeMap::new()))
            } {
                Ok((stored, revisions)) => Stored::Valid(stored, revisions),
                Err(reason) => Stored::Corrupt(reason),
            },
        ),
        Ok(None) => Ok(Stored::Corrupt(
            "library exceeds the 20MB storage limit".into(),
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Stored::Missing),
        Err(e) => Err(describe(path, &e)),
    }
}

/// Parses a size-bounded stored library. Unparseable content or an unknown version
/// counts as corrupt (unknown enum values are not, see `model`); small
/// inconsistencies from hand edits are repaired.
fn parse_stored(bytes: &[u8]) -> Result<StoredLibrary<Library>, String> {
    let mut stored: StoredLibrary<Library> =
        serde_json::from_slice(strip_bom(bytes)).map_err(|e| e.to_string())?;
    if stored.library.version != LIBRARY_VERSION {
        return Err(format!("unsupported version {}", stored.library.version));
    }
    repair(&mut stored.library);
    Ok(stored)
}

/// Keeps a loaded library usable without dropping anything that can be
/// addressed: ids trimmed (blank ones get a UUID), duplicate category ids
/// keep the first category, duplicate prompt ids keep the newest
/// `updatedAt` (at the first one's position), text normalised like an
/// upsert, variables re-synced to the template, at least one category
/// (`일반`), `order` renumbered 0..n-1, and no prompt pointing at a missing
/// category (it moves to the first one).
fn repair(library: &mut Library) {
    let mut category_ids = HashSet::new();
    library.categories.retain_mut(|category| {
        trim_in_place(&mut category.id);
        trim_in_place(&mut category.name);
        if category.id.is_empty() {
            category.id = new_id();
        }
        category_ids.insert(category.id.clone())
    });
    if library.categories.is_empty() {
        library.categories.push(Category {
            id: new_id(),
            name: "일반".into(),
            icon: CategoryIcon::Folder,
            order: 0,
        });
    }
    renumber_categories(&mut library.categories);

    for prompt in &mut library.prompts {
        normalize_prompt(prompt);
        if prompt.id.is_empty() {
            prompt.id = new_id();
        }
        prompt.variables =
            sync_variable_specs(&prompt.template, std::mem::take(&mut prompt.variables));
    }
    library.prompts = dedup_prompts(std::mem::take(&mut library.prompts));

    let fallback = library.categories[0].id.clone();
    let known: HashSet<&str> = library.categories.iter().map(|c| c.id.as_str()).collect();
    for prompt in &mut library.prompts {
        if !known.contains(prompt.category_id.as_str()) {
            prompt.category_id = fallback.clone();
        }
    }
}

/// One prompt per id: the newest `updatedAt` wins (the first on a tie) and
/// takes the position of the first occurrence.
fn dedup_prompts(prompts: Vec<Prompt>) -> Vec<Prompt> {
    let mut result: Vec<Prompt> = Vec::with_capacity(prompts.len());
    let mut index: HashMap<String, usize> = HashMap::with_capacity(prompts.len());
    for prompt in prompts {
        match index.get(&prompt.id) {
            Some(&at) => {
                if prompt.updated_at > result[at].updated_at {
                    result[at] = prompt;
                }
            }
            None => {
                index.insert(prompt.id.clone(), result.len());
                result.push(prompt);
            }
        }
    }
    result
}

/// Renames an unusable file to `<prefix>-<now>.json` in its folder (adding
/// `-1`, `-2`, … when taken, so an earlier kept file is never replaced) and
/// returns the new absolute path.
pub(crate) fn keep_aside(source: &Path, prefix: &str, now: i64) -> Result<PathBuf, String> {
    let dir = source.parent().unwrap_or_else(|| Path::new("."));
    let mut attempt = 0_u32;
    let target = loop {
        let name = if attempt == 0 {
            format!("{prefix}-{now}.json")
        } else {
            format!("{prefix}-{now}-{attempt}.json")
        };
        let candidate = dir.join(name);
        match candidate.try_exists() {
            Ok(false) => break candidate,
            Ok(true) => attempt += 1,
            Err(e) => return Err(describe(&candidate, &e)),
        }
    };
    retry_io(|| fs::rename(source, &target)).map_err(|e| describe(source, &e))?;
    Ok(std::path::absolute(&target).unwrap_or(target))
}

// ----- validation ----------------------------------------------------------

/// Trims the accelerator (empty = global shortcut disabled).
pub fn normalize_settings(mut settings: Settings) -> Settings {
    trim_in_place(&mut settings.global_shortcut);
    settings
}

/// Trims tags, drops empty ones and duplicates (compared after NFC +
/// case-folding; the first spelling is kept), keeps at most 20.
pub fn normalize_tags(tags: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    tags.into_iter()
        .map(|mut tag| {
            trim_in_place(&mut tag);
            tag
        })
        .filter(|tag| !tag.is_empty() && seen.insert(fold_key(tag)))
        .take(MAX_TAGS)
        .collect()
}

/// Trims ids, title, description and usage note, normalises the tags and
/// trims variable names.
fn normalize_prompt(prompt: &mut Prompt) {
    trim_in_place(&mut prompt.id);
    trim_in_place(&mut prompt.title);
    trim_in_place(&mut prompt.description);
    trim_in_place(&mut prompt.usage_note);
    trim_in_place(&mut prompt.category_id);
    prompt.tags = normalize_tags(std::mem::take(&mut prompt.tags));
    for variable in &mut prompt.variables {
        trim_in_place(&mut variable.name);
    }
}

/// Contract rules for a (normalized) prompt, in form order.
fn validate_prompt(prompt: &Prompt, categories: &[Category]) -> Result<(), String> {
    validate_prompt_with_options(prompt, Some(categories), false)
}

fn validate_prompt_with_options(
    prompt: &Prompt,
    categories: Option<&[Category]>,
    preserve_legacy_options: bool,
) -> Result<(), String> {
    if prompt.title.is_empty() {
        return Err(errors::TITLE_REQUIRED.into());
    }
    if char_len(&prompt.title) > TITLE_MAX_CHARS {
        return Err(errors::TITLE_TOO_LONG.into());
    }
    if trim(&prompt.template).is_empty() {
        return Err(errors::TEMPLATE_REQUIRED.into());
    }
    if categories.is_some_and(|list| !list.iter().any(|c| c.id == prompt.category_id)) {
        return Err(errors::CATEGORY_NOT_FOUND.into());
    }
    let mut names = HashSet::new();
    for variable in &prompt.variables {
        if !names.insert(variable.name.as_str()) {
            return Err(errors::duplicate_variable(&variable.name));
        }
    }
    // The import limits apply on save too, so an export always re-imports.
    if char_len(&prompt.template) > IMPORT_MAX_TEMPLATE_CHARS {
        return Err(errors::TEMPLATE_TOO_LONG.into());
    }
    // Count the template's variables too: import re-syncs the specs to it.
    let template_names = parse_variables(&prompt.template);
    let variable_count = prompt.variables.len().max(template_names.len());
    if variable_count > IMPORT_MAX_VARIABLES {
        return Err(errors::TOO_MANY_VARIABLES.into());
    }
    let too_long = |value: &String| char_len(value) > IMPORT_MAX_TEXT_CHARS;
    if too_long(&prompt.id) {
        return Err(errors::text_too_long("프롬프트 ID는"));
    }
    if too_long(&prompt.category_id) {
        return Err(errors::text_too_long("카테고리 ID는"));
    }
    if too_long(&prompt.description) {
        return Err(errors::text_too_long("한 줄 설명은"));
    }
    if too_long(&prompt.usage_note) {
        return Err(errors::text_too_long("‘언제 쓰나요’는"));
    }
    if prompt.tags.iter().any(too_long) {
        return Err(errors::text_too_long("태그는"));
    }
    if template_names.iter().any(too_long) {
        return Err(errors::text_too_long("변수 이름은"));
    }
    for variable in &prompt.variables {
        if too_long(&variable.name) {
            return Err(errors::text_too_long("변수 이름은"));
        }
        if too_long(&variable.default_value) {
            return Err(errors::text_too_long("기본값은"));
        }
        if too_long(&variable.description) {
            return Err(errors::text_too_long("입력 힌트는"));
        }
        if !preserve_legacy_options && variable.options.len() > IMPORT_MAX_VARIABLE_OPTIONS {
            return Err(errors::TOO_MANY_VARIABLE_OPTIONS.into());
        }
        if variable.options.iter().any(too_long) {
            return Err(errors::text_too_long("선택지는"));
        }
    }
    Ok(())
}

fn validate_category_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err(errors::CATEGORY_NAME_REQUIRED.into());
    }
    if char_len(name) > CATEGORY_NAME_MAX_CHARS {
        return Err(errors::CATEGORY_NAME_TOO_LONG.into());
    }
    Ok(())
}

/// Normalizes and validates a complete library (imports and the seed):
/// version 1, at least one category, unique non-empty ids, unique category
/// names (NFC + case-folded), every category and prompt valid under the
/// contract rules, prompts pointing at categories of the same file.
/// Variables are re-synced to each template and category `order` is
/// renumbered 0..n-1. Returns the first problem (developer-facing detail).
pub fn validate_library(library: &mut Library) -> Result<(), String> {
    validate_library_with_options(library, false)
}

fn validate_library_with_options(
    library: &mut Library,
    preserve_legacy_options: bool,
) -> Result<(), String> {
    if library.version != LIBRARY_VERSION {
        return Err(format!("unsupported version {}", library.version));
    }
    if library.categories.is_empty() {
        return Err("no categories".into());
    }
    let mut category_ids = HashSet::new();
    let mut category_names = HashSet::new();
    for category in &mut library.categories {
        trim_in_place(&mut category.id);
        trim_in_place(&mut category.name);
        if category.id.is_empty() || !category_ids.insert(category.id.clone()) {
            return Err(format!(
                "missing or duplicate category id {:?}",
                category.id
            ));
        }
        validate_category_name(&category.name)
            .map_err(|e| format!("category {:?}: {e}", category.id))?;
        if !category_names.insert(fold_key(&category.name)) {
            return Err(format!(
                "category {:?}: {}",
                category.id,
                errors::CATEGORY_NAME_TAKEN
            ));
        }
    }
    renumber_categories(&mut library.categories);

    let mut prompt_ids = HashSet::new();
    for prompt in &mut library.prompts {
        normalize_prompt(prompt);
        prompt.variables =
            sync_variable_specs(&prompt.template, std::mem::take(&mut prompt.variables));
        if prompt.id.is_empty() || !prompt_ids.insert(prompt.id.clone()) {
            return Err(format!("missing or duplicate prompt id {:?}", prompt.id));
        }
        validate_prompt_with_options(prompt, Some(&library.categories), preserve_legacy_options)
            .map_err(|e| format!("prompt {:?}: {e}", prompt.id))?;
    }
    Ok(())
}

// ----- import / merge --------------------------------------------------------

/// Reads an import file, refusing anything over [`IMPORT_MAX_BYTES`] before
/// reading it.
fn read_import_file(path: &Path) -> Result<Vec<u8>, String> {
    match retry_io(|| read_at_most(path, IMPORT_MAX_BYTES)) {
        Ok(Some(bytes)) => Ok(bytes),
        Ok(None) => Err(errors::IMPORT_TOO_LARGE.into()),
        Err(e) => {
            eprintln!("[promptbox] could not read {}: {e}", path.display());
            Err(errors::IMPORT_UNREADABLE.into())
        }
    }
}

/// The file's bytes, or `None` when it is larger than `limit` (checked via
/// its metadata first, and again while reading in case it grows).
pub(crate) fn read_at_most(path: &Path, limit: u64) -> io::Result<Option<Vec<u8>>> {
    let file = File::open(path)?;
    let len = file.metadata()?.len();
    if len > limit {
        return Ok(None);
    }
    let mut bytes = Vec::with_capacity(usize::try_from(len).unwrap_or(0));
    file.take(limit + 1).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= limit).then_some(bytes))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportDocument {
    #[serde(flatten)]
    library: Library,
    #[serde(default)]
    revisions: BTreeMap<String, Vec<PromptRevision>>,
    #[serde(default)]
    preserve_legacy_variable_options: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportDocument<'a> {
    #[serde(flatten)]
    library: &'a Library,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    revisions: &'a BTreeMap<String, Vec<PromptRevision>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    preserve_legacy_variable_options: bool,
}

fn parse_import_document(bytes: &[u8]) -> Result<ImportDocument, String> {
    let reject = |detail: String| {
        eprintln!("[promptbox] rejected import: {detail}");
        errors::IMPORT_INVALID.to_string()
    };
    let mut doc: ImportDocument =
        serde_json::from_slice(strip_bom(bytes)).map_err(|e| reject(e.to_string()))?;
    check_import_counts(&doc.library, doc.preserve_legacy_variable_options).map_err(reject)?;
    validate_library_with_options(&mut doc.library, doc.preserve_legacy_variable_options)
        .map_err(reject)?;
    check_import_lengths(&doc.library).map_err(reject)?;
    validate_imported_revisions(&doc.revisions, doc.preserve_legacy_variable_options)
        .map_err(reject)?;
    Ok(doc)
}

#[cfg(test)]
fn parse_import(bytes: &[u8]) -> Result<Library, String> {
    parse_import_document(bytes).map(|doc| doc.library)
}

/// Count limits, checked on the file as written (before any processing).
fn check_import_counts(library: &Library, preserve_legacy_options: bool) -> Result<(), String> {
    if library.categories.len() > IMPORT_MAX_CATEGORIES {
        return Err(format!("{} categories", library.categories.len()));
    }
    if library.prompts.len() > IMPORT_MAX_PROMPTS {
        return Err(format!("{} prompts", library.prompts.len()));
    }
    if let Some(prompt) = library
        .prompts
        .iter()
        .find(|p| p.variables.len() > IMPORT_MAX_VARIABLES)
    {
        return Err(format!(
            "prompt {:?}: {} variables",
            prompt.id,
            prompt.variables.len()
        ));
    }
    if !preserve_legacy_options
        && let Some(prompt) = library.prompts.iter().find(|p| {
            p.variables
                .iter()
                .any(|v| v.options.len() > IMPORT_MAX_VARIABLE_OPTIONS)
        })
    {
        return Err(format!("prompt {:?}: too many variable options", prompt.id));
    }
    Ok(())
}

/// Length limits, checked on the normalized library (variables already
/// re-synced, so their count is the template's).
fn check_import_lengths(library: &Library) -> Result<(), String> {
    let text = |owner: &str, field: &str, value: &str| {
        if char_len(value) > IMPORT_MAX_TEXT_CHARS {
            Err(format!("{owner}: {field} is too long"))
        } else {
            Ok(())
        }
    };
    for category in &library.categories {
        text("category", "id", &category.id)?;
    }
    for prompt in &library.prompts {
        let owner = format!(
            "prompt {:?}",
            prompt.id.chars().take(40).collect::<String>()
        );
        if char_len(&prompt.template) > IMPORT_MAX_TEMPLATE_CHARS {
            return Err(format!("{owner}: template is too long"));
        }
        if prompt.variables.len() > IMPORT_MAX_VARIABLES {
            return Err(format!("{owner}: {} variables", prompt.variables.len()));
        }
        text(&owner, "id", &prompt.id)?;
        text(&owner, "description", &prompt.description)?;
        text(&owner, "usageNote", &prompt.usage_note)?;
        text(&owner, "categoryId", &prompt.category_id)?;
        for tag in &prompt.tags {
            text(&owner, "tag", tag)?;
        }
        for variable in &prompt.variables {
            text(&owner, "variable name", &variable.name)?;
            text(&owner, "variable defaultValue", &variable.default_value)?;
            text(&owner, "variable description", &variable.description)?;
            for option in &variable.options {
                text(&owner, "variable option", option)?;
            }
        }
    }
    Ok(())
}

/// Merge import. Each incoming category matches an existing one by id, else
/// by name (NFC + case-folded); an existing match is kept as it is, and
/// unmatched categories are appended. Incoming prompts follow their
/// category's match. For a matching prompt, newer `updatedAt` wins for
/// content. Independently, keep the larger `useCount`, later `lastUsedAt`
/// and local `favorite`. New prompts retain the file's timestamps.
fn merge_into(lib: &mut Library, incoming: Library) {
    let mut category_map: HashMap<String, String> = HashMap::new();
    let mut ids: HashSet<String> = lib.categories.iter().map(|c| c.id.clone()).collect();
    // Name → id of the first category with that name (a hand-edited file
    // may repeat a name).
    let mut names: HashMap<String, String> = HashMap::new();
    for category in &lib.categories {
        names
            .entry(fold_key(&category.name))
            .or_insert_with(|| category.id.clone());
    }
    let mut order = next_order(&lib.categories);
    for category in incoming.categories {
        let key = fold_key(&category.name);
        let matched = if ids.contains(&category.id) {
            Some(category.id.clone())
        } else {
            names.get(&key).cloned()
        };
        match matched {
            Some(id) => {
                category_map.insert(category.id, id);
            }
            None => {
                category_map.insert(category.id.clone(), category.id.clone());
                ids.insert(category.id.clone());
                names.insert(key, category.id.clone());
                lib.categories.push(Category { order, ..category });
                order = order.saturating_add(1);
            }
        }
    }

    let mut index: HashMap<String, usize> = lib
        .prompts
        .iter()
        .enumerate()
        .map(|(at, p)| (p.id.clone(), at))
        .collect();
    for mut prompt in incoming.prompts {
        if let Some(id) = category_map.get(&prompt.category_id) {
            prompt.category_id = id.clone();
        }
        match index.get(&prompt.id) {
            Some(&at) => {
                let existing = &mut lib.prompts[at];
                // Usage can advance independently of the content edit timestamp.
                let use_count = prompt.use_count.max(existing.use_count);
                let last_used_at = prompt.last_used_at.max(existing.last_used_at);
                if prompt.updated_at > existing.updated_at {
                    prompt.favorite = existing.favorite;
                    *existing = prompt;
                }
                existing.use_count = use_count;
                existing.last_used_at = last_used_at;
            }
            None => {
                index.insert(prompt.id.clone(), lib.prompts.len());
                lib.prompts.push(prompt);
            }
        }
    }
}

// ----- files -----------------------------------------------------------------

/// Runs `op`, retrying with backoff for about a second while it fails with a
/// Windows access / sharing / lock violation: antivirus scanners, search
/// indexers and backup or sync tools briefly hold files open.
fn retry_io<T>(mut op: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let deadline = Instant::now() + LOCK_RETRY_WINDOW;
    let mut delay = LOCK_RETRY_FIRST_DELAY;
    loop {
        match op() {
            Err(e) if is_lock_error(&e) => {
                let now = Instant::now();
                if now >= deadline {
                    return Err(e);
                }
                thread::sleep(delay.min(deadline - now));
                delay = (delay * 2).min(LOCK_RETRY_MAX_DELAY);
            }
            result => return result,
        }
    }
}

/// `ERROR_ACCESS_DENIED` (5), `ERROR_SHARING_VIOLATION` (32),
/// `ERROR_LOCK_VIOLATION` (33).
fn is_lock_error(error: &io::Error) -> bool {
    cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

/// Creates (or truncates) `path`, writes `bytes` and flushes them to disk.
fn stage_synced(path: &Path, bytes: &[u8]) -> io::Result<File> {
    let mut file = File::create(path)?;
    file.write_all(bytes)?;
    file.flush()?;
    file.sync_all()?;
    Ok(file)
}

fn write_synced(path: &Path, bytes: &[u8]) -> io::Result<()> {
    stage_synced(path, bytes).map(drop)
}

fn primary_bytes(primary: &Path) -> io::Result<Option<Vec<u8>>> {
    bounded_file_bytes(primary, IMPORT_MAX_BYTES)
}

fn bounded_file_bytes(path: &Path, limit: u64) -> io::Result<Option<Vec<u8>>> {
    match retry_io(|| read_at_most(path, limit)) {
        Ok(Some(bytes)) => Ok(Some(bytes)),
        Ok(None) => Err(io::Error::other(
            "previous library exceeds the storage limit",
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

type RevisionMap = BTreeMap<String, Vec<PromptRevision>>;

fn restored_history(library: &Library, archived: RevisionMap) -> Result<Vec<u8>, String> {
    let live = library.prompts.iter().map(|p| p.id.as_str()).collect();
    let mut history = revisions::History::from_imported(archived, &live);
    history.metadata_bytes(Some(&live))
}

fn validate_imported_revisions(groups: &RevisionMap, preserve_options: bool) -> Result<(), String> {
    for (prompt_id, rows) in groups {
        if char_len(prompt_id) > IMPORT_MAX_TEXT_CHARS {
            return Err(errors::IMPORT_INVALID.into());
        }
        let mut ids = HashSet::new();
        for row in rows {
            if row.prompt_id != *prompt_id
                || row.id.is_empty()
                || !ids.insert(&row.id)
                || row.saved_at.unsigned_abs() > 8_640_000_000_000_000
                || row.tags.len() > MAX_TAGS
            {
                return Err(errors::IMPORT_INVALID.into());
            }
            let prompt = Prompt {
                id: row.id.clone(),
                category_id: row.category_id.clone(),
                template: row.template.clone(),
                title: row.title.clone(),
                description: row.description.clone(),
                usage_note: row.usage_note.clone(),
                tags: row.tags.clone(),
                variables: row.variables.clone(),
                ..Default::default()
            };
            // A historical category may have been deleted since this version.
            validate_prompt_with_options(&prompt, None, preserve_options)?;
        }
    }
    Ok(())
}

fn parse_auto_backup(bytes: &[u8]) -> Result<(StoredLibrary<Library>, RevisionMap), String> {
    let archive: ImportDocument =
        serde_json::from_slice(strip_bom(bytes)).map_err(|e| e.to_string())?;
    if archive.library.version != LIBRARY_VERSION {
        return Err(errors::IMPORT_INVALID.into());
    }
    if bytes.len() as u64 > IMPORT_MAX_BYTES {
        if archive.revisions.is_empty() || bytes.len() as u64 > AUTO_BACKUP_MAX_BYTES {
            return Err(errors::IMPORT_TOO_LARGE.into());
        }
        to_json(&archive.library).map_err(|_| errors::IMPORT_TOO_LARGE.to_string())?;
    }
    if serde_json::to_vec(&archive.revisions)
        .map_err(|e| e.to_string())?
        .len()
        > revisions::MAX_REVISIONS_FILE_BYTES
    {
        return Err(errors::IMPORT_TOO_LARGE.into());
    }
    Ok((
        StoredLibrary {
            library: archive.library,
            // A warning on the previous primary does not describe this backup.
            backup_outdated: serde_json::Value::Null,
        },
        archive.revisions,
    ))
}

fn auto_backup_bytes(
    dir: &Path,
    primary: &[u8],
    allow_unreadable_history: bool,
) -> io::Result<Vec<u8>> {
    let library: Library = serde_json::from_slice(strip_bom(primary)).map_err(io::Error::other)?;
    if library.version != LIBRARY_VERSION {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let live = library.prompts.iter().map(|p| p.id.as_str()).collect();
    let history = match revisions::backup_revisions(dir, &live) {
        Ok(history) => history,
        // A plain replacement can still quarantine a previously locked sidecar.
        Err(_) if allow_unreadable_history => BTreeMap::new(),
        Err(error) => return Err(error),
    };
    let legacy = has_legacy_options(&library, &history);
    if history.is_empty() && !legacy {
        return Ok(primary.to_vec());
    }
    let archive = ExportDocument {
        library: &library,
        revisions: &history,
        preserve_legacy_variable_options: legacy,
    };
    let bytes = serde_json::to_vec(&archive).map_err(io::Error::other)?;
    if bytes.len() as u64 > AUTO_BACKUP_MAX_BYTES {
        return Err(io::Error::other(errors::LIBRARY_TOO_LARGE));
    }
    Ok(bytes)
}

/// Reports whether a previous primary existed and was copied to the backup.
fn rotate_backup(dir: &Path, primary: &Path) -> io::Result<bool> {
    let Some(bytes) = primary_bytes(primary)? else {
        return Ok(false);
    };
    replace_file(
        &dir.join(BACKUP_FILE),
        &auto_backup_bytes(dir, &bytes, false)?,
    )?;
    Ok(true)
}

#[derive(Serialize, Deserialize)]
struct ReplaceJournal {
    previous_fingerprint: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backup_fingerprint: Option<u64>,
    target_fingerprint: u64,
    #[serde(default)]
    pending_backup: bool,
    #[serde(default)]
    history_update: bool,
}

// Stable FNV-1a over the exact disk bytes, including the final newline.
pub(super) fn file_fingerprint(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325, |hash, &b| {
        (hash ^ u64::from(b)).wrapping_mul(0x100000001b3)
    })
}

/// False means the primary is committed but old history still needs to be isolated.
fn recover_generation(dir: &Path) -> Result<bool, String> {
    let journal_path = dir.join(REPLACE_JOURNAL);
    let bytes = match retry_io(|| read_at_most(&journal_path, 4096)) {
        Ok(Some(b)) => b,
        Ok(None) => return Err(errors::save_failed(errors::INVALID_JOURNAL)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(true),
        Err(e) => return Err(errors::save_io_failed(e)),
    };
    let journal: ReplaceJournal =
        serde_json::from_slice(&bytes).map_err(|_| errors::save_failed(errors::INVALID_JOURNAL))?;
    let current = primary_bytes(&dir.join(LIBRARY_FILE))
        .map_err(errors::save_io_failed)?
        .as_deref()
        .map(file_fingerprint);
    // Atomic rename consumes the staged file. This distinguishes even a byte-identical
    // replacement on either side of the commit, including a fingerprint collision.
    let before_commit = current == journal.previous_fingerprint
        && (current != Some(journal.target_fingerprint)
            || dir
                .join(TMP_FILE)
                .try_exists()
                .map_err(errors::save_io_failed)?);
    if !before_commit && current != Some(journal.target_fingerprint) {
        return Err(errors::save_failed(
            "라이브러리 복구 상태를 확인할 수 없어요.",
        ));
    }
    finish_transaction(dir, &journal, !before_commit)
}

fn remove_optional(path: &Path) -> io::Result<()> {
    match retry_io(|| fs::remove_file(path)) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

fn history_file_bytes(path: &Path) -> Result<Vec<u8>, String> {
    read_at_most(path, revisions::MAX_REVISIONS_FILE_BYTES as u64)
        .ok()
        .flatten()
        .ok_or_else(|| SNAPSHOT_ERROR.into())
}

fn finish_transaction(
    dir: &Path,
    journal: &ReplaceJournal,
    committed: bool,
) -> Result<bool, String> {
    let rollback = dir.join(HISTORY_ROLLBACK);
    if journal.history_update && !committed {
        let old = history_file_bytes(&rollback)?;
        let history = dir.join(revisions::REVISIONS_FILE);
        if old.is_empty() {
            remove_optional(&history).map_err(errors::save_io_failed)?;
        } else if history_file_bytes(&history).ok().as_ref() != Some(&old) {
            replace_file(&history, &old).map_err(errors::save_io_failed)?;
        }
    }
    let pending = dir.join(PENDING_BACKUP);
    if journal.pending_backup {
        if committed {
            let backup = dir.join(BACKUP_FILE);
            let fingerprint = journal.backup_fingerprint.or(journal.previous_fingerprint);
            if let Some(bytes) = bounded_file_bytes(&pending, AUTO_BACKUP_MAX_BYTES)
                .map_err(|_| REPLACE_BACKUP_ERROR)?
            {
                if Some(file_fingerprint(&bytes)) != fingerprint {
                    return Err(REPLACE_BACKUP_ERROR.into());
                }
                retry_io(|| fs::rename(&pending, &backup)).map_err(|_| REPLACE_BACKUP_ERROR)?;
            } else if bounded_file_bytes(&backup, AUTO_BACKUP_MAX_BYTES)
                .map_err(|_| REPLACE_BACKUP_ERROR)?
                .as_deref()
                .map(file_fingerprint)
                != fingerprint
            {
                return Err(REPLACE_BACKUP_ERROR.into());
            }
        } else {
            remove_optional(&pending).map_err(errors::save_io_failed)?;
        }
    }
    if committed {
        if journal.history_update {
            remove_optional(&dir.join(revisions::RESET_PENDING_FILE))
                .map_err(errors::save_io_failed)?;
        } else if revisions::clear_all(dir).is_err() {
            return Ok(false);
        }
    }
    retry_io(|| fs::remove_file(dir.join(REPLACE_JOURNAL))).map_err(errors::save_io_failed)?;
    // Until the journal is retired, both the rollback copy and the pre-rename witness matter.
    if journal.history_update {
        let _ = remove_optional(&rollback);
    }
    if !committed {
        let _ = remove_optional(&dir.join(TMP_FILE));
    }
    Ok(true)
}

fn require_generation_ready(dir: &Path) -> Result<(), String> {
    if recover_generation(dir)? {
        Ok(())
    } else {
        Err(errors::save_failed("이전 버전 기록을 초기화하지 못했어요."))
    }
}

// Holding DELETE access detects a sharing violation before publishing the main file
// and prevents a new deny-delete opener until the pending backup has been promoted.
fn backup_guard(path: &Path) -> io::Result<Option<File>> {
    match fs::metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Ok(m) if !m.is_file() || m.permissions().readonly() => {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        other => {
            other?;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        retry_io(|| fs::OpenOptions::new().access_mode(0x0001_0000).open(path)).map(Some)
    }
    #[cfg(not(windows))]
    {
        Ok(None)
    }
}

fn write_transaction(
    dir: &Path,
    library: &Library,
    mode: SaveMode,
    initializing: bool,
) -> Result<bool, String> {
    let target = dir.join(LIBRARY_FILE);
    let staged = dir.join(TMP_FILE);
    let mut next = to_json(library).map_err(errors::save_io_failed)?;
    let previous = primary_bytes(&target).map_err(|error| match mode {
        SaveMode::Replace | SaveMode::ReplaceWithHistory(_) => REPLACE_BACKUP_ERROR.to_owned(),
        _ => errors::save_io_failed(error),
    })?;
    if previous.is_none()
        && !matches!(mode, SaveMode::Ordinary)
        && !(initializing && matches!(mode, SaveMode::History(_)))
    {
        return Err(REPLACE_BACKUP_ERROR.into());
    }
    let require_backup = matches!(mode, SaveMode::Replace | SaveMode::ReplaceWithHistory(_));
    let history = match mode {
        SaveMode::History(bytes) | SaveMode::ReplaceWithHistory(bytes) => Some(bytes),
        _ => None,
    };
    let pending = dir.join(PENDING_BACKUP);
    let rollback = dir.join(HISTORY_ROLLBACK);
    let mut outdated = false;
    let mut guard = None;
    let mut backup_fingerprint = None;
    if let Some(bytes) = &previous {
        parse_stored(bytes).map_err(|_| REPLACE_BACKUP_ERROR)?;
        match backup_guard(&dir.join(BACKUP_FILE)).and_then(|file| {
            let archived = auto_backup_bytes(dir, bytes, matches!(mode, SaveMode::Replace))?;
            replace_file(&pending, &archived)?;
            backup_fingerprint = (archived != *bytes).then(|| file_fingerprint(&archived));
            Ok(file)
        }) {
            Ok(file) => guard = file,
            Err(_) if history.is_some() && !require_backup => {
                next = outdated_library_json(library).map_err(errors::save_io_failed)?;
                outdated = true;
            }
            Err(_) => return Err(REPLACE_BACKUP_ERROR.into()),
        }
    }
    let journal = ReplaceJournal {
        previous_fingerprint: previous.as_deref().map(file_fingerprint),
        backup_fingerprint,
        target_fingerprint: file_fingerprint(&next),
        pending_backup: previous.is_some() && !outdated,
        history_update: history.is_some(),
    };
    let encoded =
        serde_json::to_vec(&journal).map_err(|_| errors::save_failed(errors::INVALID_JOURNAL))?;
    let journal_path = dir.join(REPLACE_JOURNAL);
    let prepare = (|| {
        retry_io(|| write_synced(&staged, &next)).map_err(errors::save_io_failed)?;
        if history.is_some() {
            // Valid history is nonempty JSON. An empty rollback file records that
            // the first deletion or creation is publishing the first sidecar.
            let old = match read_at_most(
                &dir.join(revisions::REVISIONS_FILE),
                revisions::MAX_REVISIONS_FILE_BYTES as u64,
            ) {
                Ok(Some(bytes)) => bytes,
                Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
                _ => return Err(SNAPSHOT_ERROR.into()),
            };
            replace_file(&rollback, &old).map_err(|_| SNAPSHOT_ERROR)?;
        }
        replace_file(&journal_path, &encoded).map_err(errors::save_io_failed)
    })();
    if let Err(err) = prepare {
        if journal.pending_backup {
            let _ = remove_optional(&pending);
        }
        if journal.history_update {
            let _ = remove_optional(&rollback);
        }
        let _ = remove_optional(&staged);
        return Err(err);
    }
    let publish = (|| {
        if let Some(bytes) = history {
            replace_file(&dir.join(revisions::REVISIONS_FILE), bytes)
                .map_err(|_| SNAPSHOT_ERROR)?;
        }
        retry_io(|| fs::rename(&staged, &target)).map_err(errors::save_io_failed)
    })();
    if let Err(err) = publish {
        if let Err(cleanup) = finish_transaction(dir, &journal, false) {
            eprintln!("[promptbox] uncommitted transaction recovery deferred: {cleanup}");
        }
        return Err(err);
    }
    // Once the primary is published the operation is committed. Recovery can finish cleanup.
    if let Err(err) = finish_transaction(dir, &journal, true) {
        eprintln!("[promptbox] transaction cleanup deferred: {err}");
    }
    drop(guard);
    Ok(outdated)
}

/// Saves `library.json` so it is always either the old or the new complete
/// document: writes `library.json.tmp` (synced to disk), copies the current
/// `library.json` to `library.json.bak` via an atomic replacement, then renames the temp file over
/// `library.json`. Returns the durable backup warning flag on a committed save.
fn write_atomically(dir: &Path, library: &Library, previous_outdated: bool) -> io::Result<bool> {
    let json = to_json(library)?;
    retry_io(|| fs::create_dir_all(dir))?;
    let tmp = dir.join(TMP_FILE);
    let target = dir.join(LIBRARY_FILE);
    let result = (|| {
        let mut staged = retry_io(|| stage_synced(&tmp, &json))?;
        let backup_outdated = match rotate_backup(dir, &target) {
            Ok(true) => false,
            Ok(false) => previous_outdated,
            Err(error) => {
                eprintln!("[promptbox] could not update {BACKUP_FILE}: {error}");
                true
            }
        };
        if backup_outdated {
            // Keep the same staging handle, so there is no separate marker path that can be blocked.
            let marked = outdated_library_json(library)?;
            retry_io(|| {
                staged.rewind()?;
                staged.write_all(&marked)?;
                staged.set_len(marked.len() as u64)?;
                staged.sync_all()
            })?;
        }
        drop(staged);
        retry_io(|| fs::rename(&tmp, &target))?;
        Ok(backup_outdated)
    })();
    if result.is_err() {
        let _ = retry_io(|| fs::remove_file(&tmp));
    }
    result
}

/// Writes `bytes` to `<target>.tmp-<random>` in the target's folder (synced
/// to disk), then renames it over `target`: an existing file is either fully
/// replaced or left exactly as it was.
pub(crate) fn replace_file(target: &Path, bytes: &[u8]) -> io::Result<()> {
    let Some(name) = target.file_name() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            errors::MISSING_FILE_NAME,
        ));
    };
    let mut tmp_name = name.to_os_string();
    tmp_name.push(format!(".tmp-{}", uuid::Uuid::new_v4().simple()));
    let tmp = target.with_file_name(tmp_name);
    let result =
        retry_io(|| write_synced(&tmp, bytes)).and_then(|()| retry_io(|| fs::rename(&tmp, target)));
    if result.is_err() {
        let _ = retry_io(|| fs::remove_file(&tmp));
    }
    result
}

fn to_json(library: &Library) -> io::Result<Vec<u8>> {
    bounded_json(serde_json::to_vec_pretty(library))
}

fn has_legacy_options(library: &Library, revisions: &RevisionMap) -> bool {
    library
        .prompts
        .iter()
        .flat_map(|p| &p.variables)
        .chain(revisions.values().flatten().flat_map(|r| &r.variables))
        .any(|v| v.options.len() > IMPORT_MAX_VARIABLE_OPTIONS)
}

fn to_export_json(
    library: &Library,
    revisions: &BTreeMap<String, Vec<PromptRevision>>,
) -> io::Result<Vec<u8>> {
    let preserve_legacy_variable_options = has_legacy_options(library, revisions);
    let document = ExportDocument {
        library,
        revisions,
        preserve_legacy_variable_options,
    };
    let pretty = bounded_json(serde_json::to_vec_pretty(&document));
    if pretty.is_ok() {
        return pretty;
    }
    // Compact JSON retains the compatibility marker even at the size boundary.
    let compact = bounded_json(serde_json::to_vec(&document));
    if compact.is_ok() || revisions.is_empty() {
        return compact;
    }
    to_export_json(library, &BTreeMap::new())
}

fn outdated_library_json(library: &Library) -> io::Result<Vec<u8>> {
    // Compact encoding leaves room for the flag even at the pretty JSON size limit.
    bounded_json(serde_json::to_vec(&StoredLibrary {
        library,
        backup_outdated: serde_json::Value::Bool(true),
    }))
}

fn bounded_json(json: serde_json::Result<Vec<u8>>) -> io::Result<Vec<u8>> {
    let mut json = json.map_err(io::Error::other)?;
    json.push(b'\n');
    if json.len() as u64 > IMPORT_MAX_BYTES {
        return Err(io::Error::other(errors::LIBRARY_TOO_LARGE));
    }
    Ok(json)
}

fn strip_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes)
}

fn describe(path: &Path, error: &io::Error) -> String {
    eprintln!("[promptbox] {}: {error}", path.display());
    errors::friendly_io_detail(error)
}

// ----- helpers -----------------------------------------------------------------

fn find_prompt(lib: &Library, id: &str) -> Result<usize, String> {
    lib.prompts
        .iter()
        .position(|p| p.id == id)
        .ok_or_else(|| errors::PROMPT_NOT_FOUND.to_string())
}

fn next_order(categories: &[Category]) -> i64 {
    categories
        .iter()
        .map(|c| c.order)
        .max()
        .map_or(0, |max| max.saturating_add(1))
}

fn sort_categories(categories: &mut [Category]) {
    categories.sort_by_key(|c| c.order);
}

/// Sorts by `order` (stable) and renumbers 0..n-1.
fn renumber_categories(categories: &mut [Category]) {
    sort_categories(categories);
    for (order, category) in (0_i64..).zip(categories.iter_mut()) {
        category.order = order;
    }
}

/// Shorten the original so the localized copy title stays within the title limit.
fn copy_title(title: &str, language: LanguagePreference) -> String {
    let suffix = match language {
        LanguagePreference::Korean | LanguagePreference::System => COPY_SUFFIX,
        LanguagePreference::English => " (Copy)",
        LanguagePreference::Chinese => "（副本）",
        LanguagePreference::Japanese => "（コピー）",
    };
    let room = TITLE_MAX_CHARS - char_len(suffix);
    let base: String = title.chars().take(room).collect();
    format!("{base}{suffix}")
}

#[cfg(test)]
#[path = "store_boundary_tests.rs"]
mod boundary_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ThemePreference, VariableKind, VariableSpec};
    use serde::Serialize;
    use serde_json::json;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicI64, Ordering};
    use tempfile::TempDir;
    use unicode_normalization::UnicodeNormalization;

    const START: i64 = 1_000_000;

    struct Fixture {
        dir: TempDir,
        clock: Arc<AtomicI64>,
        store: LibraryStore,
    }

    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let clock = clock_at(START);
            let store = open_at(dir.path(), &clock);
            Self { dir, clock, store }
        }

        fn path(&self) -> &Path {
            self.dir.path()
        }

        /// Advances the fake clock and returns the new "now".
        fn tick(&self, ms: i64) -> i64 {
            self.clock.fetch_add(ms, Ordering::SeqCst) + ms
        }

        fn reopen(&self) -> LibraryStore {
            open_at(self.path(), &self.clock)
        }

        fn first_category(&self) -> String {
            self.store.library().categories[0].id.clone()
        }

        fn add_category(&mut self, name: &str) -> Category {
            self.store.upsert_category(category(name)).unwrap()
        }

        fn add_prompt(&mut self, category_id: &str) -> Prompt {
            self.store.upsert_prompt(draft(category_id)).unwrap()
        }

        /// Writes `library` to a file in the fixture folder and imports it.
        fn import(
            &mut self,
            library: &impl Serialize,
            mode: ImportMode,
        ) -> Result<Library, String> {
            let file = self.path().join("import.json");
            write_json(&file, library);
            self.store.import_from(&file, mode)
        }
    }

    fn clock_at(ms: i64) -> Arc<AtomicI64> {
        Arc::new(AtomicI64::new(ms))
    }

    fn open_at(dir: &Path, clock: &Arc<AtomicI64>) -> LibraryStore {
        let clock = Arc::clone(clock);
        LibraryStore::open_with_clock(dir, Box::new(move || clock.load(Ordering::SeqCst)))
    }

    fn draft(category_id: &str) -> Prompt {
        Prompt {
            title: "회의록 요약".into(),
            description: "회의 내용을 요약해요".into(),
            category_id: category_id.into(),
            template: "다음 {{주제}} 회의록을 요약해줘".into(),
            variables: vec![var("주제")],
            ..Default::default()
        }
    }

    #[test]
    fn revisions_restore_editable_fields_and_keep_current_usage() {
        let mut f = Fixture::new();
        let a = f.add_prompt(&f.first_category());
        let id = &a.id;
        let b = Prompt {
            title: "B".into(),
            description: "description B".into(),
            usage_note: "use B".into(),
            tags: vec!["tag B".into()],
            template: "{{b}}".into(),
            variables: vec![VariableSpec {
                description: "field B".into(),
                remember_last_input: false,
                ..var("b")
            }],
            ..a.clone()
        };
        f.tick(1);
        let b = f.store.save_editor_prompt(b, &a).unwrap();
        f.tick(1);
        let c = f
            .store
            .upsert_prompt(Prompt {
                title: "C".into(),
                template: "{{c}}".into(),
                variables: vec![var("c")],
                ..b.clone()
            })
            .unwrap();
        f.store.set_favorite(id, true).unwrap();
        let used = f.store.record_prompt_use(id).unwrap();
        let history = f.reopen().list_prompt_revisions(id).unwrap();
        assert_eq!(
            history.iter().map(|r| &r.title).collect::<Vec<_>>(),
            [&b.title, &a.title]
        );
        assert!(history[0].saved_at > history[1].saved_at);
        f.tick(1);
        let restored = f
            .store
            .restore_prompt_revision(id, &history[0].id, Some(&c))
            .unwrap();
        assert!(!editable_fields_differ(&restored, &b));
        assert_eq!(
            (
                restored.id.as_str(),
                restored.created_at,
                restored.favorite,
                restored.use_count,
                restored.last_used_at
            ),
            (
                id.as_str(),
                a.created_at,
                true,
                used.use_count,
                used.last_used_at
            )
        );
        assert!(restored.updated_at > c.updated_at);
        let history = f.store.list_prompt_revisions(id).unwrap();
        assert_eq!(history.len(), 3);
        assert_eq!(history[0].title, "C");
        let c_again = f
            .store
            .restore_prompt_revision(id, &history[0].id, None)
            .unwrap();
        assert!(!editable_fields_differ(&c, &c_again));
        let disk: serde_json::Value =
            serde_json::from_slice(&fs::read(f.path().join(LIBRARY_FILE)).unwrap()).unwrap();
        assert_eq!(disk["version"], 1);
        assert_eq!(disk, serde_json::to_value(f.store.library()).unwrap());
        let sidecar: serde_json::Value =
            serde_json::from_slice(&fs::read(f.path().join(revisions::REVISIONS_FILE)).unwrap())
                .unwrap();
        let snapshot = &sidecar["byPrompt"][id][0];
        assert_eq!(sidecar["version"], 1);
        assert_eq!(snapshot["promptId"], id.as_str());
        assert_eq!(snapshot.as_object().unwrap().len(), 10);
        assert!(
            snapshot.get("savedAt").is_some()
                && snapshot.get("categoryId").is_some()
                && snapshot.get("usageNote").is_some()
        );
    }

    #[test]
    fn revisions_cap_at_ten_and_conflicts_leave_both_files_unchanged() {
        let mut f = Fixture::new();
        let original = f.add_prompt(&f.first_category());
        let mut p = original.clone();
        for n in 1..=12 {
            p.title = n.to_string();
            p = f.store.upsert_prompt(p).unwrap();
        }
        let id = &p.id;
        f.store.upsert_prompt(p.clone()).unwrap();
        let history = f.store.list_prompt_revisions(id).unwrap();
        assert_eq!(history.len(), 10);
        assert_eq!((&*history[0].title, &*history[9].title), ("11", "2"));
        assert_eq!(
            history.iter().map(|r| &r.id).collect::<HashSet<_>>().len(),
            10
        );
        let bytes = || {
            [LIBRARY_FILE, BACKUP_FILE, revisions::REVISIONS_FILE]
                .map(|name| fs::read(f.dir.path().join(name)).unwrap())
        };
        let before = bytes();
        assert_eq!(
            f.store
                .restore_prompt_revision(id, &history[0].id, Some(&original))
                .unwrap_err(),
            "다른 창에서 프롬프트가 수정되어 복원하지 못했어요. 최신 내용을 확인한 뒤 다시 시도해 주세요."
        );
        assert_eq!(
            f.store
                .restore_prompt_revision(id, "missing", None)
                .unwrap_err(),
            "복원할 버전을 찾지 못했어요."
        );
        fs::create_dir(f.dir.path().join(TMP_FILE)).unwrap();
        assert!(
            f.store
                .restore_prompt_revision(id, &history[0].id, Some(&p))
                .is_err()
        );
        assert_eq!(bytes(), before);
        assert_eq!(find(f.store.library(), id), &p);
    }

    #[test]
    fn revisions_fall_back_to_current_category_and_only_reset_after_replace() {
        let mut f = Fixture::new();
        let old_cat = f.add_category("old");
        let p = f.add_prompt(&old_cat.id);
        let current_cat = f.first_category();
        f.store
            .upsert_prompt(Prompt {
                title: "new".into(),
                category_id: current_cat.clone(),
                ..p.clone()
            })
            .unwrap();
        f.store.delete_category(&old_cat.id, &current_cat).unwrap();
        let revision = f.store.list_prompt_revisions(&p.id).unwrap().remove(0);
        let restored = f
            .store
            .restore_prompt_revision(&p.id, &revision.id, None)
            .unwrap();
        assert_eq!(restored.category_id, current_cat);
        let library = f.store.library().clone();
        f.import(&library, ImportMode::Merge).unwrap();
        assert!(f.import(&json!({}), ImportMode::Replace).is_err());
        assert_eq!(f.store.list_prompt_revisions(&p.id).unwrap().len(), 2);
        f.import(&library, ImportMode::Replace).unwrap();
        assert!(f.reopen().list_prompt_revisions(&p.id).unwrap().is_empty());
        assert!(
            f.store
                .restore_prompt_revision(&p.id, &revision.id, None)
                .is_err()
        );
        assert!(
            LibraryStore::without_data_dir("test")
                .list_prompt_revisions(&p.id)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    #[cfg(windows)]
    fn locked_history_during_replace_never_attaches_to_reused_ids_on_reopen() {
        use std::os::windows::fs::OpenOptionsExt;
        let mut f = Fixture::new();
        let p = f.add_prompt(&f.first_category());
        let edited = f
            .store
            .upsert_prompt(Prompt {
                title: "before replacement".into(),
                ..p.clone()
            })
            .unwrap();
        let path = f.path().join(revisions::REVISIONS_FILE);
        assert!(
            f.store
                .export_selected(&path, std::slice::from_ref(&p.id))
                .is_err()
        );
        let locked = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        let mut replacement = f.store.library().clone();
        replacement.prompts = vec![Prompt {
            title: "new generation".into(),
            ..edited
        }];
        f.import(&replacement, ImportMode::Replace).unwrap();
        assert!(f.store.list_prompt_revisions(&p.id).unwrap().is_empty());
        drop(locked);
        let mut reopened = f.reopen();
        assert!(reopened.list_prompt_revisions(&p.id).unwrap().is_empty());
        reopened
            .upsert_prompt(Prompt {
                title: "later".into(),
                ..p.clone()
            })
            .unwrap();
        let history = reopened.list_prompt_revisions(&p.id).unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].title, "new generation");
    }

    #[test]
    fn history_write_failure_does_not_rollback_primary_save() {
        let mut f = Fixture::new();
        let p = f.add_prompt(&f.first_category());
        fs::remove_file(f.path().join(revisions::REVISIONS_FILE)).unwrap();
        fs::create_dir(f.path().join(revisions::REVISIONS_FILE)).unwrap();
        let saved = f
            .store
            .upsert_prompt(Prompt {
                title: "still saved".into(),
                ..p
            })
            .unwrap();
        assert_eq!(find(f.reopen().library(), &saved.id), &saved);
    }

    #[cfg(windows)]
    fn hold_against_rename(path: &Path) -> File {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(path)
            .unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn restore_write_failures_preserve_primary_and_exact_original_history() {
        let mut f = Fixture::new();
        let p = f.add_prompt(&f.first_category());
        let edited = f
            .store
            .upsert_prompt(Prompt {
                title: "current".into(),
                ..p.clone()
            })
            .unwrap();
        let rev = f.store.list_prompt_revisions(&p.id).unwrap().remove(0);
        let history_path = f.path().join(revisions::REVISIONS_FILE);
        // Rollback must preserve even the original formatting.
        let mut bytes = fs::read(&history_path).unwrap();
        bytes.extend_from_slice(b"  \n");
        fs::write(&history_path, &bytes).unwrap();
        let primary = f.path().join(LIBRARY_FILE);
        let before = fs::read(&primary).unwrap();
        for blocked in [&history_path, &primary] {
            let hold = hold_against_rename(blocked);
            let err = f
                .store
                .restore_prompt_revision(&p.id, &rev.id, Some(&edited))
                .unwrap_err();
            if blocked == &history_path {
                assert_eq!(err, SNAPSHOT_ERROR);
            }
            drop(hold);
            assert_eq!(fs::read(&history_path).unwrap(), bytes);
            assert_eq!(fs::read(&primary).unwrap(), before);
            assert_eq!(find(f.reopen().library(), &p.id), &edited);
            assert!(!f.path().join(REPLACE_JOURNAL).exists());
            assert!(!f.path().join(HISTORY_ROLLBACK).exists());
        }
        assert_eq!(
            f.store
                .restore_prompt_revision(&p.id, &rev.id, Some(&edited))
                .unwrap()
                .title,
            p.title
        );
    }

    #[test]
    fn full_history_keeps_pre_restore_snapshot_after_clock_moves_back() {
        let mut f = Fixture::new();
        let mut p = f.add_prompt(&f.first_category());
        for n in 1..=10 {
            f.tick(1);
            p.title = format!("version {n}");
            p = f.store.upsert_prompt(p).unwrap();
        }
        let before = f.store.list_prompt_revisions(&p.id).unwrap();
        f.tick(-3600000);
        f.store
            .restore_prompt_revision(&p.id, &before[0].id, Some(&p))
            .unwrap();
        let after = f.reopen().list_prompt_revisions(&p.id).unwrap();
        assert_eq!(after.len(), 10);
        assert_eq!(after.last().unwrap().title, "version 10");
        assert!(!after.iter().any(|r| r.id == before[9].id));
    }

    #[cfg(windows)]
    #[test]
    fn failed_replace_preserves_last_backup_until_primary_commit() {
        let mut f = Fixture::new();
        let p = f.add_prompt(&f.first_category());
        f.store
            .upsert_prompt(Prompt {
                title: "B".into(),
                ..p.clone()
            })
            .unwrap();
        let mut incoming = f.store.library().clone();
        incoming.prompts = vec![Prompt {
            title: "C".into(),
            ..p
        }];
        let files =
            [LIBRARY_FILE, BACKUP_FILE, revisions::REVISIONS_FILE].map(|n| f.path().join(n));
        let read = || files.each_ref().map(|p| fs::read(p).unwrap());
        let before = read();
        let id = &incoming.prompts[0].id;
        let original_history = f.store.list_prompt_revisions(id).unwrap();
        assert_ne!(before[0], before[1]);
        let staged = f.path().join(TMP_FILE);
        fs::create_dir(&staged).unwrap();
        assert!(f.import(&incoming, ImportMode::Replace).is_err());
        assert_eq!(read(), before);
        fs::remove_dir(staged).unwrap();
        // Fail journal publication after the pending backup and primary were staged.
        let journal = f.path().join(REPLACE_JOURNAL);
        fs::create_dir(&journal).unwrap();
        assert!(write_transaction(f.path(), &incoming, SaveMode::Replace, false).is_err());
        assert_eq!(read(), before);
        assert!(!f.path().join(PENDING_BACKUP).exists());
        fs::remove_dir(journal).unwrap();
        let hold = hold_against_rename(&files[0]);
        assert!(f.import(&incoming, ImportMode::Replace).is_err());
        drop(hold);
        assert_eq!(read(), before);
        assert!(!f.path().join(PENDING_BACKUP).exists());
        let missing = f.path().join("held-primary");
        fs::rename(&files[0], &missing).unwrap();
        assert_eq!(
            f.import(&incoming, ImportMode::Replace).unwrap_err(),
            REPLACE_BACKUP_ERROR
        );
        assert!(!files[0].exists());
        fs::rename(missing, &files[0]).unwrap();
        assert_eq!(read(), before);
        f.import(&incoming, ImportMode::Replace).unwrap();
        let (archived, history) = parse_auto_backup(&fs::read(&files[1]).unwrap()).unwrap();
        assert_eq!(archived.library, parse_stored(&before[0]).unwrap().library);
        assert_eq!(history[id], original_history);
        assert!(!f.path().join(PENDING_BACKUP).exists());
    }

    #[test]
    fn unreadable_generation_decision_keeps_valid_library_readable_and_exportable() {
        let mut f = Fixture::new();
        let p = f.add_prompt(&f.first_category());
        let primary = f.path().join(LIBRARY_FILE);
        let before = fs::read(&primary).unwrap();
        let journal = f.path().join(REPLACE_JOURNAL);
        fs::write(&journal, b"{").unwrap();
        let mut reopened = f.reopen();
        assert_eq!(reopened.status().mode, StoreMode::ReadOnly);
        assert!(!reopened.status().message.is_empty());
        assert_eq!(find(reopened.library(), &p.id), &p);
        assert!(reopened.list_prompt_revisions(&p.id).unwrap().is_empty());
        let export = f.path().join("rescued.json");
        reopened.export_to(&export).unwrap();
        assert_eq!(
            find(
                &serde_json::from_slice(&fs::read(export).unwrap()).unwrap(),
                &p.id
            ),
            &p
        );
        assert!(reopened.delete_prompt(&p.id).is_err());
        assert_eq!(fs::read(&primary).unwrap(), before);
        fs::remove_file(journal).unwrap();
        reopened.delete_prompt(&p.id).unwrap();
        assert_eq!(reopened.status().mode, StoreMode::Normal);
    }

    #[test]
    fn merge_reused_id_retires_only_its_history_while_undo_keeps_history() {
        let mut f = Fixture::new();
        let a = f.add_prompt(&f.first_category());
        let b = f.add_prompt(&f.first_category());
        for p in [&a, &b] {
            f.store
                .upsert_prompt(Prompt {
                    title: "edited".into(),
                    ..p.clone()
                })
                .unwrap();
        }
        let old = f.store.list_prompt_revisions(&a.id).unwrap();
        let other = f.store.list_prompt_revisions(&b.id).unwrap();
        assert_eq!(old.len(), 1);
        let removed = f.store.delete_prompts(std::slice::from_ref(&a.id)).unwrap();
        f.store.restore_prompts(removed.deleted).unwrap();
        assert_eq!(f.store.list_prompt_revisions(&a.id).unwrap(), old);
        f.store.delete_prompt(&a.id).unwrap();
        let mut incoming = f.store.library().clone();
        incoming.prompts = vec![a.clone()];
        f.import(&incoming, ImportMode::Merge).unwrap();
        let mut reopened = f.reopen();
        assert!(reopened.list_prompt_revisions(&a.id).unwrap().is_empty());
        assert!(
            reopened
                .restore_prompt_revision(&a.id, &old[0].id, None)
                .is_err()
        );
        assert_eq!(reopened.list_prompt_revisions(&b.id).unwrap(), other);
    }

    #[test]
    fn delete_undo_rejects_old_generation_after_import_edit_and_grid_merge() {
        let mut f = Fixture::new();
        let category = f.first_category();
        let a = f.add_prompt(&category);
        let other = f.add_prompt(&category);
        let a = f
            .store
            .upsert_prompt(Prompt {
                title: "A-deleted".into(),
                ..a
            })
            .unwrap();
        let undo = f
            .store
            .delete_prompts(std::slice::from_ref(&a.id))
            .unwrap()
            .deleted;
        let mut incoming = f.store.library().clone();
        let b = Prompt {
            title: "B-generation".into(),
            ..a.clone()
        };
        incoming.prompts = vec![b.clone()];
        f.import(&incoming, ImportMode::Merge).unwrap();
        assert!(f.store.list_prompt_revisions(&a.id).unwrap().is_empty());
        f.store
            .upsert_prompt(Prompt {
                title: "B-edited".into(),
                ..b
            })
            .unwrap();
        f.store
            .bulk_prompts(
                &[other.id, a.id.clone()],
                crate::model::BulkAction::Merge,
                None,
            )
            .unwrap();
        let mut reopened = f.reopen();
        let history = reopened.list_prompt_revisions(&a.id).unwrap();
        assert_eq!(history[0].title, "B-generation");
        let files = || {
            [LIBRARY_FILE, BACKUP_FILE, revisions::REVISIONS_FILE]
                .map(|name| fs::read(f.path().join(name)).unwrap())
        };
        let before = files();
        let library = reopened.library().clone();
        assert_eq!(reopened.restore_prompts(undo), Err(BATCH_CONFLICT.into()));
        assert_eq!(reopened.library(), &library);
        assert_eq!(files(), before);
        assert_eq!(f.reopen().list_prompt_revisions(&a.id).unwrap(), history);
    }

    #[test]
    fn delete_undo_rejects_old_snapshot_after_only_favorite_changes() {
        let mut f = Fixture::new();
        let a = f.add_prompt(&f.first_category());
        let peer = f.add_prompt(&f.first_category());
        let old = f
            .store
            .delete_prompts(std::slice::from_ref(&a.id))
            .unwrap()
            .deleted;
        let b = f.store.upsert_prompt(a.clone()).unwrap();
        let b = f.store.set_favorite(&b.id, !a.favorite).unwrap();
        let recent = f
            .store
            .delete_prompts(&[b.id.clone(), peer.id.clone()])
            .unwrap();
        let mut reopened = f.reopen();
        assert!(reopened.list_prompt_revisions(&b.id).unwrap().is_empty());
        let bytes = fs::read(f.path().join(revisions::REVISIONS_FILE)).unwrap();
        let stale = vec![peer, old[0].clone()];
        assert_eq!(reopened.restore_prompts(stale), Err(BATCH_CONFLICT.into()));
        assert_eq!(reopened.library(), &recent.library);
        assert_eq!(
            fs::read(f.path().join(revisions::REVISIONS_FILE)).unwrap(),
            bytes
        );
        reopened.restore_prompts(recent.deleted).unwrap();
        assert_eq!(find(f.reopen().library(), &b.id), &b);
    }

    #[test]
    fn delete_undo_after_restart_preserves_legacy_history_and_consumes_receipt() {
        let mut f = Fixture::new();
        let a = f.add_prompt(&f.first_category());
        let a = f
            .store
            .upsert_prompt(Prompt {
                title: "A-edited".into(),
                ..a
            })
            .unwrap();
        let path = f.path().join(revisions::REVISIONS_FILE);
        let mut legacy: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        legacy.as_object_mut().unwrap().remove("idEpochs");
        write_json(&path, &legacy);
        let previous = f.store.list_prompt_revisions(&a.id).unwrap();
        assert_eq!(previous.len(), 1);
        let undo = f
            .store
            .delete_prompts(std::slice::from_ref(&a.id))
            .unwrap()
            .deleted;
        let mut reopened = f.reopen();
        reopened.restore_prompts(undo).unwrap();
        assert_eq!(find(f.reopen().library(), &a.id), &a);
        assert_eq!(reopened.list_prompt_revisions(&a.id).unwrap(), previous);
        let disk: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(disk, legacy);
        let clean = Prompt {
            id: "clean-id".into(),
            ..a
        };
        assert!(reopened.restore_prompts(vec![clean]).is_ok());
    }

    #[test]
    fn delete_undo_cannot_attach_history_when_two_generations_return_identical_snapshots() {
        let mut f = Fixture::new();
        let a = f.add_prompt(&f.first_category());
        let old = f.store.delete_prompts(std::slice::from_ref(&a.id)).unwrap();
        let mut incoming = f.store.library().clone();
        incoming.prompts = vec![a.clone()];
        f.import(&incoming, ImportMode::Merge).unwrap();
        let recent = f.store.delete_prompts(std::slice::from_ref(&a.id)).unwrap();
        assert_eq!(old.deleted, recent.deleted);
        let mut reopened = f.reopen();
        assert_eq!(
            reopened.restore_prompts(old.deleted),
            Err(BATCH_CONFLICT.into())
        );
        assert_eq!(reopened.library(), &recent.library);
    }

    #[cfg(windows)]
    #[test]
    fn first_delete_undo_record_rolls_back_when_primary_rename_fails() {
        let mut f = Fixture::new();
        let before = f.store.library().clone();
        let id = &before.prompts[0].id;
        let history = f.path().join(revisions::REVISIONS_FILE);
        assert!(!history.exists());
        let primary = f.path().join(LIBRARY_FILE);
        let bytes = fs::read(&primary).unwrap();
        let lock = hold_against_rename(&primary);
        assert!(f.store.delete_prompts(std::slice::from_ref(id)).is_err());
        drop(lock);
        assert_eq!(f.store.library(), &before);
        assert_eq!(fs::read(primary).unwrap(), bytes);
        assert!(!history.exists());
        let deleted = f.store.delete_prompts(std::slice::from_ref(id)).unwrap();
        assert!(f.reopen().restore_prompts(deleted.deleted).is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn replace_requires_current_backup_and_can_retry_after_unlock() {
        let mut f = Fixture::new();
        let p = f.add_prompt(&f.first_category());
        f.store
            .upsert_prompt(Prompt {
                title: "latest".into(),
                ..p.clone()
            })
            .unwrap();
        let primary = f.path().join(LIBRARY_FILE);
        let history = f.path().join(revisions::REVISIONS_FILE);
        let backup = f.path().join(BACKUP_FILE);
        let before = fs::read(&primary).unwrap();
        let before_history = fs::read(&history).unwrap();
        let old_backup = fs::read(&backup).unwrap();
        let mut incoming = f.store.library().clone();
        incoming.prompts = vec![p.clone()];
        let lock = lock_exclusively(&backup);
        assert_eq!(
            f.import(&incoming, ImportMode::Replace).unwrap_err(),
            REPLACE_BACKUP_ERROR
        );
        assert_eq!(fs::read(&primary).unwrap(), before);
        assert_eq!(fs::read(&history).unwrap(), before_history);
        assert!(!f.path().join(REPLACE_JOURNAL).exists());
        drop(lock);
        assert_eq!(fs::read(&backup).unwrap(), old_backup);
        f.import(&incoming, ImportMode::Replace).unwrap();
        let (archived, revisions) = parse_auto_backup(&fs::read(&backup).unwrap()).unwrap();
        assert_eq!(archived.library, parse_stored(&before).unwrap().library);
        assert_eq!(revisions[&p.id][0].title, p.title);
        assert_eq!(find(f.reopen().library(), &p.id).title, p.title);
        assert!(f.store.list_prompt_revisions(&p.id).unwrap().is_empty());
    }

    #[test]
    fn journal_recovers_each_side_of_rename_even_for_identical_replacements() {
        for identical in [false, true] {
            for committed in [false, true] {
                let mut f = Fixture::new();
                let p = f.add_prompt(&f.first_category());
                f.store
                    .upsert_prompt(Prompt {
                        title: "before".into(),
                        ..p.clone()
                    })
                    .unwrap();
                let history = f.store.list_prompt_revisions(&p.id).unwrap();
                let primary = f.path().join(LIBRARY_FILE);
                let staged = f.path().join(TMP_FILE);
                let journal = f.path().join(REPLACE_JOURNAL);
                let before = fs::read(&primary).unwrap();
                let mut target = f.store.library().clone();
                if !identical {
                    target
                        .prompts
                        .iter_mut()
                        .find(|item| item.id == p.id)
                        .unwrap()
                        .title = "target".into();
                }
                let next = to_json(&target).unwrap();
                assert_eq!(next == before, identical);
                fs::write(f.path().join(BACKUP_FILE), &before).unwrap();
                write_synced(&staged, &next).unwrap();
                write_json(
                    &journal,
                    &ReplaceJournal {
                        previous_fingerprint: Some(file_fingerprint(&before)),
                        backup_fingerprint: None,
                        target_fingerprint: file_fingerprint(&next),
                        pending_backup: false,
                        history_update: false,
                    },
                );
                if committed {
                    fs::rename(&staged, &primary).unwrap();
                }
                let mut reopened = f.reopen();
                let found = reopened.list_prompt_revisions(&p.id).unwrap();
                if committed {
                    assert!(found.is_empty());
                    assert!(
                        reopened
                            .restore_prompt_revision(&p.id, &history[0].id, None)
                            .is_err()
                    );
                    assert_eq!(fs::read(&primary).unwrap(), next);
                } else {
                    assert_eq!(found, history);
                    assert_eq!(fs::read(&primary).unwrap(), before);
                }
                assert!(!journal.exists());
                assert_eq!(f.reopen().list_prompt_revisions(&p.id).unwrap(), found);
            }
        }
    }

    #[test]
    fn restart_finishes_backup_promotion_and_history_rollback_at_the_commit_boundary() {
        for committed in [false, true] {
            let mut f = Fixture::new();
            let p = f.add_prompt(&f.first_category());
            f.store
                .upsert_prompt(Prompt {
                    title: "B".into(),
                    ..p.clone()
                })
                .unwrap();
            let main = f.path().join(LIBRARY_FILE);
            let backup = f.path().join(BACKUP_FILE);
            let revisions = f.path().join(revisions::REVISIONS_FILE);
            let staged = f.path().join(TMP_FILE);
            let b = fs::read(&main).unwrap();
            let a = fs::read(&backup).unwrap();
            let old = fs::read(&revisions).unwrap();
            let mut lib = f.store.library().clone();
            lib.prompts.iter_mut().find(|x| x.id == p.id).unwrap().title = "C".into();
            let c = to_json(&lib).unwrap();
            fs::write(f.path().join(PENDING_BACKUP), &b).unwrap();
            fs::write(f.path().join(HISTORY_ROLLBACK), &old).unwrap();
            fs::write(&staged, &c).unwrap();
            write_json(
                &f.path().join(REPLACE_JOURNAL),
                &ReplaceJournal {
                    previous_fingerprint: Some(file_fingerprint(&b)),
                    backup_fingerprint: None,
                    target_fingerprint: file_fingerprint(&c),
                    pending_backup: true,
                    history_update: true,
                },
            );
            let updated = br#"{"version":1,"byPrompt":{}}"#;
            fs::write(&revisions, updated).unwrap();
            if committed {
                fs::rename(&staged, &main).unwrap();
            }
            let reopened = f.reopen();
            assert_eq!(
                find(reopened.library(), &p.id).title,
                if committed { "C" } else { "B" }
            );
            assert_eq!(
                fs::read(&backup).unwrap(),
                if committed { &b } else { &a }.as_slice()
            );
            assert_eq!(
                fs::read(&revisions).unwrap(),
                if committed { updated.as_slice() } else { &old }
            );
            for name in [REPLACE_JOURNAL, HISTORY_ROLLBACK, PENDING_BACKUP] {
                assert!(!f.path().join(name).exists());
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn undeletable_journal_exposes_current_library_and_disables_writes_until_release() {
        let mut f = Fixture::new();
        let p = f.add_prompt(&f.first_category());
        let bytes = fs::read(f.path().join(LIBRARY_FILE)).unwrap();
        let journal = f.path().join(REPLACE_JOURNAL);
        write_json(
            &journal,
            &ReplaceJournal {
                previous_fingerprint: Some(file_fingerprint(&bytes)),
                backup_fingerprint: None,
                target_fingerprint: file_fingerprint(b"C"),
                pending_backup: false,
                history_update: false,
            },
        );
        let lock = hold_against_rename(&journal);
        let mut reopened = f.reopen();
        assert_eq!(reopened.status().mode, StoreMode::ReadOnly);
        assert_eq!(find(reopened.library(), &p.id), &p);
        reopened
            .export_to(&f.path().join("read-only-export.json"))
            .unwrap();
        assert!(reopened.list_prompt_revisions(&p.id).unwrap().is_empty());
        assert!(reopened.delete_prompt(&p.id).is_err());
        assert_eq!(fs::read(f.path().join(LIBRARY_FILE)).unwrap(), bytes);
        drop(lock);
        reopened.delete_prompt(&p.id).unwrap();
        assert!(!journal.exists());
    }

    #[cfg(windows)]
    #[test]
    fn committed_primary_stays_visible_while_both_history_cleanup_paths_are_blocked() {
        let mut f = Fixture::new();
        let p = f.add_prompt(&f.first_category());
        f.store
            .upsert_prompt(Prompt {
                title: "old generation".into(),
                ..p.clone()
            })
            .unwrap();
        let locked = lock_exclusively(&f.path().join(revisions::REVISIONS_FILE));
        let marker = f.path().join(revisions::RESET_PENDING_FILE);
        fs::create_dir(&marker).unwrap();
        let mut replacement = f.store.library().clone();
        replacement.prompts = vec![Prompt {
            title: "new generation".into(),
            ..p.clone()
        }];
        f.import(&replacement, ImportMode::Replace).unwrap();
        let journal = f.path().join(REPLACE_JOURNAL);
        assert!(journal.exists());
        let reopened = f.reopen();
        assert_eq!(find(reopened.library(), &p.id).title, "new generation");
        assert!(reopened.list_prompt_revisions(&p.id).unwrap().is_empty());
        assert!(journal.exists());
        drop(locked);
        fs::remove_dir(marker).unwrap();
        assert!(reopened.list_prompt_revisions(&p.id).unwrap().is_empty());
        assert!(!journal.exists());
    }

    #[test]
    fn reseeding_missing_or_corrupt_files_isolates_history_of_reused_sample_ids() {
        for corrupt in [false, true] {
            let mut f = Fixture::new();
            let p = f.store.library().prompts[0].clone();
            f.store
                .upsert_prompt(Prompt {
                    title: "private edit".into(),
                    ..p.clone()
                })
                .unwrap();
            let old_id = f.store.list_prompt_revisions(&p.id).unwrap().remove(0).id;
            for file in [LIBRARY_FILE, BACKUP_FILE] {
                let path = f.path().join(file);
                if corrupt {
                    fs::write(path, b"{").unwrap();
                } else {
                    fs::remove_file(path).unwrap();
                }
            }
            let mut reopened = f.reopen();
            assert_eq!(find(reopened.library(), &p.id).title, p.title);
            assert!(reopened.list_prompt_revisions(&p.id).unwrap().is_empty());
            assert!(
                reopened
                    .restore_prompt_revision(&p.id, &old_id, None)
                    .is_err()
            );
            assert!(f.reopen().list_prompt_revisions(&p.id).unwrap().is_empty());
        }
    }

    #[test]
    fn editing_after_history_corruption_keeps_original_bytes_and_records_new_edits() {
        let mut f = Fixture::new();
        let p = f.add_prompt(&f.first_category());
        fs::write(f.path().join(revisions::REVISIONS_FILE), b"damaged").unwrap();
        for title in ["first edit", "second edit"] {
            f.store
                .upsert_prompt(Prompt {
                    title: title.into(),
                    ..p.clone()
                })
                .unwrap();
        }
        let history = f.reopen().list_prompt_revisions(&p.id).unwrap();
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].title, "first edit");
        assert_eq!(history[1].title, p.title);
        let status = f.store.status();
        assert!(status.message.contains("저장된 버전 기록 파일이 손상"));
        let kept = Path::new(&status.preserved_files[0]);
        assert!(
            kept.file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("revisions.corrupt-")
        );
        assert_eq!(fs::read(kept).unwrap(), b"damaged");
    }

    #[cfg(windows)]
    #[test]
    fn temporarily_locked_history_is_not_quarantined() {
        let mut f = Fixture::new();
        let p = f.add_prompt(&f.first_category());
        f.store
            .upsert_prompt(Prompt {
                title: "edit".into(),
                ..p.clone()
            })
            .unwrap();
        let history = f.store.list_prompt_revisions(&p.id).unwrap();
        let lock = lock_exclusively(&f.path().join(revisions::REVISIONS_FILE));
        assert!(f.store.list_prompt_revisions(&p.id).is_err());
        assert!(f.store.status().preserved_files.is_empty());
        drop(lock);
        assert_eq!(f.store.list_prompt_revisions(&p.id).unwrap(), history);
    }

    #[test]
    fn both_exports_protect_missing_and_existing_generation_files() {
        let f = Fixture::new();
        let id = &f.store.library().prompts[0].id;
        let sub = f.path().join("sub");
        fs::create_dir(&sub).unwrap();
        for name in [
            REPLACE_JOURNAL,
            PENDING_BACKUP,
            HISTORY_ROLLBACK,
            revisions::RESET_PENDING_FILE,
            revisions::REVISIONS_FILE,
            "revisions.corrupt-123.json",
        ] {
            let target = f.path().join(name);
            #[cfg(windows)]
            let name = name.to_ascii_uppercase();
            let alias = sub.join("..").join(name);
            for exists in [false, true] {
                if exists {
                    fs::write(&target, b"existing").unwrap();
                }
                assert!(f.store.export_to(&alias).is_err());
                assert!(
                    f.store
                        .export_selected(&alias, std::slice::from_ref(id))
                        .is_err()
                );
                if exists {
                    assert_eq!(fs::read(&target).unwrap(), b"existing");
                } else {
                    assert!(!target.exists());
                }
            }
        }
        f.store.export_to(&sub.join(REPLACE_JOURNAL)).unwrap();
    }

    #[test]
    fn failed_first_save_reports_read_only_and_a_later_save_can_recover() {
        let dir = tempfile::tempdir().unwrap();
        // A directory at the temporary-file location makes the initial write fail.
        fs::create_dir(dir.path().join(TMP_FILE)).unwrap();
        let mut store = LibraryStore::open(dir.path());
        assert_eq!(store.status().mode, StoreMode::ReadOnly);
        assert_eq!(store.status().message, errors::STATUS_READ_ONLY);
        assert!(!dir.path().join(LIBRARY_FILE).exists());
        fs::remove_dir(dir.path().join(TMP_FILE)).unwrap();
        let category_id = store.library().categories[0].id.clone();
        let prompt = store.upsert_prompt(draft(&category_id)).unwrap();
        assert_eq!(store.status().mode, StoreMode::Normal);
        assert!(
            LibraryStore::open(dir.path())
                .library()
                .prompts
                .iter()
                .any(|p| p.id == prompt.id)
        );
    }

    #[test]
    fn mutations_enforce_aggregate_import_limits_without_publishing_changes() {
        let mut f = Fixture::new();
        let category_id = f.first_category();
        let p = draft(&category_id);
        f.store.library.prompts = (0..IMPORT_MAX_PROMPTS)
            .map(|i| Prompt {
                id: format!("p-{i}"),
                ..p.clone()
            })
            .collect();
        assert_eq!(
            f.store.duplicate_prompt("p-0"),
            Err(errors::TOO_MANY_PROMPTS.into())
        );
        assert_eq!(f.store.library.prompts.len(), IMPORT_MAX_PROMPTS);

        f.store.library.prompts.clear();
        f.store.library.categories = (0..IMPORT_MAX_CATEGORIES)
            .map(|i| Category {
                id: format!("c-{i}"),
                name: format!("분류 {i}"),
                order: i as i64,
                ..Default::default()
            })
            .collect();
        assert_eq!(
            f.store.upsert_category(category("초과")),
            Err(errors::TOO_MANY_CATEGORIES.into())
        );
        assert_eq!(f.store.library.categories.len(), IMPORT_MAX_CATEGORIES);
    }

    #[test]
    fn aggregate_backup_size_is_checked_before_replacing_the_saved_file() {
        let mut f = Fixture::new();
        let bytes_before = fs::read(f.path().join(LIBRARY_FILE)).unwrap();
        let large = Prompt {
            template: "가".repeat(100_000),
            variables: vec![],
            ..draft(&f.first_category())
        };
        f.store.library.prompts = (0..69)
            .map(|i| Prompt {
                id: format!("p-{i}"),
                ..large.clone()
            })
            .collect();
        let error = f.store.upsert_prompt(large).unwrap_err();
        assert!(error.contains(errors::LIBRARY_TOO_LARGE));
        assert_eq!(f.store.library.prompts.len(), 69);
        assert_eq!(fs::read(f.path().join(LIBRARY_FILE)).unwrap(), bytes_before);
    }

    fn var(name: &str) -> VariableSpec {
        VariableSpec {
            name: name.into(),
            ..Default::default()
        }
    }

    #[test]
    fn variable_remember_setting_survives_native_import_export_and_reopen() {
        let mut f = Fixture::new();
        let mut library = sample_library("Remember input");
        library.prompts[0].template = "{{private}} {{legacy}} {{new}}".into();
        let mut json = serde_json::to_value(&library).unwrap();
        json["prompts"][0]["variables"] = json!([
            { "name": " legacy " },
            { "name": " private ", "rememberLastInput": false }
        ]);
        let import = f.path().join("remember-import.json");
        fs::write(&import, serde_json::to_vec(&json).unwrap()).unwrap();
        let library = f.store.import_from(&import, ImportMode::Replace).unwrap();
        let specs = &library.prompts[0].variables;
        assert_eq!(
            specs
                .iter()
                .map(|v| (v.name.as_str(), v.remember_last_input))
                .collect::<Vec<_>>(),
            [("private", false), ("legacy", true), ("new", true)]
        );
        assert_eq!(&f.reopen().library().prompts[0].variables, specs);

        let export = f.path().join("remember-export.json");
        f.store.export_to(&export).unwrap();
        let exported: serde_json::Value =
            serde_json::from_slice(&fs::read(export).unwrap()).unwrap();
        assert_eq!(
            exported["prompts"][0]["variables"][0]["rememberLastInput"],
            false
        );
        assert!(
            exported["prompts"][0]["variables"][1]
                .get("rememberLastInput")
                .is_none()
        );
    }

    fn category(name: &str) -> Category {
        Category {
            name: name.into(),
            icon: CategoryIcon::Tag,
            ..Default::default()
        }
    }

    /// A small valid library (already normalized) whose only prompt is
    /// titled `title`.
    fn sample_library(title: &str) -> Library {
        Library {
            version: LIBRARY_VERSION,
            input_generation: None,
            catalog_revision: 0,
            categories: vec![Category {
                id: "c-1".into(),
                name: "보관함".into(),
                icon: CategoryIcon::Book,
                order: 0,
            }],
            prompts: vec![Prompt {
                id: "p-1".into(),
                title: title.into(),
                category_id: "c-1".into(),
                template: "{{주제}} 정리".into(),
                variables: vec![var("주제")],
                use_count: 3,
                created_at: 10,
                updated_at: 20,
                ..Default::default()
            }],
            settings: Settings {
                theme: ThemePreference::Dark,
                ..Settings::default()
            },
        }
    }

    fn read_disk(dir: &Path) -> Library {
        serde_json::from_slice(&fs::read(dir.join(LIBRARY_FILE)).unwrap()).unwrap()
    }

    fn write_json(path: &Path, value: &impl Serialize) {
        fs::write(path, serde_json::to_vec_pretty(value).unwrap()).unwrap();
    }

    fn find<'a>(library: &'a Library, id: &str) -> &'a Prompt {
        library.prompts.iter().find(|p| p.id == id).unwrap()
    }

    /// Sorted file names in `dir`.
    fn file_names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    fn absolute(path: PathBuf) -> String {
        std::path::absolute(path).unwrap().display().to_string()
    }

    fn status(mode: StoreMode, message: &str, preserved_files: Vec<String>) -> StoreStatus {
        StoreStatus {
            mode,
            message: message.into(),
            preserved_files,
            shortcut_error: String::new(),
        }
    }

    const GARBAGE: &[u8] = b"{ \"version\": 1, \"categories\": [ oops";

    /// Opens `path` with no sharing at all, the way some backup tools and
    /// virus scanners do: other opens, copies and renames fail with
    /// `ERROR_SHARING_VIOLATION` / `ERROR_ACCESS_DENIED` until it is dropped.
    #[cfg(windows)]
    fn lock_exclusively(path: &Path) -> File {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .share_mode(0)
            .open(path)
            .unwrap()
    }

    /// Locks `path` from another thread for `duration`; returns once the
    /// lock is held.
    #[cfg(windows)]
    fn lock_briefly(path: &Path, duration: Duration) -> thread::JoinHandle<()> {
        let path = path.to_path_buf();
        let (locked, wait_for_lock) = std::sync::mpsc::channel();
        let holder = thread::spawn(move || {
            let file = lock_exclusively(&path);
            locked.send(()).unwrap();
            thread::sleep(duration);
            drop(file);
        });
        wait_for_lock.recv().unwrap();
        holder
    }

    // ----- seed / open / recovery ----------------------------------------

    #[test]
    fn embedded_seed_parses_and_passes_validation() {
        let seed = seed::parse_seed().unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(seed.version, LIBRARY_VERSION);
        assert!(!seed.categories.is_empty());
        let raw: Library = serde_json::from_str(seed::SEED_JSON).unwrap();
        assert_eq!(raw.categories.len(), seed.categories.len());
        assert_eq!(raw.prompts.len(), seed.prompts.len());
    }

    #[test]
    fn first_open_seeds_stamps_created_now_updated_zero_and_persists() {
        let f = Fixture::new();
        let seed = seed::seed_library(START);
        let lib = f.store.library();
        assert_eq!(lib.categories, seed.categories);
        assert_eq!(lib.prompts.len(), seed.prompts.len());
        assert!(
            lib.prompts
                .iter()
                .all(|p| p.created_at == START && p.updated_at == 0)
        );
        assert_eq!(&read_disk(f.path()), lib);
        assert_eq!(file_names(f.path()), [LIBRARY_FILE]);
        assert_eq!(f.store.status(), status(StoreMode::Normal, "", vec![]));
        assert_eq!(f.store.dir(), Ok(f.path()));

        // Reopening loads the saved file instead of seeding again.
        f.tick(5_000);
        let reopened = f.reopen();
        assert_eq!(reopened.library(), lib);
        assert_eq!(reopened.status().mode, StoreMode::Normal);
    }

    #[test]
    fn existing_file_loads_normally_without_touching_the_disk() {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join(LIBRARY_FILE);
        let library = sample_library("내 프롬프트");
        write_json(&main, &library);
        let bytes = fs::read(&main).unwrap();

        let store = open_at(dir.path(), &clock_at(START));
        assert_eq!(store.library(), &library);
        assert_eq!(store.status(), status(StoreMode::Normal, "", vec![]));
        assert_eq!(fs::read(&main).unwrap(), bytes);
        assert_eq!(file_names(dir.path()), [LIBRARY_FILE]);
    }

    #[test]
    fn generations_are_local_to_replacements_and_guard_delayed_delete_undo() {
        let f = Fixture::new();
        assert!(
            uuid::Uuid::parse_str(f.store.library().input_generation.as_deref().unwrap()).is_ok()
        );
        let path = f.path().join("foreign.json");
        let legacy = sample_library("legacy");
        assert!(
            !serde_json::to_value(&legacy)
                .unwrap()
                .as_object()
                .unwrap()
                .contains_key("inputGeneration")
        );
        write_json(&f.path().join(LIBRARY_FILE), &legacy);
        let mut loaded = f.reopen();
        assert!(loaded.library().input_generation.is_none());
        let id = legacy.prompts[0].id.clone();
        let original = loaded.delete_prompts(std::slice::from_ref(&id)).unwrap();
        assert_eq!(
            loaded.restore_prompts_checked(original.deleted.clone(), Some("another-generation")),
            Err(BATCH_CONFLICT.into())
        );
        // A rejected request leaves the receipt usable by a legacy caller.
        assert_eq!(
            loaded
                .restore_prompts_checked(original.deleted, None)
                .unwrap()
                .prompts,
            legacy.prompts
        );
        let deleted = loaded
            .delete_prompts(std::slice::from_ref(&id))
            .unwrap()
            .deleted;
        loaded
            .restore_prompts_checked(deleted.clone(), Some(""))
            .unwrap();
        loaded.delete_prompts(std::slice::from_ref(&id)).unwrap();
        let mut incoming = serde_json::to_value(loaded.library()).unwrap();
        incoming["inputGeneration"] = serde_json::json!({"ignored": true});
        write_json(&path, &incoming);
        assert!(
            loaded
                .import_from(&path, ImportMode::Merge)
                .unwrap()
                .input_generation
                .is_none()
        );
        let first = loaded
            .import_from(&path, ImportMode::Replace)
            .unwrap()
            .input_generation
            .unwrap();
        assert!(uuid::Uuid::parse_str(&first).is_ok());
        assert_eq!(
            loaded.restore_prompts_checked(deleted, Some("")),
            Err(BATCH_CONFLICT.into())
        );
        incoming["inputGeneration"] = "foreign".into();
        write_json(&path, &incoming);
        let merged = loaded.import_from(&path, ImportMode::Merge).unwrap();
        assert_eq!(merged.input_generation.as_deref(), Some(first.as_str()));
        let new = loaded
            .import_from(&path, ImportMode::Replace)
            .unwrap()
            .input_generation
            .unwrap();
        assert!(new != first && new != "foreign");
        let restored = loaded
            .restore_auto_backup()
            .unwrap()
            .input_generation
            .unwrap();
        let twice = loaded
            .restore_auto_backup()
            .unwrap()
            .input_generation
            .unwrap();
        assert!(restored != new && twice != restored && twice != new);
        assert_eq!(
            f.reopen().library().input_generation.as_deref(),
            Some(twice.as_str())
        );
    }

    #[test]
    fn corrupt_main_file_is_kept_and_the_backup_is_recovered() {
        let dir = tempfile::tempdir().unwrap();
        let clock = clock_at(42_000);
        let backup = sample_library("백업본");
        let backup_path = dir.path().join(BACKUP_FILE);
        write_json(&backup_path, &backup);
        let backup_bytes = fs::read(&backup_path).unwrap();
        fs::write(dir.path().join(LIBRARY_FILE), GARBAGE).unwrap();

        let mut store = open_at(dir.path(), &clock);
        let kept = dir.path().join("library.corrupt-42000.json");
        assert_eq!(fs::read(&kept).unwrap(), GARBAGE);
        assert_eq!(
            store.status(),
            status(
                StoreMode::Recovered,
                "라이브러리 파일이 손상돼 직전 백업에서 복구했어요. 손상된 파일은 따로 보관했어요.",
                vec![absolute(kept.clone())],
            )
        );
        assert_ne!(store.library().input_generation, backup.input_generation);
        let expected = Library {
            input_generation: store.library().input_generation.clone(),
            ..backup
        };
        assert_eq!(store.library(), &expected);
        // library.json is written again from the backup, which is untouched.
        assert_eq!(&read_disk(dir.path()), store.library());
        assert_eq!(fs::read(&backup_path).unwrap(), backup_bytes);

        // The next save rotates the recovered data (never the seed) into .bak.
        let added = store.upsert_prompt(draft("c-1")).unwrap();
        let rotated: Library = serde_json::from_slice(&fs::read(&backup_path).unwrap()).unwrap();
        assert_eq!(rotated, expected);
        assert!(
            read_disk(dir.path())
                .prompts
                .iter()
                .any(|p| p.id == added.id)
        );
        assert_eq!(fs::read(&kept).unwrap(), GARBAGE);

        // And the next start is a normal one.
        let reopened = open_at(dir.path(), &clock);
        assert_eq!(reopened.status(), status(StoreMode::Normal, "", vec![]));
        assert_eq!(reopened.library(), store.library());
    }

    #[test]
    fn missing_main_file_is_recovered_from_the_backup() {
        let dir = tempfile::tempdir().unwrap();
        let backup = sample_library("백업만 남음");
        write_json(&dir.path().join(BACKUP_FILE), &backup);

        let store = open_at(dir.path(), &clock_at(START));
        assert_eq!(
            store.status(),
            status(
                StoreMode::Recovered,
                errors::STATUS_RECOVERED_MISSING,
                vec![]
            )
        );
        assert_ne!(store.library().input_generation, backup.input_generation);
        let expected = Library {
            input_generation: store.library().input_generation.clone(),
            ..backup
        };
        assert_eq!(store.library(), &expected);
        assert_eq!(&read_disk(dir.path()), &expected);
        assert_eq!(file_names(dir.path()), [LIBRARY_FILE, BACKUP_FILE]);
    }

    #[test]
    fn unusable_main_and_backup_are_both_kept_and_the_seed_never_overwrites_them() {
        let dir = tempfile::tempdir().unwrap();
        let clock = clock_at(42_000);
        let backup_bytes = br#"{"version":7,"categories":[],"prompts":[]}"#;
        fs::write(dir.path().join(LIBRARY_FILE), GARBAGE).unwrap();
        fs::write(dir.path().join(BACKUP_FILE), backup_bytes).unwrap();

        let mut store = open_at(dir.path(), &clock);
        let kept_main = dir.path().join("library.corrupt-42000.json");
        let kept_backup = dir.path().join("library.bak-corrupt-42000.json");
        assert_eq!(fs::read(&kept_main).unwrap(), GARBAGE);
        assert_eq!(fs::read(&kept_backup).unwrap(), backup_bytes);
        assert_eq!(
            store.status(),
            status(
                StoreMode::Reset,
                "라이브러리 파일을 읽을 수 없어 기본 라이브러리로 시작했어요. 원래 파일은 따로 보관했어요.",
                vec![absolute(kept_main.clone()), absolute(kept_backup.clone())],
            )
        );
        assert_eq!(store.library().categories, seed::seed_library(0).categories);
        assert_eq!(&read_disk(dir.path()), store.library());
        assert!(!dir.path().join(BACKUP_FILE).exists());

        // Later saves rotate seed data into .bak, never into the kept files.
        let category_id = store.library().categories[0].id.clone();
        store.upsert_prompt(draft(&category_id)).unwrap();
        store.upsert_prompt(draft(&category_id)).unwrap();
        assert_eq!(fs::read(&kept_main).unwrap(), GARBAGE);
        assert_eq!(fs::read(&kept_backup).unwrap(), backup_bytes);
        assert_eq!(open_at(dir.path(), &clock).status().mode, StoreMode::Normal);
    }

    #[test]
    fn corrupt_file_without_a_backup_is_kept_and_the_seed_is_used() {
        let dir = tempfile::tempdir().unwrap();
        let clock = clock_at(42_000);
        fs::write(dir.path().join(LIBRARY_FILE), GARBAGE).unwrap();

        let store = open_at(dir.path(), &clock);
        let kept = dir.path().join("library.corrupt-42000.json");
        assert_eq!(fs::read(&kept).unwrap(), GARBAGE);
        assert_eq!(
            store.status(),
            status(
                StoreMode::Reset,
                errors::STATUS_RESET,
                vec![absolute(kept.clone())]
            )
        );
        assert_eq!(store.library().categories, seed::seed_library(0).categories);
        assert_eq!(&read_disk(dir.path()), store.library());

        // A second corrupt file in the same millisecond does not replace the
        // first one; an unknown version also counts as corrupt.
        fs::write(
            dir.path().join(LIBRARY_FILE),
            br#"{"version":2,"categories":[],"prompts":[]}"#,
        )
        .unwrap();
        let second = open_at(dir.path(), &clock);
        assert_eq!(fs::read(&kept).unwrap(), GARBAGE);
        let kept_again = dir.path().join("library.corrupt-42000-1.json");
        assert!(kept_again.exists());
        assert_eq!(second.status().preserved_files, [absolute(kept_again)]);
    }

    #[test]
    fn missing_main_file_and_corrupt_backup_reset_to_the_seed() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(BACKUP_FILE), GARBAGE).unwrap();

        let store = open_at(dir.path(), &clock_at(7));
        let kept = dir.path().join("library.bak-corrupt-7.json");
        assert_eq!(fs::read(&kept).unwrap(), GARBAGE);
        assert_eq!(
            store.status(),
            status(StoreMode::Reset, errors::STATUS_RESET, vec![absolute(kept)])
        );
        assert_eq!(&read_disk(dir.path()), store.library());
    }

    #[test]
    fn hand_edited_file_is_repaired_not_discarded() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join(LIBRARY_FILE),
            "\u{feff}{\"version\":1,\"categories\":[],\"prompts\":[\
             {\"id\":\"p\",\"title\":\"t\",\"categoryId\":\"gone\",\"template\":\"x\"}]}",
        )
        .unwrap();
        let store = open_at(dir.path(), &clock_at(START));
        let lib = store.library();
        assert_eq!(lib.categories.len(), 1);
        assert_eq!(lib.categories[0].name, "일반");
        assert_eq!(lib.prompts.len(), 1);
        assert_eq!(lib.prompts[0].category_id, lib.categories[0].id);
        assert_eq!(store.status().mode, StoreMode::Normal);
        assert_eq!(file_names(dir.path()), [LIBRARY_FILE]);
    }

    #[test]
    fn load_resyncs_variables_renumbers_categories_and_dedups_ids() {
        let dir = tempfile::tempdir().unwrap();
        let file = json!({
            "version": 1,
            "categories": [
                { "id": "b", "name": "둘째", "icon": "mail", "order": 7 },
                { "id": "a", "name": " 첫째 ", "icon": "book", "order": -3 },
                { "id": "b", "name": "같은 id", "icon": "pen", "order": 0 },
                { "id": " ", "name": "빈 id", "order": 9 }
            ],
            "prompts": [
                { "id": "dup", "title": "옛 버전", "categoryId": "a", "template": "x", "updatedAt": 5 },
                {
                    "id": " p ", "title": "  제목  ", "description": " 설명 ", "usageNote": "\t메모\n",
                    "categoryId": "b", "tags": [" AI ", "ai", "요약"],
                    "template": "{{b}} {{a}} {{ c }} \\{{gone}}",
                    "variables": [
                        { "name": "a", "kind": "select", "options": ["1", "2"], "defaultValue": "1" },
                        { "name": "gone" },
                        { "name": " b ", "kind": "multiline", "description": "설명" }
                    ]
                },
                { "id": "dup", "title": "새 버전", "categoryId": "a", "template": "y", "updatedAt": 9 },
                { "id": "dup", "title": "더 옛 버전", "categoryId": "a", "template": "z", "updatedAt": 1 },
                { "title": "id 없음 1", "categoryId": "a", "template": "t" },
                { "title": "id 없음 2", "categoryId": "a", "template": "t" }
            ]
        });
        write_json(&dir.path().join(LIBRARY_FILE), &file);

        let store = open_at(dir.path(), &clock_at(START));
        let lib = store.library();
        assert_eq!(store.status().mode, StoreMode::Normal);

        let ids: Vec<&str> = lib.categories.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(&ids[..2], ["a", "b"]);
        assert!(uuid::Uuid::parse_str(ids[2]).is_ok());
        let names: Vec<&str> = lib.categories.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["첫째", "둘째", "빈 id"]);
        assert!((0_i64..).zip(&lib.categories).all(|(i, c)| c.order == i));

        assert_eq!(lib.prompts.len(), 4);
        assert_eq!(lib.prompts[0].id, "dup");
        assert_eq!(lib.prompts[0].title, "새 버전");
        let p = &lib.prompts[1];
        assert_eq!(p.id, "p");
        assert_eq!(
            (
                p.title.as_str(),
                p.description.as_str(),
                p.usage_note.as_str()
            ),
            ("제목", "설명", "메모")
        );
        assert_eq!(p.tags, ["AI", "요약"]);
        assert_eq!(
            p.variables,
            [
                VariableSpec {
                    name: "b".into(),
                    kind: VariableKind::Multiline,
                    description: "설명".into(),
                    ..Default::default()
                },
                VariableSpec {
                    name: "a".into(),
                    kind: VariableKind::Select,
                    options: vec!["1".into(), "2".into()],
                    default_value: "1".into(),
                    description: String::new(),
                    ..Default::default()
                },
                var("c"),
            ]
        );
        let blank: Vec<&Prompt> = lib.prompts[2..].iter().collect();
        assert!(blank.iter().all(|p| uuid::Uuid::parse_str(&p.id).is_ok()));
        assert_ne!(blank[0].id, blank[1].id);
        assert_eq!(file_names(dir.path()), [LIBRARY_FILE]);
    }

    #[test]
    fn unknown_enum_values_load_normally_instead_of_as_corrupt() {
        let dir = tempfile::tempdir().unwrap();
        let file = json!({
            "version": 1,
            "categories": [{ "id": "c", "name": "미래", "icon": "rocket", "order": 0 }],
            "prompts": [{
                "id": "p", "title": "t", "categoryId": "c", "template": "{{when}}",
                "variables": [{ "name": "when", "kind": "date" }]
            }],
            "settings": { "theme": "sepia", "globalShortcut": "Alt+Shift+P", "closeToTray": false }
        });
        write_json(&dir.path().join(LIBRARY_FILE), &file);

        let mut store = open_at(dir.path(), &clock_at(START));
        assert_eq!(store.status().mode, StoreMode::Normal);
        let lib = store.library();
        assert_eq!(lib.categories[0].icon, CategoryIcon::Folder);
        assert_eq!(lib.prompts[0].variables[0].kind, VariableKind::Text);
        assert_eq!(lib.settings.theme, ThemePreference::System);
        assert_eq!(lib.settings.global_shortcut, "Alt+Shift+P");
        assert_eq!(file_names(dir.path()), [LIBRARY_FILE]);

        // Saving writes only valid values back.
        store.set_favorite("p", true).unwrap();
        let text = fs::read_to_string(dir.path().join(LIBRARY_FILE)).unwrap();
        assert!(text.contains("\"icon\": \"folder\""));
        assert!(text.contains("\"kind\": \"text\""));
        assert!(text.contains("\"theme\": \"system\""));
    }

    #[test]
    fn read_only_when_the_data_folder_cannot_be_created() {
        let dir = tempfile::tempdir().unwrap();
        let not_a_folder = dir.path().join("library-folder");
        fs::write(&not_a_folder, b"a file in the way").unwrap();

        let mut store = open_at(&not_a_folder, &clock_at(START));
        assert_eq!(
            store.status(),
            status(
                StoreMode::ReadOnly,
                "라이브러리 파일을 열 수 없어 읽기 전용으로 실행 중이에요. 변경 사항은 저장되지 않아요.",
                vec![],
            )
        );
        assert_eq!(store.library().categories, seed::seed_library(0).categories);
        let before = store.library().clone();
        let category_id = before.categories[0].id.clone();
        let error = store.upsert_prompt(draft(&category_id)).unwrap_err();
        assert!(error.starts_with("저장하지 못했어요: "), "{error}");
        assert_eq!(store.library(), &before);
        assert_eq!(fs::read(&not_a_folder).unwrap(), b"a file in the way");
    }

    #[test]
    fn read_only_without_an_app_data_folder() {
        let mut store = LibraryStore::without_data_dir("unknown path");
        let reason = "데이터 폴더를 찾을 수 없어요: unknown path";
        assert_eq!(store.dir(), Err(reason.to_string()));
        assert_eq!(
            store.status(),
            status(StoreMode::ReadOnly, errors::STATUS_READ_ONLY, vec![])
        );
        let before = store.library().clone();
        let category_id = before.categories[0].id.clone();
        assert_eq!(
            store.upsert_prompt(draft(&category_id)),
            Err(errors::save_failed(errors::STATUS_READ_ONLY))
        );
        assert_eq!(
            store.update_settings(Settings::default(), None),
            Err(errors::save_failed(errors::STATUS_READ_ONLY))
        );
        assert_eq!(store.library(), &before);
    }

    #[cfg(windows)]
    #[test]
    fn open_waits_for_a_briefly_locked_library_file() {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join(LIBRARY_FILE);
        let library = sample_library("잠깐 잠긴 파일");
        write_json(&main, &library);

        let holder = lock_briefly(&main, Duration::from_millis(300));
        let store = open_at(dir.path(), &clock_at(START));
        holder.join().unwrap();
        assert_eq!(store.status().mode, StoreMode::Normal);
        assert_eq!(store.library(), &library);
    }

    #[cfg(windows)]
    #[test]
    fn open_runs_read_only_while_the_library_file_stays_locked() {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join(LIBRARY_FILE);
        write_json(&main, &sample_library("계속 잠긴 파일"));
        let bytes = fs::read(&main).unwrap();

        let lock = lock_exclusively(&main);
        let mut store = open_at(dir.path(), &clock_at(START));
        assert_eq!(
            store.status(),
            status(StoreMode::ReadOnly, errors::STATUS_READ_ONLY, vec![])
        );
        assert_eq!(store.library().categories, seed::seed_library(0).categories);
        let category_id = store.library().categories[0].id.clone();
        let error = store.upsert_prompt(draft(&category_id)).unwrap_err();
        drop(lock);
        assert!(error.starts_with("저장하지 못했어요: "), "{error}");
        assert_eq!(fs::read(&main).unwrap(), bytes);
        assert_eq!(file_names(dir.path()), [LIBRARY_FILE]);
    }

    #[cfg(windows)]
    #[test]
    fn open_runs_read_only_when_the_needed_backup_stays_locked() {
        let dir = tempfile::tempdir().unwrap();
        let backup = dir.path().join(BACKUP_FILE);
        fs::write(dir.path().join(LIBRARY_FILE), GARBAGE).unwrap();
        write_json(&backup, &sample_library("잠긴 백업"));

        let lock = lock_exclusively(&backup);
        let store = open_at(dir.path(), &clock_at(START));
        drop(lock);
        assert_eq!(store.status().mode, StoreMode::ReadOnly);
        // Nothing was moved aside or overwritten.
        assert_eq!(file_names(dir.path()), [LIBRARY_FILE, BACKUP_FILE]);
        assert_eq!(fs::read(dir.path().join(LIBRARY_FILE)).unwrap(), GARBAGE);
        assert_eq!(
            serde_json::from_slice::<Library>(&fs::read(&backup).unwrap()).unwrap(),
            sample_library("잠긴 백업")
        );
    }

    // ----- prompts -------------------------------------------------------

    #[test]
    fn upsert_creates_a_prompt() {
        let mut f = Fixture::new();
        let category_id = f.first_category();
        let now = f.tick(10);
        let mut prompt = draft(&category_id);
        prompt.title = "  앞뒤 공백 제목  ".into();
        prompt.tags = vec![" 요약 ".into(), "회의".into(), "요약".into(), "  ".into()];
        prompt.created_at = 1;
        prompt.updated_at = 2;

        let saved = f.store.upsert_prompt(prompt).unwrap();
        assert!(uuid::Uuid::parse_str(&saved.id).is_ok());
        assert_eq!(saved.title, "앞뒤 공백 제목");
        assert_eq!(saved.tags, ["요약", "회의"]);
        assert_eq!((saved.created_at, saved.updated_at), (now, now));
        assert_eq!(f.store.library().prompts.last(), Some(&saved));
        assert_eq!(read_disk(f.path()).prompts.last(), Some(&saved));

        // An unknown, client-chosen id is kept.
        let mut prompt = draft(&category_id);
        prompt.id = "client-id".into();
        assert_eq!(f.store.upsert_prompt(prompt).unwrap().id, "client-id");
    }

    #[test]
    fn upsert_trims_text_and_dedups_tags_case_insensitively_after_nfc() {
        let mut f = Fixture::new();
        let category_id = f.first_category();
        let composed = "한국어";
        let decomposed: String = composed.nfd().collect();
        let mut prompt = draft(&category_id);
        prompt.title = "\u{feff} 제목 \u{3000}".into();
        prompt.description = "  한 줄 설명  ".into();
        prompt.usage_note = "\n언제 쓰나요\t".into();
        prompt.tags = vec![
            " AI ".into(),
            "ai".into(),
            decomposed.clone(),
            composed.into(),
            "Ai".into(),
            "기타".into(),
        ];

        let saved = f.store.upsert_prompt(prompt).unwrap();
        assert_eq!(saved.title, "제목");
        assert_eq!(saved.description, "한 줄 설명");
        assert_eq!(saved.usage_note, "언제 쓰나요");
        assert_eq!(
            saved.tags,
            ["AI".to_string(), decomposed, "기타".to_string()]
        );
    }

    #[test]
    fn upsert_updates_an_existing_prompt() {
        let mut f = Fixture::new();
        let created = f.add_prompt(&f.first_category());
        f.tick(10);
        f.store.record_prompt_use(&created.id).unwrap();
        let later = f.tick(10);

        // A stale editor copy (useCount 0) must not roll the stats back.
        let mut edit = created.clone();
        edit.title = "수정한 제목".into();
        edit.favorite = true;
        edit.created_at = 0;
        let saved = f.store.upsert_prompt(edit).unwrap();
        assert_eq!(saved.id, created.id);
        assert_eq!(saved.title, "수정한 제목");
        assert!(saved.favorite);
        assert_eq!(saved.created_at, created.created_at);
        assert_eq!(saved.updated_at, later);
        assert_eq!(saved.use_count, 1);
        assert!(saved.last_used_at.is_some());
        let lib = f.store.library();
        assert_eq!(lib.prompts.iter().filter(|p| p.id == created.id).count(), 1);
        assert_eq!(find(lib, &created.id), &saved);
    }

    #[test]
    fn upsert_prompt_validation_errors() {
        let mut f = Fixture::new();
        let category_id = f.first_category();
        let before = f.store.library().clone();
        // Expected strings are spelled out to pin the exact contract wording.
        type Case = (fn(&mut Prompt), &'static str);
        let cases: [Case; 11] = [
            (|p| p.title = String::new(), "제목을 입력하세요."),
            (|p| p.title = " \u{3000} ".into(), "제목을 입력하세요."),
            (
                |p| p.title = "가".repeat(201),
                "제목은 200자 이하로 입력하세요.",
            ),
            (|p| p.template = " \n\t ".into(), "템플릿을 입력하세요."),
            (
                |p| p.category_id = "missing".into(),
                "카테고리를 찾을 수 없어요.",
            ),
            (
                |p| p.variables = vec![var("주제"), var(" 주제 ")],
                "변수 이름이 중복됐어요: 주제",
            ),
            (
                |p| p.template = "가".repeat(100_001),
                "템플릿은 100,000자 이하로 입력하세요.",
            ),
            (
                |p| p.variables = (0..51).map(|i| var(&format!("v{i}"))).collect(),
                "변수는 50개까지 쓸 수 있어요.",
            ),
            (
                // 51 variables in the template, no specs sent.
                |p| p.template = (0..51).map(|i| format!("{{{{v{i}}}}}")).collect(),
                "변수는 50개까지 쓸 수 있어요.",
            ),
            (
                |p| p.description = "가".repeat(2_001),
                "한 줄 설명은 2,000자 이하로 입력하세요.",
            ),
            (
                |p| p.tags = vec!["가".repeat(2_001)],
                "태그는 2,000자 이하로 입력하세요.",
            ),
        ];
        for (mutate, expected) in cases {
            let mut prompt = draft(&category_id);
            mutate(&mut prompt);
            assert_eq!(f.store.upsert_prompt(prompt), Err(expected.to_string()));
        }
        assert_eq!(f.store.library(), &before);
        assert_eq!(&read_disk(f.path()), &before);

        // Boundaries: exactly 200 characters is fine; tags are capped at 20.
        let mut prompt = draft(&category_id);
        prompt.title = "가".repeat(200);
        prompt.tags = (0..30).map(|i| format!("tag{i}")).collect();
        let saved = f.store.upsert_prompt(prompt).unwrap();
        assert_eq!(saved.tags.len(), MAX_TAGS);
        assert_eq!(saved.tags[19], "tag19");
    }

    #[test]
    fn delete_prompt() {
        let mut f = Fixture::new();
        let prompt = f.add_prompt(&f.first_category());
        f.store.delete_prompt(&prompt.id).unwrap();
        assert!(!f.store.library().prompts.iter().any(|p| p.id == prompt.id));
        assert!(
            !read_disk(f.path())
                .prompts
                .iter()
                .any(|p| p.id == prompt.id)
        );
        assert_eq!(
            f.store.delete_prompt(&prompt.id),
            Err(errors::PROMPT_NOT_FOUND.into())
        );
    }

    #[test]
    fn deleted_batch_restores_exact_latest_content_and_keeps_other_changes() {
        let mut f = Fixture::new();
        let a = f.add_prompt(&f.first_category());
        let b = f.add_prompt(&f.first_category());
        let a = f.store.record_prompt_use(&a.id).unwrap();
        let batch = f
            .store
            .delete_prompts(&[a.id.clone(), a.id.clone()])
            .unwrap();
        assert_eq!(batch.deleted, vec![a.clone()]);
        assert!(!batch.library.prompts.iter().any(|p| p.id == a.id));
        f.store.set_favorite(&b.id, true).unwrap();
        let restored = f.store.restore_prompts(batch.deleted).unwrap();
        assert_eq!(restored.prompts.iter().find(|p| p.id == a.id), Some(&a));
        assert!(
            restored
                .prompts
                .iter()
                .find(|p| p.id == b.id)
                .unwrap()
                .favorite
        );
        assert_eq!(&restored, f.reopen().library());
    }

    #[test]
    fn delete_restore_reject_stale_and_conflicting_batches_atomically() {
        let mut f = Fixture::new();
        let a = f.add_prompt(&f.first_category());
        let b = f.add_prompt(&f.first_category());
        let before = f.store.library().clone();
        assert!(
            f.store
                .delete_prompts(&[a.id.clone(), "missing".into()])
                .is_err()
        );
        assert_eq!(f.store.library(), &before);
        let batch = f
            .store
            .delete_prompts(&[a.id.clone(), b.id.clone()])
            .unwrap();
        let after = f.store.library().clone();
        assert!(f.store.restore_prompts(vec![a.clone(), a.clone()]).is_err());
        assert_eq!(f.store.library(), &after);
        let mut missing_category = b.clone();
        missing_category.category_id = "missing".into();
        assert!(
            f.store
                .restore_prompts(vec![a.clone(), missing_category])
                .is_err()
        );
        assert_eq!(f.store.library(), &after);
        f.store.upsert_prompt(a).unwrap();
        let recreated = f.store.library().clone();
        assert!(f.store.restore_prompts(batch.deleted).is_err());
        assert_eq!(f.store.library(), &recreated);
        assert_eq!(read_disk(f.path()), recreated);
    }

    #[test]
    fn delete_restore_save_failure_preserves_disk_and_memory_and_can_retry() {
        let mut f = Fixture::new();
        let a = f.add_prompt(&f.first_category());
        let before = f.store.library().clone();
        f.store.save_blocked = Some("disk full".into());
        assert!(f.store.delete_prompts(std::slice::from_ref(&a.id)).is_err());
        assert_eq!(f.store.library(), &before);
        assert_eq!(read_disk(f.path()), before);
        f.store.save_blocked = None;
        let batch = f.store.delete_prompts(std::slice::from_ref(&a.id)).unwrap();
        f.store.save_blocked = Some("disk full".into());
        assert!(f.store.restore_prompts(batch.deleted.clone()).is_err());
        assert_eq!(f.store.library(), &batch.library);
        assert_eq!(read_disk(f.path()), batch.library);
        f.store.save_blocked = None;
        assert!(f.store.restore_prompts(batch.deleted).is_ok());
        assert_eq!(
            f.reopen().library().prompts.iter().find(|p| p.id == a.id),
            Some(&a)
        );
    }

    #[test]
    fn duplicate_prompt() {
        let mut f = Fixture::new();
        let category_id = f.first_category();
        let mut prompt = draft(&category_id);
        prompt.favorite = true;
        prompt.tags = vec!["요약".into()];
        let original = f.store.upsert_prompt(prompt).unwrap();
        f.store.record_prompt_use(&original.id).unwrap();
        let now = f.tick(10);

        let copy = f.store.duplicate_prompt(&original.id).unwrap();
        assert_ne!(copy.id, original.id);
        assert_eq!(copy.title, "회의록 요약 (사본)");
        assert_eq!(
            (copy.use_count, copy.last_used_at, copy.favorite),
            (0, None, false)
        );
        assert_eq!((copy.created_at, copy.updated_at), (now, now));
        assert_eq!(copy.template, original.template);
        assert_eq!(copy.variables, original.variables);
        assert_eq!(copy.tags, original.tags);
        assert_eq!(copy.category_id, original.category_id);

        let ids: Vec<&str> = f
            .store
            .library()
            .prompts
            .iter()
            .map(|p| p.id.as_str())
            .collect();
        let at = ids.iter().position(|id| *id == original.id).unwrap();
        assert_eq!(ids[at + 1], copy.id);
        assert_eq!(&read_disk(f.path()), f.store.library());

        // The copy's title stays within the limit.
        let mut long = draft(&category_id);
        long.title = "가".repeat(200);
        let long = f.store.upsert_prompt(long).unwrap();
        let copy = f.store.duplicate_prompt(&long.id).unwrap();
        assert_eq!(copy.title.chars().count(), TITLE_MAX_CHARS);
        assert!(copy.title.ends_with(COPY_SUFFIX));
        for (language, suffix) in [
            (LanguagePreference::Korean, " (사본)"),
            (LanguagePreference::English, " (Copy)"),
            (LanguagePreference::Chinese, "（副本）"),
            (LanguagePreference::Japanese, "（コピー）"),
        ] {
            let settings = Settings {
                language,
                ..f.store.settings().clone()
            };
            f.store.update_settings(settings, None).unwrap();
            let copy = f.store.duplicate_prompt(&long.id).unwrap();
            assert_eq!(copy.title.chars().count(), TITLE_MAX_CHARS);
            assert!(copy.title.ends_with(suffix));
        }

        assert_eq!(
            f.store.duplicate_prompt("missing"),
            Err(errors::PROMPT_NOT_FOUND.into())
        );
    }

    #[test]
    fn favorite_does_not_bump_updated_at() {
        let mut f = Fixture::new();
        let prompt = f.add_prompt(&f.first_category());
        f.tick(60_000);
        let starred = f.store.set_favorite(&prompt.id, true).unwrap();
        assert!(starred.favorite);
        assert_eq!(starred.updated_at, prompt.updated_at);
        assert!(find(&read_disk(f.path()), &prompt.id).favorite);
        let unstarred = f.store.set_favorite(&prompt.id, false).unwrap();
        assert!(!unstarred.favorite);
        assert_eq!(unstarred.updated_at, prompt.updated_at);
        assert_eq!(
            f.store.set_favorite("missing", true),
            Err(errors::PROMPT_NOT_FOUND.into())
        );
    }

    #[test]
    fn record_use_counts_and_stamps() {
        let mut f = Fixture::new();
        let prompt = f.add_prompt(&f.first_category());
        assert_eq!((prompt.use_count, prompt.last_used_at), (0, None));
        let first = f.tick(100);
        let used = f.store.record_prompt_use(&prompt.id).unwrap();
        assert_eq!((used.use_count, used.last_used_at), (1, Some(first)));
        let second = f.tick(100);
        let used = f.store.record_prompt_use(&prompt.id).unwrap();
        assert_eq!((used.use_count, used.last_used_at), (2, Some(second)));
        assert_eq!(used.updated_at, prompt.updated_at);
        assert_eq!(find(&read_disk(f.path()), &prompt.id), &used);
        assert_eq!(
            f.store.record_prompt_use("missing"),
            Err(errors::PROMPT_NOT_FOUND.into())
        );
    }

    // ----- categories ----------------------------------------------------

    #[test]
    fn upsert_category_creates_renames_and_enforces_unique_names() {
        let mut f = Fixture::new();
        let max = f
            .store
            .library()
            .categories
            .iter()
            .map(|c| c.order)
            .max()
            .unwrap();

        let mut new = category("  Writing Tools ");
        new.order = -5;
        let created = f.store.upsert_category(new).unwrap();
        assert!(uuid::Uuid::parse_str(&created.id).is_ok());
        assert_eq!(created.name, "Writing Tools");
        assert_eq!(created.order, max + 1);
        assert_eq!(read_disk(f.path()).categories.last(), Some(&created));

        // Renaming keeps the stored order even if a stale one is sent; a
        // category may change the case of its own name.
        let renamed = f
            .store
            .upsert_category(Category {
                name: "WRITING tools".into(),
                icon: CategoryIcon::Pen,
                order: 0,
                ..created.clone()
            })
            .unwrap();
        assert_eq!(renamed.order, created.order);
        assert_eq!(renamed.icon, CategoryIcon::Pen);
        let count = f.store.library().categories.len();

        let errors_cases = [
            (category("   "), errors::CATEGORY_NAME_REQUIRED),
            (category(&"가".repeat(41)), errors::CATEGORY_NAME_TOO_LONG),
            (category(" writing TOOLS "), errors::CATEGORY_NAME_TAKEN),
        ];
        for (input, expected) in errors_cases {
            assert_eq!(f.store.upsert_category(input), Err(expected.to_string()));
        }
        // Renaming another category onto an existing name is refused too.
        let other = f.add_category("다른 카테고리");
        assert_eq!(
            f.store.upsert_category(Category {
                name: "writing tools".into(),
                ..other
            }),
            Err(errors::CATEGORY_NAME_TAKEN.to_string())
        );
        assert_eq!(f.store.library().categories.len(), count + 1);
        assert!(f.store.upsert_category(category(&"가".repeat(40))).is_ok());
    }

    #[test]
    fn category_names_compare_after_nfc_and_case_folding() {
        let mut f = Fixture::new();
        let created = f.add_category("Café 한글");
        let decomposed: String = "CAFÉ 한글".nfd().collect();
        assert_ne!(decomposed, "CAFÉ 한글");
        assert_eq!(
            f.store.upsert_category(category(&decomposed)),
            Err(errors::CATEGORY_NAME_TAKEN.to_string())
        );
        // The category itself may switch to another spelling.
        let renamed = f
            .store
            .upsert_category(Category {
                name: decomposed.clone(),
                ..created
            })
            .unwrap();
        assert_eq!(renamed.name, decomposed);
    }

    #[test]
    fn next_order_saturates_instead_of_overflowing() {
        let at = |order| Category {
            order,
            ..Default::default()
        };
        assert_eq!(next_order(&[]), 0);
        assert_eq!(next_order(&[at(4), at(-2)]), 5);
        assert_eq!(next_order(&[at(i64::MAX)]), i64::MAX);
    }

    #[test]
    fn delete_category_moves_prompts_and_refuses_the_last_one() {
        let mut f = Fixture::new();
        let from = f.add_category("옮길 곳 A");
        let to = f.add_category("옮길 곳 B");
        let first = f.add_prompt(&from.id);
        let second = f.add_prompt(&from.id);
        let untouched = f.add_prompt(&to.id);
        let now = f.tick(500);

        assert_eq!(
            f.store.delete_category("missing", &to.id),
            Err(errors::CATEGORY_NOT_FOUND.into())
        );
        assert_eq!(
            f.store.delete_category(&from.id, &from.id),
            Err(errors::INVALID_MOVE_TARGET.into())
        );
        assert_eq!(
            f.store.delete_category(&from.id, "missing"),
            Err(errors::INVALID_MOVE_TARGET.into())
        );

        let lib = f.store.delete_category(&from.id, &to.id).unwrap();
        assert!(!lib.categories.iter().any(|c| c.id == from.id));
        for id in [&first.id, &second.id] {
            let moved = find(&lib, id);
            assert_eq!(moved.category_id, to.id);
            assert_eq!(moved.updated_at, now);
        }
        assert_eq!(find(&lib, &untouched.id), &untouched);
        assert_eq!(&lib, f.store.library());
        assert_eq!(read_disk(f.path()), lib);

        // Delete everything but one category, then the last one is refused.
        let keep = to.id.clone();
        let others: Vec<String> = lib
            .categories
            .iter()
            .filter(|c| c.id != keep)
            .map(|c| c.id.clone())
            .collect();
        for id in others {
            f.store.delete_category(&id, &keep).unwrap();
        }
        let lib = f.store.library();
        assert_eq!(lib.categories.len(), 1);
        assert!(lib.prompts.iter().all(|p| p.category_id == keep));
        assert_eq!(
            f.store.delete_category(&keep, &keep),
            Err(errors::LAST_CATEGORY.into())
        );
    }

    #[test]
    fn reorder_categories_sets_order_to_index() {
        let mut f = Fixture::new();
        f.add_category("하나");
        f.add_category("둘");
        let ids: Vec<String> = f
            .store
            .library()
            .categories
            .iter()
            .map(|c| c.id.clone())
            .collect();

        let reversed: Vec<String> = ids.iter().rev().cloned().collect();
        let result = f.store.reorder_categories(&reversed).unwrap();
        let result_ids: Vec<String> = result.iter().map(|c| c.id.clone()).collect();
        assert_eq!(result_ids, reversed);
        assert!((0_i64..).zip(&result).all(|(i, c)| c.order == i));
        assert_eq!(f.store.library().categories, result);
        assert_eq!(read_disk(f.path()).categories, result);

        // Partial list: the listed ones first, the rest keep their order.
        let last = ids.last().unwrap().clone();
        let result = f
            .store
            .reorder_categories(&[ids[0].clone(), ids[0].clone()])
            .unwrap();
        assert_eq!(result[0].id, ids[0]);
        assert_eq!(result[1].id, last);
        assert_eq!(result.len(), ids.len());
        assert!((0_i64..).zip(&result).all(|(i, c)| c.order == i));

        let before = f.store.library().clone();
        assert_eq!(
            f.store.reorder_categories(&["missing".to_string()]),
            Err(errors::CATEGORY_NOT_FOUND.into())
        );
        assert_eq!(f.store.library(), &before);
    }

    #[test]
    fn update_settings_trims_and_persists() {
        let mut f = Fixture::new();
        let saved = f
            .store
            .update_settings(
                Settings {
                    theme: ThemePreference::Dark,
                    language: Default::default(),
                    global_shortcut: "  Alt+Shift+P ".into(),
                    close_to_tray: false,
                    hide_after_copy: true,
                    auto_paste: false,
                    dock_left: Some(true),
                    dock_pinned: Some(false),
                },
                None,
            )
            .unwrap();
        assert_eq!(saved.global_shortcut, "Alt+Shift+P");
        assert_eq!(saved.theme, ThemePreference::Dark);
        assert!(!saved.close_to_tray);
        assert!(saved.hide_after_copy);
        assert!(!saved.auto_paste);
        assert_eq!(saved.dock_left, Some(true));
        assert_eq!(saved.dock_pinned, Some(false));
        assert_eq!(f.store.settings(), &saved);
        assert_eq!(read_disk(f.path()).settings, saved);
    }

    // ----- import / export -----------------------------------------------

    #[test]
    fn import_merge_by_id_by_name_and_newer_updated_at() {
        let mut f = Fixture::new();
        let shared = f.add_category("공유 카테고리");
        let by_name = f.add_category("Writing Tools");
        let mut local_old = draft(&shared.id);
        local_old.id = "p-local-wins".into();
        local_old.title = "로컬 버전".into();
        let local_old = f.store.upsert_prompt(local_old).unwrap();
        let mut local_new = draft(&shared.id);
        local_new.id = "p-incoming-wins".into();
        local_new.title = "로컬 버전".into();
        let local_new = f.store.upsert_prompt(local_new).unwrap();
        let settings = f.store.settings().clone();
        let max_order = f
            .store
            .library()
            .categories
            .iter()
            .map(|c| c.order)
            .max()
            .unwrap();
        let prompt_count = f.store.library().prompts.len();

        let incoming_prompt = |id: &str, category_id: &str, updated_at: i64| Prompt {
            id: id.into(),
            title: format!("가져온 {id}"),
            category_id: category_id.into(),
            template: "본문".into(),
            created_at: 5,
            updated_at,
            use_count: 7,
            ..Default::default()
        };
        let incoming = Library {
            version: 1,
            input_generation: None,
            catalog_revision: 0,
            categories: vec![
                Category {
                    id: shared.id.clone(),
                    name: "이름이 바뀜".into(),
                    icon: CategoryIcon::Chat,
                    order: 0,
                },
                Category {
                    id: "remote-writing".into(),
                    name: "writing tools".into(),
                    icon: CategoryIcon::Pen,
                    order: 1,
                },
                Category {
                    id: "remote-new".into(),
                    name: "새 카테고리".into(),
                    icon: CategoryIcon::Chart,
                    order: 2,
                },
            ],
            prompts: vec![
                incoming_prompt("p-local-wins", &shared.id, local_old.updated_at - 1),
                incoming_prompt("p-incoming-wins", &shared.id, local_new.updated_at + 1),
                incoming_prompt("p-by-name", "remote-writing", 10),
                incoming_prompt("p-new-category", "remote-new", 10),
            ],
            settings: Settings {
                theme: ThemePreference::Light,
                language: Default::default(),
                global_shortcut: String::new(),
                close_to_tray: false,
                hide_after_copy: true,
                auto_paste: false,
                ..Settings::default()
            },
        };
        assert_ne!(settings, incoming.settings);

        let lib = f.import(&incoming, ImportMode::Merge).unwrap();

        // Categories: matched by id (kept as is), matched by name (not added),
        // unmatched appended after the current maximum order.
        let kept = lib.categories.iter().find(|c| c.id == shared.id).unwrap();
        assert_eq!(kept.name, "공유 카테고리");
        assert!(!lib.categories.iter().any(|c| c.id == "remote-writing"));
        let added = lib
            .categories
            .iter()
            .find(|c| c.id == "remote-new")
            .unwrap();
        assert_eq!(added.order, max_order + 1);
        assert_eq!(added.name, "새 카테고리");
        assert!((0_i64..).zip(&lib.categories).all(|(i, c)| c.order == i));

        // Newer content wins; usage is merged independently of edit time.
        assert_eq!(
            find(&lib, "p-local-wins"),
            &Prompt {
                use_count: 7,
                ..local_old.clone()
            }
        );
        let replaced = find(&lib, "p-incoming-wins");
        assert_eq!(replaced.title, "가져온 p-incoming-wins");
        assert_eq!(replaced.updated_at, local_new.updated_at + 1);
        let remapped = find(&lib, "p-by-name");
        assert_eq!(remapped.category_id, by_name.id);
        assert_eq!(
            (remapped.created_at, remapped.updated_at, remapped.use_count),
            (5, 10, 7)
        );
        assert_eq!(find(&lib, "p-new-category").category_id, "remote-new");
        assert_eq!(lib.prompts.len(), prompt_count + 2);

        assert_eq!(lib.settings, settings);
        assert_eq!(&lib, f.store.library());
        assert_eq!(read_disk(f.path()), lib);
    }

    #[test]
    fn import_merge_keeps_usage_stats_and_the_local_favorite() {
        let mut f = Fixture::new();
        let category_id = f.first_category();
        let local = |id: &str, favorite: bool| Prompt {
            id: id.into(),
            favorite,
            ..draft(&category_id)
        };
        f.store.upsert_prompt(local("starred", true)).unwrap();
        f.store.upsert_prompt(local("plain", false)).unwrap();
        let mut last_used = 0;
        for _ in 0..5 {
            last_used = f.tick(10);
            f.store.record_prompt_use("starred").unwrap();
        }
        let plain_used = f.tick(10);
        f.store.record_prompt_use("plain").unwrap();
        let older = f.store.upsert_prompt(local("older", false)).unwrap();
        f.store.record_prompt_use("older").unwrap();
        let older = find(f.store.library(), &older.id).clone();
        let edited_at = f.tick(1_000);

        let incoming =
            |id: &str, use_count: u32, last_used_at: Option<i64>, favorite: bool| Prompt {
                id: id.into(),
                title: format!("파일의 {id}"),
                category_id: category_id.clone(),
                template: "새 본문".into(),
                use_count,
                last_used_at,
                favorite,
                created_at: 1,
                updated_at: edited_at,
                ..Default::default()
            };
        let mut file = f.store.library().clone();
        file.prompts = vec![
            incoming("starred", 2, Some(last_used + 500), false),
            incoming("plain", 9, None, true),
            Prompt {
                updated_at: older.updated_at,
                ..incoming("older", 99, Some(edited_at), true)
            },
        ];
        let lib = f.import(&file, ImportMode::Merge).unwrap();

        let starred = find(&lib, "starred");
        assert_eq!(starred.title, "파일의 starred");
        assert_eq!(starred.template, "새 본문");
        assert_eq!(starred.updated_at, edited_at);
        assert_eq!(
            (starred.use_count, starred.last_used_at, starred.favorite),
            (5, Some(last_used + 500), true)
        );
        let plain = find(&lib, "plain");
        assert_eq!(plain.title, "파일의 plain");
        assert_eq!(
            (plain.use_count, plain.last_used_at, plain.favorite),
            (9, Some(plain_used), false)
        );
        // Equal edit times preserve local content and favorite, including when usage advances.
        assert_eq!(
            find(&lib, "older"),
            &Prompt {
                use_count: 99,
                last_used_at: Some(edited_at),
                ..older.clone()
            }
        );
    }

    #[test]
    fn import_merge_matches_category_names_after_nfc_and_case_folding() {
        let mut f = Fixture::new();
        let local = f.add_category("Café 모음");
        let count = f.store.library().categories.len();
        let incoming = Library {
            version: 1,
            input_generation: None,
            catalog_revision: 0,
            categories: vec![Category {
                id: "remote".into(),
                name: "CAFÉ 모음".nfd().collect(),
                icon: CategoryIcon::Chat,
                order: 0,
            }],
            prompts: vec![Prompt {
                id: "p-remote".into(),
                title: "원격".into(),
                category_id: "remote".into(),
                template: "본문".into(),
                ..Default::default()
            }],
            settings: Settings::default(),
        };
        let lib = f.import(&incoming, ImportMode::Merge).unwrap();
        assert_eq!(lib.categories.len(), count);
        assert_eq!(find(&lib, "p-remote").category_id, local.id);
    }

    #[test]
    fn seed_prompts_lose_a_merge_to_any_edited_copy() {
        let mut f = Fixture::new();
        let seed_prompt = f.store.library().prompts[0].clone();
        assert_eq!(seed_prompt.updated_at, 0);

        // An untouched seed prompt from another device changes nothing ...
        let mut file = f.store.library().clone();
        file.prompts = vec![Prompt {
            title: "다른 PC의 원본".into(),
            ..seed_prompt.clone()
        }];
        let lib = f.import(&file, ImportMode::Merge).unwrap();
        assert_eq!(find(&lib, &seed_prompt.id), &seed_prompt);

        // ... but an edited copy (updatedAt > 0) wins.
        file.prompts = vec![Prompt {
            title: "다른 PC에서 고침".into(),
            updated_at: 1,
            ..seed_prompt.clone()
        }];
        let lib = f.import(&file, ImportMode::Merge).unwrap();
        assert_eq!(find(&lib, &seed_prompt.id).title, "다른 PC에서 고침");
    }

    #[test]
    fn import_resyncs_variables_and_renumbers_categories() {
        let mut f = Fixture::new();
        let file = json!({
            "version": 1,
            "categories": [
                { "id": "late", "name": "나중", "icon": "pen", "order": 10 },
                { "id": "early", "name": "먼저", "icon": "book", "order": -2 },
                { "id": "middle", "name": "가운데", "icon": "unknown-icon", "order": 5 }
            ],
            "prompts": [{
                "id": "p", "title": "t", "categoryId": "middle",
                "template": "{{tone}} {{text}} {{tone}}",
                "variables": [
                    { "name": "text", "kind": "multiline" },
                    { "name": "text", "kind": "select" },
                    { "name": "stale" }
                ]
            }]
        });
        let lib = f.import(&file, ImportMode::Replace).unwrap();
        let ids: Vec<&str> = lib.categories.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, ["early", "middle", "late"]);
        assert!((0_i64..).zip(&lib.categories).all(|(i, c)| c.order == i));
        assert_eq!(lib.categories[1].icon, CategoryIcon::Folder);
        assert_eq!(
            lib.prompts[0].variables,
            [
                var("tone"),
                VariableSpec {
                    name: "text".into(),
                    kind: VariableKind::Multiline,
                    ..Default::default()
                }
            ]
        );

        // Merging renumbers too, closing gaps left by deleted categories.
        f.store.delete_category("middle", "early").unwrap();
        let lib = f
            .import(&sample_library("합치기"), ImportMode::Merge)
            .unwrap();
        let orders: Vec<i64> = lib.categories.iter().map(|c| c.order).collect();
        assert_eq!(orders, [0, 1, 2]);
        assert_eq!(read_disk(f.path()), lib);
    }

    #[test]
    fn import_rejects_unreadable_and_invalid_files() {
        let mut f = Fixture::new();
        let before = f.store.library().clone();
        assert_eq!(
            f.store
                .import_from(&f.path().join("missing.json"), ImportMode::Merge),
            Err(errors::IMPORT_UNREADABLE.into())
        );

        let category = r#"{"id":"c","name":"카테고리","icon":"pen","order":0}"#;
        let prompt = |category_id: &str, title: &str, extra: &str| {
            format!(
                r#"{{"id":"p","title":"{title}","categoryId":"{category_id}","template":"본문"{extra}}}"#
            )
        };
        let library = |categories: &str, prompts: &str| {
            format!(r#"{{"version":1,"categories":[{categories}],"prompts":[{prompts}]}}"#)
        };
        let valid_prompt = prompt("c", "제목", "");
        let invalid = [
            "this is not json".to_string(),
            "[]".to_string(),
            r#"{"version":1}"#.to_string(),
            library(category, "").replace(r#""version":1"#, r#""version":2"#),
            library("", ""),
            library(&format!("{category},{category}"), ""),
            library(
                &format!(
                    "{category},{}",
                    category.replace(r#""id":"c""#, r#""id":"d""#)
                ),
                "",
            ),
            library(r#"{"id":" ","name":"x","icon":"pen","order":0}"#, ""),
            library(category, &prompt("other", "제목", "")),
            library(category, &prompt("c", "  ", "")),
            library(category, &prompt("c", &"가".repeat(201), "")),
            library(category, &format!("{valid_prompt},{valid_prompt}")),
        ];
        let file = f.path().join("bad.json");
        for content in invalid {
            fs::write(&file, &content).unwrap();
            assert_eq!(
                f.store.import_from(&file, ImportMode::Replace),
                Err(errors::IMPORT_INVALID.into()),
                "should reject {content}"
            );
        }
        assert_eq!(f.store.library(), &before);

        // Accepted: a UTF-8 BOM (Notepad), an unknown icon (→ folder) and
        // duplicate variable specs (re-synced to the template: none here).
        let accepted = [
            format!("\u{feff}{}", library(category, &valid_prompt)),
            library(r#"{"id":"c","name":"x","icon":"rocket","order":0}"#, ""),
            library(
                category,
                &prompt("c", "제목", r#","variables":[{"name":"a"},{"name":"a"}]"#),
            ),
        ];
        for content in accepted {
            fs::write(&file, &content).unwrap();
            assert!(
                f.store.import_from(&file, ImportMode::Replace).is_ok(),
                "should accept {content}"
            );
        }
        assert!(f.store.library().prompts[0].variables.is_empty());
    }

    #[test]
    fn import_refuses_files_over_20_mb_before_parsing() {
        let mut f = Fixture::new();
        let file = f.path().join("big.json");
        let limit = usize::try_from(IMPORT_MAX_BYTES).unwrap();
        // Exactly 20 MB (valid JSON padded with whitespace) is fine ...
        let mut bytes = serde_json::to_vec(&sample_library("딱 20MB")).unwrap();
        bytes.resize(limit, b' ');
        fs::write(&file, &bytes).unwrap();
        let lib = f.store.import_from(&file, ImportMode::Replace).unwrap();
        assert_eq!(lib.prompts[0].title, "딱 20MB");

        // ... one byte more is not, and nothing changes.
        bytes.push(b' ');
        fs::write(&file, &bytes).unwrap();
        let before = f.store.library().clone();
        assert_eq!(
            f.store.import_from(&file, ImportMode::Merge),
            Err("가져올 파일이 너무 커요. 20MB 이하만 가져올 수 있어요.".to_string())
        );
        assert_eq!(f.store.library(), &before);
    }

    #[test]
    fn import_enforces_count_and_length_limits() {
        let mut f = Fixture::new();
        let invalid = Err(errors::IMPORT_INVALID.to_string());
        let with = |edit: &dyn Fn(&mut Library)| {
            let mut library = sample_library("한계");
            edit(&mut library);
            library
        };
        let long = "가".repeat(IMPORT_MAX_TEXT_CHARS + 1);
        let vars = |n: usize| -> (String, Vec<VariableSpec>) {
            let names: Vec<String> = (0..n).map(|i| format!("v{i}")).collect();
            let template = names.iter().map(|n| format!("{{{{{n}}}}}")).collect();
            (template, names.iter().map(|n| var(n)).collect())
        };

        let rejected: Vec<(&str, Library)> = vec![
            (
                "template",
                with(&|l| l.prompts[0].template = "x".repeat(IMPORT_MAX_TEMPLATE_CHARS + 1)),
            ),
            (
                "description",
                with(&|l| l.prompts[0].description = long.clone()),
            ),
            (
                "usage note",
                with(&|l| l.prompts[0].usage_note = long.clone()),
            ),
            ("tag", with(&|l| l.prompts[0].tags = vec![long.clone()])),
            ("prompt id", with(&|l| l.prompts[0].id = long.clone())),
            (
                "category id",
                with(&|l| {
                    l.categories[0].id = long.clone();
                    l.prompts[0].category_id = long.clone();
                }),
            ),
            (
                "variable name",
                with(&|l| l.prompts[0].template = format!("{{{{{long}}}}}")),
            ),
            (
                "variable default",
                with(&|l| l.prompts[0].variables[0].default_value = long.clone()),
            ),
            (
                "variable description",
                with(&|l| l.prompts[0].variables[0].description = long.clone()),
            ),
            (
                "variable option",
                with(&|l| l.prompts[0].variables[0].options = vec![long.clone()]),
            ),
            (
                "51 variable specs",
                with(&|l| l.prompts[0].variables = vars(51).1),
            ),
            (
                "51 template variables",
                with(&|l| l.prompts[0].template = vars(51).0),
            ),
        ];
        for (case, library) in &rejected {
            assert_eq!(f.import(library, ImportMode::Replace), invalid, "{case}");
        }

        let at_limit = "가".repeat(IMPORT_MAX_TEXT_CHARS);
        let accepted: Vec<(&str, Library)> = vec![
            (
                "template",
                with(&|l| l.prompts[0].template = "x".repeat(IMPORT_MAX_TEMPLATE_CHARS)),
            ),
            (
                "description",
                with(&|l| l.prompts[0].description = at_limit.clone()),
            ),
            (
                "option",
                with(&|l| l.prompts[0].variables[0].options = vec![at_limit.clone()]),
            ),
            (
                "50 variables",
                with(&|l| {
                    let (template, variables) = vars(IMPORT_MAX_VARIABLES);
                    l.prompts[0].template = template;
                    l.prompts[0].variables = variables;
                }),
            ),
        ];
        for (case, library) in &accepted {
            assert!(f.import(library, ImportMode::Replace).is_ok(), "{case}");
        }

        let categories = |n: usize| Library {
            categories: (0..n)
                .map(|i| Category {
                    id: format!("c{i}"),
                    name: format!("카테고리 {i}"),
                    icon: CategoryIcon::Folder,
                    order: i64::try_from(i).unwrap(),
                })
                .collect(),
            prompts: vec![],
            ..sample_library("")
        };
        assert_eq!(
            f.import(&categories(IMPORT_MAX_CATEGORIES + 1), ImportMode::Replace),
            invalid
        );
        assert!(
            f.import(&categories(IMPORT_MAX_CATEGORIES), ImportMode::Replace)
                .is_ok()
        );

        let prompts = |n: usize| Library {
            prompts: (0..n)
                .map(|i| Prompt {
                    id: format!("p{i}"),
                    title: "t".into(),
                    category_id: "c-1".into(),
                    template: "x".into(),
                    ..Default::default()
                })
                .collect(),
            ..sample_library("")
        };
        assert_eq!(
            f.import(&prompts(IMPORT_MAX_PROMPTS + 1), ImportMode::Replace),
            invalid
        );
        let lib = f
            .import(&prompts(IMPORT_MAX_PROMPTS), ImportMode::Replace)
            .unwrap();
        assert_eq!(lib.prompts.len(), IMPORT_MAX_PROMPTS);
    }

    #[test]
    fn export_round_trips() {
        let mut f = Fixture::new();
        let prompt = f.add_prompt(&f.first_category());
        f.store.record_prompt_use(&prompt.id).unwrap();
        f.store
            .update_settings(
                Settings {
                    hide_after_copy: true,
                    auto_paste: false,
                    ..Settings::default()
                },
                None,
            )
            .unwrap();
        let file = f.path().join("promptbox-backup.json");
        f.store.export_to(&file).unwrap();

        let text = fs::read_to_string(&file).unwrap();
        assert!(text.starts_with("{\n  \"version\": 1,"), "pretty JSON");
        assert!(text.contains("\"hideAfterCopy\": true"));
        assert!(text.contains("\"autoPaste\": false"));
        let exported: Library = serde_json::from_str(&text).unwrap();
        assert_eq!(&exported, f.store.library());
        assert!(!file_names(f.path()).iter().any(|n| n.contains(".tmp")));

        // Importing the export elsewhere reproduces the library (settings are
        // per-device and stay local) ...
        let other_dir = tempfile::tempdir().unwrap();
        let mut other = open_at(other_dir.path(), &f.clock);
        let imported = other.import_from(&file, ImportMode::Replace).unwrap();
        assert_eq!(imported.categories, exported.categories);
        assert_eq!(imported.prompts, exported.prompts);
        assert_eq!(imported.settings, Settings::default());

        // ... and merging it back into itself changes nothing.
        let before = f.store.library().clone();
        f.tick(1);
        assert_eq!(
            f.store.import_from(&file, ImportMode::Merge).unwrap(),
            before
        );

        // Exporting over an existing file replaces it completely.
        fs::write(&file, "x".repeat(1_000_000)).unwrap();
        f.store.export_to(&file).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), text);

        let missing_dir = f.path().join("no-such-dir");
        assert!(
            f.store
                .export_to(&missing_dir.join("x.json"))
                .unwrap_err()
                .starts_with("저장하지 못했어요: ")
        );
        assert!(!missing_dir.exists());
    }

    #[cfg(windows)]
    #[test]
    fn export_waits_for_a_briefly_locked_target() {
        let f = Fixture::new();
        let file = f.path().join("backup.json");
        fs::write(&file, b"old backup").unwrap();
        let holder = lock_briefly(&file, Duration::from_millis(300));
        f.store.export_to(&file).unwrap();
        holder.join().unwrap();
        let exported: Library = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(&exported, f.store.library());
    }

    #[cfg(windows)]
    #[test]
    fn failed_export_leaves_the_existing_file_intact() {
        let f = Fixture::new();
        let file = f.path().join("backup.json");
        fs::write(&file, b"old backup").unwrap();
        let lock = lock_exclusively(&file);
        let error = f.store.export_to(&file).unwrap_err();
        drop(lock);
        assert!(error.starts_with("저장하지 못했어요: "), "{error}");
        assert_eq!(fs::read(&file).unwrap(), b"old backup");
        assert!(!file_names(f.path()).iter().any(|n| n.contains(".tmp")));
    }

    // ----- persistence ---------------------------------------------------

    #[test]
    fn atomic_write_keeps_the_previous_file_as_bak() {
        let mut f = Fixture::new();
        let library_path = f.path().join(LIBRARY_FILE);
        let backup_path = f.path().join(BACKUP_FILE);
        let seeded = fs::read(&library_path).unwrap();

        let prompt = f.add_prompt(&f.first_category());
        let after_first = fs::read(&library_path).unwrap();
        assert_ne!(after_first, seeded);
        assert_eq!(fs::read(&backup_path).unwrap(), seeded);
        assert!(!f.path().join(TMP_FILE).exists());

        f.store.set_favorite(&prompt.id, true).unwrap();
        assert_eq!(fs::read(&backup_path).unwrap(), after_first);
        assert_eq!(&read_disk(f.path()), f.store.library());
        assert!(!f.path().join(TMP_FILE).exists());
    }

    #[cfg(windows)]
    #[test]
    fn save_waits_for_a_briefly_locked_library_file() {
        let mut f = Fixture::new();
        let category_id = f.first_category();
        let main = f.path().join(LIBRARY_FILE);
        let previous = fs::read(&main).unwrap();

        let holder = lock_briefly(&main, Duration::from_millis(300));
        let started = Instant::now();
        let saved = f.store.upsert_prompt(draft(&category_id)).unwrap();
        let waited = started.elapsed();
        holder.join().unwrap();
        assert!(waited >= Duration::from_millis(200), "{waited:?}");
        assert_eq!(find(&read_disk(f.path()), &saved.id), &saved);
        assert_eq!(fs::read(f.path().join(BACKUP_FILE)).unwrap(), previous);
        assert!(!f.path().join(TMP_FILE).exists());
    }

    #[cfg(windows)]
    #[test]
    fn save_waits_for_a_briefly_locked_temp_file() {
        let mut f = Fixture::new();
        let category_id = f.first_category();
        let holder = lock_briefly(&f.path().join(TMP_FILE), Duration::from_millis(300));
        let saved = f.store.upsert_prompt(draft(&category_id)).unwrap();
        holder.join().unwrap();
        assert_eq!(find(&read_disk(f.path()), &saved.id), &saved);
        assert!(!f.path().join(TMP_FILE).exists());
    }

    #[cfg(windows)]
    #[test]
    fn save_fails_cleanly_when_a_lock_outlasts_the_retries() {
        let mut f = Fixture::new();
        let category_id = f.first_category();
        let main = f.path().join(LIBRARY_FILE);
        let bytes = fs::read(&main).unwrap();
        let before = f.store.library().clone();

        let lock = lock_exclusively(&main);
        let started = Instant::now();
        let result = f.store.upsert_prompt(draft(&category_id));
        let waited = started.elapsed();
        drop(lock);
        let error = result.unwrap_err();
        assert!(error.starts_with("저장하지 못했어요: "), "{error}");
        assert!(waited >= LOCK_RETRY_WINDOW, "{waited:?}");
        assert_eq!(f.store.library(), &before);
        assert_eq!(fs::read(&main).unwrap(), bytes);
        assert!(!f.path().join(TMP_FILE).exists());

        // Once the lock is gone, saving works again.
        let saved = f.store.upsert_prompt(draft(&category_id)).unwrap();
        assert_eq!(find(&read_disk(f.path()), &saved.id), &saved);
    }

    #[cfg(windows)]
    #[test]
    fn retry_io_retries_only_lock_errors_and_gives_up_after_the_window() {
        for code in [5, 32, 33] {
            let mut calls = 0;
            let result = retry_io(|| {
                calls += 1;
                if calls < 3 {
                    Err(io::Error::from_raw_os_error(code))
                } else {
                    Ok(calls)
                }
            });
            assert_eq!(result.unwrap(), 3, "os error {code}");
        }

        let mut calls = 0;
        let not_found = retry_io(|| -> io::Result<()> {
            calls += 1;
            Err(io::Error::from_raw_os_error(2))
        });
        assert_eq!(not_found.unwrap_err().kind(), io::ErrorKind::NotFound);
        assert_eq!(calls, 1);

        let mut calls = 0;
        let started = Instant::now();
        let locked = retry_io(|| -> io::Result<()> {
            calls += 1;
            Err(io::Error::from_raw_os_error(32))
        });
        let waited = started.elapsed();
        assert_eq!(locked.unwrap_err().raw_os_error(), Some(32));
        assert!(
            waited >= LOCK_RETRY_WINDOW && waited < LOCK_RETRY_WINDOW * 3,
            "{waited:?}"
        );
        assert!(calls > 5, "{calls} attempts");
    }

    #[test]
    fn saturated_revisions_file_never_deadlocks_create_delete_or_merge() {
        let mut f = Fixture::new();
        let cat = f.first_category();
        let big_body = "a".repeat(95_000);
        // Fill revisions.json right up to the 5MB ceiling.
        for i in 0..8 {
            let mut p = draft(&cat);
            p.title = format!("big-{i}");
            p.template = format!("{big_body}-{i}-0");
            let saved = f.store.upsert_prompt(p).unwrap();
            for edit in 1..=7 {
                f.tick(1);
                let mut next = saved.clone();
                next.template = format!("{big_body}-{i}-{edit}");
                f.store.upsert_prompt(next).unwrap();
            }
        }
        let rev_size = fs::metadata(f.path().join(revisions::REVISIONS_FILE))
            .unwrap()
            .len();
        assert!(rev_size > (revisions::MAX_REVISIONS_FILE_BYTES as u64) - 200_000);

        // Creating, deleting, restoring, and merging must still succeed by evicting old revisions.
        let fresh = f.add_prompt(&cat);
        let deleted = f
            .store
            .delete_prompts(std::slice::from_ref(&fresh.id))
            .unwrap();
        f.store.restore_prompts(deleted.deleted).unwrap();
        let p2 = f.add_prompt(&cat);
        f.store
            .bulk_prompts(
                &[fresh.id.clone(), p2.id.clone()],
                crate::model::BulkAction::Merge,
                None,
            )
            .unwrap();
        assert!(
            fs::metadata(f.path().join(revisions::REVISIONS_FILE))
                .unwrap()
                .len()
                <= revisions::MAX_REVISIONS_FILE_BYTES as u64
        );
    }

    #[test]
    fn bulk_merge_preserves_first_snapshot_and_absorbed_history() {
        let mut f = Fixture::new();
        let cat = f.first_category();
        let p1 = f.add_prompt(&cat);
        let mut p2 = f.add_prompt(&cat);
        f.tick(1);
        p2.title = "p2 edited".into();
        let p2 = f.store.upsert_prompt(p2).unwrap();
        assert_eq!(f.store.list_prompt_revisions(&p2.id).unwrap().len(), 1);

        f.tick(1);
        f.store
            .bulk_prompts(
                &[p1.id.clone(), p2.id.clone()],
                crate::model::BulkAction::Merge,
                None,
            )
            .unwrap();
        // First prompt retains a revision snapshot from right before the merge.
        let p1_revs = f.store.list_prompt_revisions(&p1.id).unwrap();
        assert_eq!(p1_revs.len(), 1);
        assert_eq!(p1_revs[0].template, p1.template);
        // Absorbed history is retained while there is room for it.
        assert_eq!(f.store.list_prompt_revisions(&p2.id).unwrap().len(), 1);
    }

    #[test]
    fn clearing_revisions_preserves_pending_undo_and_rejects_obsolete_generation() {
        let mut f = Fixture::new();
        let original = f.add_prompt(&f.first_category());
        let ids = std::slice::from_ref(&original.id);
        let obsolete = f.store.delete_prompts(ids).unwrap().deleted;
        let mut replacement = original.clone();
        replacement.title = "new generation".into();
        let mut replacement = f.store.upsert_prompt(replacement).unwrap();
        replacement.title = "edited generation".into();
        f.store.upsert_prompt(replacement).unwrap();
        let valid = f.store.delete_prompts(ids).unwrap().deleted;
        assert_eq!(
            f.store.list_prompt_revisions(&original.id).unwrap().len(),
            1
        );

        f.store.clear_all_revisions().unwrap();
        let mut reopened = f.reopen();
        assert!(
            reopened
                .list_prompt_revisions(&original.id)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            reopened.restore_prompts(obsolete),
            Err(BATCH_CONFLICT.into())
        );
        let restored = reopened.restore_prompts(valid.clone()).unwrap();
        assert_eq!(find(&restored, &original.id), &valid[0]);
    }

    #[test]
    fn bulk_merge_evicts_absorbed_history_first_when_snapshot_crosses_limit() {
        let mut f = Fixture::new();
        let cat = f.first_category();
        let mut first = f.add_prompt(&cat);
        first.template = "x".repeat(60_000);
        let first = f.store.upsert_prompt(first).unwrap();
        let mut absorbed = f.add_prompt(&cat);
        let mut other = f.add_prompt(&cat);
        let mut history = f.store.history_for_update().unwrap();
        for prompt in [&mut other, &mut absorbed] {
            prompt.template = "🙂".repeat(81_500);
            for time in 0..8 {
                history.push_snapshot(prompt, time).unwrap();
            }
        }
        let bytes = history.metadata_bytes(None).unwrap();
        assert!(bytes.len() + first.template.len() > revisions::MAX_REVISIONS_FILE_BYTES);
        fs::write(f.path().join(revisions::REVISIONS_FILE), bytes).unwrap();

        f.store
            .bulk_prompts(
                &[first.id.clone(), absorbed.id.clone()],
                crate::model::BulkAction::Merge,
                None,
            )
            .unwrap();
        assert_eq!(
            f.store.list_prompt_revisions(&first.id).unwrap()[0].template,
            first.template
        );
        assert_eq!(f.store.list_prompt_revisions(&other.id).unwrap().len(), 8);
        assert!(
            f.store
                .list_prompt_revisions(&absorbed.id)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn export_and_import_preserve_revisions_and_auto_backup_restores() {
        let mut f = Fixture::new();
        let cat = f.first_category();
        let p = f.add_prompt(&cat);
        f.tick(1);
        let mut edited = p.clone();
        edited.title = "v2".into();
        f.store.upsert_prompt(edited).unwrap();
        assert_eq!(f.store.list_prompt_revisions(&p.id).unwrap().len(), 1);

        let backup_file = f.path().join("with-revisions.json");
        f.store.export_to(&backup_file).unwrap();

        let other_dir = tempfile::tempdir().unwrap();
        let mut other = open_at(other_dir.path(), &f.clock);
        other
            .import_from(&backup_file, ImportMode::Replace)
            .unwrap();
        let imported_revs = other.list_prompt_revisions(&p.id).unwrap();
        assert_eq!(imported_revs.len(), 1);
        assert_eq!(imported_revs[0].title, p.title);

        // Now modify other, then restore_auto_backup reverts to the pre-replace library.
        let before_count = other.library().prompts.len();
        let extra = other.upsert_prompt(draft(&cat)).unwrap();
        assert_eq!(other.library().prompts.len(), before_count + 1);
        let restored = other.restore_auto_backup().unwrap();
        assert!(!restored.prompts.iter().any(|x| x.id == extra.id));
    }

    #[test]
    fn auto_backup_pairs_revisions_with_each_generation_even_when_ids_match() {
        let mut f = Fixture::new();
        let first = f.add_prompt(&f.first_category());
        let mut prompt = first.clone();
        prompt.title = "old live".into();
        f.store.upsert_prompt(prompt.clone()).unwrap();
        let old_history = f.store.list_prompt_revisions(&prompt.id).unwrap();
        let mut replacement = f.store.library().clone();
        let replaced = replacement
            .prompts
            .iter_mut()
            .find(|p| p.id == prompt.id)
            .unwrap();
        replaced.title = "unrelated generation".into();
        f.import(&replacement, ImportMode::Replace).unwrap();

        let archive = fs::read(f.path().join(BACKUP_FILE)).unwrap();
        prompt.title = "new live".into();
        f.store.upsert_prompt(prompt.clone()).unwrap();
        let new_history = f.store.list_prompt_revisions(&prompt.id).unwrap();
        assert_eq!(new_history[0].title, "unrelated generation");
        fs::write(f.path().join(BACKUP_FILE), archive).unwrap();

        let restored = f.store.restore_auto_backup().unwrap();
        assert_eq!(find(&restored, &prompt.id).title, "old live");
        assert_eq!(
            f.store.list_prompt_revisions(&prompt.id).unwrap(),
            old_history
        );
        let mut reopened = f.reopen();
        let restored = reopened.restore_auto_backup().unwrap();
        assert_eq!(find(&restored, &prompt.id).title, "new live");
        assert_eq!(
            reopened.list_prompt_revisions(&prompt.id).unwrap(),
            new_history
        );

        // A legacy bare backup has no revision provenance, even for identical IDs.
        fs::write(f.path().join(BACKUP_FILE), to_json(&restored).unwrap()).unwrap();
        reopened.restore_auto_backup().unwrap();
        assert!(
            reopened
                .list_prompt_revisions(&prompt.id)
                .unwrap()
                .is_empty()
        );
        reopened.restore_auto_backup().unwrap();
        assert_eq!(
            reopened.list_prompt_revisions(&prompt.id).unwrap(),
            new_history
        );
    }

    #[test]
    fn startup_recovers_a_paired_backup_larger_than_the_library_budget() {
        let f = Fixture::new();
        let mut lib = f.store.library().clone();
        let mut p = draft(&f.first_category());
        p.template = "한".repeat(98_000);
        lib.prompts = (0..62)
            .map(|n| Prompt {
                id: format!("large-{n}"),
                ..p.clone()
            })
            .collect();
        let mut previous = lib.prompts[0].clone();
        previous.template = "🙂".repeat(95_000);
        let mut history = revisions::History::empty();
        for saved_at in 0..9 {
            history.push_snapshot(&previous, saved_at).unwrap();
        }
        fs::write(
            f.path().join(revisions::REVISIONS_FILE),
            history.metadata_bytes(None).unwrap(),
        )
        .unwrap();
        let bytes = auto_backup_bytes(f.path(), &to_json(&lib).unwrap(), false).unwrap();
        assert!(
            bytes.len() as u64 > IMPORT_MAX_BYTES && bytes.len() as u64 <= AUTO_BACKUP_MAX_BYTES
        );
        fs::write(f.path().join(BACKUP_FILE), bytes).unwrap();
        fs::write(f.path().join(LIBRARY_FILE), b"damaged").unwrap();
        fs::remove_file(f.path().join(revisions::REVISIONS_FILE)).unwrap();
        let recovered = f.reopen();
        assert_eq!(recovered.status().mode, StoreMode::Recovered);
        assert_eq!(recovered.library().prompts.len(), lib.prompts.len());
        assert_eq!(
            recovered.list_prompt_revisions(&previous.id).unwrap().len(),
            9
        );
    }

    #[test]
    fn restart_recognizes_a_paired_backup_already_promoted() {
        let mut f = Fixture::new();
        let prompt = f.add_prompt(&f.first_category());
        f.store
            .upsert_prompt(Prompt {
                title: "updated".into(),
                ..prompt.clone()
            })
            .unwrap();
        let previous = fs::read(f.path().join(LIBRARY_FILE)).unwrap();
        f.store.set_favorite(&prompt.id, true).unwrap();
        let backup = fs::read(f.path().join(BACKUP_FILE)).unwrap();
        let current = fs::read(f.path().join(LIBRARY_FILE)).unwrap();
        assert_ne!(file_fingerprint(&backup), file_fingerprint(&previous));
        write_json(
            &f.path().join(REPLACE_JOURNAL),
            &ReplaceJournal {
                previous_fingerprint: Some(file_fingerprint(&previous)),
                backup_fingerprint: Some(file_fingerprint(&backup)),
                target_fingerprint: file_fingerprint(&current),
                pending_backup: true,
                history_update: true,
            },
        );
        let reopened = f.reopen();
        assert_eq!(reopened.status().mode, StoreMode::Normal);
        assert!(!f.path().join(REPLACE_JOURNAL).exists());
        assert_eq!(fs::read(f.path().join(BACKUP_FILE)).unwrap(), backup);
    }

    #[test]
    fn exports_exclude_deleted_and_absorbed_history_even_when_it_is_retained_locally() {
        let mut f = Fixture::new();
        let cat = f.first_category();
        let keep = f.add_prompt(&cat);
        let mut deleted = f.add_prompt(&cat);
        let mut absorbed = f.add_prompt(&cat);
        for prompt in [&mut deleted, &mut absorbed] {
            prompt.title = "second title".into();
            f.store.upsert_prompt(prompt.clone()).unwrap();
        }
        f.store
            .delete_prompts(std::slice::from_ref(&deleted.id))
            .unwrap();
        f.store
            .bulk_prompts(
                &[keep.id.clone(), absorbed.id.clone()],
                crate::model::BulkAction::Merge,
                None,
            )
            .unwrap();
        for p in [&deleted, &absorbed] {
            assert!(!f.store.list_prompt_revisions(&p.id).unwrap().is_empty());
        }
        let out = f.path().join("share.json");
        for selected in [false, true] {
            if selected {
                f.store
                    .export_selected(&out, std::slice::from_ref(&keep.id))
                    .unwrap();
            } else {
                f.store.export_to(&out).unwrap();
            }
            let doc = parse_import_document(&fs::read(&out).unwrap()).unwrap();
            assert_eq!(doc.revisions.keys().collect::<Vec<_>>(), [&keep.id]);
        }
    }

    #[test]
    fn legacy_options_round_trip_only_in_compatible_backups() {
        let mut f = Fixture::new();
        let mut p = f.add_prompt(&f.first_category());
        p.template = "{{pick}}".into();
        p.variables = vec![crate::model::VariableSpec {
            name: "pick".into(),
            kind: crate::model::VariableKind::Select,
            options: (0..201).map(|i| format!("opt-{i}")).collect(),
            ..Default::default()
        }];
        let mut lib = f.store.library().clone();
        lib.prompts = vec![p.clone()];
        let bare = to_json(&lib).unwrap();
        fs::write(f.path().join(LIBRARY_FILE), &bare).unwrap();
        let mut loaded = f.reopen();
        assert!(parse_import(&bare).is_err());
        let out = f.path().join("export.json");
        loaded.export_to(&out).unwrap();
        let bytes = fs::read(&out).unwrap();
        assert!(
            parse_import_document(&bytes)
                .unwrap()
                .preserve_legacy_variable_options
        );
        let imported = loaded.import_from(&out, ImportMode::Replace).unwrap();
        assert_eq!(
            find(&imported, &p.id).variables[0].options,
            p.variables[0].options
        );
        assert_eq!(
            loaded.upsert_prompt(p.clone()).unwrap_err(),
            errors::TOO_MANY_VARIABLE_OPTIONS
        );
        fs::write(f.path().join(BACKUP_FILE), bare).unwrap();
        let restored = loaded.restore_auto_backup().unwrap();
        assert_eq!(find(&restored, &p.id).variables[0].options.len(), 201);

        let deleted = loaded
            .delete_prompts(std::slice::from_ref(&p.id))
            .unwrap()
            .deleted;
        let mut forged = deleted.clone();
        forged[0].variables[0].options.push("forged".into());
        assert_eq!(loaded.restore_prompts(forged).unwrap_err(), BATCH_CONFLICT);
        let mut unreceipted = deleted.clone();
        unreceipted[0].id = "never-deleted".into();
        assert_eq!(
            loaded.restore_prompts(unreceipted).unwrap_err(),
            errors::TOO_MANY_VARIABLE_OPTIONS
        );
        let restored = loaded.restore_prompts(deleted).unwrap();
        assert_eq!(find(&restored, &p.id).variables[0].options.len(), 201);

        let mut shorter = find(&restored, &p.id).clone();
        shorter.variables[0].options.pop();
        loaded.upsert_prompt(shorter).unwrap();
        let revision = loaded.list_prompt_revisions(&p.id).unwrap().remove(0);
        for selected in [false, true] {
            if selected {
                loaded
                    .export_selected(&out, std::slice::from_ref(&p.id))
                    .unwrap();
            } else {
                loaded.export_to(&out).unwrap();
            }
            let bytes = fs::read(&out).unwrap();
            let mut json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(json["preserveLegacyVariableOptions"], true);
            assert_eq!(
                parse_import_document(&bytes).unwrap().revisions[&p.id][0].variables[0]
                    .options
                    .len(),
                201
            );
            json.as_object_mut()
                .unwrap()
                .remove("preserveLegacyVariableOptions");
            assert!(parse_import_document(&serde_json::to_vec(&json).unwrap()).is_err());
        }
        let restored = loaded
            .restore_prompt_revision(&p.id, &revision.id, None)
            .unwrap();
        assert_eq!(restored.variables[0].options, p.variables[0].options);

        let mut invalid: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        invalid["prompts"][0]["variables"][0]["options"][0] =
            "x".repeat(IMPORT_MAX_TEXT_CHARS + 1).into();
        assert!(parse_import(&serde_json::to_vec(&invalid).unwrap()).is_err());
    }

    #[test]
    fn normal_edit_and_revision_restore_evict_orphans_before_live_edits() {
        for restore in [false, true] {
            let mut f = Fixture::new();
            let cat = f.first_category();
            let mut target = f.add_prompt(&cat);
            let mut live = f.add_prompt(&cat);
            let mut orphan = f.add_prompt(&cat);
            let keep = f.add_prompt(&cat);
            f.store
                .bulk_prompts(
                    &[keep.id, orphan.id.clone()],
                    crate::model::BulkAction::Merge,
                    None,
                )
                .unwrap();
            target.template = "x".repeat(60_000);
            let target = f.store.upsert_prompt(target).unwrap();
            let revision = f.store.list_prompt_revisions(&target.id).unwrap().remove(0);
            let mut history = f.store.history_for_update().unwrap();
            for (prompt, time) in [(&mut live, 1), (&mut orphan, 99)] {
                prompt.template = "🙂".repeat(81_500);
                for _ in 0..8 {
                    history.push_snapshot(prompt, time).unwrap();
                }
            }
            let bytes = history.metadata_bytes(None).unwrap();
            assert!(bytes.len() + target.template.len() > revisions::MAX_REVISIONS_FILE_BYTES);
            fs::write(f.path().join(revisions::REVISIONS_FILE), bytes).unwrap();
            if restore {
                f.store
                    .restore_prompt_revision(&target.id, &revision.id, None)
                    .unwrap();
            } else {
                f.store
                    .upsert_prompt(Prompt {
                        title: "ordinary edit".into(),
                        ..target
                    })
                    .unwrap();
            }
            assert_eq!(f.store.list_prompt_revisions(&live.id).unwrap().len(), 8);
            assert!(
                f.store
                    .list_prompt_revisions(&orphan.id)
                    .unwrap()
                    .is_empty()
            );
        }
    }

    #[test]
    fn variable_options_limit_and_noop_bulk_tags_preserve_updated_at() {
        let mut f = Fixture::new();
        let cat = f.first_category();
        let mut p = draft(&cat);
        p.template = "{{pick}}".into();
        p.variables = vec![crate::model::VariableSpec {
            name: "pick".into(),
            kind: crate::model::VariableKind::Select,
            options: (0..=IMPORT_MAX_VARIABLE_OPTIONS)
                .map(|i| format!("opt-{i}"))
                .collect(),
            ..Default::default()
        }];
        assert_eq!(
            f.store.upsert_prompt(p),
            Err(errors::TOO_MANY_VARIABLE_OPTIONS.into())
        );

        let saved = f.add_prompt(&cat);
        let original_updated = saved.updated_at;
        f.tick(100);
        // Adding empty / already-present tags must not touch updated_at.
        f.store
            .bulk_prompts(
                std::slice::from_ref(&saved.id),
                crate::model::BulkAction::AddTags {
                    tags: vec!["".into(), "   ".into()],
                },
                None,
            )
            .unwrap();
        assert_eq!(
            find(f.store.library(), &saved.id).updated_at,
            original_updated
        );
    }
}
