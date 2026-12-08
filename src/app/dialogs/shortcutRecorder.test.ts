import { describe, expect, it } from 'vitest';
import { SHORTCUT_MESSAGES, recordShortcut, type ShortcutKeys } from './shortcutRecorder';

/** A key press: `press('Ctrl+Shift+KeyK')`, `press('Alt+F4')`, `press('Backspace')`. */
function press(combo: string, key?: string): ShortcutKeys {
  const parts = combo.split('+');
  const code = parts.pop() as string;
  const has = (name: string) => parts.includes(name);
  return {
    code,
    key: key ?? (code.startsWith('Key') ? code.slice(3).toLowerCase() : code),
    ctrlKey: has('Ctrl'),
    altKey: has('Alt'),
    shiftKey: has('Shift'),
    metaKey: has('Win'),
  };
}

describe('recordShortcut', () => {
  it('turns two of Ctrl/Alt/Shift, or Win, plus a key into an accelerator', () => {
    expect(recordShortcut(press('Ctrl+Shift+Space', ' '))).toEqual({ kind: 'combo', accelerator: 'CommandOrControl+Shift+Space' });
    expect(recordShortcut(press('Ctrl+Alt+KeyP'))).toEqual({ kind: 'combo', accelerator: 'CommandOrControl+Alt+P' });
    expect(recordShortcut(press('Alt+Shift+Digit1', '!'))).toEqual({ kind: 'combo', accelerator: 'Alt+Shift+1' });
    expect(recordShortcut(press('Win+KeyJ'))).toEqual({ kind: 'combo', accelerator: 'Super+J' });
    expect(recordShortcut(press('Win+Shift+F9'))).toEqual({ kind: 'combo', accelerator: 'Shift+Super+F9' });
    // Ctrl+Shift with a key PromptBox uses alone is fine: only the exact combinations are taken.
    expect(recordShortcut(press('Ctrl+Shift+KeyK'))).toEqual({ kind: 'combo', accelerator: 'CommandOrControl+Shift+K' });
  });

  it('refuses editing/system combinations and PromptBox shortcuts as taken', () => {
    const taken = [
      ...['C', 'X', 'V', 'A', 'Z', 'Y', 'S', 'P', 'F', 'W', 'R', 'T'].map((letter) => press(`Ctrl+Key${letter}`)),
      press('Ctrl+Tab', 'Tab'),
      press('Ctrl+Enter', 'Enter'),
      press('Ctrl+NumpadEnter', 'Enter'),
      press('Ctrl+KeyK'),
      press('Ctrl+KeyN'),
      press('Ctrl+KeyE'),
      press('Ctrl+Comma', ','),
      press('Alt+F4'),
      press('Alt+Tab', 'Tab'),
      press('Alt+Space', ' '),
      ...['KeyL', 'KeyD', 'KeyE', 'KeyR', 'KeyV', 'Space', 'Tab', 'Shift+KeyS'].map(key => press('Win+' + key)),
    ];
    for (const keys of taken) {
      const recorded = recordShortcut(keys);
      expect([keys.code, recorded.kind, recorded.kind === 'rejected' && recorded.message]).toEqual([
        keys.code,
        'rejected',
        '다른 기능과 겹치는 조합이라 쓸 수 없어요.',
      ]);
    }
    expect(recordShortcut(press('Ctrl+KeyC'))).toEqual({
      kind: 'rejected',
      accelerator: 'CommandOrControl+C',
      message: SHORTCUT_MESSAGES.taken,
    });
  });

  it('needs two of Ctrl/Alt/Shift unless Win is held; a single key never works', () => {
    for (const combo of ['Ctrl+KeyJ', 'Alt+KeyJ', 'Shift+KeyJ', 'F8', 'KeyQ', 'Space']) {
      const recorded = recordShortcut(press(combo));
      expect([combo, recorded.kind === 'rejected' && recorded.message]).toEqual([
        combo,
        SHORTCUT_MESSAGES.needsModifiers,
      ]);
    }
  });

  it('accepts function keys with a single modifier and ignores AltGraph input', () => {
    for (const combo of ['Ctrl+F1', 'Shift+F5', 'Alt+F24']) expect(recordShortcut(press(combo)).kind).toBe('combo');
    expect(recordShortcut({ ...press('Ctrl+Alt+KeyQ'), getModifierState: key => key === 'AltGraph' })).toEqual({ kind: 'wait' });
  });

  it('waits while only modifiers (or the 한/영 key) are down', () => {
    for (const key of ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'HangulMode', 'HanjaMode']) {
      expect(recordShortcut({ ...press('Ctrl+ControlLeft'), key })).toEqual({ kind: 'wait' });
    }
  });

  it('Backspace or Delete alone turns the shortcut off; keys without an accelerator are refused', () => {
    expect(recordShortcut(press('Backspace'))).toEqual({ kind: 'disable' });
    expect(recordShortcut(press('Delete'))).toEqual({ kind: 'disable' });
    expect(recordShortcut(press('Ctrl+Alt+IntlRo', 'ろ'))).toEqual({
      kind: 'rejected',
      accelerator: null,
      message: '이 키는 단축키로 쓸 수 없어요.',
    });
  });

  it('reads the physical key, so the Korean IME (Ctrl+Alt+ㅏ) still records K', () => {
    expect(recordShortcut(press('Ctrl+Alt+KeyK', 'ㅏ'))).toEqual({ kind: 'combo', accelerator: 'CommandOrControl+Alt+K' });
  });
});
