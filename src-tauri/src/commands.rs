//! Tauri commands: thin wrappers over [`LibraryStore`] following the
//! contract table in `docs/ARCHITECTURE.md` (args are camelCase on the JS
//! side, errors are Korean user-facing strings).
//!
//! Most commands are synchronous, so Tauri runs them on the main thread one at
//! a time. That serializes them with the tray, window and shortcut handlers
//! (also main-thread), and the global-shortcut plugin's main-thread dispatch
//! runs inline instead of waiting on a busy loop.
//!
//! Every library-mutating command takes the calling `WebviewWindow` (no JS
//! argument) and, after a successful save, emits [`LIBRARY_CHANGED_EVENT`]
//! to all windows with that window's label as `origin`.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

use crate::model::{
    Category, ImportMode, Library, Prompt, Settings, SettingsPatch, StoreMode, StoreStatus,
};
use crate::quick::QuickState;
use crate::store::LibraryStore;
use crate::{crash, errors};

/// Emitted to every window after a command changed `library.json`.
pub const LIBRARY_CHANGED_EVENT: &str = "promptbox://library-changed";

/// `LibraryChangedPayload` in `api.ts`.
#[derive(Debug, Clone, Serialize)]
pub struct LibraryChangedPayload {
    /// Label of the window whose command made the change.
    pub origin: String,
}

/// Passes `result` through, announcing a successful change to all windows.
fn announce<T, R: Runtime>(
    window: &WebviewWindow<R>,
    result: Result<T, String>,
) -> Result<T, String> {
    if result.is_ok() {
        let payload = LibraryChangedPayload {
            origin: window.label().to_string(),
        };
        if let Err(e) = window.emit(LIBRARY_CHANGED_EVENT, payload) {
            eprintln!("[promptbox] could not emit {LIBRARY_CHANGED_EVENT}: {e}");
        }
    }
    result
}

/// Managed state shared by commands and window handlers.
pub struct AppState {
    pub editor_dirty: AtomicBool,
    store: Mutex<LibraryStore>,
    settings_update: Mutex<()>,
    /// `StoreStatus.shortcutError`: why the saved global shortcut isn't
    /// registered ("" when it is, or when it is disabled).
    shortcut_error: Mutex<String>,
}

impl AppState {
    pub fn new(store: LibraryStore) -> Self {
        Self {
            editor_dirty: AtomicBool::new(false),
            store: Mutex::new(store),
            settings_update: Mutex::new(()),
            shortcut_error: Mutex::new(String::new()),
        }
    }

    pub fn store(&self) -> MutexGuard<'_, LibraryStore> {
        // Mutations swap in a fully saved copy, so the library is consistent
        // even if a panic poisoned the lock; keep serving it.
        self.store.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn set_shortcut_error(&self, error: String) {
        *self
            .shortcut_error
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = error;
    }

    fn save_settings(
        &self,
        settings: Settings,
        patch: Option<SettingsPatch>,
        move_shortcut: impl Fn(&str, &str) -> Result<(), String>,
        refresh: impl FnOnce(&str, bool),
    ) -> Result<Settings, String> {
        // Serialize shortcut registration and disk changes across windows. The
        // store itself stays unlocked while the OS dispatches to the UI thread.
        let _update = self
            .settings_update
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let previous = self.store().settings().global_shortcut.clone();
        let requested = match &patch {
            Some(patch) => patch.global_shortcut.as_deref().unwrap_or(&previous),
            None => &settings.global_shortcut,
        };
        let shortcut = crate::text::trim(requested).to_owned();
        let result = move_shortcut(&previous, &shortcut).and_then(|()| {
            let saved = self.store().update_settings(settings, patch);
            if saved.is_err() {
                let _ = move_shortcut(&shortcut, &previous);
            }
            saved
        });
        let active = self.store().settings().global_shortcut.clone();
        refresh(&active, result.is_ok());
        result
    }

    /// How the library was loaded plus the shortcut registration problem.
    pub fn status(&self) -> StoreStatus {
        let shortcut_error = self
            .shortcut_error
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        StoreStatus {
            shortcut_error,
            ..self.store().status()
        }
    }
}

async fn run_store<T, F>(app: &AppHandle, task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&mut LibraryStore) -> Result<T, String> + Send + 'static,
{
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut store = state.store();
        task(&mut store)
    })
    .await
    .map_err(|_| errors::save_failed("저장 작업이 중단됐어요. 다시 시도해 주세요."))?
}

#[tauri::command]
pub fn load_library(state: State<'_, AppState>) -> Result<Library, String> {
    Ok(state.store().library().clone())
}

