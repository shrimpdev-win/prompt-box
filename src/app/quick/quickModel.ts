import { t } from '../../lib/i18n';
// Pure helpers for the quick popup (no React, no store access).
import { formatNumber, formatRelativeTime } from '../../lib/format';
import { fillTemplate, previewSystemValues, segmentTemplate, syncVariableSpecs, type SystemValues } from '../../lib/template';
import type { Category, Prompt, SortKey, VariableSpec } from '../../lib/types';
import type { View } from '../store';

/** Joins truthy class names. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** Rows that get an `Alt+N` badge / shortcut. */
export const ALT_PICK_LIMIT = 9;

/**
 * The store searches every prompt while a query is typed, whatever the view. The popup's scope select
 * narrows that to one category, so a category scope also applies to search results.
 */
export function scopeResults(visible: readonly Prompt[], view: View, query: string): Prompt[] {
  if (view.kind !== 'category' || !query.trim()) return visible as Prompt[];
  return visible.filter((p) => p.categoryId === view.categoryId);
}

const SORT_LABELS: Record<SortKey, string> = {
  get recent() { return t("최근 사용순"); },
  get popular() { return t("많이 쓴 순"); },
  get name() { return t("이름순"); },
  get created() { return t("만든 순"); },
  get favorite() { return t("즐겨찾기"); },
  get category() { return t("카테고리"); },
  get variables() { return t("변수"); },
};

export function sortLabel(sort: SortKey): string {
  return SORT_LABELS[sort] ?? '';
}

// Colour bar per category: the same theme tokens (`--pb-cat-0…7`, by position) as the library window,
// so a category has one colour in both windows.
export function categoryColor(categories: readonly Category[], categoryId: string): string {
  const index = categories.findIndex((c) => c.id === categoryId);
  return index < 0 ? 'var(--pb-color-text-secondary)' : `var(--pb-cat-${index % 8})`;
}

/** `코딩 · 24회 · 11분 전` (never used: `코딩 · 0회`). */
export function rowMeta(prompt: Prompt, categoryName: string, now: number = Date.now()): string {
  const parts = [categoryName || t("카테고리 없음"), t("{0}회", formatNumber(prompt.useCount))];
  if (prompt.lastUsedAt !== null) parts.push(formatRelativeTime(prompt.lastUsedAt, now));
  return parts.join(' · ');
}

const fieldsByPrompt = new WeakMap<Prompt, readonly VariableSpec[]>();

/** The result badges, shortcuts and form share the same fields for an immutable prompt. */
export function fieldSpecs(prompt: Prompt): readonly VariableSpec[] {
  let fields = fieldsByPrompt.get(prompt);
  if (!fields) {
    fields = syncVariableSpecs(prompt.template, prompt.variables);
    fieldsByPrompt.set(prompt, fields);
  }
  return fields;
}

export function isBlank(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}

export type PreviewPart =
  | { kind: 'text'; text: string }
  | { kind: 'value'; name: string; text: string };

/** The completed text, with filled values marked for display. */
export function previewParts(
  template: string,
  values: Readonly<Record<string, string>>,
  system: SystemValues = previewSystemValues(),
): PreviewPart[] {
  const parts: PreviewPart[] = [];
  for (const segment of segmentTemplate(template)) {
    if (segment.kind === 'text') {
      parts.push(segment);
      continue;
    }
    const source = segment.kind === 'system' ? system : values;
    const value = Object.prototype.hasOwnProperty.call(source, segment.name) ? source[segment.name] : undefined;
    // Only the filler retains the original spelling of unresolved tokens.
    if (value === undefined) return [{ kind: 'text', text: fillTemplate(template, values, system) }];
    if (value.trim()) parts.push({ kind: 'value', name: segment.name, text: value });
    else if (value) parts.push({ kind: 'text', text: value });
  }
  return parts;
}

/** Characters as a person counts them (code points, so an emoji is one). */
export function charCount(text: string): number {
  return Array.from(text).length;
}

/** Keep an empty choice and preserve a saved value missing from the current options. */
export function selectChoices(spec: VariableSpec, value: string): { value: string; label: string }[] {
  const choices = new Set(['', ...spec.options]);
  const options = Array.from(choices, value => ({ value, label: value || spec.description || t("선택하세요") }));
  if (!choices.has(value)) options.unshift({ value, label: value });
  return options;
}

/** The digit of Alt+1…9 (main row or numpad), else null. Other modifiers make it no match. */
export function altDigit(event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'code' | 'key'>): number | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(event.code) ?? /^([1-9])$/.exec(event.key);
  return m ? Number(m[1]) : null;
}

/** True when some text is selected (in the focused input/textarea, or on the page), so Ctrl+C should copy it. */
export function hasTextSelection(doc: Document = document): boolean {
  const active = doc.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    try {
      if (active.selectionStart !== null && active.selectionStart !== active.selectionEnd) return true;
    } catch {
      // input types without a selection API
    }
  }
  const selection = doc.getSelection?.();
  return !!selection && !selection.isCollapsed && selection.toString() !== '';
}

/** `최근: 회의록 요약 · 영어 메일 번역` — the last two prompts used, or '' when none was. */
export function recentLine(prompts: readonly Prompt[]): string {
  const recent = prompts
    .filter((p) => p.lastUsedAt !== null)
    .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))
    .slice(0, 2)
    .map((p) => p.title);
  return recent.length ? t("최근: {0}", recent.join(' · ')) : '';
}
