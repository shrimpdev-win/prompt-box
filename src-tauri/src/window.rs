//! Window behaviour shared by the tray, the global shortcut, the
//! single-instance hook, the window commands and the close button.

use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, Window, WindowEvent};

use crate::commands::AppState;
use crate::quick::{self, QuickState};

/// The library window.
pub const MAIN_WINDOW: &str = "main";
/// The quick popup.
pub const QUICK_WINDOW: &str = "quick";
/// Invisible native owner; keeps the popup off the Windows taskbar without
/// a synchronous ITaskbarList call into Explorer.
pub const QUICK_OWNER: &str = "quick-owner";

/// Emitted to the main window when the quick popup asks it to show a prompt.
pub const SELECT_PROMPT_EVENT: &str = "promptbox://select-prompt";

/// `{ promptId: string | null }` of [`SELECT_PROMPT_EVENT`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectPromptPayload {
    pub prompt_id: Option<String>,
}

/// Whether each window has keyboard focus, from its last `Focused` event.
/// On Windows Tauri derives those events from WebView2's own
/// GotFocus/LostFocus, so they stay right while a focus query
/// (`is_focused`) can be confused by the webview's child window.
#[derive(Debug, Default)]
pub struct WindowFocus {
    main: AtomicBool,
    quick: AtomicBool,
}

impl WindowFocus {
    fn slot(&self, label: &str) -> Option<&AtomicBool> {
        match label {
            MAIN_WINDOW => Some(&self.main),
            QUICK_WINDOW => Some(&self.quick),
            _ => None,
        }
    }

    /// Unknown labels are never focused.
    pub fn get(&self, label: &str) -> bool {
        self.slot(label).is_some_and(|s| s.load(Ordering::SeqCst))
    }

    pub fn set(&self, label: &str, focused: bool) {
        if let Some(slot) = self.slot(label) {
            slot.store(focused, Ordering::SeqCst);
        }
    }
}

/// The global shortcut hides a window only when it is truly in front.
pub fn is_in_front(visible: bool, minimized: bool, focused: bool) -> bool {
    visible && !minimized && focused
}

/// Shows, restores and focuses the main window.
pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Hides the main window to the tray.
pub fn hide_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.hide();
    }
    if let Some(focus) = app.try_state::<WindowFocus>() {
        focus.set(MAIN_WINDOW, false);
    }
}

/// Every normal quit path gives the active editor a chance to save or discard,
/// and drains any in-flight blocking store writes before exiting the process.
pub fn request_quit<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<AppState>() {
        if state.editor_dirty.load(Ordering::SeqCst) {
            show_main_window(app);
            let _ = app.emit_to(MAIN_WINDOW, "promptbox://quit-requested", ());
            return;
        }
        // Wait for any spawn_blocking write (e.g. record_prompt_use) to finish committing.
        let _drain = state.store();
    }
    app.exit(0);
}

/// `show_library_window`: hides the popup, brings the library window up and
/// asks it to select `prompt_id`.
pub fn show_library_window<R: Runtime>(app: &AppHandle<R>, prompt_id: Option<String>) {
    quick::hide(app);
    show_main_window(app);
    let _ = app.emit_to(
        MAIN_WINDOW,
        SELECT_PROMPT_EVENT,
        SelectPromptPayload { prompt_id },
    );
}

/// Window events:
/// - `Focused` updates [`WindowFocus`]; the popup also hides when it loses
///   focus, unless pinned.
/// - Main ✕ / Alt+F4: hide to the tray when `settings.closeToTray` is on,
///   otherwise quit (the hidden popup would keep the app alive). Quitting
///   from the tray or `quit_app` calls `AppHandle::exit` and does not come
///   through here.
/// - Popup Alt+F4: hide; the popup is never destroyed.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    let label = window.label();
    #[cfg(feature = "quality-runner")]
    eprintln!("[quality] window {label}: {event:?}");
    match event {
        WindowEvent::ScaleFactorChanged { .. } if label == crate::dock::DOCK_WINDOW => {
            if let Some(dock) = window
                .app_handle()
                .get_webview_window(crate::dock::DOCK_WINDOW)
            {
                let _ = crate::dock::place(&dock, false);
            }
        }
        WindowEvent::CloseRequested { api, .. } if label == crate::dock::DOCK_WINDOW => {
            api.prevent_close();
            let _ = window.hide();
        }
        WindowEvent::Focused(focused) => {
            if let Some(focus) = window.try_state::<WindowFocus>() {
                focus.set(label, *focused);
            }
            let pinned = window
                .try_state::<QuickState>()
                .is_some_and(|state| state.pinned());
            if label == QUICK_WINDOW && !*focused && !pinned {
                let _ = window.hide();
            }
        }
        WindowEvent::CloseRequested { api, .. } if label == MAIN_WINDOW => {
            api.prevent_close();
            let (close_to_tray, dirty) =
                window.try_state::<AppState>().map_or((false, false), |s| {
                    (
                        s.store().settings().close_to_tray,
                        s.editor_dirty.load(Ordering::SeqCst),
                    )
                });
            if close_to_tray {
                if dirty {
                    show_main_window(window.app_handle());
                    let _ =
                        window
                            .app_handle()
                            .emit_to(MAIN_WINDOW, "promptbox://close-requested", ());
                } else {
                    hide_main_window(window.app_handle());
                }
            } else {
                request_quit(window.app_handle());
            }
        }
        WindowEvent::CloseRequested { api, .. } if label == QUICK_WINDOW => {
            api.prevent_close();
            quick::hide(window.app_handle());
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focus_starts_unfocused_and_follows_events_per_window() {
        let focus = WindowFocus::default();
        assert!(!focus.get(MAIN_WINDOW));
        assert!(!focus.get(QUICK_WINDOW));
        focus.set(MAIN_WINDOW, true);
        assert!(focus.get(MAIN_WINDOW));
        assert!(!focus.get(QUICK_WINDOW));
        focus.set(QUICK_WINDOW, true);
        focus.set(MAIN_WINDOW, false);
        assert!(!focus.get(MAIN_WINDOW));
        assert!(focus.get(QUICK_WINDOW));

        // Other labels are ignored.
        focus.set("other", true);
        assert!(!focus.get("other"));
    }

    #[test]
    fn only_a_visible_restored_focused_window_counts_as_in_front() {
        assert!(is_in_front(true, false, true));
        for (visible, minimized, focused) in [
            (false, false, true),
            (true, true, true),
            (true, false, false),
            (false, true, false),
        ] {
            assert!(!is_in_front(visible, minimized, focused));
        }
    }

    #[test]
    fn payloads_have_the_typescript_shape() {
        assert_eq!(
            serde_json::to_value(SelectPromptPayload {
                prompt_id: Some("p1".into())
            })
            .unwrap(),
            serde_json::json!({ "promptId": "p1" })
        );
        assert_eq!(
            serde_json::to_value(SelectPromptPayload { prompt_id: None }).unwrap(),
            serde_json::json!({ "promptId": null })
        );
        assert_eq!(
            serde_json::to_value(quick::QuickShownPayload {
                target_title: "메모장".into(),
                generation: 7,
            })
            .unwrap(),
            serde_json::json!({ "targetTitle": "메모장", "generation": 7 })
        );
    }
}