#[tauri::command]
pub async fn bulk_prompts(
    window: WebviewWindow,
    ids: Vec<String>,
    action: crate::model::BulkAction,
    expected: Option<Vec<Prompt>>,
) -> Result<Library, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.bulk_prompts(&ids, action, expected.as_deref())
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn change_sample_language(
    window: WebviewWindow,
    language: String,
) -> Result<crate::sample_catalog::SampleLanguageResult, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.change_sample_language(&language)
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn upsert_prompt(
    window: WebviewWindow,
    prompt: Prompt,
    expected: Option<Prompt>,
) -> Result<Prompt, String> {
    let result = run_store(window.app_handle(), move |store| match expected {
        Some(expected) => store.save_editor_prompt(prompt, &expected),
        None => store.upsert_prompt(prompt),
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub fn list_prompt_revisions(
    state: State<'_, AppState>,
    prompt_id: String,
) -> Result<Vec<crate::revisions::PromptRevision>, String> {
    state.store().list_prompt_revisions(&prompt_id)
}

#[tauri::command]
pub async fn restore_prompt_revision(
    window: WebviewWindow,
    prompt_id: String,
    revision_id: String,
    expected: Option<Prompt>,
) -> Result<Prompt, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.restore_prompt_revision(&prompt_id, &revision_id, expected.as_ref())
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn delete_prompt(window: WebviewWindow, id: String) -> Result<(), String> {
    let result = run_store(window.app_handle(), move |store| store.delete_prompt(&id)).await;
    announce(&window, result)
}

#[tauri::command]
pub async fn delete_prompts(
    window: WebviewWindow,
    ids: Vec<String>,
    expected: Option<Vec<Prompt>>,
) -> Result<crate::model::DeletedPrompts, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.delete_prompts_checked(&ids, expected.as_deref())
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn restore_prompts(
    window: WebviewWindow,
    prompts: Vec<Prompt>,
    expected_input_generation: Option<String>,
) -> Result<Library, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.restore_prompts_checked(prompts, expected_input_generation.as_deref())
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn duplicate_prompt(window: WebviewWindow, id: String) -> Result<Prompt, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.duplicate_prompt(&id)
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn set_favorite(
    window: WebviewWindow,
    id: String,
    favorite: bool,
) -> Result<Prompt, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.set_favorite(&id, favorite)
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn record_prompt_use(window: WebviewWindow, id: String) -> Result<Prompt, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.record_prompt_use(&id)
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn upsert_category(
    window: WebviewWindow,
    category: Category,
) -> Result<Category, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.upsert_category(category)
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn delete_category(
    window: WebviewWindow,
    id: String,
    move_to: String,
) -> Result<Library, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.delete_category(&id, &move_to)
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn reorder_categories(
    window: WebviewWindow,
    ids: Vec<String>,
) -> Result<Vec<Category>, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.reorder_categories(&ids)
    })
    .await;
    announce(&window, result)
}

/// Saves the settings and moves the global shortcut registration. An invalid
/// or unavailable accelerator is an error and the old shortcut stays active.
/// Afterwards `shortcutError` describes the saved shortcut's registration.
#[tauri::command]
pub async fn update_settings<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    settings: Settings,
    patch: Option<SettingsPatch>,
) -> Result<Settings, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.save_settings(
            settings,
            patch,
            |from, to| move_shortcut(&app, from, to),
            |active, saved| {
                state.set_shortcut_error(shortcut_error(&app, active));
                #[cfg(desktop)]
                if saved {
                    let _ = crate::tray::refresh(&app);
                }
                #[cfg(not(desktop))]
                let _ = saved;
            },
        )
    })
    .await
    .map_err(|_| errors::save_failed("저장 작업이 중단됐어요. 다시 시도해 주세요."))?;
    announce(&window, result)
}

#[tauri::command]
pub async fn export_library(
    app: AppHandle,
    path: String,
    ids: Option<Vec<String>>,
) -> Result<(), String> {
    run_store(&app, move |store| match ids {
        Some(ids) => store.export_selected(Path::new(&path), &ids),
        None => store.export_to(Path::new(&path)),
    })
    .await
}

#[tauri::command]
pub async fn import_library(
    window: WebviewWindow,
    path: String,
    mode: ImportMode,
) -> Result<Library, String> {
    let result = run_store(window.app_handle(), move |store| {
        store.import_from(Path::new(&path), mode)
    })
    .await;
    announce(&window, result)
}

