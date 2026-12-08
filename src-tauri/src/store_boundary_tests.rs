use super::*;
use tempfile::TempDir;

fn fixture() -> (TempDir, LibraryStore) {
    let dir = tempfile::tempdir().unwrap();
    let store = LibraryStore::open_with_clock(dir.path(), Box::new(|| 1_000_000));
    (dir, store)
}

fn disk(dir: &Path) -> Vec<u8> {
    fs::read(dir.join(LIBRARY_FILE)).unwrap()
}

#[test]
fn oversized_stored_json_recovers_backup_without_discarding_original_bytes() {
    let (dir, store) = fixture();
    let original = disk(dir.path());
    fs::write(dir.path().join(BACKUP_FILE), &original).unwrap();
    // Valid JSON with legal trailing whitespace previously bypassed import limits.
    let mut oversized = original.clone();
    oversized.resize(IMPORT_MAX_BYTES as usize + 1, b' ');
    fs::write(dir.path().join(LIBRARY_FILE), &oversized).unwrap();

    let recovered = LibraryStore::open(dir.path());
    assert_eq!(recovered.status().mode, StoreMode::Recovered);
    let mut expected = store.library().clone();
    assert_ne!(
        expected.input_generation,
        recovered.library().input_generation
    );
    expected
        .input_generation
        .clone_from(&recovered.library().input_generation);
    assert_eq!(recovered.library(), &expected);
    assert_eq!(recovered.preserved.len(), 1);
    assert_eq!(fs::read(&recovered.preserved[0]).unwrap(), oversized);
    assert_eq!(
        serde_json::from_slice::<Library>(&disk(dir.path())).unwrap(),
        expected
    );
    assert_eq!(fs::read(dir.path().join(BACKUP_FILE)).unwrap(), original);
}

#[test]
fn oversized_backup_is_preserved_before_resetting_an_unusable_store() {
    let (dir, _) = fixture();
    let mut oversized = disk(dir.path());
    oversized.resize(IMPORT_MAX_BYTES as usize + 1, b' ');
    fs::write(dir.path().join(BACKUP_FILE), &oversized).unwrap();
    fs::write(dir.path().join(LIBRARY_FILE), b"broken main").unwrap();
    let recovered = LibraryStore::open(dir.path());
    assert_eq!(recovered.status().mode, StoreMode::Reset);
    assert_eq!(recovered.preserved.len(), 2);
    let kept = recovered
        .preserved
        .iter()
        .find(|path| fs::metadata(path).unwrap().len() > IMPORT_MAX_BYTES)
        .unwrap();
    assert_eq!(fs::read(kept).unwrap(), oversized);
    assert!(parse_import(&disk(dir.path())).is_ok());
}

#[test]
fn empty_export_does_not_replace_an_existing_backup_and_full_empty_library_round_trips() {
    let (dir, mut store) = fixture();
    let export = dir.path().join("user-backup.json");
    fs::write(&export, b"previous backup").unwrap();
    assert_eq!(
        store.export_selected(&export, &[]).unwrap_err(),
        "내보낼 프롬프트를 선택하세요."
    );
    assert_eq!(fs::read(&export).unwrap(), b"previous backup");

    let ids = store
        .library()
        .prompts
        .iter()
        .map(|p| p.id.clone())
        .collect::<Vec<_>>();
    store.delete_prompts(&ids).unwrap();
    store.export_to(&export).unwrap();
    let imported = parse_import(&fs::read(export).unwrap()).unwrap();
    assert!(imported.prompts.is_empty());
    assert!(!imported.categories.is_empty());
}

#[test]
fn atomic_backup_staging_names_cannot_be_overwritten_by_selected_export() {
    let (dir, store) = fixture();
    let staging = dir.path().join(format!("{BACKUP_FILE}.tmp-interrupted"));
    fs::write(&staging, b"previous recovery candidate").unwrap();
    let error = store
        .export_selected(&staging, &[store.library().prompts[0].id.clone()])
        .unwrap_err();
    assert!(error.contains("자동 백업"));
    assert_eq!(fs::read(staging).unwrap(), b"previous recovery candidate");
}

#[cfg(windows)]
#[test]
fn locked_backup_replacement_keeps_old_backup_and_does_not_block_a_valid_main_save() {
    use std::fs::OpenOptions;
    use std::os::windows::fs::OpenOptionsExt;
    let (dir, mut store) = fixture();
    let id = store.library().prompts[0].id.clone();
    let first = store.record_prompt_use(&id).unwrap();
    let backup = dir.path().join(BACKUP_FILE);
    let previous_backup = fs::read(&backup).unwrap();
    assert_ne!(previous_backup, disk(dir.path()));
    // Reading/writing is allowed, replacement is blocked. Direct fs::copy used
    // to overwrite this file; the staged backup now remains wholly unchanged.
    let held = OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0x1 | 0x2)
        .open(&backup)
        .unwrap();
    let saved = store.set_favorite(&id, !first.favorite).unwrap();
    assert_eq!(fs::read(&backup).unwrap(), previous_backup);
    drop(held);
    assert!(
        LibraryStore::open(dir.path())
            .library()
            .prompts
            .contains(&saved)
    );
    assert!(!fs::read_dir(dir.path()).unwrap().any(|entry| {
        entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .contains(".tmp")
    }));

    let prior_main = disk(dir.path());
    store.record_prompt_use(&id).unwrap();
    assert_eq!(fs::read(backup).unwrap(), prior_main);
}

