// Template syntax (docs/ARCHITECTURE.md → "Template syntax"):
// - `{{name}}` is a variable; name = trimmed text between the braces, any
//   characters except `{`, `}` and newlines. An empty name is not a variable.
// - The same name may appear several times; it is one variable.
// - `\{{` is an escaped literal `{{` (rendered and copied as `{{`).
// - An unclosed `{{`, or a newline inside the braces, is plain text.
// - A name starting with `@` is a system variable (`{{@클립보드}}`, `{{@오늘}}`…):
//   filled by the app when the prompt is used, never an input field. An unknown
//   `@name` stays as written.

import type { VariableSpec } from './types';
import { getLocale, t, type Locale } from './i18n';

export type TemplateSegment =
  | { kind: 'text'; text: string }
  | { kind: 'var'; name: string }
  | { kind: 'system'; name: string };

/** Internal token: a variable keeps its source text for unfilled output. */
type Token = { kind: 'text'; text: string } | { kind: 'var' | 'system'; name: string; raw: string };

export const SYSTEM_PREFIX = '@';
export const CLIPBOARD_VARIABLES = ['@클립보드', '@clipboard'] as const;
export const CLIPBOARD_VARIABLE = CLIPBOARD_VARIABLES[0];

/** The system variables the app fills, with what each becomes (shown by the editor's autocomplete). */
const definitions = [
  { names: CLIPBOARD_VARIABLES, describe: () => t("사용할 때의 클립보드 글") },
  { names: ['@오늘', '@today'], describe: () => t("오늘 날짜 (YYYY-MM-DD)") },
  { names: ['@지금', '@now'], describe: () => t("날짜와 시각 (YYYY-MM-DD HH:mm)") },
  { names: ['@요일', '@weekday'], describe: () => t("오늘 요일") },
] as const;

export const ALL_SYSTEM_VARIABLE_NAMES: readonly string[] = definitions.flatMap(({ names }) => [...names]);

export function getSystemVariables(locale: Locale = getLocale()) {
  const preferred = locale === 'ko' ? 0 : 1;
  return definitions.map(({ names, describe }) => ({
    name: names[preferred], alias: names[1 - preferred], description: describe(),
  }));
}

export const SYSTEM_VARIABLES = definitions.map(({ names, describe }) => ({
  get name() { return names[getLocale() === 'ko' ? 0 : 1]; },
  get description() { return describe(); },
}));

export function isSystemVariable(name: string): boolean {
  return name.startsWith(SYSTEM_PREFIX);
}

/** Values of the system variables; unknown `@names` are absent and stay as written. */
export type SystemValues = Readonly<Record<string, string>>;

/** Shown instead of the clipboard text where the prompt is only displayed, not used. */
export const CLIPBOARD_PLACEHOLDER = '‹클립보드›';

const pad = (n: number) => String(n).padStart(2, '0');
const weekdayFormatters = new Map<Locale, Intl.DateTimeFormat>();