#[tauri::command]
pub async fn restore_auto_backup(window: WebviewWindow) -> Result<Library, String> {
    let result = run_store(window.app_handle(), |store| store.restore_auto_backup()).await;
    announce(&window, result)
}

#[tauri::command]
pub async fn clear_all_revisions(window: WebviewWindow) -> Result<(), String> {
    let result = run_store(window.app_handle(), |store| store.clear_all_revisions()).await;
    announce(&window, result)
}

/// The data folder, or `데이터 폴더를 찾을 수 없어요: …` when the OS
/// reported none (never a stand-in such as `%TEMP%`).
#[tauri::command]
pub fn get_data_dir(state: State<'_, AppState>) -> Result<String, String> {
    state.store().dir().map(|dir| dir.display().to_string())
}

/// `get_store_status`: how the library was loaded (`normal`, `recovered`,
/// `reset`, `readOnly`) and why the global shortcut isn't active, if so.
#[tauri::command]
pub fn get_store_status(state: State<'_, AppState>) -> Result<StoreStatus, String> {
    Ok(state.status())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsInfo {
    version: String,
    platform: &'static str,
    store_mode: StoreMode,
    prompt_count: usize,
    category_count: usize,
    shortcut_configured: bool,
    shortcut_error: &'static str,
    has_crash_log: bool,
    crash_log_size_bytes: u64,
    last_crash_at: Option<String>,
}

#[tauri::command]
pub fn get_diagnostics_info<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<DiagnosticsInfo, String> {
    let status = state.status();
    let (prompt_count, category_count, shortcut_configured) = {
        let store = state.store();
        let library = store.library();
        (
            library.prompts.len(),
            library.categories.len(),
            !library.settings.global_shortcut.is_empty(),
        )
    };
    let (has_crash_log, crash_log_size_bytes, last_crash_at) = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|dir| crash::crash_log_summary(&dir).ok())
        .unwrap_or_default();
    Ok(DiagnosticsInfo {
        version: app.package_info().version.to_string(),
        platform: std::env::consts::OS,
        store_mode: status.mode,
        prompt_count,
        category_count,
        shortcut_configured,
        // Registration errors may contain an untrusted accelerator from an imported file.
        shortcut_error: if status.shortcut_error.is_empty() {
            ""
        } else {
            "registration_failed"
        },
        has_crash_log,
        crash_log_size_bytes,
        last_crash_at,
    })
}

/// Opens the data folder in Explorer (Finder / file manager elsewhere).
#[tauri::command]
pub fn reveal_data_dir<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let dir = state.store().dir()?.to_path_buf();
    std::fs::create_dir_all(&dir).map_err(errors::reveal_failed)?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(errors::reveal_failed)
}

// ----- window commands -----------------------------------------------------

/// Hides the quick popup, brings back the window that was in front before it
/// and resolves after Windows accepts Ctrl+V or the original target is lost.
#[tauri::command]
pub async fn paste_to_previous_app<R: Runtime>(
    app: AppHandle<R>,
    generation: Option<u64>,
) -> Result<(), String> {
    crate::quick::paste_to_previous_app(&app, generation).await
}

#[tauri::command]
pub fn hide_quick_window<R: Runtime>(
    app: AppHandle<R>,
    generation: Option<u64>,
) -> Result<(), String> {
    if !app.state::<crate::quick::QuickState>().matches(generation) {
        return Err("붙여넣을 창이 바뀌었어요.".into());
    }
    crate::quick::hide(&app);
    Ok(())
}

/// Hides the library window to the tray (e.g. after copying when
/// `settings.hideAfterCopy`).
#[tauri::command]
pub fn hide_main_window<R: Runtime>(app: AppHandle<R>) {
    crate::window::hide_main_window(&app);
}

/// Hides the popup, shows the library window and emits
/// `promptbox://select-prompt { promptId }` to it.
#[tauri::command]
pub fn show_library_window<R: Runtime>(app: AppHandle<R>, prompt_id: Option<String>) {
    crate::window::show_library_window(&app, prompt_id);
}

/// While pinned the popup stays open when it loses focus.
#[tauri::command]
pub fn set_quick_pinned(quick: State<'_, QuickState>, pinned: bool) {
    quick.set_pinned(pinned);
}

#[tauri::command]
pub fn quit_app<R: Runtime>(app: AppHandle<R>) {
    crate::window::request_quit(&app);
}

#[tauri::command]
pub fn set_editor_dirty(state: State<'_, AppState>, dirty: bool) {
    state.editor_dirty.store(dirty, Ordering::SeqCst);
}

