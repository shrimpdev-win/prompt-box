import { t } from '../../lib/i18n';
import { IMPORT_LIMITS, MAX_TAGS, MESSAGES, TITLE_MAX_CHARS } from '../../lib/libraryLimits';
// Pure editing model behind the prompt editor dialog: no React, no store.
import type { Category, Prompt, VariableKind, VariableSpec } from '../../lib/types';
import { syncVariableSpecs } from '../../lib/template';

// Limits of the backend (it enforces the import limits on save, so every export imports again).
export const TITLE_MAX_LENGTH = TITLE_MAX_CHARS;
export const TEMPLATE_MAX_LENGTH = IMPORT_LIMITS.maxTemplateChars;
/** Every other stored text: description, usage note, each tag, each variable's name / default / hint / option. */
export const TEXT_MAX_LENGTH = IMPORT_LIMITS.maxTextChars;
export { MAX_TAGS };
export const MAX_VARIABLES = IMPORT_LIMITS.maxVariables;
export const MAX_VARIABLE_OPTIONS = IMPORT_LIMITS.maxVariableOptions;

export const LIMIT_MESSAGES = {
  get template() { return t(MESSAGES.templateTooLong); },
  get variables() { return t(MESSAGES.tooManyVariables); },
  get description() { return t(MESSAGES.descriptionTooLong); },
  get usageNote() { return t(MESSAGES.usageNoteTooLong); },
  get tag() { return t(MESSAGES.tagTooLong); },
  get variableName() { return t(MESSAGES.variableNameTooLong); },
  get defaultValue() { return t(MESSAGES.defaultValueTooLong); },
  get hint() { return t(MESSAGES.variableHintTooLong); },
  get option() { return t(MESSAGES.optionTooLong); },
} as const;

/** More than `max` characters (code points, like the backend counts). */
function tooLong(text: string, max: number): boolean {
  return text.length > max && Array.from(text).length > max;
}

export const VARIABLE_KIND_OPTIONS: { value: VariableKind; label: string }[] = [
  { value: 'text', get label() { return t("한 줄"); } },
  { value: 'multiline', get label() { return t("여러 줄"); } },
  { value: 'select', get label() { return t("선택"); } },
];

export interface PromptDraft {
  title: string;
  description: string;
  usageNote: string;
  categoryId: string;
  tags: string[];
  /** Text typed in the tag box that has not become a tag yet (saved as tags too). */
  tagInput: string;
  template: string;
  /** Always in sync with `template` (syncVariableSpecs). */
  variables: VariableSpec[];
  /** Raw 선택지 text per variable name, so typing ", " is never reformatted. */
  optionsText: Record<string, string>;
  /**
   * Settings of every variable seen in this editing session, so a variable that
   * disappears for a moment while the template is being typed gets its
   * settings back when it reappears.
   */
  memory: Record<string, VariableSpec>;
}

export interface DraftErrors {
  title?: string;
  description?: string;
  usageNote?: string;
  categoryId?: string;
  tags?: string;
  /** Required, too long, more than 50 variables, or a variable name that is too long. */
  template?: string;
  /** Variable name → message for its 선택지 field. */
  options: Record<string, string>;
  /** Variable name → message for its 기본값 field. */
  defaults: Record<string, string>;
  /** Variable name → message for its 입력 힌트 field. */
  hints: Record<string, string>;
}

const LIST_SEPARATOR = /[,，]/;

/** "a, b,,a , c" → ["a", "b", "c"] (trimmed, empty parts dropped, de-duplicated). */
export function splitList(text: string): string[] {
  const out = new Set<string>();
  for (const part of text.split(LIST_SEPARATOR)) {
    const item = part.trim();
    if (item) out.add(item);
  }
  return [...out];
}

/** Appends `incoming` tags that are not there yet (case-insensitive). */
function mergeTags(tags: readonly string[], incoming: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...tags, ...incoming]) {
    const tag = raw.trim();
    const key = tag.toLocaleLowerCase();
    if (tag && !seen.has(key)) {
      seen.add(key);
      out.push(tag);
    }
  }
  return out;
}

function remember(
  memory: Record<string, VariableSpec>,
  specs: readonly VariableSpec[],
): Record<string, VariableSpec> {
  return { ...memory, ...Object.fromEntries(specs.map((spec) => [spec.name, spec])) };
}

/** First candidate that is an existing category, else the first category ('' when there is none). */
export function resolveCategoryId(
  candidates: readonly (string | null | undefined)[],
  categories: readonly Category[],
): string {
  for (const id of candidates) {
    if (id && categories.some((c) => c.id === id)) return id;
  }
  return categories.length > 0 ? categories[0].id : '';
}