/** System variable values at `now` (local time), with `clipboard` as the clipboard text. */
export function systemValues(now: Date, clipboard: string, locale: Locale = getLocale()): SystemValues {
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const timestamp = `${date} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  let formatter = weekdayFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : locale, { weekday: 'long', timeZone: 'UTC' });
    weekdayFormatters.set(locale, formatter);
  }
  const localCalendarDate = new Date(0);
  localCalendarDate.setUTCFullYear(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = formatter.format(localCalendarDate);
  return {
    '@클립보드': clipboard, '@clipboard': clipboard,
    '@오늘': date, '@today': date,
    '@지금': timestamp, '@now': timestamp,
    '@요일': weekday, '@weekday': weekday,
  };
}

/** System variable values for showing a prompt (not using it): the clipboard is only named. */
export function previewSystemValues(now: Date = new Date(), locale: Locale = getLocale()): SystemValues {
  return systemValues(now, t(CLIPBOARD_PLACEHOLDER), locale);
}

/** True when filling `template` needs the clipboard text. */
export function usesClipboard(template: string): boolean {
  return tokenize(template).some((token) => token.kind === 'system' && CLIPBOARD_VARIABLES.some(name => name === token.name));
}

function tokenize(template: string): Token[] {
  const tokens: Token[] = [];
  let text = '';
  let i = 0;
  const len = template.length;
  while (i < len) {
    if (template.charCodeAt(i) === 92 /* '\\' */) {
      let j = i;
      while (j < len && template.charCodeAt(j) === 92) j += 1;
      if (j + 1 < len && template.charCodeAt(j) === 123 && template.charCodeAt(j + 1) === 123) {
        const count = j - i;
        text += '\\'.repeat(Math.floor(count / 2));
        if (count % 2 === 1) {
          text += '{{';
          i = j + 2;
        } else {
          i = j;
        }
        continue;
      }
      text += template.slice(i, j);
      i = j;
      continue;
    }
    if (i + 1 < len && template.charCodeAt(i) === 123 && template.charCodeAt(i + 1) === 123) {
      const start = i + 2;
      let end = start;
      while (end < len) {
        const ch = template.charCodeAt(end);
        if (ch === 123 || ch === 125 || ch === 13 || ch === 10) break;
        end += 1;
      }
      if (end + 1 < len && template.charCodeAt(end) === 125 && template.charCodeAt(end + 1) === 125) {
        const raw = template.slice(i, end + 2);
        const name = template.slice(start, end).trim();
        if (!name) {
          text += raw; // `{{}}` / `{{  }}` stay literal
        } else {
          if (text) {
            tokens.push({ kind: 'text', text });
            text = '';
          }
          tokens.push({ kind: isSystemVariable(name) ? 'system' : 'var', name, raw });
        }
        i = end + 2;
        continue;
      }
    }
    text += template[i];
    i += 1;
  }
  if (text) tokens.push({ kind: 'text', text });
  return tokens;
}

/**
 * Splits a template into rendered text and variable segments. Escapes are
 * already resolved (`\{{` → `{{`), adjacent text is merged, no empty text.
 */
export function segmentTemplate(template: string): TemplateSegment[] {
  return tokenize(template).map((t): TemplateSegment =>
    t.kind === 'text' ? { kind: 'text', text: t.text } : { kind: t.kind, name: t.name },
  );
}

/** Unique variable names (system variables excluded) in order of first appearance. */
export function parseVariables(template: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const t of tokenize(template)) {
    if (t.kind === 'var' && !seen.has(t.name)) {
      seen.add(t.name);
      names.push(t.name);
    }
  }
  return names;
}

/** Metadata used for a variable that has none yet. */
export function defaultVariableSpec(name: string): VariableSpec {
  return { name, kind: 'text', options: [], defaultValue: '', description: '' };
}

/**
 * Returns one spec per template variable, in template order: existing
 * metadata is kept (matched by name), new names get defaults, specs whose
 * variable disappeared from the template are dropped. Returns new objects.
 */
export function syncVariableSpecs(
  template: string,
  specs: readonly VariableSpec[],
): VariableSpec[] {
  const byName = new Map<string, VariableSpec>();
  for (const spec of specs) {
    const key = spec.name.trim();
    if (!byName.has(key)) byName.set(key, spec);
  }
  return parseVariables(template).map((name) => {
    const spec = byName.get(name);
    if (!spec) return defaultVariableSpec(name);
    const { rememberLastInput, ...fields } = spec;
    return { ...fields, name, options: [...spec.options], ...(rememberLastInput === false && { rememberLastInput }) };
  });
}

export type VariableValues = Readonly<Record<string, string | undefined>>;

function valueOf(values: VariableValues, name: string): string | undefined {
  // Own properties only: a variable called `constructor` must not pick up Object.prototype.
  return Object.prototype.hasOwnProperty.call(values, name) ? values[name] : undefined;
}

/**
 * Replaces every occurrence of each variable with its value (an empty string
 * is a valid value) and resolves escapes. A variable with no value at all
 * (key absent / undefined) is left as written, e.g. `{{ 언어 }}`. System
 * variables take their value from `system`; without one they stay as written.
 */
export function fillTemplate(template: string, values: VariableValues, system: SystemValues = {}): string {
  let out = '';
  for (const t of tokenize(template)) {
    if (t.kind === 'text') {
      out += t.text;
    } else {
      const value = valueOf(t.kind === 'system' ? system : values, t.name);
      out += value === undefined ? t.raw : value;
    }
  }
  return out;
}

/** Variable names (template order) whose value is missing or blank. */
export function emptyVariables(template: string, values: VariableValues): string[] {
  return parseVariables(template).filter((name) => {
    const value = valueOf(values, name);
    return value === undefined || value.trim() === '';
  });
}