#[cfg(desktop)]
fn move_shortcut<R: Runtime>(app: &AppHandle<R>, from: &str, to: &str) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    crate::shortcut::replace(app.global_shortcut(), from, to)
}

#[cfg(not(desktop))]
fn move_shortcut<R: Runtime>(_app: &AppHandle<R>, _from: &str, _to: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(desktop)]
fn shortcut_error<R: Runtime>(app: &AppHandle<R>, accelerator: &str) -> String {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    crate::shortcut::registration_error(app.global_shortcut(), accelerator)
}

#[cfg(not(desktop))]
fn shortcut_error<R: Runtime>(_app: &AppHandle<R>, _accelerator: &str) -> String {
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::StoreMode;

    #[test]
    fn settings_patch_commits_against_latest_values_and_ignores_stale_shortcut() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(LibraryStore::open(dir.path()));
        let stale = Settings::default();
        let current = Settings {
            global_shortcut: "Alt+P".into(),
            ..stale.clone()
        };
        state.store().update_settings(current, None).unwrap();
        let patch: SettingsPatch =
            serde_json::from_value(serde_json::json!({"dockPinned": false})).unwrap();
        let saved = state
            .save_settings(
                stale.clone(),
                Some(patch),
                |from, to| {
                    assert_eq!((from, to), ("Alt+P", "Alt+P"));
                    let mut store = state.store();
                    let mut latest = store.settings().clone();
                    latest.theme = crate::model::ThemePreference::Dark;
                    latest.auto_paste = false;
                    store.update_settings(latest, None)?;
                    Ok(())
                },
                |active, saved| {
                    assert!(saved);
                    assert_eq!(active, "Alt+P");
                },
            )
            .unwrap();
        assert_eq!(saved.theme, crate::model::ThemePreference::Dark);
        assert!(!saved.auto_paste);
        assert_eq!(saved.dock_pinned, Some(false));
        assert_eq!(LibraryStore::open(dir.path()).settings(), &saved);

        let expected = stale.clone();
        let saved = state
            .save_settings(
                stale,
                None,
                |from, to| {
                    assert_eq!((from, to), ("Alt+P", expected.global_shortcut.as_str()));
                    Ok(())
                },
                |_, _| {},
            )
            .unwrap();
        assert_eq!(saved, expected);
    }

    #[test]
    fn settings_patch_restores_previous_registration_on_save_failure() {
        let state = AppState::new(LibraryStore::without_data_dir("unknown"));
        let old = state.store().settings().global_shortcut.clone();
        let moved = std::cell::RefCell::new(Vec::new());
        let patch = SettingsPatch {
            global_shortcut: Some("  Alt+P  ".into()),
            ..SettingsPatch::default()
        };
        let result = state.save_settings(
            Settings::default(),
            Some(patch),
            |from, to| {
                moved.borrow_mut().push((from.to_owned(), to.to_owned()));
                Ok(())
            },
            |active, saved| {
                assert!(!saved);
                assert_eq!(active, old);
            },
        );
        assert!(result.is_err());
        assert_eq!(
            moved.into_inner(),
            [(old.clone(), "Alt+P".into()), ("Alt+P".into(), old)]
        );
    }

    #[test]
    fn library_changed_payload_has_the_typescript_shape() {
        let payload = LibraryChangedPayload {
            origin: "quick".into(),
        };
        assert_eq!(
            serde_json::to_value(payload).unwrap(),
            serde_json::json!({ "origin": "quick" })
        );
        assert_eq!(LIBRARY_CHANGED_EVENT, "promptbox://library-changed");
    }

    #[test]
    fn status_combines_the_store_status_with_the_shortcut_error() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(LibraryStore::open(dir.path()));
        let status = state.status();
        assert_eq!(status.mode, StoreMode::Normal);
        assert_eq!(status.shortcut_error, "");

        let error = crate::errors::shortcut_unavailable("CommandOrControl+Shift+Space");
        state.set_shortcut_error(error.clone());
        assert_eq!(state.status().shortcut_error, error);
        state.set_shortcut_error(String::new());
        assert_eq!(state.status().shortcut_error, "");

        let read_only = AppState::new(LibraryStore::without_data_dir("unknown path"));
        let status = read_only.status();
        assert_eq!(status.mode, StoreMode::ReadOnly);
        assert_eq!(status.message, crate::errors::STATUS_READ_ONLY);
        assert_eq!(
            read_only.store().dir(),
            Err("데이터 폴더를 찾을 수 없어요: unknown path".to_string())
        );
    }
}
