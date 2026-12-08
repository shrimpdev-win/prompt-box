//! Data model shared with the frontend: mirrors `src/lib/types.ts` exactly
//! (camelCase fields, lowercase string unions). Timestamps are epoch ms.
//!
//! Deserialization is lenient (missing fields take their defaults, unknown
//! fields are ignored, unknown union values fall back to a default) so
//! hand-edited files, older files and files from newer versions still load;
//! the store validates content separately.

use serde::{Deserialize, Deserializer, Serialize, Serializer};

pub const LIBRARY_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletedPrompts {
    pub library: Library,
    pub deleted: Vec<Prompt>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BulkAction {
    Delete,
    Merge,
    Favorite {
        value: bool,
    },
    Move {
        #[serde(rename = "categoryId")]
        category_id: String,
    },
    AddTags {
        tags: Vec<String>,
    },
    RemoveTags {
        tags: Vec<String>,
    },
}
pub const DEFAULT_SHORTCUT: &str = "CommandOrControl+Shift+Space";

/// A TypeScript string union. Serializes as its exact string; deserializes
/// an unknown string (or a non-string) as the `#[default]` variant instead of
/// failing, so a value added by a newer version never makes a file "corrupt".
macro_rules! string_union {
    (
        $(#[$meta:meta])*
        pub enum $name:ident {
            $( $(#[$variant_meta:meta])* $variant:ident => $text:literal, )+
        }
    ) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
        pub enum $name {
            $( $(#[$variant_meta])* $variant, )+
        }

        impl $name {
            /// Every value, in declaration order.
            #[cfg(test)]
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];

            pub fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text,)+
                }
            }

            pub fn from_name(name: &str) -> Option<Self> {
                match name {
                    $($text => Some(Self::$variant),)+
                    _ => None,
                }
            }
        }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let value = serde_json::Value::deserialize(deserializer)?;
                Ok(value.as_str().and_then(Self::from_name).unwrap_or_default())
            }
        }
    };
}

