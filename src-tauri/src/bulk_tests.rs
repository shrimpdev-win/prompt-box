use crate::{
    model::BulkAction,
    store::{BACKUP_FILE, LIBRARY_FILE, LibraryStore, TMP_FILE},
};
use std::fs;

#[test]
fn exports_cannot_replace_the_live_library_or_automatic_recovery_files() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = LibraryStore::open(dir.path());
    let id = store.library().prompts[0].id.clone();
    store.record_prompt_use(&id).unwrap();
    fs::write(dir.path().join(TMP_FILE), b"pending").unwrap();
    for name in [LIBRARY_FILE, BACKUP_FILE, TMP_FILE] {
        let file = dir.path().join(name);
        let original = fs::read(&file).unwrap();
        assert!(store.export_to(&file).unwrap_err().contains("다른 파일"));
        assert!(
            store
                .export_selected(&file, std::slice::from_ref(&id))
                .is_err()
        );
        #[cfg(windows)]
        assert!(
            store
                .export_to(&dir.path().join(name.to_uppercase()))
                .is_err()
        );
        assert_eq!(fs::read(&file).unwrap(), original);
    }
    let exported = dir.path().join("selected-backup.json");
    store.export_selected(&exported, &[id]).unwrap();
    assert_eq!(serde_json::from_slice::<serde_json::Value>(&fs::read(exported).unwrap()).unwrap()["prompts"].as_array().unwrap().len(), 1);
}

#[test]
fn batch_is_one_write_and_a_stale_id_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = LibraryStore::open(dir.path());
    let original = fs::read(dir.path().join(LIBRARY_FILE)).unwrap();
    let ids = store
        .library()
        .prompts
        .iter()
        .take(3)
        .map(|p| p.id.clone())
        .collect::<Vec<_>>();
    let category_id = store.library().categories[1].id.clone();
    let saved = store
        .bulk_prompts(
            &ids,
            BulkAction::Move {
                category_id: category_id.clone(),
            },
            None,
        )
        .unwrap();
    assert!(
        saved
            .prompts
            .iter()
            .filter(|p| ids.contains(&p.id))
            .all(|p| p.category_id == category_id)
    );
    assert_eq!(fs::read(dir.path().join(BACKUP_FILE)).unwrap(), original);
    let before = fs::read(dir.path().join(LIBRARY_FILE)).unwrap();
    assert!(
        store
            .bulk_prompts(
                &[ids[0].clone(), "missing".into()],
                BulkAction::Delete,
                None
            )
            .is_err()
    );
    assert_eq!(fs::read(dir.path().join(LIBRARY_FILE)).unwrap(), before);
    assert_eq!(
        serde_json::to_value(store.library()).unwrap(),
        serde_json::to_value(saved).unwrap()
    );
}

#[test]
fn failed_bulk_save_keeps_every_prompt_in_memory_and_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = LibraryStore::open(dir.path());
    let original = fs::read(dir.path().join(LIBRARY_FILE)).unwrap();
    let memory = serde_json::to_value(store.library()).unwrap();
    let ids = store
        .library()
        .prompts
        .iter()
        .take(2)
        .map(|p| p.id.clone())
        .collect::<Vec<_>>();
    fs::create_dir(dir.path().join(TMP_FILE)).unwrap();
    assert!(store.bulk_prompts(&ids, BulkAction::Delete, None).is_err());
    assert_eq!(fs::read(dir.path().join(LIBRARY_FILE)).unwrap(), original);
    assert_eq!(serde_json::to_value(store.library()).unwrap(), memory);
}

#[test]
fn guarded_delete_and_merge_check_the_entire_batch_before_writing() {
    use crate::revisions::REVISIONS_FILE;
    let dir = tempfile::tempdir().unwrap();
    let mut store = LibraryStore::open(dir.path());
    let expected = store.library().prompts[..2].to_vec();
    let ids: Vec<_> = expected.iter().map(|p| p.id.clone()).collect();
    let mut changed = expected[1].clone();
    changed.title.push('!');
    store.upsert_prompt(changed.clone()).unwrap();
    let files = || {
        [LIBRARY_FILE, BACKUP_FILE, REVISIONS_FILE]
            .map(|name| fs::read(dir.path().join(name)).unwrap())
    };
    let bytes = files();
    let conflict = "선택한 항목이 변경되어 작업을 취소했어요. 목록을 확인한 뒤 다시 실행해 주세요.";
    let current = store.library().prompts[..2].to_vec();
    let mut other_favorite = current.clone();
    other_favorite[0].favorite = !other_favorite[0].favorite;
    for stale in [
        &expected[..],
        &other_favorite,
        &current[..1],
        &[current[1].clone(), current[1].clone()],
    ] {
        assert_eq!(
            store.delete_prompts_checked(&ids, Some(stale)).unwrap_err(),
            conflict
        );
        assert_eq!(
            store
                .bulk_prompts(&ids, BulkAction::Merge, Some(stale))
                .unwrap_err(),
            conflict
        );
        assert_eq!(files(), bytes);
    }
    store.record_prompt_use(&ids[0]).unwrap();
    store
        .bulk_prompts(&ids, BulkAction::Merge, Some(&current))
        .unwrap();
    let after_merge = files();
    assert_eq!(
        store
            .delete_prompts_checked(&ids, Some(&current))
            .unwrap_err(),
        conflict
    );
    assert_eq!(files(), after_merge);
    let survivor = store
        .library()
        .prompts
        .iter()
        .find(|p| p.id == ids[0])
        .unwrap()
        .clone();
    let deleted = store
        .delete_prompts_checked(&ids[..1], Some(std::slice::from_ref(&survivor)))
        .unwrap();
    assert_eq!(deleted.deleted, vec![survivor]);
}

#[test]
fn merging_preserves_selected_order_and_exports_only_referenced_categories() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = LibraryStore::open(dir.path());
    let first = store.library().prompts[1].clone();
    let second = store.library().prompts[0].clone();
    let saved = store
        .bulk_prompts(
            &[first.id.clone(), second.id.clone()],
            BulkAction::Merge,
            None,
        )
        .unwrap();
    let merged = saved.prompts.iter().find(|p| p.id == first.id).unwrap();
    assert_eq!(
        merged.template,
        format!("{}\n\n---\n\n{}", first.template, second.template)
    );
    assert!(!saved.prompts.iter().any(|p| p.id == second.id));
    let path = dir.path().join("selected.json");
    store.export_selected(&path, &[first.id]).unwrap();
    let file: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(file["prompts"].as_array().unwrap().len(), 1);
    assert_eq!(file["categories"].as_array().unwrap().len(), 1);
}
