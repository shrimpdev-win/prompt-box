//! One-time, conservative replacement of the retired bundled catalog.
//! The store owns backup + atomic persistence; this module only plans changes.
use crate::model::{Library, Prompt};
use crate::{seed, text::fold_key};
use std::collections::{HashMap, HashSet};

pub const REVISION: u32 = 3;
const LEGACY: &str = include_str!("../../src/lib/legacy-catalog.json");

pub fn fingerprint(p: &Prompt) -> String {
    fingerprint_in_category(p, &p.category_id)
}

pub(crate) fn fingerprint_in_category(p: &Prompt, category_id: &str) -> String {
    let fields = serde_json::json!([
        p.title,
        p.description,
        p.usage_note,
        category_id,
        p.tags,
        p.template,
        p.variables
            .iter()
            .map(|v| {
                let mut fields = vec![
                    serde_json::json!(v.name),
                    serde_json::json!(v.kind.as_str()),
                    serde_json::json!(v.options),
                    serde_json::json!(v.default_value),
                    serde_json::json!(v.description),
                ];
                if !v.remember_last_input {
                    fields.push(serde_json::json!(false));
                }
                fields
            })
            .collect::<Vec<_>>()
    ]);
    let bytes = serde_json::to_vec(&fields).expect("editable fields serialize");
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in bytes {
        hash = (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

pub fn plan(library: &Library, now: i64) -> Option<Library> {
    if library.catalog_revision >= REVISION {
        return None;
    }
    let legacy: HashMap<String, String> = serde_json::from_str(LEGACY).ok()?;
    if !library.prompts.iter().any(|p| legacy.contains_key(&p.id)) {
        return None;
    }
    let seed = seed::parse_seed().ok()?;
    let mut next = library.clone();
    next.prompts
        .retain(|p| p.updated_at != 0 || legacy.get(&p.id) != Some(&fingerprint(p)));
    let mut categories = HashMap::new();
    for category in seed.categories {
        let existing = next
            .categories
            .iter()
            .find(|c| c.id == category.id)
            .or_else(|| {
                next.categories
                    .iter()
                    .find(|c| fold_key(&c.name) == fold_key(&category.name))
            });
        let id = if let Some(found) = existing {
            found.id.clone()
        } else {
            let mut added = category.clone();
            added.order = next.categories.len() as i64;
            next.categories.push(added);
            category.id.clone()
        };
        categories.insert(category.id, id);
    }
    let ids: HashSet<String> = next.prompts.iter().map(|p| p.id.clone()).collect();
    for mut prompt in seed.prompts {
        if ids.contains(&prompt.id) {
            continue;
        }
        prompt.category_id = categories[&prompt.category_id].clone();
        prompt.created_at = now;
        next.prompts.push(prompt);
    }
    next.catalog_revision = REVISION;
    Some(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn legacy() -> Library {
        serde_json::from_str(include_str!("../../e2e/fixtures/legacy-library.json")).unwrap()
    }

    #[test]
    fn upgrades_revision_two_preserving_edits_and_both_backup_generations() {
        use crate::store::{LIBRARY_FILE, LibraryStore};
        let mut old: Library =
            serde_json::from_str(include_str!("../../e2e/fixtures/catalog-v2-library.json"))
                .unwrap();
        let prints: HashMap<String, String> = serde_json::from_str(LEGACY).unwrap();
        for prompt in &old.prompts {
            assert_eq!(prints[&prompt.id], fingerprint(prompt));
        }
        let next = plan(&old, 100).unwrap();
        assert_eq!(next.prompts.len(), 40);
        assert_eq!(
            next.catalog_revision,
            seed::parse_seed().unwrap().catalog_revision
        );
        old.prompts[0].template.push_str("\n내 프로젝트 규칙");
        old.prompts[0].use_count = 7;
        old.prompts[0].last_used_at = Some(99);
        let raw = serde_json::to_vec(&old).unwrap();
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(LIBRARY_FILE), &raw).unwrap();
        let previous_backup = dir.path().join("library.before-catalog-v2-10-0.json");
        std::fs::write(&previous_backup, b"previous backup").unwrap();
        let store = LibraryStore::open_with_clock(dir.path(), Box::new(|| 100));
        assert_eq!(store.library().catalog_revision, REVISION);
        assert_eq!(store.library().prompts.len(), 41);
        assert_eq!(store.library().prompts[0], old.prompts[0]);
        assert!(
            !store
                .library()
                .prompts
                .iter()
                .any(|p| p.id == old.prompts[1].id)
        );
        assert_eq!(store.library().settings, old.settings);
        let backup = &store.status().preserved_files[0];
        assert_eq!(std::fs::read(backup).unwrap(), raw);
        assert!(store.export_to(std::path::Path::new(backup)).is_err());
        assert!(store.export_to(&previous_backup).is_err());
        assert_eq!(std::fs::read(previous_backup).unwrap(), b"previous backup");
        let reopened = LibraryStore::open_with_clock(dir.path(), Box::new(|| 200));
        assert_eq!(reopened.library(), store.library());
    }

    #[test]
    fn recognizes_shared_fingerprint_and_replaces_all_untouched_entries_once() {
        let mut old = legacy();
        let prints: HashMap<String, String> = serde_json::from_str(LEGACY).unwrap();
        assert_eq!(prints[&old.prompts[0].id], fingerprint(&old.prompts[0]));
        old.prompts[0].use_count = 9;
        old.prompts[0].favorite = false;
        let next = plan(&old, 1234).unwrap();
        assert_eq!(
            next.prompts.len(),
            seed::parse_seed().unwrap().prompts.len()
        );
        assert!(next.prompts.iter().all(|p| p.created_at == 1234));
        assert_eq!(next.settings, old.settings);
        assert!(plan(&next, 5678).is_none());
    }

    #[test]
    fn preserves_customized_entries_and_new_id_collisions() {
        let mut old = legacy();
        old.prompts[0].template.push_str(" 직접 수정"); // even with updatedAt = 0
        let mut collision = old.prompts[0].clone();
        collision.id = "pb3-dev-00".into();
        old.prompts.push(collision.clone());
        let next = plan(&old, 100).unwrap();
        assert_eq!(next.prompts[0], old.prompts[0]);
        assert_eq!(
            next.prompts.iter().find(|p| p.id == collision.id),
            Some(&collision)
        );
    }

    #[test]
    fn leaves_empty_personal_and_future_libraries_alone() {
        let mut old = legacy();
        old.catalog_revision = 99;
        assert!(plan(&old, 1).is_none());
        old.catalog_revision = 0;
        old.prompts[0].id = "personal".into();
        assert!(plan(&old, 1).is_none());
        old.prompts.clear();
        assert!(plan(&old, 1).is_none());
    }

    #[test]
    fn store_backs_up_original_bytes_and_never_readds_deleted_new_prompts() {
        use crate::store::{LIBRARY_FILE, LibraryStore};
        let dir = tempfile::tempdir().unwrap();
        let raw = include_bytes!("../../e2e/fixtures/legacy-library.json");
        std::fs::write(dir.path().join(LIBRARY_FILE), raw).unwrap();
        let mut store = LibraryStore::open_with_clock(dir.path(), Box::new(|| 123));
        assert_eq!(store.library().catalog_revision, REVISION);
        assert_eq!(store.status().preserved_files.len(), 1);
        let backup = &store.status().preserved_files[0];
        assert_eq!(std::fs::read(backup).unwrap(), raw);
        assert!(store.export_to(std::path::Path::new(backup)).is_err());
        store.delete_prompt("pb3-dev-00").unwrap();
        let reopened = LibraryStore::open_with_clock(dir.path(), Box::new(|| 456));
        assert_eq!(reopened.library(), store.library());
        assert!(reopened.status().preserved_files.is_empty());
    }

    #[test]
    fn failed_persistence_preserves_disk_and_memory_and_retries_later() {
        use crate::store::{LIBRARY_FILE, LibraryStore, TMP_FILE};
        let dir = tempfile::tempdir().unwrap();
        let raw = include_bytes!("../../e2e/fixtures/legacy-library.json");
        std::fs::write(dir.path().join(LIBRARY_FILE), raw).unwrap();
        // A directory at the temp-file path deterministically prevents saving.
        std::fs::create_dir(dir.path().join(TMP_FILE)).unwrap();
        let store = LibraryStore::open_with_clock(dir.path(), Box::new(|| 123));
        assert_eq!(store.library(), &legacy());
        assert_eq!(std::fs::read(dir.path().join(LIBRARY_FILE)).unwrap(), raw);
        assert_eq!(store.status().mode, crate::model::StoreMode::ReadOnly);
        std::fs::remove_dir(dir.path().join(TMP_FILE)).unwrap();
        let reopened = LibraryStore::open_with_clock(dir.path(), Box::new(|| 123));
        assert_eq!(reopened.library().catalog_revision, REVISION);
        assert!(
            dir.path()
                .join("library.before-catalog-v3-123-0.json")
                .is_file()
        );
        assert!(
            dir.path()
                .join("library.before-catalog-v3-123-1.json")
                .is_file()
        );
    }
}
