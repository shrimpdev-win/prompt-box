//! Tray icon with `빠른 호출` / `라이브러리 열기` / `끝내기`; a left click
//! opens the library window.

use crate::{commands::AppState, locale};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, Runtime};

use crate::window::show_main_window;

const MENU_QUICK: &str = "quick";
const MENU_LIBRARY: &str = "library";
const MENU_QUIT: &str = "quit";

pub fn create<R: Runtime>(app: &App<R>) -> tauri::Result<()> {
    let menu = localized_menu(app.handle())?;

    #[cfg(feature = "quality-runner")]
    let tooltip = format!("PromptBox QA tray PID {}", std::process::id());
    #[cfg(not(feature = "quality-runner"))]
    let tooltip = "PromptBox";
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip(tooltip)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_QUICK => crate::quick::show(app),
            MENU_LIBRARY => show_main_window(app),
            "dock" => {
                let handle = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Err(error) = crate::dock::show(&handle) {
                        eprintln!("[promptbox] {error}");
                    }
                });
            }
            MENU_QUIT => crate::window::request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn localized_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let language = app.state::<AppState>().store().settings().language;
    let quick = MenuItem::with_id(
        app,
        MENU_QUICK,
        locale::text(language, "quick"),
        true,
        None::<&str>,
    )?;
    let library = MenuItem::with_id(
        app,
        MENU_LIBRARY,
        locale::text(language, "library"),
        true,
        None::<&str>,
    )?;
    let dock = MenuItem::with_id(
        app,
        "dock",
        locale::text(language, "dock"),
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(
        app,
        MENU_QUIT,
        locale::text(language, "quit"),
        true,
        None::<&str>,
    )?;
    Menu::with_items(app, &[&quick, &library, &dock, &separator, &quit])
}

pub fn refresh<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if let Some(tray) = app.tray_by_id("main") {
        tray.set_menu(Some(localized_menu(app)?))?;
    }
    let language = app.state::<AppState>().store().settings().language;
    for (label, key) in [("main", "app"), ("quick", "quick"), ("dock", "dock")] {
        if let Some(window) = app.get_webview_window(label) {
            let product = if locale::resolve(language) == "ko" {
                "프롬프트박스"
            } else {
                "PromptBox"
            };
            let title = if label == "main" {
                product.to_string()
            } else {
                format!("{product} {}", locale::text(language, key))
            };
            window.set_title(&title)?;
        }
    }
    Ok(())
}
