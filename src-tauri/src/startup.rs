#[cfg(windows)]
use tauri::Manager;

pub const START_IN_TRAY_ARG: &str = "--start-in-tray";

#[cfg(windows)]
fn autostart(
    app: &tauri::AppHandle,
) -> Result<tauri::State<'_, tauri_plugin_autostart::AutoLaunchManager>, String> {
    app.try_state()
        .ok_or_else(|| "Windows 시작 설정을 사용할 수 없어요.".into())
}

#[tauri::command]
pub fn get_start_in_tray(app: tauri::AppHandle) -> Result<Option<bool>, String> {
    #[cfg(windows)]
    {
        autostart(&app)?
            .is_enabled()
            .map(Some)
            .map_err(|_| "Windows 시작 설정을 확인하지 못했어요.".into())
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(None)
    }
}

#[tauri::command]
pub fn set_start_in_tray(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        let manager = autostart(&app)?;
        let change = if enabled {
            manager.enable()
        } else {
            manager.disable()
        };
        change.map_err(|_| "Windows 시작 설정을 바꾸지 못했어요.")?;
        let actual = manager
            .is_enabled()
            .map_err(|_| "Windows 시작 설정을 확인하지 못했어요.")?;
        if actual != enabled {
            return Err("Windows 시작 설정을 바꾸지 못했어요.".into());
        }
        Ok(actual)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, enabled);
        Err("Windows 시작 설정을 사용할 수 없어요.".into())
    }
}
