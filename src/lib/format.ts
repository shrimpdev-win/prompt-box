import { t, getLocale } from './i18n';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const CJK_CHARACTER = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Approximate token count, accumulating hundredths before rounding once. */
export function estimateTokens(text: string): number {
  let hundredths = 0;
  for (const character of text) {
    if (CJK_CHARACTER.test(character)) hundredths += 140;
    else if (/[A-Za-z0-9]/.test(character)) hundredths += 28;
    else hundredths += 45;
  }
  return Math.ceil(hundredths / 100);
}

function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Whole local calendar days from `from` to `to` (DST-safe). */
function calendarDaysBetween(from: number, to: number): number {
  return Math.round((startOfLocalDay(to) - startOfLocalDay(from)) / DAY);
}

/**
 * Korean relative time:
 * `방금` (< 1 min, also for future times) · `N분 전` (< 1 h) · `N시간 전` (< 24 h) ·
 * `어제` (previous calendar day) · `N일 전` (2–6 calendar days) · `YYYY. M. D.` (local date).
 */
export function formatRelativeTime(ms: number, now: number = Date.now()): string {
  const elapsed = now - ms;
  if (elapsed < MINUTE) return t("방금");
  if (elapsed < HOUR) return t("{0}분 전", Math.floor(elapsed / MINUTE));
  if (elapsed < DAY) return t("{0}시간 전", Math.floor(elapsed / HOUR));
  const days = calendarDaysBetween(ms, now);
  if (days < 1) return t("{0}시간 전", Math.floor(elapsed / HOUR)); // only on a 25-hour DST day
  if (days === 1) return t("어제");
  if (days < 7) return t("{0}일 전", days);
  const d = new Date(ms);
  if (getLocale() !== 'ko') return new Intl.DateTimeFormat(getLocale(), { year: 'numeric', month: 'short', day: 'numeric' }).format(d);
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
}

/** `23회 사용` (thousands are grouped: `1,234회 사용`). */
export function formatCount(n: number): string {
  return t("{0}회 사용", formatNumber(n));
}

export function formatNumber(n: number): string {
  return n.toLocaleString(getLocale());
}

// Display names for the modifiers of a Tauri accelerator (Windows wording).
const MODIFIER_LABELS: Record<string, string> = {
  commandorcontrol: 'Ctrl',
  commandorctrl: 'Ctrl',
  cmdorcontrol: 'Ctrl',
  cmdorctrl: 'Ctrl',
  control: 'Ctrl',
  ctrl: 'Ctrl',
  command: 'Win',
  cmd: 'Win',
  super: 'Win',
  meta: 'Win',
  win: 'Win',
  windows: 'Win',
  alt: 'Alt',
  option: 'Alt',
  altgr: 'AltGr',
  shift: 'Shift',
};

const KEY_LABELS: Record<string, string> = {
  space: 'Space',
  enter: 'Enter',
  return: 'Enter',
  escape: 'Esc',
  esc: 'Esc',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Del',
  del: 'Del',
  insert: 'Ins',
  ins: 'Ins',
  home: 'Home',
  end: 'End',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  up: '↑',
  arrowup: '↑',
  down: '↓',
  arrowdown: '↓',
  left: '←',
  arrowleft: '←',
  right: '→',
  arrowright: '→',
  plus: '+',
  minus: '-',
  equal: '=',
  comma: ',',
  period: '.',
  slash: '/',
  backslash: '\\',
  semicolon: ';',
  quote: "'",
  backquote: '`',
  bracketleft: '[',
  bracketright: ']',
  capslock: 'CapsLock',
  numlock: 'NumLock',
  scrolllock: 'ScrollLock',
  printscreen: 'PrtSc',
  pause: 'Pause',
  numpadadd: 'Num +',
  numpadsubtract: 'Num -',
  numpadmultiply: 'Num *',
  numpaddivide: 'Num /',
  numpaddecimal: 'Num .',
  numpadenter: 'Num Enter',
  numpadequal: 'Num =',
};

function keyLabel(token: string): string {
  const lower = token.toLowerCase();
  const modifier = MODIFIER_LABELS[lower];
  if (modifier) return modifier;
  const named = KEY_LABELS[lower];
  if (named) return named;
  let m = /^key([a-z])$/.exec(lower);
  if (m) return m[1].toUpperCase();
  m = /^digit(\d)$/.exec(lower);
  if (m) return m[1];
  m = /^(?:numpad|num)(\d)$/.exec(lower);
  if (m) return `Num ${m[1]}`;
  if (/^f\d{1,2}$/.test(lower)) return lower.toUpperCase();
  if (token.length === 1) return token.toUpperCase();
  return token;
}

/**
 * The keys of a Tauri accelerator as display labels, e.g.
 * `CommandOrControl+Shift+Space` → `['Ctrl', 'Shift', 'Space']` (handy for `<Kbd>`).
 * Empty accelerator (= disabled) → `[]`.
 */
export function shortcutParts(accelerator: string): string[] {
  let acc = accelerator.trim();
  if (!acc) return [];
  // A literal `+` key: `Ctrl++` or just `+`.
  if (acc === '+') acc = 'Plus';
  else if (acc.endsWith('++')) acc = `${acc.slice(0, -1)}Plus`;
  return acc
    .split('+')
    .map((token) => token.trim())
    .filter(Boolean)
    .map(keyLabel);
}

/** `CommandOrControl+Shift+Space` → `Ctrl + Shift + Space`; empty → `''`. */
export function formatShortcut(accelerator: string): string {
  return shortcutParts(accelerator).join(' + ');
}
