use crate::store::{LIBRARY_FILE, LibraryStore};
use std::fs;

#[test]
fn editor_rejects_stale_content_and_deletion_without_overwriting_disk() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = LibraryStore::open(dir.path());
    let original = store.library().prompts[0].clone();
    let mut changed = original.clone();
    changed.template = "다른 창에서 고친 내용".into();
    store.upsert_prompt(changed).unwrap();
    let before = fs::read(dir.path().join(LIBRARY_FILE)).unwrap();
    assert!(
        store
            .save_editor_prompt(original.clone(), &original)
            .unwrap_err()
            .contains("사본으로 저장")
    );
    assert_eq!(fs::read(dir.path().join(LIBRARY_FILE)).unwrap(), before);
    store.delete_prompt(&original.id).unwrap();
    let before = fs::read(dir.path().join(LIBRARY_FILE)).unwrap();
    assert!(
        store
            .save_editor_prompt(original.clone(), &original)
            .is_err()
    );
    assert_eq!(fs::read(dir.path().join(LIBRARY_FILE)).unwrap(), before);
    assert!(!store.library().prompts.iter().any(|p| p.id == original.id));
}

#[test]
fn editor_preserves_concurrent_usage_and_favorite_changes() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = LibraryStore::open(dir.path());
    let original = store.library().prompts[0].clone();
    store
        .set_favorite(&original.id, !original.favorite)
        .unwrap();
    let used = store.record_prompt_use(&original.id).unwrap();
    let mut draft = original.clone();
    draft.title = "편집한 제목".into();
    let saved = store.save_editor_prompt(draft, &original).unwrap();
    assert_eq!(saved.title, "편집한 제목");
    assert_eq!(saved.favorite, !original.favorite);
    assert_eq!(saved.use_count, used.use_count);
    assert_eq!(saved.last_used_at, used.last_used_at);
}
