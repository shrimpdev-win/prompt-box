//! PromptBox desktop backend: library storage and commands, tray icon,
//! global shortcut, the library window and the quick popup (with paste into
//! the previous app). The contract with the frontend
//! lives in `docs/ARCHITECTURE.md`.

#[cfg(test)]
mod bulk_tests;
mod catalog_upgrade;
mod commands;
mod crash;
mod dock;
#[cfg(test)]
mod editor_tests;
mod errors;
mod locale;
mod model;
mod paste;
mod quick;
mod revisions;
mod sample_catalog;
mod seed;
#[cfg(desktop)]
mod shortcut;
mod startup;
mod store;
mod template;
mod text;
#[cfg(desktop)]
mod tray;
mod window;

use tauri::Manager;

use crate::commands::AppState;
use crate::model::StoreMode;
use crate::store::LibraryStore;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    crash::install_panic_hook();
    let mut builder = tauri::Builder::default();
    let mut context = tauri::generate_context!();
    if cfg!(windows)
        && std::env::args_os()
            .skip(1)
            .any(|arg| arg == startup::START_IN_TRAY_ARG)
    {
        // Tauri creates configured windows before setup. Keep the library hidden from creation.
        if let Some(main) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|window| window.label == window::MAIN_WINDOW)
        {
            main.visible = false;
            main.focus = false;
        }
    }

    #[cfg(desktop)]
    {
        use tauri_plugin_window_state::StateFlags;

        builder = builder
            // A manual launch restores the running app. Windows sign-in leaves it as it is.
            .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
                if !cfg!(windows)
                    || !argv
                        .iter()
                        .skip(1)
                        .any(|arg| arg == startup::START_IN_TRAY_ARG)
                {
                    window::show_main_window(app);
                }
            }))
            .plugin(
                tauri_plugin_window_state::Builder::new()
                    // Keep geometry between sessions. The launch decides visibility,
                    // and decorations follow the window configuration.
                    .with_state_flags(
                        StateFlags::all().difference(StateFlags::VISIBLE | StateFlags::DECORATIONS),
                    )
                    // The popup is placed under the mouse each time it opens.
                    .with_denylist(&[window::QUICK_WINDOW, window::QUICK_OWNER, dock::DOCK_WINDOW])
                    .build(),
            );
    }

    builder = builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        // Only Rust opens the data directory.
        .plugin(tauri_plugin_opener::init());

    #[cfg(desktop)]
    {
        builder = builder.plugin(shortcut::plugin());
    }

    builder
        // Managed before any window exists, so no `Focused` event is missed.
        .manage(window::WindowFocus::default())
        .manage(quick::QuickState::default())
        .manage(dock::DockState::default())
        .setup(|app| {
            #[cfg(windows)]
            if let Err(error) = app.handle().plugin(
                tauri_plugin_autostart::Builder::new()
                    .args([startup::START_IN_TRAY_ARG])
                    .build(),
            ) {
                eprintln!("[promptbox] could not initialize Windows startup: {error}");
            }
            #[cfg(feature = "quality-runner")]
            eprintln!("[quality] setup: opening store");
            let store = open_store(app);
            #[cfg(desktop)]
            let accelerator = store.settings().global_shortcut.clone();
            app.manage(AppState::new(store));
            #[cfg(feature = "quality-runner")]
            eprintln!("[quality] setup: creating tray");

            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::GlobalShortcutExt;

                tray::create(app)?;
                let _ = tray::refresh(app.handle());
                #[cfg(feature = "quality-runner")]
                eprintln!("[quality] setup: registering shortcut");
                if let Err(error) = shortcut::register_saved(app.global_shortcut(), &accelerator) {
                    eprintln!("[promptbox] global shortcut not registered: {error}");
                    app.state::<AppState>().set_shortcut_error(error);
                }
            }
            #[cfg(feature = "quality-runner")]
            eprintln!("[quality] setup: ready");
            quick::create(app)?;
            let handle = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let _ = dock::create(&handle);
            });
            Ok(())
        })
        .on_window_event(window::on_window_event)
        .invoke_handler(tauri::generate_handler![
            locale::get_system_locale,
            startup::get_start_in_tray,
            startup::set_start_in_tray,
            commands::load_library,
            commands::change_sample_language,
            dock::show_dock_window,
            dock::hide_dock_window,
            dock::configure_dock,
            commands::bulk_prompts,
            commands::upsert_prompt,
            commands::list_prompt_revisions,
            commands::restore_prompt_revision,
            commands::delete_prompt,
            commands::delete_prompts,
            commands::restore_prompts,
            commands::duplicate_prompt,
            commands::set_favorite,
            commands::record_prompt_use,
            commands::upsert_category,
            commands::delete_category,
            commands::reorder_categories,
            commands::update_settings,
            commands::export_library,
            commands::import_library,
            commands::restore_auto_backup,
            commands::clear_all_revisions,
            commands::get_data_dir,
            commands::get_store_status,
            commands::get_diagnostics_info,
            commands::reveal_data_dir,
            commands::paste_to_previous_app,
            commands::hide_quick_window,
            commands::hide_main_window,
            commands::show_library_window,
            commands::set_quick_pinned,
            commands::quit_app,
            commands::set_editor_dirty,
        ])
        .run(context)
        .expect("error while running tauri application");
}

