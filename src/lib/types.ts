// Shared data model. Rust mirrors these in src-tauri (serde camelCase).
// Timestamps are epoch milliseconds.

export type VariableKind = 'text' | 'multiline' | 'select';

export interface VariableSpec {
  /** Matches `{{name}}` in the template. */
  name: string;
  kind: VariableKind;
  /** Choices for `select`; empty otherwise. */
  options: string[];
  defaultValue: string;
  /** Optional hint shown as the field placeholder. */
  description: string;
  /** Omitted for variables that remember their last input. */
  rememberLastInput?: boolean;
}

export interface Prompt {
  id: string;
  title: string;
  /** One-line summary shown in the list. */
  description: string;
  /** "언제 쓰나요" — when this prompt is the right one to use. */
  usageNote: string;
  categoryId: string;
  tags: string[];
  template: string;
  /** Metadata for each variable in order of first appearance in `template`. */
  variables: VariableSpec[];
  favorite: boolean;
  useCount: number;
  lastUsedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export type CategoryIcon =
  | 'pen'
  | 'code'
  | 'translate'
  | 'list'
  | 'mail'
  | 'book'
  | 'megaphone'
  | 'image'
  | 'folder'
  | 'chat'
  | 'sparkle'
  | 'lightbulb'
  | 'briefcase'
  | 'chart'
  | 'search'
  | 'tag';

export const CATEGORY_ICONS: readonly CategoryIcon[] = [
  'pen',
  'code',
  'translate',
  'list',
  'mail',
  'book',
  'megaphone',
  'image',
  'folder',
  'chat',
  'sparkle',
  'lightbulb',
  'briefcase',
  'chart',
  'search',
  'tag',
];

export interface Category {
  id: string;
  name: string;
  icon: CategoryIcon;
  order: number;
}

export type ThemePreference = 'system' | 'light' | 'dark';
export const LANGUAGE_PREFERENCES = ['system', 'en', 'ko', 'zh', 'ja'] as const;
export type LanguagePreference = (typeof LANGUAGE_PREFERENCES)[number];

export interface Settings {
  theme: ThemePreference;
  language: LanguagePreference;
  /** Tauri accelerator, e.g. "CommandOrControl+Shift+Space". Empty = disabled. */
  globalShortcut: string;
  closeToTray: boolean;
  /** Library window: hide the window after `채워서 복사`. */
  hideAfterCopy: boolean;
  /** Quick popup: Enter pastes into the app that was in front (true) or only copies (false). */
  autoPaste: boolean;
  dockLeft?: boolean;
  dockPinned?: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  language: 'system',
  globalShortcut: 'CommandOrControl+Shift+Space',
  closeToTray: true,
  hideAfterCopy: false,
  autoPaste: true,
};

export interface Library {
  version: 1;
  /** Identifies the library to which remembered inputs belong. Renewed on replacement. */
  inputGeneration?: string;
  /** Bundled catalog upgrade marker; absent/zero in older and personal libraries. */
  catalogRevision?: number;
  categories: Category[];
  prompts: Prompt[];
  settings: Settings;
}

/** A snapshot taken inside the same transaction that deletes these prompts. */
export interface DeletedPrompts {
  library: Library;
  deleted: Prompt[];
}

export type ImportMode = 'merge' | 'replace';

/**
 * How the library was loaded this session (`get_store_status`).
 * normal: library.json read fine · recovered: library.json was unreadable and
 * library.json.bak was used · reset: neither was usable, started from the seed ·
 * readOnly: the data folder/file can't be read or written, nothing is saved.
 */
export type StoreMode = 'normal' | 'recovered' | 'reset' | 'readOnly';

export interface StoreStatus {
  mode: StoreMode;
  /** Localizable startup and backup notices, one per line. Empty when everything is current. */
  message: string;
  /** Absolute paths of files kept aside (e.g. library.corrupt-<ts>.json). */
  preservedFiles: string[];
  /** Why the global shortcut isn't active ('' when it is, or when it's disabled). */
  shortcutError: string;
}

export type SortKey = 'recent' | 'popular' | 'name' | 'created' | 'favorite' | 'category' | 'variables';
export type SortDirection = 'asc' | 'desc';
/** One transaction over the latest saved versions of the selected prompts. */
export type BulkAction =
  | { kind: 'delete' }
  | { kind: 'merge' }
  | { kind: 'favorite'; value: boolean }
  | { kind: 'move'; categoryId: string }
  | { kind: 'addTags' | 'removeTags'; tags: string[] };

/** Redacted local diagnostics snapshot (never contains prompts, variables, clipboard, or user paths). */
export interface DiagnosticsInfo {
  version: string;
  platform: string;
  storeMode: StoreMode;
  promptCount: number;
  categoryCount: number;
  shortcutConfigured: boolean;
  shortcutError: string;
  hasCrashLog: boolean;
  crashLogSizeBytes: number;
  lastCrashAt: string | null;
}

/** Local snapshot of a prompt's editable fields taken before a saved edit or restore. */
export interface PromptRevision {
  id: string;
  promptId: string;
  savedAt: number;
  title: string;
  description: string;
  usageNote: string;
  categoryId: string;
  tags: string[];
  template: string;
  variables: VariableSpec[];
}

export interface CategoryUsageStat {
  categoryId: string;
  name: string;
  promptCount: number;
  totalUses: number;
}

/** Local-only usage summary computed strictly from saved prompt counts and lastUsedAt. */
export interface UsageInsights {
  totalPrompts: number;
  totalUses: number;
  activeLast30Days: number;
  unusedPrompts: number;
  promptsWithVariables: number;
  topPrompts: Prompt[];
  categories: CategoryUsageStat[];
}
