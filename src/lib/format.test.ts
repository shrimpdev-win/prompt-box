import { describe, expect, it } from 'vitest';
import { estimateTokens, formatCount, formatRelativeTime, formatShortcut, shortcutParts } from './format';

describe('estimateTokens', () => {
  it.each([
    ['', 0], ['한글', 3], ['漢字かなカナ', 9], ['abc123', 2],
    ['한A! ', 3], ['📝📝', 1], ['A'.repeat(25), 7],
  ] as const)('estimates %j as %d tokens', (text, expected) => {
    expect(estimateTokens(text)).toBe(expected);
  });
});

const MIN = 60_000;
const HOUR = 60 * MIN;
/** Local-time timestamp, so calendar-day buckets are time-zone independent. */
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();

describe('formatRelativeTime', () => {
  const now = at(2026, 10, 24, 15, 0); // Sat 24 Oct 2026, 15:00

  it('says 방금 under a minute (and for future times)', () => {
    expect(formatRelativeTime(now, now)).toBe('방금');
    expect(formatRelativeTime(now - 59_999, now)).toBe('방금');
    expect(formatRelativeTime(now + 5 * MIN, now)).toBe('방금');
  });

  it('counts minutes under an hour', () => {
    expect(formatRelativeTime(now - MIN, now)).toBe('1분 전');
    expect(formatRelativeTime(now - 59 * MIN - 59_999, now)).toBe('59분 전');
  });

  it('counts hours under a day', () => {
    expect(formatRelativeTime(now - HOUR, now)).toBe('1시간 전');
    expect(formatRelativeTime(now - 23 * HOUR - 59 * MIN, now)).toBe('23시간 전');
  });

  it('uses hours, not 어제, for yesterday within the last 24 hours', () => {
    expect(formatRelativeTime(at(2026, 10, 23, 22, 0), at(2026, 10, 24, 9, 0))).toBe('11시간 전');
  });

  it('says 어제 for the previous calendar day', () => {
    expect(formatRelativeTime(at(2026, 10, 23, 14, 59), now)).toBe('어제');
    expect(formatRelativeTime(at(2026, 10, 23, 0, 0), now)).toBe('어제');
  });

  it('counts calendar days under a week', () => {
    expect(formatRelativeTime(at(2026, 10, 22, 23, 0), now)).toBe('2일 전');
    // Saturday 23:00 seen on Monday 01:00 is 26 hours ago but two calendar days.
    expect(formatRelativeTime(at(2026, 10, 24, 23, 0), at(2026, 10, 26, 1, 0))).toBe('2일 전');
    expect(formatRelativeTime(at(2026, 10, 18, 8, 0), now)).toBe('6일 전');
  });

  it('shows the date from a week on', () => {
    expect(formatRelativeTime(at(2026, 10, 17, 20, 0), now)).toBe('2026. 10. 17.');
    expect(formatRelativeTime(at(2025, 3, 5, 12, 0), now)).toBe('2025. 3. 5.');
  });

  it('defaults now to the current time', () => {
    expect(formatRelativeTime(Date.now())).toBe('방금');
    expect(formatRelativeTime(Date.now() - 5 * MIN)).toBe('5분 전');
  });
});

describe('formatCount', () => {
  it('formats a use count', () => {
    expect(formatCount(0)).toBe('0회 사용');
    expect(formatCount(1)).toBe('1회 사용');
    expect(formatCount(23)).toBe('23회 사용');
    expect(formatCount(1234)).toBe('1,234회 사용');
  });
});

describe('formatShortcut', () => {
  it('shows a Tauri accelerator the Windows way', () => {
    expect(formatShortcut('CommandOrControl+Shift+Space')).toBe('Ctrl + Shift + Space');
    expect(formatShortcut('CmdOrCtrl+Alt+KeyP')).toBe('Ctrl + Alt + P');
    expect(formatShortcut('Control+Digit1')).toBe('Ctrl + 1');
    expect(formatShortcut('Super+F12')).toBe('Win + F12');
    expect(formatShortcut('Shift+ArrowUp')).toBe('Shift + ↑');
    expect(formatShortcut('Alt+Enter')).toBe('Alt + Enter');
    expect(formatShortcut('Ctrl+Escape')).toBe('Ctrl + Esc');
  });

  it('is case-insensitive and tolerates spaces', () => {
    expect(formatShortcut('ctrl+shift+a')).toBe('Ctrl + Shift + A');
    expect(formatShortcut(' Ctrl + K ')).toBe('Ctrl + K');
  });

  it('handles the plus key', () => {
    expect(formatShortcut('Ctrl+Plus')).toBe('Ctrl + +');
    expect(formatShortcut('Ctrl++')).toBe('Ctrl + +');
  });

  it('returns an empty string for a disabled shortcut', () => {
    expect(formatShortcut('')).toBe('');
    expect(formatShortcut('   ')).toBe('');
  });

  it('exposes the individual keys', () => {
    expect(shortcutParts('CommandOrControl+Shift+Space')).toEqual(['Ctrl', 'Shift', 'Space']);
    expect(shortcutParts('Numpad5')).toEqual(['Num 5']);
    expect(shortcutParts('')).toEqual([]);
  });
});
