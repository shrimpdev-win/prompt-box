//! A persistent side panel. Positions are physical; width follows each monitor's DPI.
use crate::quick::Area;
use std::sync::{Mutex, PoisonError, TryLockError};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewWindow};

pub const DOCK_WINDOW: &str = "dock";
pub struct DockState {
    preferences: Mutex<Preferences>,
    creation: Mutex<()>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Preferences {
    left: bool,
    pinned: bool,
}
impl Default for DockState {
    fn default() -> Self {
        Self {
            preferences: Mutex::new(Preferences {
                left: false,
                pinned: true,
            }),
            creation: Mutex::new(()),
        }
    }
}

pub fn bounds(area: Area, scale: f64, left: bool) -> (i32, i32, u32, u32) {
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let width = ((360.0 * scale).round() as u32).min(area.width);
    let x = i64::from(area.x)
        + if left {
            0
        } else {
            i64::from(area.width - width)
        };
    (x as i32, area.y, width, area.height)
}

// WebView2 creation may wait for the main thread. Both startup and show call
// this from a blocking worker so a tray click can safely retry initialization.
pub fn create<R: Runtime>(app: &AppHandle<R>) -> Result<WebviewWindow<R>, String> {
    let state = app.state::<DockState>();
    let _creation = state
        .creation
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(window) = app.get_webview_window(DOCK_WINDOW) {
        return Ok(window);
    }
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|c| c.label == DOCK_WINDOW)
        .ok_or("도킹 창을 열지 못했어요")?;
    #[cfg(windows)]
    let owner = app
        .get_window(crate::window::QUICK_OWNER)
        .ok_or("도킹 창을 열지 못했어요")?;
    let build = || -> tauri::Result<WebviewWindow<R>> {
        let builder = tauri::WebviewWindowBuilder::from_config(app, config)?;
        #[cfg(windows)]
        let builder = builder.skip_taskbar(false).owner_raw(owner.hwnd()?);
        builder.build()
    };
    build().map_err(|error| {
        eprintln!("[promptbox] could not create dock: {error}");
        "도킹 창을 열지 못했어요".into()
    })
}

pub fn place<R: Runtime>(window: &WebviewWindow<R>, at_cursor: bool) -> tauri::Result<()> {
    let state = window.state::<DockState>();
    // A synchronous DPI event can re-enter from a move on the UI thread.
    // The enclosing placement already targets that monitor's physical bounds.
    let prefs = match state.preferences.try_lock() {
        Ok(prefs) => prefs,
        Err(TryLockError::Poisoned(error)) => error.into_inner(),
        Err(TryLockError::WouldBlock) => return Ok(()),
    };
    place_on_side(window, at_cursor, prefs.left)
}

fn place_on_side<R: Runtime>(
    window: &WebviewWindow<R>,
    at_cursor: bool,
    left: bool,
) -> tauri::Result<()> {
    let monitor = if at_cursor {
        window
            .cursor_position()
            .ok()
            .and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten())
    } else {
        window.current_monitor().ok().flatten()
    }
    .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return window.center();
    };
    let work = monitor.work_area();
    let (x, y, w, h) = bounds(
        Area {
            x: work.position.x,
            y: work.position.y,
            width: work.size.width,
            height: work.size.height,
        },
        monitor.scale_factor(),
        left,
    );
    for _ in 0..2 {
        window.set_position(PhysicalPosition::new(x, y))?;
        window.set_size(PhysicalSize::new(w, h))?;
        // Win32 may retain an invisible frame even without decorations. Size
        // the outer window to the work area, including that frame.
        let outer = window.outer_size()?;
        let inner = window.inner_size()?;
        let frame_w = outer.width.saturating_sub(inner.width);
        let frame_h = outer.height.saturating_sub(inner.height);
        window.set_size(PhysicalSize::new(
            w.saturating_sub(frame_w).max(1),
            h.saturating_sub(frame_h).max(1),
        ))?;
    }
    Ok(())
}

// Run all geometry changes on the UI thread, serially with DPI events. Callers
// wait on a worker, never while holding the WebView creation lock.
fn on_ui_thread<R: Runtime>(
    app: &AppHandle<R>,
    operation: impl FnOnce() -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    let (send, recv) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = send.send(operation());
    })
    .map_err(|e| e.to_string())?;
    recv.recv()
        .map_err(|_| "도킹 창을 열지 못했어요".to_owned())?
}

