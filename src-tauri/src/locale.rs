use crate::model::LanguagePreference;

pub fn system_language() -> &'static str {
    #[cfg(windows)]
    {
        // Windows display language, independent of WebView2's browser language.
        let language = unsafe { windows_sys::Win32::Globalization::GetUserDefaultUILanguage() };
        match language & 0x03ff {
            0x12 => "ko",
            0x04 => "zh",
            0x11 => "ja",
            _ => "en",
        }
    }
    #[cfg(not(windows))]
    {
        let locale = ["LC_ALL", "LC_MESSAGES", "LANG"]
            .iter()
            .filter_map(|key| std::env::var(key).ok())
            .find(|value| !value.trim().is_empty());
        locale_language(locale.as_deref().unwrap_or_default())
    }
}

#[cfg(any(not(windows), test))]
fn locale_language(locale: &str) -> &'static str {
    let language = locale
        .trim()
        .split(['_', '-', '.', '@'])
        .next()
        .unwrap_or("");
    match language.to_ascii_lowercase().as_str() {
        "ko" => "ko",
        "zh" => "zh",
        "ja" => "ja",
        _ => "en",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn posix_locale_accepts_regions_scripts_encodings_and_modifiers() {
        for (locale, expected) in [
            ("ko_KR.UTF-8", "ko"),
            ("zh-Hant-TW", "zh"),
            ("JA@calendar", "ja"),
            ("en_US", "en"),
            ("C.UTF-8", "en"),
            ("fr_FR", "en"),
            ("", "en"),
        ] {
            assert_eq!(locale_language(locale), expected);
        }
    }
}

pub fn resolve(preference: LanguagePreference) -> &'static str {
    if preference == LanguagePreference::System {
        system_language()
    } else {
        preference.as_str()
    }
}

pub fn text(preference: LanguagePreference, key: &str) -> &'static str {
    match (resolve(preference), key) {
        ("ko", "quick") => "빠른 호출",
        ("ko", "library") => "라이브러리 열기",
        ("ko", "dock") => "도킹 패널",
        ("ko", "quit") => "끝내기",
        ("zh", "quick") => "快速调用",
        ("zh", "library") => "打开库",
        ("zh", "dock") => "停靠面板",
        ("zh", "quit") => "退出",
        ("ja", "quick") => "クイックアクセス",
        ("ja", "library") => "ライブラリを開く",
        ("ja", "dock") => "ドックパネル",
        ("ja", "quit") => "終了",
        (_, "quick") => "Quick Access",
        (_, "library") => "Open library",
        (_, "dock") => "Dock panel",
        (_, "quit") => "Quit",
        _ => "PromptBox",
    }
}

#[tauri::command]
pub fn get_system_locale<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> &'static str {
    #[cfg(desktop)]
    {
        let _ = crate::tray::refresh(&app);
    }
    system_language()
}
