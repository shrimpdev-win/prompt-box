//! The quick popup (window `quick`): toggled by the global shortcut and the
//! tray, placed on the monitor under the mouse, hidden when it loses focus
//! unless pinned, and able to paste into the app that was in front before it.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};

use crate::paste::{self, PasteTarget};
use crate::window::{QUICK_WINDOW, WindowFocus, is_in_front};

/// Emitted to the quick window each time it is shown.
pub const QUICK_SHOWN_EVENT: &str = "promptbox://quick-shown";

/// `QuickShownPayload` in `api.ts`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickShownPayload {
    /// Title of the window that was in front before the popup ("" when unknown).
    pub target_title: String,
    pub generation: u64,
}

/// Logical size of the popup (tauri.conf.json).
pub const POPUP_SIZE: (f64, f64) = (660.0, 470.0);
/// The popup's top edge sits this far down the monitor's work area.
pub const POPUP_TOP_FRACTION: f64 = 0.22;

/// Create the popup after setup. A hidden, non-WebView owner keeps it off
/// the Windows taskbar even when Explorer is unresponsive. `skip_taskbar`
/// uses synchronous COM calls that can otherwise freeze the entire app.
/// The owner stays hidden and is never minimized with the library window.
pub fn create<R: Runtime>(app: &tauri::App<R>) -> Result<(), Box<dyn std::error::Error>> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == QUICK_WINDOW)
        .ok_or("missing quick window configuration")?
        .clone();
    #[cfg(windows)]
    let owner = tauri::WindowBuilder::new(app, crate::window::QUICK_OWNER)
        .title("")
        .inner_size(1.0, 1.0)
        .visible(false)
        .focused(false)
        .decorations(false)
        .skip_taskbar(false)
        .build()?;
    let handle = app.handle().clone();
    std::thread::Builder::new()
        .name("promptbox-quick-window".into())
        .spawn(move || {
            let result = (|| -> tauri::Result<()> {
                let builder = tauri::WebviewWindowBuilder::from_config(&handle, &config)?;
                #[cfg(windows)]
                let builder = builder.skip_taskbar(false).owner_raw(owner.hwnd()?);
                builder.build()?;
                Ok(())
            })();
            if let Err(error) = result {
                eprintln!("[promptbox] could not create quick window: {error}");
                handle.exit(1);
            }
        })?;
    Ok(())
}

/// Popup state that is not a window property.
#[derive(Debug, Default)]
pub struct QuickState {
    /// While pinned the popup stays open when it loses focus.
    pinned: AtomicBool,
    generation: AtomicU64,
    /// Where `paste_to_previous_app` pastes.
    target: Mutex<Option<PasteTarget>>,
}

impl QuickState {
    pub fn pinned(&self) -> bool {
        self.pinned.load(Ordering::SeqCst)
    }

    pub fn set_pinned(&self, pinned: bool) {
        self.pinned.store(pinned, Ordering::SeqCst);
    }

    pub fn target(&self) -> Option<PasteTarget> {
        self.target
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn set_target(&self, target: Option<PasteTarget>) -> u64 {
        let mut current = self.target.lock().unwrap_or_else(PoisonError::into_inner);
        *current = target;
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn matches(&self, generation: Option<u64>) -> bool {
        generation.is_none_or(|value| value == self.generation.load(Ordering::SeqCst))
    }
}

/// A monitor's work area in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Physical popup dimensions on the destination monitor, leaving 16 pixels of
/// room when a high scale factor or small work area limits either dimension.
fn popup_size(area: Area, scale: f64) -> PhysicalSize<u32> {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let fit = |logical: f64, available: u32| {
        ((logical * scale).round() as u32)
            .min(available.saturating_sub(16))
            .max(1)
    };
    PhysicalSize::new(
        fit(POPUP_SIZE.0, area.width),
        fit(POPUP_SIZE.1, area.height),
    )
}

/// Centres the popup horizontally and keeps its bottom edge in the work area.
fn popup_position(area: Area, size: PhysicalSize<u32>) -> (i32, i32) {
    let (width, height) = (i64::from(size.width), i64::from(size.height));
    let (left, top) = (i64::from(area.x), i64::from(area.y));
    let (area_width, area_height) = (i64::from(area.width), i64::from(area.height));

    let x = left + ((area_width - width) / 2).max(0);
    let y = top + (area_height as f64 * POPUP_TOP_FRACTION).round() as i64;
    let y = y.min(top + area_height - height).max(top);
    (x as i32, y as i32)
}

/// Global shortcut: hides the popup when it is in front, otherwise shows it.
/// "In front" uses the focus tracked from `Focused` events.
pub fn toggle<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(QUICK_WINDOW) else {
        return;
    };
    let focused = app
        .try_state::<WindowFocus>()
        .is_some_and(|focus| focus.get(QUICK_WINDOW));
    let visible = window.is_visible().unwrap_or(false);
    if is_in_front(visible, false, focused) {
        hide(app);
    } else {
        show(app);
    }
}

/// Remembers the window in front as the paste target (ours and shell
/// windows don't count: no target then), places the popup if it was hidden
/// (a visible, pinned popup stays where the user put it), shows and focuses
/// it and emits [`QUICK_SHOWN_EVENT`].
pub fn show<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(QUICK_WINDOW) else {
        return;
    };
    // Before we take the focus.
    let target = paste::capture_foreground();
    let target_title = target.as_ref().map(|t| t.title.clone()).unwrap_or_default();
    let generation = app.state::<QuickState>().set_target(target);

