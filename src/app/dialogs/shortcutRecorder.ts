import { t } from '../../lib/i18n';
// Turns a key press in the 전역 단축키 field into a Tauri accelerator, and
// refuses combinations that must not become a global shortcut: it is
// registered system-wide (RegisterHotKey), so Ctrl+C would stop copying in
// every program, and PromptBox's own Ctrl+Enter/K/N/E/, would stop working.

export const SHORTCUT_MESSAGES = {
  get taken() { return t("다른 기능과 겹치는 조합이라 쓸 수 없어요."); },
  get needsModifiers() { return t("Ctrl, Alt, Shift 중 두 개 이상을 누르거나 Win 키를 포함해 주세요. F1~F24는 수정자 하나로도 쓸 수 있어요."); },
  get unsupportedKey() { return t("이 키는 단축키로 쓸 수 없어요."); },
} as const;

/** What the recorder reads from a keydown event. */
export interface ShortcutKeys {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  getModifierState?(key: 'AltGraph'): boolean;
}

export type ShortcutRecording =
  /** Only modifiers (or an IME mode key) so far: keep waiting for the real key. */
  | { kind: 'wait' }
  /** Backspace / Delete alone: turn the global shortcut off. */
  | { kind: 'disable' }
  | { kind: 'combo'; accelerator: string }
  /** `accelerator` is null when the key cannot be written as one. */
  | { kind: 'rejected'; accelerator: string | null; message: string };

/** Keys that only modify another key. */
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'OS', 'Super', 'Hyper', 'Fn', 'FnLock']);

/** IME mode keys (한/영, 한자, …): pressing them while the field has focus is not an attempt at a shortcut. */
const IME_KEYS = new Set([
  'HangulMode',
  'HanjaMode',
  'JunjaMode',
  'KanaMode',
  'KanjiMode',
  'Convert',
  'NonConvert',
  'Alphanumeric',
  'Hiragana',
  'Katakana',
  'HiraganaKatakana',
  'ZenkakuHankaku',
  'Eisu',
]);

/** Physical key codes (KeyboardEvent.code) that the global-shortcut plugin accepts as-is. */
const NAMED_CODES = new Set([
  'Space', 'Enter', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Comma', 'Period', 'Slash', 'Semicolon',
  'Quote', 'BracketLeft', 'BracketRight', 'Backslash', 'Minus', 'Equal', 'Backquote',
  'PrintScreen', 'Pause', 'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide',
  'NumpadDecimal', 'NumpadEnter',
]);

/**
 * Taken combinations: the editing/system keys everyone relies on and
 * PromptBox's own shortcuts (Ctrl+Enter copies, Ctrl+K searches, …).
 */
const RESERVED = new Set([
  ...['C', 'X', 'V', 'A', 'Z', 'Y', 'S', 'P', 'F', 'W', 'R', 'T', 'Tab'].map((key) => `CommandOrControl+${key}`),
  ...['Enter', 'NumpadEnter', 'K', 'N', 'E', 'D', 'B', 'M', 'Comma'].map((key) => `CommandOrControl+${key}`),
  // 그대로 복사 in the library window.
  'CommandOrControl+Shift+C',
  'Alt+F4',
  'Alt+Tab',
  'Alt+Space',
  ...['L', 'D', 'E', 'R', 'V', 'Space', 'Tab'].map(key => `Super+${key}`),
  'Shift+Super+S',
]);

/** Accelerator token for a physical key, or null when it can't be part of a shortcut. */
export function acceleratorKey(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code) || /^Numpad[0-9]$/.test(code) || NAMED_CODES.has(code)) return code;
  return null;
}

/**
 * One key press → what the field should do with it (`CommandOrControl+Shift+P`
 * style accelerators). A shortcut needs two of Ctrl/Alt/Shift, or Win; a single
 * key never works, and the RESERVED combinations are refused.
 */
export function recordShortcut(keys: ShortcutKeys): ShortcutRecording {
  if (keys.getModifierState?.('AltGraph') || MODIFIER_KEYS.has(keys.key) || IME_KEYS.has(keys.key)) return { kind: 'wait' };
  const anyModifier = keys.ctrlKey || keys.altKey || keys.shiftKey || keys.metaKey;
  if (!anyModifier && (keys.key === 'Backspace' || keys.key === 'Delete')) return { kind: 'disable' };
  const key = acceleratorKey(keys.code);
  if (!key) return { kind: 'rejected', accelerator: null, message: SHORTCUT_MESSAGES.unsupportedKey };

  const parts: string[] = [];
  if (keys.ctrlKey) parts.push('CommandOrControl');
  if (keys.altKey) parts.push('Alt');
  if (keys.shiftKey) parts.push('Shift');
  if (keys.metaKey) parts.push('Super');
  parts.push(key);
  const accelerator = parts.join('+');

  if (RESERVED.has(accelerator)) return { kind: 'rejected', accelerator, message: SHORTCUT_MESSAGES.taken };
  const held = Number(keys.ctrlKey) + Number(keys.altKey) + Number(keys.shiftKey);
  const required = /^F\d+$/.test(key) ? 1 : 2;
  if (!keys.metaKey && held < required) return { kind: 'rejected', accelerator, message: SHORTCUT_MESSAGES.needsModifiers };
  return { kind: 'combo', accelerator };
}