export function emptyDraft(categoryId: string): PromptDraft {
  return {
    title: '',
    description: '',
    usageNote: '',
    categoryId,
    tags: [],
    tagInput: '',
    template: '',
    variables: [],
    optionsText: {},
    memory: {},
  };
}

export function draftFromPrompt(prompt: Prompt, categoryId: string = prompt.categoryId): PromptDraft {
  const variables = syncVariableSpecs(prompt.template, prompt.variables);
  const optionsText: Record<string, string> = Object.fromEntries(variables.map((spec) => [spec.name, spec.options.join(', ')]));
  return {
    title: prompt.title,
    description: prompt.description,
    usageNote: prompt.usageNote,
    categoryId,
    tags: [...prompt.tags],
    tagInput: '',
    template: prompt.template,
    variables,
    optionsText,
    memory: remember({}, variables),
  };
}

/** New template text; the variable list follows it (syncVariableSpecs), keeping known settings. */
export function setTemplate(draft: PromptDraft, template: string): PromptDraft {
  const current = new Set(draft.variables.map((v) => v.name));
  const pool = [
    ...draft.variables,
    ...Object.keys(draft.memory)
      .filter((name) => !current.has(name))
      .map((name) => draft.memory[name]),
  ];
  const variables = syncVariableSpecs(template, pool);
  return { ...draft, template, variables, memory: remember(draft.memory, variables) };
}

export function updateVariable(
  draft: PromptDraft,
  name: string,
  patch: Partial<Omit<VariableSpec, 'name'>>,
): PromptDraft {
  const variables = draft.variables.map((v) => (v.name === name ? { ...v, ...patch } : v));
  return { ...draft, variables, memory: remember(draft.memory, variables) };
}

export function optionsTextOf(draft: PromptDraft, spec: VariableSpec): string {
  return Object.prototype.hasOwnProperty.call(draft.optionsText, spec.name)
    ? draft.optionsText[spec.name] : spec.options.join(', ');
}

export function setVariableOptionsText(draft: PromptDraft, name: string, text: string): PromptDraft {
  const options = splitList(text);
  const defaultValue = draft.variables.find((spec) => spec.name === name)?.defaultValue ?? '';
  const next = updateVariable(draft, name, { options, defaultValue: options.includes(defaultValue) ? defaultValue : '' });
  return { ...next, optionsText: { ...next.optionsText, [name]: text } };
}