    if !window.is_visible().unwrap_or(false) {
        place(&window);
    }
    let _ = window.show();
    let _ = window.set_focus();
    let _ = app.emit_to(
        QUICK_WINDOW,
        QUICK_SHOWN_EVENT,
        QuickShownPayload {
            target_title,
            generation,
        },
    );
}

/// Hides the popup (it never closes; see `window::on_window_event`).
pub fn hide<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(QUICK_WINDOW) {
        let _ = window.hide();
    }
    if let Some(focus) = app.try_state::<WindowFocus>() {
        focus.set(QUICK_WINDOW, false);
    }
}

/// `paste_to_previous_app`: hides the popup, then brings back the window
/// that was in front and reports whether Windows accepted the keystrokes.
pub async fn paste_to_previous_app<R: Runtime>(
    app: &AppHandle<R>,
    expected: Option<u64>,
) -> Result<(), String> {
    let state = app.state::<QuickState>();
    let generation = state.generation.load(Ordering::SeqCst);
    let target = state
        .target()
        .ok_or_else(|| "붙여넣을 창을 찾을 수 없어요.".to_owned())?;
    if !state.matches(expected) || !state.matches(Some(generation)) {
        return Err("붙여넣을 창이 바뀌었어요.".into());
    }
    hide(app);
    let handle = app.clone();
    let result = paste::paste_into(&target, move || {
        handle.state::<QuickState>().matches(Some(generation))
    })
    .await;
    if result.is_err() && state.generation.load(Ordering::SeqCst) == generation {
        // Keep the original form and show its recovery message, without recapturing a target.
        if let Some(window) = app.get_webview_window(QUICK_WINDOW) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
    result
}

/// Moves the hidden popup onto the monitor under the mouse cursor (else the
/// primary monitor, else just centred).
fn place<R: Runtime>(window: &WebviewWindow<R>) {
    let monitor = window
        .cursor_position()
        .ok()
        .and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        let _ = window.center();
        return;
    };
    let work = monitor.work_area();
    let area = Area {
        x: work.position.x,
        y: work.position.y,
        width: work.size.width,
        height: work.size.height,
    };
    let size = popup_size(area, monitor.scale_factor());
    let (x, y) = popup_position(area, size);
    // Crossing monitors can rescale the window around its old DPI anchor.
    // Apply physical dimensions on the destination, then restore the position.
    let position = PhysicalPosition::new(x, y);
    let _ = window.set_position(position);
    let _ = window.set_size(size);
    let _ = window.set_position(position);
}

#[cfg(test)]
mod tests {
    use super::*;

    const FULL_HD: Area = Area {
        x: 0,
        y: 0,
        width: 1920,
        height: 1040,
    };

    #[test]
    fn centred_at_22_percent_of_the_work_area() {
        assert_eq!(
            popup_position(FULL_HD, popup_size(FULL_HD, 1.0)),
            (630, 229)
        );
    }

    #[test]
    fn size_follows_the_monitor_scale() {
        // 150 %: 990 × 705 physical on a 2560 × 1380 work area.
        let area = Area {
            x: 0,
            y: 0,
            width: 2560,
            height: 1380,
        };
        assert_eq!(popup_position(area, popup_size(area, 1.5)), (785, 304));
        // Nonsense scale factors count as 100 %.
        for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(
                popup_position(FULL_HD, popup_size(FULL_HD, scale)),
                (630, 229)
            );
        }
    }

    #[test]
    fn monitors_left_of_or_above_the_primary_have_negative_origins() {
        let left = Area {
            x: -2560,
            y: -200,
            width: 2560,
            height: 1400,
        };
        assert_eq!(
            popup_position(left, popup_size(left, 1.0)),
            (-2560 + 950, -200 + 308)
        );
    }

    #[test]
    fn stays_inside_a_small_work_area() {
        // Too short for 22 %: pulled up so the bottom edge fits.
        let short = Area {
            x: 100,
            y: 50,
            width: 800,
            height: 560,
        };
        assert_eq!(
            popup_position(short, popup_size(short, 1.0)),
            (170, 50 + 560 - 470)
        );
        // Smaller than the popup: top-left corner of the area.
        let tiny = Area {
            x: 10,
            y: 20,
            width: 600,
            height: 400,
        };
        assert_eq!(popup_position(tiny, PhysicalSize::new(660, 470)), (10, 20));
    }

    #[test]
    fn popup_clamps_only_the_dimensions_that_exceed_the_work_area() {
        let laptop = Area {
            x: -1200,
            y: 0,
            width: 1200,
            height: 800,
        };
        let size = popup_size(laptop, 2.0);
        assert_eq!(size, PhysicalSize::new(1184, 784));
        assert_eq!(popup_position(laptop, size), (-1192, 16));
        let short = Area {
            height: 500,
            ..laptop
        };
        assert_eq!(popup_size(short, 1.5), PhysicalSize::new(990, 484));
        let tiny = Area {
            width: 12,
            height: 8,
            ..laptop
        };
        assert_eq!(popup_size(tiny, 2.0), PhysicalSize::new(1, 1));
    }

    #[test]
    fn state_starts_unpinned_without_a_target() {
        let state = QuickState::default();
        assert!(!state.pinned());
        assert_eq!(state.target(), None);
        state.set_pinned(true);
        assert!(state.pinned());
        let target = PasteTarget {
            hwnd: 7,
            title: "메모장".into(),
        };
        state.set_target(Some(target.clone()));
        assert_eq!(state.target(), Some(target));
        state.set_target(None);
        assert_eq!(state.target(), None);
    }
}