pub fn show<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let window = create(app)?;
    on_ui_thread(app, move || {
        let state = window.state::<DockState>();
        let prefs = state
            .preferences
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        place_on_side(&window, true, prefs.left).map_err(|e| e.to_string())?;
        window
            .set_always_on_top(prefs.pinned)
            .map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub async fn show_dock_window(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || show(&app))
        .await
        .map_err(|_| "도킹 창을 열지 못했어요")?
}
#[tauri::command]
pub fn hide_dock_window(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(DOCK_WINDOW) {
        w.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Geometry {
    position: PhysicalPosition<i32>,
    inner_size: PhysicalSize<u32>,
}

trait NativeDock {
    type Error: std::fmt::Display;
    fn visible_geometry(&self) -> Result<Option<Geometry>, Self::Error>;
    fn pinned(&self) -> Result<bool, Self::Error>;
    fn pin(&self, pinned: bool) -> Result<(), Self::Error>;
    fn move_to_side(&self, left: bool) -> Result<(), Self::Error>;
    fn move_to(&self, position: PhysicalPosition<i32>) -> Result<(), Self::Error>;
    fn resize(&self, size: PhysicalSize<u32>) -> Result<(), Self::Error>;
}

impl<R: Runtime> NativeDock for WebviewWindow<R> {
    type Error = tauri::Error;
    fn visible_geometry(&self) -> tauri::Result<Option<Geometry>> {
        if !self.is_visible()? {
            return Ok(None);
        }
        Ok(Some(Geometry {
            position: self.outer_position()?,
            inner_size: self.inner_size()?,
        }))
    }
    fn pinned(&self) -> tauri::Result<bool> {
        self.is_always_on_top()
    }
    fn pin(&self, pinned: bool) -> tauri::Result<()> {
        self.set_always_on_top(pinned)
    }
    fn move_to_side(&self, left: bool) -> tauri::Result<()> {
        place_on_side(self, false, left)
    }
    fn move_to(&self, position: PhysicalPosition<i32>) -> tauri::Result<()> {
        self.set_position(position)
    }
    fn resize(&self, size: PhysicalSize<u32>) -> tauri::Result<()> {
        self.set_size(size)
    }
}

impl DockState {
    fn configure(
        &self,
        window: Option<&impl NativeDock>,
        requested: Preferences,
    ) -> Result<(), String> {
        let mut stored = self
            .preferences
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(window) = window {
            let geometry = window.visible_geometry().map_err(|e| e.to_string())?;
            let was_pinned = window.pinned().map_err(|e| e.to_string())?;
            let apply = || {
                if geometry.is_some() {
                    window.move_to_side(requested.left)?;
                }
                window.pin(requested.pinned)
            };
            if let Err(error) = apply() {
                let mut failures = Vec::new();
                // Return to the old monitor before restoring its physical client size.
                if let Some(original) = geometry {
                    if let Err(e) = window.move_to(original.position) {
                        failures.push(e.to_string());
                    }
                    if let Err(e) = window.resize(original.inner_size) {
                        failures.push(e.to_string());
                    }
                }
                if let Err(e) = window.pin(was_pinned) {
                    failures.push(e.to_string());
                }
                if !failures.is_empty() {
                    eprintln!(
                        "[promptbox] dock configuration failed: {error}; rollback: {failures:?}"
                    );
                    return Err("이전 도킹 설정을 복원하지 못했어요.".into());
                }
                return Err(error.to_string());
            }
        }
        *stored = requested;
        Ok(())
    }
}

#[tauri::command]
pub async fn configure_dock(app: AppHandle, left: bool, pinned: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let handle = app.clone();
        on_ui_thread(&app, move || {
            let window = handle.get_webview_window(DOCK_WINDOW);
            handle
                .state::<DockState>()
                .configure(window.as_ref(), Preferences { left, pinned })
        })
    })
    .await
    .map_err(|_| "도킹 설정을 적용하지 못했어요".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    struct TestDock {
        geometry: Cell<Option<Geometry>>,
        pinned: Cell<bool>,
        fail_placement: bool,
        fail_next_pin: Cell<bool>,
        fail_position_restore: bool,
        on_pin_failure: Option<Box<dyn Fn()>>,
    }

    impl NativeDock for TestDock {
        type Error = &'static str;
        fn visible_geometry(&self) -> Result<Option<Geometry>, Self::Error> {
            Ok(self.geometry.get())
        }
        fn pinned(&self) -> Result<bool, Self::Error> {
            Ok(self.pinned.get())
        }
        fn pin(&self, pinned: bool) -> Result<(), Self::Error> {
            self.pinned.set(pinned);
            if self.fail_next_pin.replace(false) {
                if let Some(pause) = &self.on_pin_failure {
                    pause();
                }
                Err("pin failed")
            } else {
                Ok(())
            }
        }
        fn move_to_side(&self, left: bool) -> Result<(), Self::Error> {
            self.geometry.set(Some(Geometry {
                position: PhysicalPosition::new(if left { -200 } else { 800 }, 5),
                inner_size: PhysicalSize::new(400, 600),
            }));
            if self.fail_placement {
                Err("partial placement")
            } else {
                Ok(())
            }
        }
        fn move_to(&self, position: PhysicalPosition<i32>) -> Result<(), Self::Error> {
            if self.fail_position_restore {
                return Err("restore position failed");
            }
            self.geometry
                .set(self.geometry.get().map(|g| Geometry { position, ..g }));
            Ok(())
        }
        fn resize(&self, inner_size: PhysicalSize<u32>) -> Result<(), Self::Error> {
            self.geometry
                .set(self.geometry.get().map(|g| Geometry { inner_size, ..g }));
            Ok(())
        }
    }

    fn test_dock() -> TestDock {
        TestDock {
            geometry: Cell::new(Some(Geometry {
                position: PhysicalPosition::new(-1120, -15),
                inner_size: PhysicalSize::new(817, 555),
            })),
            // The native window can differ from stored preferences.
            pinned: Cell::new(false),
            fail_placement: false,
            fail_next_pin: Cell::new(false),
            fail_position_restore: false,
            on_pin_failure: None,
        }
    }

    #[test]
    fn failed_placement_or_pin_restores_native_snapshot_and_previous_preferences() {
        let requested = Preferences {
            left: true,
            pinned: true,
        };
        for fail_placement in [true, false] {
            let state = DockState::default();
            let original = *state.preferences.lock().unwrap();
            let mut window = test_dock();
            window.fail_placement = fail_placement;
            window.fail_next_pin.set(!fail_placement);
            let geometry = window.geometry.get();
            let error = state.configure(Some(&window), requested).unwrap_err();
            assert_eq!(
                error,
                if fail_placement {
                    "partial placement"
                } else {
                    "pin failed"
                }
            );
            assert_eq!(window.geometry.get(), geometry);
            assert!(!window.pinned.get());
            assert_eq!(*state.preferences.lock().unwrap(), original);

            window.fail_placement = false;
            state.configure(Some(&window), requested).unwrap();
            assert_eq!(*state.preferences.lock().unwrap(), requested);
            assert!(window.pinned.get());
        }
    }

    #[test]
    fn rollback_attempts_each_property_if_restoring_the_position_fails() {
        let state = DockState::default();
        let original = *state.preferences.lock().unwrap();
        let mut window = test_dock();
        let size = window.geometry.get().unwrap().inner_size;
        window.fail_next_pin.set(true);
        window.fail_position_restore = true;
        assert_eq!(
            state.configure(
                Some(&window),
                Preferences {
                    left: true,
                    pinned: true
                }
            ),
            Err("이전 도킹 설정을 복원하지 못했어요.".into())
        );
        assert_eq!(window.geometry.get().unwrap().inner_size, size);
        assert!(!window.pinned.get());
        assert_eq!(*state.preferences.lock().unwrap(), original);
    }

    #[test]
    fn failed_request_releases_its_snapshot_before_the_next_request_applies() {
        let state = DockState::default();
        let requested = Preferences {
            left: true,
            pinned: false,
        };
        std::thread::scope(|scope| {
            let (entered, applying) = std::sync::mpsc::channel();
            let (resume, paused) = std::sync::mpsc::channel();
            let shared = &state;
            let first = scope.spawn(move || {
                let mut window = test_dock();
                window.fail_next_pin.set(true);
                window.on_pin_failure = Some(Box::new(move || {
                    entered.send(()).unwrap();
                    paused.recv().unwrap();
                }));
                shared.configure(
                    Some(&window),
                    Preferences {
                        left: false,
                        pinned: false,
                    },
                )
            });
            applying.recv().unwrap();
            let held_during_failure =
                matches!(state.preferences.try_lock(), Err(TryLockError::WouldBlock));
            let next = scope.spawn(|| state.configure(Some(&test_dock()), requested));
            resume.send(()).unwrap();
            assert!(held_during_failure);
            assert_eq!(first.join().unwrap(), Err("pin failed".into()));
            assert_eq!(next.join().unwrap(), Ok(()));
        });
        assert_eq!(*state.preferences.lock().unwrap(), requested);
    }

    #[test]
    fn hidden_window_only_changes_its_pin_and_future_side() {
        let window = test_dock();
        window.geometry.set(None);
        let state = DockState::default();
        let requested = Preferences {
            left: true,
            pinned: true,
        };
        state.configure(Some(&window), requested).unwrap();
        assert_eq!(window.geometry.get(), None);
        assert!(window.pinned.get());
        assert_eq!(*state.preferences.lock().unwrap(), requested);
    }

    #[test]
    fn edges_follow_dpi_work_area_and_negative_monitor_origins() {
        let a = Area {
            x: -2560,
            y: -200,
            width: 2560,
            height: 1400,
        };
        assert_eq!(bounds(a, 1.5, false), (-540, -200, 540, 1400));
        assert_eq!(bounds(a, 2.0, true), (-2560, -200, 720, 1400));
        assert_eq!(bounds(a, f64::NAN, false), (-360, -200, 360, 1400));
        assert_eq!(
            bounds(Area { width: 300, ..a }, 2.0, false),
            (-2560, -200, 300, 1400)
        );
    }
}
