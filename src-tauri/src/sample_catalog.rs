//! Localized bundled examples. Language changes are explicit and never overwrite personal work.
use crate::{
    catalog_upgrade::{fingerprint, fingerprint_in_category},
    model::{Category, Library},
    text::fold_key,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

const PREVIOUS: &str = include_str!("../../src/lib/catalog-originals.json");
pub const LANGUAGES: [&str; 4] = ["en", "ko", "zh", "ja"];

pub fn catalog(language: &str) -> Result<Library, String> {
    let data = match language {
        "en" => include_str!("../../src/lib/catalog-library-en.json"),
        "ko" => crate::seed::SEED_JSON,
        "zh" => include_str!("../../src/lib/catalog-library-zh.json"),
        "ja" => include_str!("../../src/lib/catalog-library-ja.json"),
        _ => return Err("지원하지 않는 예제 언어예요.".into()),
    };
    let mut library = serde_json::from_str(data).map_err(|e| e.to_string())?;
    crate::store::validate_library(&mut library)?;
    Ok(library)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SampleIdentity {
    content_fingerprint: String,
}

#[derive(Deserialize)]
struct LocaleMetadata {
    samples: HashMap<String, SampleIdentity>,
    categories: Vec<Category>,
}

#[derive(Deserialize)]
struct CatalogMetadata {
    locales: HashMap<String, LocaleMetadata>,
}

#[derive(Default)]
struct Originals {
    fingerprints: HashMap<String, HashSet<String>>,
    categories: HashMap<String, Vec<Category>>,
}

/// Sample-language changes need identities from other locales, but only the
/// requested locale's template bodies. First-run seeding does not need this index.
fn originals() -> Result<&'static Originals, String> {
    static INDEX: OnceLock<Result<Originals, String>> = OnceLock::new();
    INDEX
        .get_or_init(|| {
            let mut data: CatalogMetadata =
                serde_json::from_str(include_str!("../../src/lib/catalog-ui.json"))
                    .map_err(|e| e.to_string())?;
            let mut index = Originals::default();
            for language in LANGUAGES {
                let metadata = data
                    .locales
                    .remove(language)
                    .ok_or_else(|| format!("missing catalog metadata for {language}"))?;
                for (id, sample) in metadata.samples {
                    index
                        .fingerprints
                        .entry(id)
                        .or_default()
                        .insert(sample.content_fingerprint);
                }
                for category in metadata.categories {
                    index
                        .categories
                        .entry(category.id.clone())
                        .or_default()
                        .push(category);
                }
            }
            let previous: HashMap<String, String> =
                serde_json::from_str(PREVIOUS).map_err(|e| e.to_string())?;
            for (id, fingerprint) in previous {
                let sample_id = id
                    .split_once('/')
                    .map_or(id.as_str(), |(sample_id, _)| sample_id);
                index
                    .fingerprints
                    .entry(sample_id.to_owned())
                    .or_default()
                    .insert(fingerprint);
            }
            Ok(index)
        })
        .as_ref()
        .map_err(Clone::clone)
}

#[derive(Serialize)]
pub struct SampleLanguageResult {
    pub library: Library,
    pub changed: usize,
    pub preserved: usize,
}

pub fn plan(library: &Library, language: &str) -> Result<SampleLanguageResult, String> {
    let target = catalog(language)?;
    let originals = originals()?;
    let targets: HashMap<_, _> = target.prompts.iter().map(|p| (p.id.as_str(), p)).collect();
    let local_names: HashMap<_, _> = library
        .categories
        .iter()
        .map(|c| (c.id.as_str(), fold_key(&c.name)))
        .collect();
    let original_ids: HashSet<_> = library
        .prompts
        .iter()
        .filter_map(|prompt| {
            // Edits and user-initiated category moves stamp updated_at.
            if prompt.updated_at != 0 {
                return None;
            }
            let candidates = originals.fingerprints.get(&prompt.id)?;
            if candidates.contains(&fingerprint(prompt)) {
                return Some(prompt.id.as_str());
            }

            // Migration and import can reuse a local category by name without editing the prompt.
            let canonical_id = targets.get(prompt.id.as_str())?.category_id.as_str();
            let local_name = local_names.get(prompt.category_id.as_str())?;
            let matching_name = originals
                .categories
                .get(canonical_id)
                .is_some_and(|variants| variants.iter().any(|c| fold_key(&c.name) == *local_name));
            (canonical_id != prompt.category_id.as_str()
                && matching_name
                && candidates.contains(&fingerprint_in_category(prompt, canonical_id)))
            .then_some(prompt.id.as_str())
        })
        .collect();
    let mut result = SampleLanguageResult {
        library: library.clone(),
        changed: 0,
        preserved: 0,
    };
    for prompt in &mut result.library.prompts {
        let Some(&replacement) = targets.get(prompt.id.as_str()) else {
            continue;
        };
        if !original_ids.contains(prompt.id.as_str()) {
            result.preserved += 1;
            continue;
        }
        let mut translated = replacement.clone();
        translated.category_id.clone_from(&prompt.category_id);
        if fingerprint(prompt) != fingerprint(&translated) {
            result.changed += 1;
        }
        translated.favorite = prompt.favorite;
        translated.use_count = prompt.use_count;
        translated.last_used_at = prompt.last_used_at;
        translated.created_at = prompt.created_at;
        translated.updated_at = prompt.updated_at;
        *prompt = translated;
    }
    if result.changed > 0 {
        for index in 0..result.library.categories.len() {
            let category = &result.library.categories[index];
            let Some(replacement) = target.categories.iter().find(|c| c.id == category.id) else {
                continue;
            };
            if library
                .prompts
                .iter()
                .any(|p| p.category_id == category.id && !original_ids.contains(p.id.as_str()))
            {
                continue;
            }
            let original = originals
                .categories
                .get(&category.id)
                .is_some_and(|variants| {
                    variants
                        .iter()
                        .any(|c| c.name == category.name && c.icon == category.icon)
                });
            let collision =
                result.library.categories.iter().any(|c| {
                    c.id != category.id && fold_key(&c.name) == fold_key(&replacement.name)
                });
            if original && !collision {
                result.library.categories[index]
                    .name
                    .clone_from(&replacement.name);
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{LIBRARY_FILE, LibraryStore, TMP_FILE};
    fn old() -> Library {
        serde_json::from_str(include_str!("../../catalog/previous-ko.json")).unwrap()
    }

    #[test]
    fn all_languages_seed_forty_valid_examples_and_round_trip_without_duplication() {
        for language in LANGUAGES {
            let seeded = crate::seed::seed_library_in_language(123, language);
            assert_eq!(seeded.prompts.len(), 40);
            for category in &seeded.categories {
                assert_eq!(
                    seeded
                        .prompts
                        .iter()
                        .filter(|p| p.category_id == category.id)
                        .count(),
                    5
                );
            }
            assert!(
                seeded
                    .prompts
                    .iter()
                    .all(|p| p.created_at == 123 && p.updated_at == 0)
            );
            assert_eq!(plan(&seeded, language).unwrap().changed, 0);
            let previous = old();
            let expected_changes = previous
                .prompts
                .iter()
                .filter(|p| {
                    let target = seeded.prompts.iter().find(|t| t.id == p.id).unwrap();
                    crate::revisions::editable_fields_differ(p, target)
                })
                .count();
            let next = plan(&previous, language).unwrap();
            assert_eq!(next.changed, expected_changes);
            assert_eq!(next.preserved, 0);
            assert_eq!(next.library.prompts.len(), 40);
            assert_eq!(plan(&next.library, language).unwrap().changed, 0);
        }
        assert!(catalog("xx").is_err());
    }

    #[test]
    fn preserves_edits_personal_work_usage_deleted_samples_and_category_names() {
        let mut original = old();
        let deleted = original.prompts.pop().unwrap();
        original.prompts[0].use_count = 17;
        original.prompts[0].last_used_at = Some(123);
        original.prompts[0].favorite = false;
        original.prompts[1].title.push_str(" personal edit");
        original.prompts[2].updated_at = 99;
        let mut personal = original.prompts[0].clone();
        personal.id = "personal".into();
        original.prompts.push(personal.clone());
        let result = plan(&original, "en").unwrap();
        assert_eq!(result.changed, 37);
        assert_eq!(result.preserved, 2);
        assert_eq!(result.library.prompts.len(), 40);
        assert!(!result.library.prompts.iter().any(|p| p.id == deleted.id));
        assert_eq!(result.library.prompts[1..3], original.prompts[1..3]);
        assert_eq!(result.library.prompts.last(), Some(&personal));
        assert_eq!(result.library.prompts[0].use_count, 17);
        assert_eq!(result.library.prompts[0].last_used_at, Some(123));
        assert!(!result.library.prompts[0].favorite);
        assert_eq!(result.library.categories[0], original.categories[0]);
        assert_eq!(result.library.settings, original.settings);
    }

    #[test]
    fn store_backs_up_original_and_preserves_state_on_failed_save() {
        let dir = tempfile::tempdir().unwrap();
        let raw = include_bytes!("../../catalog/previous-ko.json");
        std::fs::write(dir.path().join(LIBRARY_FILE), raw).unwrap();
        let mut store = LibraryStore::open_with_clock(dir.path(), Box::new(|| 123));
        std::fs::create_dir(dir.path().join(TMP_FILE)).unwrap();
        assert!(store.change_sample_language("ja").is_err());
        assert_eq!(store.library(), &old());
        assert_eq!(std::fs::read(dir.path().join(LIBRARY_FILE)).unwrap(), raw);
        std::fs::remove_dir(dir.path().join(TMP_FILE)).unwrap();
        let result = store.change_sample_language("ja").unwrap();
        assert_eq!(result.changed, 40);
        let backup = dir.path().join("library.before-sample-language-123-1.json");
        assert_eq!(std::fs::read(&backup).unwrap(), raw);
        assert!(store.export_to(&backup).is_err());
        let reopened = LibraryStore::open_with_clock(dir.path(), Box::new(|| 456));
        assert_eq!(reopened.library(), &result.library);
        assert_eq!(store.change_sample_language("ja").unwrap().changed, 0);
        assert_eq!(store.status().preserved_files.len(), 2);
    }

    #[test]
    fn backup_failure_and_invalid_language_do_not_change_library() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(LIBRARY_FILE),
            include_bytes!("../../catalog/previous-ko.json"),
        )
        .unwrap();
        let mut store = LibraryStore::open_with_clock(dir.path(), Box::new(|| 123));
        let original = store.library().clone();
        assert!(store.change_sample_language("xx").is_err());
        // Missing source bytes means backup cannot be made; refuse the replacement.
        std::fs::remove_file(dir.path().join(LIBRARY_FILE)).unwrap();
        assert!(store.change_sample_language("en").is_err());
        assert_eq!(store.library(), &original);
    }
}
