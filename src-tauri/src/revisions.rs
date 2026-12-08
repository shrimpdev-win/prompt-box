//! Local edit history. Callers serialize access with the existing library store mutex.
use std::cmp::Reverse;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::model::{Prompt, VariableSpec};
use crate::store::{
    BATCH_CONFLICT, file_fingerprint, keep_aside, new_id, now_ms, read_at_most, replace_file,
};

pub const REVISIONS_FILE: &str = "revisions.json";
pub const RESET_PENDING_FILE: &str = "revisions.json.reset-pending";
pub const CORRUPT_PREFIX: &str = "revisions.corrupt";
const MAX_DATE: i64 = 8_640_000_000_000_000;
pub const MAX_REVISIONS_PER_PROMPT: usize = 10;
pub const MAX_REVISIONS_FILE_BYTES: usize = 5 * 1024 * 1024;
const READ_ERROR: &str = "버전 기록을 불러오지 못했어요";
const WRITE_ERROR: &str = "이전 버전 기록을 저장하지 못했어요.";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptRevision {
    pub id: String,
    pub prompt_id: String,
    pub saved_at: i64,
    pub title: String,
    pub description: String,
    pub usage_note: String,
    pub category_id: String,
    pub tags: Vec<String>,
    pub template: String,
    pub variables: Vec<VariableSpec>,
}