string_union! {
    /// `'text' | 'multiline' | 'select'` (unknown → `text`).
    pub enum VariableKind {
        #[default]
        Text => "text",
        Multiline => "multiline",
        Select => "select",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VariableSpec {
    /// Matches `{{name}}` in the template.
    pub name: String,
    pub kind: VariableKind,
    /// Choices for `select`; empty otherwise.
    pub options: Vec<String>,
    pub default_value: String,
    /// Optional hint shown as the field placeholder.
    pub description: String,
    #[serde(skip_serializing_if = "is_true")]
    pub remember_last_input: bool,
}

fn is_true(value: &bool) -> bool {
    *value
}

impl Default for VariableSpec {
    fn default() -> Self {
        Self {
            name: String::new(),
            kind: VariableKind::default(),
            options: Vec::new(),
            default_value: String::new(),
            description: String::new(),
            remember_last_input: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prompt {
    pub id: String,
    pub title: String,
    /// One-line summary shown in the list.
    pub description: String,
    /// "언제 쓰나요" — when this prompt is the right one to use.
    pub usage_note: String,
    pub category_id: String,
    pub tags: Vec<String>,
    pub template: String,
    /// Metadata for each variable in order of first appearance in `template`.
    pub variables: Vec<VariableSpec>,
    pub favorite: bool,
    pub use_count: u32,
    /// Serialized as `null` when never used (the key is always present).
    pub last_used_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

string_union! {
    /// `CategoryIcon` union in `types.ts`, same order as `CATEGORY_ICONS`
    /// (unknown → `folder`).
    pub enum CategoryIcon {
        Pen => "pen",
        Code => "code",
        Translate => "translate",
        List => "list",
        Mail => "mail",
        Book => "book",
        Megaphone => "megaphone",
        Image => "image",
        #[default]
        Folder => "folder",
        Chat => "chat",
        Sparkle => "sparkle",
        Lightbulb => "lightbulb",
        Briefcase => "briefcase",
        Chart => "chart",
        Search => "search",
        Tag => "tag",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Category {
    pub id: String,
    pub name: String,
    pub icon: CategoryIcon,
    pub order: i64,
}

string_union! {
    /// `'system' | 'light' | 'dark'` (unknown → `system`).
    pub enum ThemePreference {
        #[default]
        System => "system",
        Light => "light",
        Dark => "dark",
    }
}

string_union! {
    pub enum LanguagePreference {
        #[default]
        System => "system",
        English => "en",
        Korean => "ko",
        Chinese => "zh",
        Japanese => "ja",
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: ThemePreference,
    pub language: LanguagePreference,
    /// Tauri accelerator, e.g. "CommandOrControl+Shift+Space". Empty = disabled.
    pub global_shortcut: String,
    pub close_to_tray: bool,
    /// Library window: hide the window after `채워서 복사`.
    pub hide_after_copy: bool,
    /// Quick popup: Enter pastes into the app that was in front (true) or
    /// only copies (false).
    pub auto_paste: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dock_left: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dock_pinned: Option<bool>,
}

impl Default for Settings {
    /// `DEFAULT_SETTINGS` in `types.ts`.
    fn default() -> Self {
        Self {
            theme: ThemePreference::System,
            language: LanguagePreference::System,
            global_shortcut: DEFAULT_SHORTCUT.to_string(),
            close_to_tray: true,
            hide_after_copy: false,
            auto_paste: true,
            dock_left: None,
            dock_pinned: None,
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SettingsPatch {
    pub theme: Option<ThemePreference>,
    pub language: Option<LanguagePreference>,
    pub global_shortcut: Option<String>,
    pub close_to_tray: Option<bool>,
    pub hide_after_copy: Option<bool>,
    pub auto_paste: Option<bool>,
    pub dock_left: Option<bool>,
    pub dock_pinned: Option<bool>,
}

impl SettingsPatch {
    pub fn apply(self, current: &Settings) -> Settings {
        Settings {
            theme: self.theme.unwrap_or(current.theme),
            language: self.language.unwrap_or(current.language),
            global_shortcut: self
                .global_shortcut
                .unwrap_or_else(|| current.global_shortcut.clone()),
            close_to_tray: self.close_to_tray.unwrap_or(current.close_to_tray),
            hide_after_copy: self.hide_after_copy.unwrap_or(current.hide_after_copy),
            auto_paste: self.auto_paste.unwrap_or(current.auto_paste),
            dock_left: self.dock_left.or(current.dock_left),
            dock_pinned: self.dock_pinned.or(current.dock_pinned),
        }
    }
}

/// The whole persisted document (`library.json`, exports, imports).
/// `version`, `categories` and `prompts` are required so that arbitrary JSON
/// is not mistaken for a library; `settings` falls back to the defaults.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    /// Always `1` (`LIBRARY_VERSION`).
    pub version: u32,
    #[serde(
        default,
        deserialize_with = "read_input_generation",
        skip_serializing_if = "Option::is_none"
    )]
    pub input_generation: Option<String>,
    #[serde(
        default,
        deserialize_with = "read_catalog_revision",
        skip_serializing_if = "catalog_revision_is_zero"
    )]
    pub catalog_revision: u32,
    pub categories: Vec<Category>,
    pub prompts: Vec<Prompt>,
    #[serde(default)]
    pub settings: Settings,
}

fn catalog_revision_is_zero(value: &u32) -> bool {
    *value == 0
}

fn read_input_generation<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    Ok(match serde_json::Value::deserialize(deserializer)? {
        serde_json::Value::String(value) if !value.is_empty() => Some(value),
        _ => None,
    })
}

fn read_catalog_revision<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0))
}

/// `ImportMode = 'merge' | 'replace'` (a command argument: strict).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportMode {
    Merge,
    Replace,
}

/// `StoreMode` in `types.ts`: how the library was loaded this session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum StoreMode {
    /// `library.json` was read (or this is the first run).
    #[serde(rename = "normal")]
    Normal,
    /// `library.json` was missing or unreadable; `library.json.bak` was used.
    #[serde(rename = "recovered")]
    Recovered,
    /// Neither file was usable; started from the seed.
    #[serde(rename = "reset")]
    Reset,
    /// The data folder or file can't be accessed; nothing is saved.
    #[serde(rename = "readOnly")]
    ReadOnly,
}

/// `StoreStatus` in `types.ts` (`get_store_status`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreStatus {
    pub mode: StoreMode,
    /// User-facing startup and backup notices, one message per line.
    pub message: String,
    /// Absolute paths of the files kept aside (e.g. `library.corrupt-<ts>.json`).
    pub preserved_files: Vec<String>,
    /// Why the global shortcut isn't active (empty when it is, or when it is disabled).
    pub shortcut_error: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serializes_with_the_exact_typescript_shape() {
        let prompt = Prompt {
            id: "p1".into(),
            title: "제목".into(),
            category_id: "cat-coding".into(),
            template: "{{언어}}로 설명해줘".into(),
            variables: vec![VariableSpec {
                name: "언어".into(),
                kind: VariableKind::Multiline,
                ..Default::default()
            }],
            ..Default::default()
        };
        let value = serde_json::to_value(&prompt).unwrap();
        assert_eq!(
            value,
            json!({
                "id": "p1", "title": "제목", "description": "", "usageNote": "",
                "categoryId": "cat-coding", "tags": [], "template": "{{언어}}로 설명해줘",
                "variables": [{
                    "name": "언어", "kind": "multiline", "options": [],
                    "defaultValue": "", "description": ""
                }],
                "favorite": false, "useCount": 0, "lastUsedAt": null,
                "createdAt": 0, "updatedAt": 0
            })
        );

        let library = Library {
            version: LIBRARY_VERSION,
            input_generation: None,
            catalog_revision: 0,
            categories: vec![Category {
                id: "c".into(),
                name: "아이디어".into(),
                icon: CategoryIcon::Lightbulb,
                order: 0,
            }],
            prompts: vec![],
            settings: Settings::default(),
        };
        assert_eq!(
            serde_json::to_value(&library).unwrap(),
            json!({
                "version": 1,
                "categories": [{ "id": "c", "name": "아이디어", "icon": "lightbulb", "order": 0 }],
                "prompts": [],
                "settings": {
                    "theme": "system",
                    "language": "system",
                    "globalShortcut": "CommandOrControl+Shift+Space",
                    "closeToTray": true,
                    "hideAfterCopy": false,
                    "autoPaste": true
                }
            })
        );
    }

    #[test]
    fn every_typescript_union_value_round_trips() {
        let kinds: Vec<&str> = VariableKind::ALL.iter().map(|k| k.as_str()).collect();
        assert_eq!(kinds, ["text", "multiline", "select"]);
        let themes: Vec<&str> = ThemePreference::ALL.iter().map(|t| t.as_str()).collect();
        assert_eq!(themes, ["system", "light", "dark"]);
        // Same list and order as CATEGORY_ICONS in src/lib/types.ts.
        let icons: Vec<&str> = CategoryIcon::ALL.iter().map(|i| i.as_str()).collect();
        assert_eq!(
            icons,
            [
                "pen",
                "code",
                "translate",
                "list",
                "mail",
                "book",
                "megaphone",
                "image",
                "folder",
                "chat",
                "sparkle",
                "lightbulb",
                "briefcase",
                "chart",
                "search",
                "tag",
            ]
        );

        fn round_trip<T>(values: &[T])
        where
            T: Serialize + for<'de> Deserialize<'de> + PartialEq + std::fmt::Debug,
        {
            for value in values {
                let json = serde_json::to_value(value).unwrap();
                assert!(json.is_string());
                assert_eq!(&serde_json::from_value::<T>(json).unwrap(), value);
            }
        }
        round_trip(VariableKind::ALL);
        round_trip(ThemePreference::ALL);
        round_trip(LanguagePreference::ALL);
        assert_eq!(
            LanguagePreference::ALL
                .iter()
                .map(|l| l.as_str())
                .collect::<Vec<_>>(),
            ["system", "en", "ko", "zh", "ja"]
        );
        round_trip(CategoryIcon::ALL);
        for mode in ["merge", "replace"] {
            let parsed: ImportMode = serde_json::from_value(json!(mode)).unwrap();
            assert_eq!(serde_json::to_value(parsed).unwrap(), json!(mode));
        }
        assert!(serde_json::from_value::<ImportMode>(json!("append")).is_err());
    }

    #[test]
    fn unknown_union_values_fall_back_to_the_default() {
        let parse_kind = |v| serde_json::from_value::<VariableKind>(v).unwrap();
        let parse_icon = |v| serde_json::from_value::<CategoryIcon>(v).unwrap();
        let parse_theme = |v| serde_json::from_value::<ThemePreference>(v).unwrap();
        for value in [
            json!("number"),
            json!("Text"),
            json!(3),
            json!(null),
            json!({}),
        ] {
            assert_eq!(parse_kind(value), VariableKind::Text);
        }
        for value in [json!("rocket"), json!("Pen"), json!(true), json!(["pen"])] {
            assert_eq!(parse_icon(value), CategoryIcon::Folder);
        }
        for value in [json!("sepia"), json!("DARK"), json!(1.5)] {
            assert_eq!(parse_theme(value), ThemePreference::System);
        }

        // Inside documents, straight from JSON text (the path files take);
        // writing them back produces only valid values.
        let text = r#"{
            "version": 1,
            "categories": [{ "id": "c", "name": "기본", "icon": "rocket", "order": 0 }],
            "prompts": [{ "id": "p", "title": "t", "categoryId": "c", "template": "{{x}}",
                          "variables": [{ "name": "x", "kind": "date" }] }],
            "settings": { "theme": "sepia", "globalShortcut": "", "closeToTray": false }
        }"#;
        let library: Library = serde_json::from_str(text).unwrap();
        assert_eq!(library.categories[0].icon, CategoryIcon::Folder);
        assert_eq!(library.prompts[0].variables[0].kind, VariableKind::Text);
        assert_eq!(library.settings.theme, ThemePreference::System);
        assert_eq!(library.settings.language, LanguagePreference::System);
        for value in [json!("fr"), json!(null), json!(false)] {
            assert_eq!(
                serde_json::from_value::<LanguagePreference>(value).unwrap(),
                LanguagePreference::System
            );
        }
        assert!(!library.settings.close_to_tray);
        // v1 files have no hideAfterCopy / autoPaste: defaults.
        assert!(!library.settings.hide_after_copy);
        assert!(library.settings.auto_paste);
        let written = serde_json::to_value(&library).unwrap();
        assert_eq!(written["categories"][0]["icon"], json!("folder"));
        assert_eq!(written["prompts"][0]["variables"][0]["kind"], json!("text"));
        assert_eq!(written["settings"]["theme"], json!("system"));
        assert_eq!(
            (library.settings.dock_left, library.settings.dock_pinned),
            (None, None)
        );
        assert!(written["settings"].get("dockLeft").is_none());
        assert!(written["settings"].get("dockPinned").is_none());
    }

    #[test]
    fn missing_optional_fields_take_defaults() {
        let library: Library = serde_json::from_value(json!({
            "version": 1,
            "categories": [{ "id": "c", "name": "기본" }],
            "prompts": [{ "id": "p", "title": "t", "categoryId": "c", "template": "x" }]
        }))
        .unwrap();
        assert_eq!(library.settings, Settings::default());
        assert_eq!(library.categories[0].icon, CategoryIcon::Folder);

        // Each settings field on its own falls back to its default.
        let settings: Settings =
            serde_json::from_value(json!({ "hideAfterCopy": true, "autoPaste": false })).unwrap();
        assert_eq!(
            settings,
            Settings {
                hide_after_copy: true,
                auto_paste: false,
                ..Settings::default()
            }
        );
        let settings: Settings = serde_json::from_value(json!({ "closeToTray": false })).unwrap();
        assert!(!settings.hide_after_copy);
        assert!(settings.auto_paste);
        assert_eq!(library.prompts[0].last_used_at, None);
        assert!(serde_json::from_value::<Library>(json!({ "version": 1 })).is_err());
    }

    #[test]
    fn store_status_serializes_with_the_exact_typescript_shape() {
        let status = StoreStatus {
            mode: StoreMode::ReadOnly,
            message: "메시지".into(),
            preserved_files: vec!["C:\\data\\library.corrupt-1.json".into()],
            shortcut_error: String::new(),
        };
        assert_eq!(
            serde_json::to_value(&status).unwrap(),
            json!({
                "mode": "readOnly",
                "message": "메시지",
                "preservedFiles": ["C:\\data\\library.corrupt-1.json"],
                "shortcutError": ""
            })
        );
        let modes = [
            (StoreMode::Normal, "normal"),
            (StoreMode::Recovered, "recovered"),
            (StoreMode::Reset, "reset"),
            (StoreMode::ReadOnly, "readOnly"),
        ];
        for (mode, text) in modes {
            assert_eq!(serde_json::to_value(mode).unwrap(), json!(text));
        }
    }
}