export function renameVariable(draft: PromptDraft, oldName: string, input: string): PromptDraft {
  const name = input.trim();
  const spec = draft.variables.find((v) => v.name === oldName);
  if (!spec || !name || name.startsWith('@') || /[{}\r\n]/.test(name) || tooLong(name, TEXT_MAX_LENGTH) ||
      draft.variables.some((v) => v.name === name)) return draft;

  // Consume backslash pairs and literal openers before matching live variables.
  const template = draft.template.replace(/\\\\|\\\{\{|\{\{([^{}\r\n]*)\}\}/g,
    (raw: string, inner?: string) => inner?.trim() === oldName ? '{{' + name + '}}' : raw);
  const variables = draft.variables.map((v) => v.name === oldName ? { ...v, name } : v);
  const memory = remember(draft.memory, variables);
  delete memory[oldName];
  const optionsText = { ...draft.optionsText, [name]: optionsTextOf(draft, spec) };
  delete optionsText[oldName];
  return { ...draft, template, variables, memory, optionsText };
}

/** Typing a comma turns everything before it into tags. */
export function setTagInput(draft: PromptDraft, text: string): PromptDraft {
  if (!LIST_SEPARATOR.test(text)) return { ...draft, tagInput: text };
  const parts = text.split(LIST_SEPARATOR);
  const rest = parts.pop() ?? '';
  return {
    ...draft,
    tags: mergeTags(draft.tags, splitList(parts.join(','))),
    tagInput: rest.trimStart(),
  };
}

export function commitTagInput(draft: PromptDraft): PromptDraft {
  if (draft.tagInput === '') return draft;
  return { ...draft, tags: mergeTags(draft.tags, splitList(draft.tagInput)), tagInput: '' };
}

export function removeTag(draft: PromptDraft, tag: string): PromptDraft {
  return { ...draft, tags: draft.tags.filter((t) => t !== tag) };
}

/** Tags as they will be saved (including text still in the tag box). */
export function draftTags(draft: PromptDraft): string[] {
  return mergeTags(draft.tags, splitList(draft.tagInput));
}

export function validateDraft(draft: PromptDraft, categoryIds: readonly string[]): DraftErrors {
  const errors: DraftErrors = { options: Object.create(null), defaults: Object.create(null), hints: Object.create(null) };
  const title = draft.title.trim();
  if (!title) errors.title = t("제목을 입력하세요.");
  else if (tooLong(title, TITLE_MAX_LENGTH)) {
    errors.title = t("제목은 {0}자까지 쓸 수 있어요.", TITLE_MAX_LENGTH);
  }
  if (tooLong(draft.description.trim(), TEXT_MAX_LENGTH)) errors.description = LIMIT_MESSAGES.description;
  if (tooLong(draft.usageNote.trim(), TEXT_MAX_LENGTH)) errors.usageNote = LIMIT_MESSAGES.usageNote;
  if (!categoryIds.includes(draft.categoryId)) errors.categoryId = t("카테고리를 고르세요.");
  const tags = draftTags(draft);
  if (tags.length > MAX_TAGS) errors.tags = t("태그는 {0}개까지 넣을 수 있어요.", MAX_TAGS);
  else if (tags.some((tag) => tooLong(tag, TEXT_MAX_LENGTH))) errors.tags = LIMIT_MESSAGES.tag;
  if (!draft.template.trim()) errors.template = t("템플릿을 입력하세요.");
  else if (tooLong(draft.template, TEMPLATE_MAX_LENGTH)) errors.template = LIMIT_MESSAGES.template;
  else if (draft.variables.length > MAX_VARIABLES) errors.template = LIMIT_MESSAGES.variables;
  else if (draft.variables.some((spec) => tooLong(spec.name, TEXT_MAX_LENGTH))) {
    errors.template = LIMIT_MESSAGES.variableName;
  }
  for (const spec of draft.variables) {
    if (spec.kind === 'select') {
      if (spec.options.length === 0) errors.options[spec.name] = t("선택지를 하나 이상 입력하세요.");
      else if (spec.options.length > MAX_VARIABLE_OPTIONS) errors.options[spec.name] = t(MESSAGES.tooManyVariableOptions);
      else if (spec.options.some((option) => tooLong(option, TEXT_MAX_LENGTH))) errors.options[spec.name] = LIMIT_MESSAGES.option;
    } else if (tooLong(spec.defaultValue, TEXT_MAX_LENGTH)) {
      // (A select's default is one of its options.)
      errors.defaults[spec.name] = LIMIT_MESSAGES.defaultValue;
    }
    if (tooLong(spec.description.trim(), TEXT_MAX_LENGTH)) errors.hints[spec.name] = LIMIT_MESSAGES.hint;
  }
  return errors;
}

export function isDraftValid(errors: DraftErrors): boolean {
  return (
    !errors.title &&
    !errors.description &&
    !errors.usageNote &&
    !errors.categoryId &&
    !errors.tags &&
    !errors.template &&
    Object.keys(errors.options).length === 0 &&
    Object.keys(errors.defaults).length === 0 &&
    Object.keys(errors.hints).length === 0
  );
}

export function finalizeSpec(spec: VariableSpec): VariableSpec {
  const { rememberLastInput, ...fields } = spec;
  const isSelect = spec.kind === 'select';
  return {
    ...fields,
    options: isSelect ? [...spec.options] : [],
    defaultValue: isSelect && !spec.options.includes(spec.defaultValue) ? '' : spec.defaultValue,
    description: spec.description.trim(),
    ...(rememberLastInput === false && { rememberLastInput }),
  };
}

/**
 * The Prompt to hand to savePrompt. New prompt (`base` null): `id`, zero
 * counters and timestamps (the backend stamps them). Edit: keeps id, favourite,
 * counters and timestamps of `base`.
 */
export function buildPrompt(draft: PromptDraft, base: Prompt | null, id: string): Prompt {
  const fields = {
    title: draft.title.trim(),
    description: draft.description.trim(),
    usageNote: draft.usageNote.trim(),
    categoryId: draft.categoryId,
    tags: draftTags(draft),
    template: draft.template,
    variables: draft.variables.map(finalizeSpec),
  };
  if (base) {
    return {
      id: base.id,
      ...fields,
      favorite: base.favorite,
      useCount: base.useCount,
      lastUsedAt: base.lastUsedAt,
      createdAt: base.createdAt,
      updatedAt: base.updatedAt,
    };
  }
  return { id, ...fields, favorite: false, useCount: 0, lastUsedAt: null, createdAt: 0, updatedAt: 0 };
}
