//! First-run content, embedded from the frontend's `src/lib/seed-data.json`
//! so the browser mock and the desktop app start from the same library.

use crate::model::{Category, CategoryIcon, LIBRARY_VERSION, Library, Settings};
use crate::store::validate_library;

pub const SEED_JSON: &str = include_str!("../../src/lib/seed-data.json");

/// Parses and validates the embedded seed exactly as an import would be.
pub fn parse_seed() -> Result<Library, String> {
    let mut library: Library =
        serde_json::from_str(SEED_JSON).map_err(|e| format!("seed-data.json: {e}"))?;
    validate_library(&mut library).map_err(|e| format!("seed-data.json: {e}"))?;
    Ok(library)
}

/// The library a first run starts with: the seed, with every prompt's
/// `createdAt` stamped to `now` and `updatedAt = 0` ("never edited"), so any
/// edited copy of a seed prompt wins a merge import.
pub fn seed_library(now: i64) -> Library {
    seed_library_in_language(now, crate::locale::system_language())
}

pub fn seed_library_in_language(now: i64, language: &str) -> Library {
    let mut library = crate::sample_catalog::catalog(language).unwrap_or_else(|e| {
        // Unit tests guard the seed; this only protects a broken build.
        eprintln!("[promptbox] invalid embedded seed, starting empty: {e}");
        fallback_library()
    });
    for prompt in &mut library.prompts {
        prompt.created_at = now;
        prompt.updated_at = 0;
    }
    library
}

fn fallback_library() -> Library {
    Library {
        version: LIBRARY_VERSION,
        input_generation: None,
        catalog_revision: 0,
        categories: vec![Category {
            id: "cat-general".into(),
            name: "일반".into(),
            icon: CategoryIcon::Folder,
            order: 0,
        }],
        prompts: Vec::new(),
        settings: Settings::default(),
    }
}