#[test]
fn save_and_restore_reject_unexportable_variable_names_and_ids_atomically() {
    let (dir, mut store) = fixture();
    let before = store.library().clone();
    let original_disk = disk(dir.path());
    let long = "가".repeat(IMPORT_MAX_TEXT_CHARS + 1);
    let mut prompt = before.prompts[0].clone();
    prompt.id = "new".into();
    prompt.template = format!("{{{{{long}}}}}");
    prompt.variables.clear();
    assert_eq!(
        store.upsert_prompt(prompt.clone()).unwrap_err(),
        errors::text_too_long("변수 이름은")
    );
    assert!(store.restore_prompts(vec![prompt]).is_err());

    let mut prompt = before.prompts[0].clone();
    prompt.id = long.clone();
    assert_eq!(
        store.upsert_prompt(prompt).unwrap_err(),
        errors::text_too_long("프롬프트 ID는")
    );
    let category = Category {
        id: long,
        name: "새 분류".into(),
        ..Default::default()
    };
    assert_eq!(
        store.upsert_category(category).unwrap_err(),
        errors::text_too_long("카테고리 ID는")
    );
    assert_eq!(store.library(), &before);
    assert_eq!(disk(dir.path()), original_disk);
}

#[test]
fn restored_ids_are_checked_after_the_same_normalization_used_on_restart() {
    let (dir, mut store) = fixture();
    let before = store.library().clone();
    let original_disk = disk(dir.path());
    let mut disguised = before.prompts[0].clone();
    disguised.id = format!(" {} ", disguised.id);
    disguised.title = "This must not replace the original on restart".into();
    let mut fresh = before.prompts[1].clone();
    fresh.id = "new-prompt".into();
    assert!(
        store
            .restore_prompts(vec![fresh, disguised])
            .unwrap_err()
            .contains("같은 ID")
    );
    assert_eq!(store.library(), &before);
    assert_eq!(disk(dir.path()), original_disk);
    assert_eq!(LibraryStore::open(dir.path()).library(), &before);
}

#[test]
fn max_length_template_variable_name_can_be_saved_exported_and_imported() {
    let (dir, mut store) = fixture();
    let mut prompt = store.library().prompts[0].clone();
    prompt.id = "boundary-name".into();
    prompt.template = format!("{{{{{}}}}}", "가".repeat(IMPORT_MAX_TEXT_CHARS));
    prompt.variables.clear();
    let saved = store.upsert_prompt(prompt).unwrap();
    let path = dir.path().join("selected.json");
    store.export_selected(&path, &[saved.id]).unwrap();
    let imported = parse_import(&fs::read(path).unwrap()).unwrap();
    assert_eq!(
        imported.prompts[0].variables[0].name.chars().count(),
        IMPORT_MAX_TEXT_CHARS
    );
}

#[test]
fn import_identity_and_type_contract_rejects_incomplete_files_without_silent_repair() {
    use serde_json::json;
    let base = json!({
        "version": 1, "categories": [{ "id": "c", "name": "분류" }],
        "prompts": [{ "id": "p", "title": "제목", "categoryId": "c", "template": "내용" }]
    });
    let mut cases = Vec::new();
    let mut missing_version = base.clone();
    missing_version.as_object_mut().unwrap().remove("version");
    cases.push(missing_version);
    let mut no_categories = base.clone();
    no_categories["categories"] = json!([]);
    cases.push(no_categories);
    let mut missing_category_id = base.clone();
    missing_category_id["categories"][0]["id"] = json!(" ");
    cases.push(missing_category_id);
    for (field, value) in [
        ("id", json!("")),
        ("categoryId", json!("unknown")),
        ("tags", json!(["tag", 7])),
        ("favorite", json!("yes")),
        ("useCount", json!(-1)),
        ("useCount", json!(u64::from(u32::MAX) + 1)),
        ("updatedAt", json!(1.5)),
        ("variables", json!([{ "name": "unused", "options": [7] }])),
    ] {
        let mut invalid = base.clone();
        invalid["prompts"][0][field] = value;
        cases.push(invalid);
    }
    let mut invalid_settings = base.clone();
    invalid_settings["settings"] = json!(null);
    cases.push(invalid_settings);
    for value in cases {
        assert_eq!(
            parse_import(&serde_json::to_vec(&value).unwrap()).unwrap_err(),
            errors::IMPORT_INVALID
        );
    }
    let parsed = parse_import(&serde_json::to_vec(&base).unwrap()).unwrap();
    assert_eq!(parsed.prompts[0].created_at, 0);
    assert_eq!(parsed.prompts[0].updated_at, 0);
}