pub fn editable_fields_differ(a: &Prompt, b: &Prompt) -> bool {
    a.title != b.title
        || a.description != b.description
        || a.usage_note != b.usage_note
        || a.category_id != b.category_id
        || a.tags != b.tags
        || a.template != b.template
        || a.variables != b.variables
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct History {
    version: u32,
    by_prompt: BTreeMap<String, Vec<PromptRevision>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    id_epochs: BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    deleted_epochs: BTreeMap<String, (u64, String)>,
    // The undo IPC carries the deleted Prompt. Identical outstanding snapshots
    // from different generations cannot identify which deletion was requested.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    retired_deletions: BTreeMap<String, BTreeSet<String>>,
}

impl History {
    pub(super) fn empty() -> Self {
        Self {
            version: 1,
            by_prompt: BTreeMap::new(),
            id_epochs: BTreeMap::new(),
            deleted_epochs: BTreeMap::new(),
            retired_deletions: BTreeMap::new(),
        }
    }

    pub(super) fn load(dir: &Path, preserved: &mut Vec<PathBuf>) -> Result<Self, String> {
        let path = dir.join(REVISIONS_FILE);
        let history = match read_at_most(&path, MAX_REVISIONS_FILE_BYTES as u64) {
            Ok(bytes) => bytes.and_then(|b| serde_json::from_slice::<Self>(&b).ok()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Self::empty()),
            Err(_) => return Err(READ_ERROR.into()),
        };
        let Some(mut history) = history.filter(|h| h.version == 1) else {
            preserved.push(keep_aside(&path, CORRUPT_PREFIX, now_ms())?);
            return Ok(Self::empty());
        };
        for (id, entries) in &mut history.by_prompt {
            // An ambiguous ID cannot safely identify either version for restore.
            let mut seen = HashSet::new();
            let mut duplicates = HashSet::new();
            for entry in entries.iter() {
                if !seen.insert(&entry.id) {
                    duplicates.insert(entry.id.clone());
                }
            }
            entries.retain(|r| {
                r.prompt_id == *id
                    && !r.id.is_empty()
                    && !duplicates.contains(&r.id)
                    && (-MAX_DATE..=MAX_DATE).contains(&r.saved_at)
            });
            entries.truncate(MAX_REVISIONS_PER_PROMPT);
        }
        Ok(history)
    }

    pub(super) fn start_generation(&mut self, id: &str) -> Result<(), String> {
        let epoch = self.id_epochs.entry(id.into()).or_default();
        *epoch = epoch.checked_add(1).ok_or(WRITE_ERROR)?;
        self.by_prompt.remove(id);
        if let Some((_, fingerprint)) = self.deleted_epochs.remove(id) {
            self.retired_deletions
                .entry(id.into())
                .or_default()
                .insert(fingerprint);
        }
        Ok(())
    }

    fn deletion_key(&self, prompt: &Prompt) -> Result<(u64, String), String> {
        let epoch = self.id_epochs.get(&prompt.id).copied().unwrap_or(0);
        let bytes = serde_json::to_vec(prompt).map_err(|_| WRITE_ERROR)?;
        Ok((epoch, format!("{:016x}", file_fingerprint(&bytes))))
    }

    pub(super) fn record_deletion(&mut self, prompt: &Prompt) -> Result<(), String> {
        self.deleted_epochs
            .insert(prompt.id.clone(), self.deletion_key(prompt)?);
        Ok(())
    }

    pub(super) fn consume_deletion(&mut self, prompt: &Prompt) -> Result<bool, String> {
        let key = self.deletion_key(prompt)?;
        if self.deleted_epochs.get(&prompt.id) == Some(&key)
            && !self
                .retired_deletions
                .get(&prompt.id)
                .is_some_and(|old| old.contains(&key.1))
        {
            self.deleted_epochs.remove(&prompt.id);
            return Ok(true);
        }
        if key.0 == 0
            && !self.deleted_epochs.contains_key(&prompt.id)
            && self.by_prompt.get(&prompt.id).is_none_or(Vec::is_empty)
        {
            return Ok(false);
        }
        Err(BATCH_CONFLICT.into())
    }

    pub(super) fn push_snapshot(
        &mut self,
        previous: &Prompt,
        saved_at: i64,
    ) -> Result<String, String> {
        if !(-MAX_DATE..=MAX_DATE).contains(&saved_at) {
            return Err(WRITE_ERROR.into());
        }
        let id = new_id();
        let revision = PromptRevision {
            id: id.clone(),
            prompt_id: previous.id.clone(),
            saved_at,
            title: previous.title.clone(),
            description: previous.description.clone(),
            usage_note: previous.usage_note.clone(),
            category_id: previous.category_id.clone(),
            tags: previous.tags.clone(),
            template: previous.template.clone(),
            variables: previous.variables.clone(),
        };
        let entries = self.by_prompt.entry(previous.id.clone()).or_default();
        entries.insert(0, revision);
        entries.truncate(MAX_REVISIONS_PER_PROMPT);
        Ok(id)
    }

    pub(super) fn export_map(&self, ids: &HashSet<&str>) -> BTreeMap<String, Vec<PromptRevision>> {
        self.by_prompt
            .iter()
            .filter(|(id, entries)| !entries.is_empty() && ids.contains(id.as_str()))
            .map(|(id, entries)| (id.clone(), entries.clone()))
            .collect()
    }

    pub(super) fn merge_imported(
        &mut self,
        imported: BTreeMap<String, Vec<PromptRevision>>,
        allowed_ids: &HashSet<&str>,
    ) {
        for (id, mut entries) in imported {
            if !allowed_ids.contains(id.as_str()) {
                continue;
            }
            sanitize_entries(&id, &mut entries);
            if !entries.is_empty() {
                self.by_prompt.entry(id).or_insert(entries);
            }
        }
    }

    pub(super) fn from_imported(
        imported: BTreeMap<String, Vec<PromptRevision>>,
        live_ids: &HashSet<&str>,
    ) -> Self {
        let mut history = Self::empty();
        history.merge_imported(imported, live_ids);
        history
    }

    pub(super) fn metadata_bytes(
        &mut self,
        live_ids: Option<&HashSet<&str>>,
    ) -> Result<Vec<u8>, String> {
        self.evict_to_limit(live_ids, None)
    }

    pub(super) fn clear_snapshots(mut self, dir: &Path) -> Result<(), String> {
        if self.by_prompt.is_empty() {
            return Ok(());
        }
        // Legacy sidecars may have snapshots without an explicit generation.
        // Preserve their stale-undo guard when removing the last snapshot.
        for (id, entries) in &self.by_prompt {
            if !entries.is_empty() && self.id_epochs.get(id).copied().unwrap_or(0) == 0 {
                self.id_epochs.insert(id.clone(), 1);
                if let Some((epoch @ 0, _)) = self.deleted_epochs.get_mut(id) {
                    *epoch = 1;
                }
            }
        }
        self.by_prompt.clear();
        let bytes = serde_json::to_vec(&self).map_err(|_| WRITE_ERROR)?;
        if bytes.len() > MAX_REVISIONS_FILE_BYTES {
            return Err(WRITE_ERROR.into());
        }
        replace_file(&dir.join(REVISIONS_FILE), &bytes).map_err(|_| WRITE_ERROR.into())
    }

    pub(super) fn encode_with_protect(
        &mut self,
        live_ids: Option<&HashSet<&str>>,
        prompt_id: &str,
        new_id: &str,
    ) -> Result<Vec<u8>, String> {
        self.evict_to_limit(live_ids, Some((prompt_id, new_id)))
    }

    fn evict_to_limit(
        &mut self,
        live_ids: Option<&HashSet<&str>>,
        protect: Option<(&str, &str)>,
    ) -> Result<Vec<u8>, String> {
        let bytes = serde_json::to_vec(self).map_err(|_| WRITE_ERROR)?;
        if bytes.len() <= MAX_REVISIONS_FILE_BYTES {
            return Ok(bytes);
        }
        drop(bytes);

        // First drop orphaned revision histories whose prompts are neither live nor pending undo.
        if let Some(live) = live_ids {
            let protected_prompt = protect.map(|(p, _)| p);
            self.by_prompt.retain(|id, _| {
                live.contains(id.as_str())
                    || self.deleted_epochs.contains_key(id)
                    || protected_prompt == Some(id.as_str())
            });
            let bytes = serde_json::to_vec(self).map_err(|_| WRITE_ERROR)?;
            if bytes.len() <= MAX_REVISIONS_FILE_BYTES {
                return Ok(bytes);
            }
            drop(bytes);
        }

        let bytes = serde_json::to_vec(self).map_err(|_| WRITE_ERROR)?;
        let mut size = bytes.len();
        drop(bytes);

        // Evict orphaned and other prompts' oldest edits before touching the protected prompt.
        let (protected_prompt, protected_rev) = protect.unwrap_or(("", ""));
        let mut candidates = Vec::new();
        for (key, entries) in &self.by_prompt {
            let is_live = live_ids.is_none_or(|live| live.contains(key.as_str()));
            for (i, entry) in entries.iter().enumerate().rev() {
                if protect.is_none() || entry.id != protected_rev {
                    candidates.push((
                        protect.is_some() && key == protected_prompt,
                        is_live,
                        entry.saved_at,
                        Reverse(i),
                        key.clone(),
                        entry.id.clone(),
                    ));
                }
            }
        }
        candidates.sort_unstable();
        for (_, _, _, _, key, id) in candidates {
            let groups = self.by_prompt.len();
            let entries = self.by_prompt.get_mut(&key).ok_or(WRITE_ERROR)?;
            let index = entries.iter().position(|r| r.id == id).ok_or(WRITE_ERROR)?;
            size = size.saturating_sub(
                serde_json::to_vec(&entries.remove(index))
                    .map_err(|_| WRITE_ERROR)?
                    .len(),
            );
            if entries.is_empty() {
                self.by_prompt.remove(&key);
                size = size.saturating_sub(
                    serde_json::to_vec(&key).map_err(|_| WRITE_ERROR)?.len()
                        + 3
                        + usize::from(groups > 1),
                );
            } else {
                size = size.saturating_sub(1);
            }
            if size <= MAX_REVISIONS_FILE_BYTES {
                let exact = serde_json::to_vec(self).map_err(|_| WRITE_ERROR)?;
                if exact.len() <= MAX_REVISIONS_FILE_BYTES {
                    return Ok(exact);
                }
                size = exact.len();
            }
        }

        // Metadata-only saves must never deadlock CRUD even if retired tombstones grew large.
        if protect.is_none() && !self.retired_deletions.is_empty() {
            self.retired_deletions.clear();
            let bytes = serde_json::to_vec(self).map_err(|_| WRITE_ERROR)?;
            if bytes.len() <= MAX_REVISIONS_FILE_BYTES {
                return Ok(bytes);
            }
        }
        Err(WRITE_ERROR.into())
    }
}

fn sanitize_entries(prompt_id: &str, entries: &mut Vec<PromptRevision>) {
    let mut seen = HashSet::new();
    let mut duplicates = HashSet::new();
    for entry in entries.iter() {
        if !seen.insert(&entry.id) {
            duplicates.insert(entry.id.clone());
        }
    }
    entries.retain(|r| {
        r.prompt_id == prompt_id
            && !r.id.is_empty()
            && !duplicates.contains(&r.id)
            && (-MAX_DATE..=MAX_DATE).contains(&r.saved_at)
    });
    entries.truncate(MAX_REVISIONS_PER_PROMPT);
}

/// Read the active sidecar without quarantining it during an unrelated library save.
pub(super) fn backup_revisions(
    dir: &Path,
    live: &HashSet<&str>,
) -> io::Result<BTreeMap<String, Vec<PromptRevision>>> {
    if dir.join(RESET_PENDING_FILE).try_exists()? {
        return Ok(BTreeMap::new());
    }
    let bytes = match read_at_most(&dir.join(REVISIONS_FILE), MAX_REVISIONS_FILE_BYTES as u64) {
        Ok(Some(bytes)) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Ok(None) => return Err(io::ErrorKind::InvalidData.into()),
        Err(e) => return Err(e),
    };
    let history: History = serde_json::from_slice(&bytes).map_err(io::Error::other)?;
    if history.version != 1 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(history.export_map(live))
}

pub fn export_revisions(dir: &Path, ids: &HashSet<&str>) -> BTreeMap<String, Vec<PromptRevision>> {
    if dir.join(RESET_PENDING_FILE).try_exists().unwrap_or(true) {
        return BTreeMap::new();
    }
    let mut ignored = Vec::new();
    History::load(dir, &mut ignored)
        .map(|h| h.export_map(ids))
        .unwrap_or_default()
}

pub fn list(
    dir: &Path,
    prompt_id: &str,
    preserved: &mut Vec<PathBuf>,
) -> Result<Vec<PromptRevision>, String> {
    if dir
        .join(RESET_PENDING_FILE)
        .try_exists()
        .map_err(|_| READ_ERROR)?
    {
        return Ok(Vec::new());
    }
    let mut entries = History::load(dir, preserved)?
        .by_prompt
        .remove(prompt_id)
        .unwrap_or_default();
    // The disk order records insertion order. Sort only the returned view.
    entries.sort_by_key(|r| Reverse(r.saved_at));
    Ok(entries)
}

pub fn record_snapshot(
    dir: &Path,
    previous: &Prompt,
    saved_at: i64,
    live_ids: &HashSet<&str>,
    preserved: &mut Vec<PathBuf>,
) -> Result<(), String> {
    let bytes = snapshot_bytes(dir, previous, saved_at, live_ids, preserved)?;
    replace_file(&dir.join(REVISIONS_FILE), &bytes).map_err(|_| WRITE_ERROR.into())
}

pub fn snapshot_bytes(
    dir: &Path,
    previous: &Prompt,
    saved_at: i64,
    live_ids: &HashSet<&str>,
    preserved: &mut Vec<PathBuf>,
) -> Result<Vec<u8>, String> {
    if !(-MAX_DATE..=MAX_DATE).contains(&saved_at) {
        return Err(WRITE_ERROR.into());
    }
    if dir
        .join(RESET_PENDING_FILE)
        .try_exists()
        .map_err(|_| WRITE_ERROR)?
    {
        remove_if_present(&dir.join(REVISIONS_FILE)).map_err(|_| WRITE_ERROR)?;
        remove_if_present(&dir.join(RESET_PENDING_FILE)).map_err(|_| WRITE_ERROR)?;
    }
    let mut history = History::load(dir, preserved).map_err(|_| WRITE_ERROR)?;
    let id = history.push_snapshot(previous, saved_at)?;
    history.encode_with_protect(Some(live_ids), &previous.id, &id)
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub fn clear_all(dir: &Path) -> Result<(), String> {
    let marker = dir.join(RESET_PENDING_FILE);
    if remove_if_present(&dir.join(REVISIONS_FILE)).is_err() {
        // The primary library has already changed. A locked sidecar must not expose
        // the previous generation after a restart, even when prompt IDs are reused.
        replace_file(&marker, b"").map_err(|_| WRITE_ERROR)?;
        return Ok(());
    }
    remove_if_present(&marker).map_err(|_| WRITE_ERROR.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn clearing_legacy_snapshots_keeps_undo_receipt_single_use() {
        let dir = tempdir().unwrap();
        let prompt = Prompt {
            id: "legacy".into(),
            ..Prompt::default()
        };
        let mut history = History::empty();
        history.push_snapshot(&prompt, 1).unwrap();
        history.record_deletion(&prompt).unwrap();
        history.clear_snapshots(dir.path()).unwrap();
        let mut reopened = History::load(dir.path(), &mut Vec::new()).unwrap();
        assert!(reopened.by_prompt.is_empty());
        assert_eq!(reopened.consume_deletion(&prompt), Ok(true));
        assert_eq!(
            reopened.consume_deletion(&prompt),
            Err(BATCH_CONFLICT.into())
        );
    }

    #[test]
    fn size_limit_evicts_oldest_other_prompt_before_the_current_prompt() {
        let dir = tempdir().unwrap();
        let path = dir.path();
        let snapshot = |id: &str, bytes, at| {
            record_snapshot(
                path,
                &Prompt {
                    id: id.into(),
                    template: "x".repeat(bytes),
                    ..Prompt::default()
                },
                at,
                &HashSet::from(["current", "old", "recent", "oversize"]),
                &mut Vec::new(),
            )
        };
        let mib = 1024 * 1024;
        snapshot("current", mib, 1).unwrap();
        snapshot("old", 2 * mib, 2).unwrap();
        snapshot("recent", mib, 3).unwrap();
        snapshot("current", 2 * mib - 4096, 4).unwrap();
        assert!(list(path, "old", &mut Vec::new()).unwrap().is_empty());
        assert_eq!(list(path, "recent", &mut Vec::new()).unwrap().len(), 1);
        assert_eq!(list(path, "current", &mut Vec::new()).unwrap().len(), 2);
        let file = path.join(REVISIONS_FILE);
        let before = fs::read(&file).unwrap();
        assert!(before.len() <= MAX_REVISIONS_FILE_BYTES);
        assert!(snapshot("oversize", MAX_REVISIONS_FILE_BYTES, 5).is_err());
        assert_eq!(fs::read(file).unwrap(), before);
    }

    #[test]
    fn missing_corrupt_and_oversized_history_are_distinct() {
        let dir = tempdir().unwrap();
        let file = dir.path().join(REVISIONS_FILE);
        let mut kept = Vec::new();
        assert_eq!(list(dir.path(), "p", &mut kept).unwrap(), []);
        assert!(kept.is_empty());
        for invalid in [b"{".as_slice(), br#"{"version":2,"byPrompt":{}}"#] {
            fs::write(&file, invalid).unwrap();
            assert!(list(dir.path(), "p", &mut kept).unwrap().is_empty());
            assert_eq!(fs::read(kept.last().unwrap()).unwrap(), invalid);
            assert!(!file.exists());
        }
        fs::File::create(&file)
            .unwrap()
            .set_len(MAX_REVISIONS_FILE_BYTES as u64 + 1)
            .unwrap();
        assert!(list(dir.path(), "p", &mut kept).unwrap().is_empty());
        assert_eq!(kept.len(), 3);
        assert_eq!(
            fs::metadata(&kept[2]).unwrap().len(),
            MAX_REVISIONS_FILE_BYTES as u64 + 1
        );
    }

    #[test]
    fn keeps_latest_ten_after_clock_rollback_and_newest_first_for_ties() {
        let dir = tempdir().unwrap();
        let mut kept = Vec::new();
        let mut p = Prompt {
            id: "p".into(),
            ..Default::default()
        };
        for at in 1..=10 {
            record_snapshot(
                dir.path(),
                &p,
                at,
                &HashSet::from([p.id.as_str()]),
                &mut kept,
            )
            .unwrap();
        }
        let before = list(dir.path(), "p", &mut kept).unwrap();
        record_snapshot(
            dir.path(),
            &p,
            0,
            &HashSet::from([p.id.as_str()]),
            &mut kept,
        )
        .unwrap();
        let after_rollback = list(dir.path(), "p", &mut kept).unwrap();
        assert_eq!(after_rollback[..9], before[..9]);
        assert_eq!(after_rollback[9].saved_at, 0);
        p.title = "newest".into();
        record_snapshot(
            dir.path(),
            &p,
            10,
            &HashSet::from([p.id.as_str()]),
            &mut kept,
        )
        .unwrap();
        let after = list(dir.path(), "p", &mut kept).unwrap();
        assert_eq!(after[0].title, "newest");
        assert_eq!(after[1..9], before[..8]);
        assert_eq!(after[9], after_rollback[9]);
    }

    #[test]
    fn excludes_ambiguous_ids_and_dates_outside_webview_range() {
        let dir = tempdir().unwrap();
        let mut kept = Vec::new();
        let p = Prompt {
            id: "p".into(),
            ..Default::default()
        };
        record_snapshot(
            dir.path(),
            &p,
            MAX_DATE,
            &HashSet::from([p.id.as_str()]),
            &mut kept,
        )
        .unwrap();
        let good = list(dir.path(), "p", &mut kept).unwrap().remove(0);
        let copy = |id: &str, saved_at| PromptRevision {
            id: id.into(),
            saved_at,
            ..good.clone()
        };
        let mut history = History::empty();
        history.by_prompt.insert(
            p.id.clone(),
            vec![
                good.clone(),
                copy("dup", 1),
                copy("dup", 2),
                copy("future", MAX_DATE + 1),
                copy("past", -MAX_DATE - 1),
                copy("old", -MAX_DATE),
            ],
        );
        fs::write(
            dir.path().join(REVISIONS_FILE),
            serde_json::to_vec(&history).unwrap(),
        )
        .unwrap();
        assert_eq!(
            list(dir.path(), "p", &mut kept).unwrap(),
            vec![good.clone(), copy("old", -MAX_DATE)]
        );
        assert!(kept.is_empty());
    }
}