/// Opens `<app_data_dir>/library.json` (see `LibraryStore::open` for the
/// recovery order). Without an app data folder the app still starts, on the
/// seed and read-only, and `get_data_dir` says so instead of pointing at a
/// stand-in folder.
fn open_store<R: tauri::Runtime>(app: &tauri::App<R>) -> LibraryStore {
    let store = match app.path().app_data_dir() {
        Ok(dir) => {
            crash::set_crash_log_dir(dir.clone());
            LibraryStore::open(dir)
        }
        Err(e) => {
            eprintln!("[promptbox] no app data directory: {e}");
            LibraryStore::without_data_dir(e)
        }
    };
    let status = store.status();
    if status.mode != StoreMode::Normal {
        eprintln!(
            "[promptbox] library mode {:?}: {} {:?}",
            status.mode, status.message, status.preserved_files
        );
    }
    store
}

#[cfg(test)]
mod tests {
    /// Both windows (library + quick popup) only use the window controls of
    /// the custom title bar / drag region, the clipboard and the file
    /// dialogs; showing, hiding and focusing go through Rust commands.
    #[test]
    fn capabilities_grant_only_what_the_webview_uses() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert_eq!(
            capability["windows"],
            serde_json::json!(["main", "quick", "dock"])
        );
        let permissions: Vec<&str> = capability["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p.as_str().unwrap())
            .collect();
        for removed in [
            "core:window:allow-show",
            "core:window:allow-hide",
            "core:window:allow-set-focus",
            "core:window:allow-unminimize",
            "core:window:allow-set-position",
            "core:window:allow-set-always-on-top",
            "core:webview:allow-create-webview-window",
        ] {
            assert!(!permissions.contains(&removed), "{removed}");
        }
        assert!(!permissions.iter().any(|p| p.starts_with("opener:")));
        for needed in [
            "core:default",
            "core:event:default",
            "core:window:allow-minimize",
            "core:window:allow-toggle-maximize",
            "core:window:allow-internal-toggle-maximize",
            "core:window:allow-close",
            "core:window:allow-start-dragging",
            "core:window:allow-is-maximized",
            "clipboard-manager:allow-read-text",
            "clipboard-manager:allow-write-text",
            "dialog:allow-open",
            "dialog:allow-save",
        ] {
            assert!(permissions.contains(&needed), "{needed}");
        }
    }

    /// The popup window matches `docs/ARCHITECTURE.md` → "v2 backend" and
    /// `quick::POPUP_SIZE`.
    #[test]
    fn quick_window_is_a_hidden_frameless_always_on_top_popup() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows = config["app"]["windows"].as_array().unwrap();
        let labels: Vec<&str> = windows
            .iter()
            .map(|w| w["label"].as_str().unwrap())
            .collect();
        assert_eq!(
            labels,
            [
                crate::window::MAIN_WINDOW,
                crate::window::QUICK_WINDOW,
                crate::dock::DOCK_WINDOW
            ]
        );
        let quick = &windows[1];
        assert_eq!(
            (quick["width"].as_f64(), quick["height"].as_f64()),
            (
                Some(crate::quick::POPUP_SIZE.0),
                Some(crate::quick::POPUP_SIZE.1)
            )
        );
        for (key, value) in [
            ("create", false),
            ("decorations", false),
            ("resizable", false),
            ("alwaysOnTop", true),
            ("skipTaskbar", true),
            ("visible", false),
            ("shadow", true),
        ] {
            assert_eq!(quick[key], serde_json::json!(value), "{key}");
        }
        assert_eq!(quick["url"], "index.html");
    }
}
