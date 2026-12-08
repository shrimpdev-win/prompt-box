// In-memory backend used by api.ts outside Tauri (`npm run dev` in a browser,
// Vitest). Mirrors the Rust commands in docs/ARCHITECTURE.md, persists to
// localStorage and seeds from seed-data.json on first run.

import {
  BROWSER_DOWNLOAD_PATH, BROWSER_FILE_PREFIX, CATEGORY_NAME_MAX_CHARS, EXPORT_FILE_NAME,
  IMPORT_LIMITS, MAX_TAGS, MESSAGES, STORAGE_KEY, TITLE_MAX_CHARS,
} from './libraryLimits';
import { newId as randomId } from './id';
import { EDIT_CONFLICT, samePromptContent } from './promptContent';
import { catalogFingerprint } from './catalogFingerprint';
import { CATALOG_REVISION, isSampleLanguage, type SampleLanguage } from './catalogMetadata';
import { loadCatalogLibrary } from './catalogLoader';
import { planSampleLanguageWithCatalog, type SampleLanguageResult } from './sampleLanguagePlan';
import { resolveLocale } from './i18n';
import { needsCatalogUpgrade, planCatalogUpgradeWithSeed } from './catalogUpgradePlan';
import { parseVariables, syncVariableSpecs } from './template';
import {
  CATEGORY_ICONS,
  DEFAULT_SETTINGS,
  type Category,
  type DeletedPrompts,
  type BulkAction,
  type CategoryIcon,
  type ImportMode,
  type Library,
  type Prompt,
  type PromptRevision,
  type Settings,
  type StoreStatus,
  type ThemePreference,
  type VariableKind,
  type VariableSpec,
} from './types';

/** The command surface shared by the Rust backend (via invoke) and this mock. */
export interface Backend {
  changeSampleLanguage(language: SampleLanguage): Promise<SampleLanguageResult>;
  bulkPrompts(ids: string[], action: BulkAction, expected?: Prompt[]): Promise<Library>;
  loadLibrary(): Promise<Library>;
  upsertPrompt(prompt: Prompt, expected?: Prompt): Promise<Prompt>;
  restoreAutoBackup(): Promise<Library>;
  clearAllRevisions(): Promise<void>;
  listPromptRevisions(promptId: string): Promise<PromptRevision[]>;
  restorePromptRevision(promptId: string, revisionId: string, expected?: Prompt): Promise<Prompt>;
  deletePrompt(id: string): Promise<void>;
  deletePrompts(ids: string[], expected?: Prompt[]): Promise<DeletedPrompts>;
  restorePrompts(prompts: Prompt[], expectedInputGeneration?: string): Promise<Library>;
  duplicatePrompt(id: string): Promise<Prompt>;
  setFavorite(id: string, favorite: boolean): Promise<Prompt>;
  recordPromptUse(id: string): Promise<Prompt>;
  upsertCategory(category: Category): Promise<Category>;
  deleteCategory(id: string, moveTo: string): Promise<Library>;
  reorderCategories(ids: string[]): Promise<Category[]>;
  updateSettings(settings: Partial<Settings>): Promise<Settings>;
  exportLibrary(path: string, ids?: string[]): Promise<void>;
  importLibrary(path: string, mode: ImportMode): Promise<Library>;
  getDataDir(): Promise<string>;
  getStoreStatus(): Promise<StoreStatus>;
  revealDataDir(): Promise<void>;
}

export * from './libraryLimits';
/** `StoreStatus.message` per mode (docs/ARCHITECTURE.md → Robustness). */
export const STORE_MESSAGES = {
  recovered: '라이브러리 파일이 손상돼 직전 백업에서 복구했어요. 손상된 파일은 따로 보관했어요.',
  reset: '라이브러리 파일을 읽을 수 없어 기본 라이브러리로 시작했어요. 원래 파일은 따로 보관했어요.',
  readOnly: '라이브러리 파일을 열 수 없어 읽기 전용으로 실행 중이에요. 변경 사항은 저장되지 않아요.',
} as const;

/** Category created when a stored library has none. */
const FALLBACK_CATEGORY_NAME = '일반';
const REVISIONS_KEY = 'promptbox.revisions.v1';
const REPLACE_BACKUP_KEY = `${STORAGE_KEY}.before-replace`;
const AUTO_BACKUP_KEY = `${STORAGE_KEY}.bak`;
const REVISION_LIMIT = 10;
const MAX_HISTORY_BYTES = 5 * 1024 * 1024;
const EMPTY_REVISIONS = '{"version":1,"byPrompt":{}}';
const RESTORE_SNAPSHOT_ERROR = '이전 버전 스냅샷을 저장하지 못해 복원을 취소했어요. 기존 프롬프트는 그대로 유지돼요.';
const REPLACE_BACKUP_ERROR = '교체 전 자동 백업에 실패해 기존 라이브러리를 유지했어요. 백업 파일이 다른 프로그램에서 열려 있는지 확인한 뒤 다시 시도해 주세요.';
const BACKUP_WARNING = '변경 사항은 저장했지만 자동 백업을 갱신하지 못했어요. 설정의 데이터에서 백업을 내보내세요.';
const HISTORY_WARNING = '변경 사항은 저장했지만 버전 기록을 저장하지 못했어요.';
const SELECTION_CHANGED = '선택한 항목이 변경되어 작업을 취소했어요. 목록을 확인한 뒤 다시 실행해 주세요.';
const TX_KEY = 'promptbox.tx.v1';

interface DeletedEpoch {
  epoch: number;
  fingerprint: string;
  clearedRevisionIds?: string[];
}

interface RevisionHistory {
  byPrompt: Map<string, PromptRevision[]>;
  idEpochs: Map<string, number>;
  deletedEpochs: Map<string, DeletedEpoch>;
}

function serializeHistory({ byPrompt, idEpochs, deletedEpochs }: RevisionHistory): string {
  return JSON.stringify({
    version: 1, byPrompt: Object.fromEntries(byPrompt),
    ...(idEpochs.size && { idEpochs: Object.fromEntries(idEpochs) }),
    ...(deletedEpochs.size && { deletedEpochs: Object.fromEntries(deletedEpochs) }),
  });
}

function encodeHistory(history: RevisionHistory, livePrompts?: readonly Prompt[], protectedEntry?: PromptRevision): string {
  const encoded = serializeHistory(history);
  if (!exceedsBytes(encoded, MAX_HISTORY_BYTES)) return encoded;

  const utf8 = new TextEncoder();
  let bytes = utf8.encode(encoded).length;
  const live = livePrompts && new Set(livePrompts.map(p => p.id));
  const candidates = Array.from(history.byPrompt, ([id, entries]) => {
    const orphan = live && !live.has(id) && !history.deletedEpochs.has(id);
    const priority = protectedEntry?.promptId === id ? 2 : orphan ? 0 : 1;
    return entries.slice().reverse().filter(entry => entry !== protectedEntry).map(entry => ({ entry, priority }));
  }).flat();
  candidates.sort((a, b) => a.priority - b.priority || a.entry.savedAt - b.entry.savedAt);
  for (const { entry } of candidates) {
    const group = history.byPrompt.get(entry.promptId)!;
    group.splice(group.indexOf(entry), 1);
    bytes -= utf8.encode(JSON.stringify(entry)).length;
    if (group.length) bytes -= 1;
    else {
      history.byPrompt.delete(entry.promptId);
      bytes -= utf8.encode(JSON.stringify(entry.promptId)).length + 3 + Number(history.byPrompt.size > 0);
    }
    if (bytes <= MAX_HISTORY_BYTES) return serializeHistory(history);
  }
  throw fail('이전 버전 기록을 저장하지 못했어요.');
}

function isEpoch(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function nextEpoch(history: RevisionHistory, id: string): number {
  const next = (history.idEpochs.get(id) ?? 0) + 1;
  if (!isEpoch(next)) throw fail(SELECTION_CHANGED);
  return next;
}

function deletionFingerprint(prompt: Prompt): string {
  return JSON.stringify([catalogFingerprint(prompt), prompt.favorite, prompt.createdAt, prompt.updatedAt,
    prompt.useCount, prompt.lastUsedAt]);
}

interface StorageWrite {
  key: string;
  value: string;
  error?: string;
}

interface StorageJournal {
  version: 1;
  commit: { key: string; value: string };
  undo: { key: string; value: string | null }[];
}

function clearJournal(storage: StorageLike): void {
  if (storage.removeItem) {
    try { storage.removeItem(TX_KEY); return; } catch { /* A writable empty marker also retires the journal. */ }
  }
  storage.setItem(TX_KEY, '');
}

function recoverJournal(storage: StorageLike, raw: string): void {
  const journal: StorageJournal = JSON.parse(raw);
  const keys = new Set([STORAGE_KEY, REVISIONS_KEY, REPLACE_BACKUP_KEY, AUTO_BACKUP_KEY]);
  if (journal?.version !== 1 || !keys.delete(journal.commit?.key) || typeof journal.commit.value !== 'string' ||
      !Array.isArray(journal.undo) || !journal.undo.every(item => item && keys.delete(item.key) &&
        (item.value === null || typeof item.value === 'string'))) throw fail(STORE_MESSAGES.readOnly);
  if (storage.getItem(journal.commit.key) !== journal.commit.value) {
    // Reverse order also restores the previous space budget. Keep the journal if any
    // rollback fails so the next lock holder can safely repeat the entire recovery.
    for (const { key, value } of [...journal.undo].reverse()) {
      if (storage.getItem(key) === value) continue;
      if (value !== null) storage.setItem(key, value);
      else if (storage.removeItem) storage.removeItem(key);
      else throw fail(STORE_MESSAGES.readOnly);
    }
  }
  clearJournal(storage);
}

function applyWrite(storage: StorageLike, write: StorageWrite): void {
  try {
    storage.setItem(write.key, write.value);
  } catch (error) {
    throw fail(write.error ?? `저장하지 못했어요: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The final changed key commits the group. No live key changes before its undo data is durable. */
function writeTransaction(storage: StorageLike, writes: StorageWrite[], preparationError: string): void {
  const changed = writes.map(write => ({ ...write, before: storage.getItem(write.key) }))
    .filter(write => write.before !== write.value);
  if (!changed.length) return;
  if (changed.length === 1) return applyWrite(storage, changed[0]);
  // Set-only adapters can undo an insertion only by keeping that key as the commit point.
  if (!storage.removeItem) changed.sort((a, b) => Number(a.before === null) - Number(b.before === null));
  const last = changed[changed.length - 1];
  const undo = changed.slice(0, -1).map(({ key, before }) => ({ key, value: before }));
  if (!storage.removeItem && undo.some(item => item.value === null)) throw fail(preparationError);
  const raw = JSON.stringify({ version: 1, commit: { key: last.key, value: last.value }, undo } satisfies StorageJournal);
  applyWrite(storage, { key: TX_KEY, value: raw, error: preparationError });
  try {
    for (const write of changed) applyWrite(storage, write);
  } catch (error) {
    try { recoverJournal(storage, raw); } catch { /* The durable journal remains for retry. */ }
    throw error;
  }
  try { clearJournal(storage); } catch { /* Recovery recognizes the completed last write. */ }
}

function checkSelection(library: Library, ids: Set<string>, expected?: Prompt[]): void {
  if (!expected) return;
  const snapshots = new Map(expected.map(prompt => [prompt.id, prompt]));
  if (expected.length !== ids.size || snapshots.size !== ids.size) throw fail(SELECTION_CHANGED);
  let count = 0;
  for (const current of library.prompts) {
    if (!ids.has(current.id)) continue;
    const snapshot = snapshots.get(current.id);
    if (!snapshot || current.favorite !== snapshot.favorite || !samePromptContent(current, snapshot)) throw fail(SELECTION_CHANGED);
    count++;
  }
  if (count !== ids.size) throw fail(SELECTION_CHANGED);
}

function editableFields(prompt: Prompt | PromptRevision) {
  const { title, description, usageNote, categoryId, tags, template, variables } = prompt;
  return { title, description, usageNote, categoryId, tags, template, variables };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface MockBackendOptions {
  readOnlyMessage?: string;
  /** Defaults to `window.localStorage`; `null` keeps everything in memory. */
  storage?: StorageLike | null;
  /** Library used on first run. Defaults to seed-data.json. */
  seed?: Library;
  now?: () => number;
  newId?: () => string;
  /** Saves an exported file. Defaults to a Blob download link. */
  download?: (fileName: string, text: string) => void;
}

// ---------------------------------------------------------------------------
// Browser files picked for import (see api.ts → pickImportPath)

const pickedFiles = new Map<string, string>();

/** Keeps a picked file's text until `importLibrary` consumes it; returns its path token. */
export function registerBrowserFile(name: string, text: string): string {
  const path = `${BROWSER_FILE_PREFIX}${name}`;
  pickedFiles.set(path, text);
  return path;
}

/** Triggers a browser download of `text` as `fileName`. */
export function downloadTextFile(fileName: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// Small helpers

function fail(message: string): Error {
  return new Error(message);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Length in Unicode code points (what Rust's `chars().count()` gives). */
function charCount(text: string): number {
  return [...text].length;
}

/** More than `max` code points (no counting when the UTF-16 length already fits). */
function exceedsChars(text: string, max: number): boolean {
  return text.length > max && charCount(text) > max;
}

/** More than `max` bytes as UTF-8, the encoding the file was read from. */
function exceedsBytes(text: string, max: number): boolean {
  if (text.length > max) return true; // every UTF-16 unit takes at least one byte
  if (text.length * 3 <= max) return false; // and at most three
  return new TextEncoder().encode(text).length > max;
}

/**
 * Comparison key for names that must be unique regardless of letter case and
 * Unicode composition: trimmed, NFC, lower-cased (Rust: `text::fold_key`).
 */
function nameKey(name: string): string {
  return name.trim().normalize('NFC').toLowerCase();
}

function isCategoryIcon(value: unknown): value is CategoryIcon {
  return typeof value === 'string' && (CATEGORY_ICONS as readonly string[]).includes(value);
}

const VARIABLE_KINDS: readonly VariableKind[] = ['text', 'multiline', 'select'];
const THEMES: readonly ThemePreference[] = ['system', 'light', 'dark'];

function sortByOrder(categories: Category[]): Category[] {
  return [...categories].sort((a, b) => a.order - b.order);
}

/** Display order, with `order` renumbered 0..n-1. */
function renumber(categories: Category[]): Category[] {
  return sortByOrder(categories).map((category, order) => ({ ...category, order }));
}

function maxOrder(categories: Category[]): number {
  return categories.reduce((max, c) => Math.max(max, c.order), -1);
}

function laterOf(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null; // storage blocked
  }
}

/** Trimmed, non-empty, de-duplicated (case-insensitive, after NFC), at most 20. */
function normalizeTags(tags: unknown): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of Array.isArray(tags) ? tags : []) {
    const tag = str(value).trim();
    const key = nameKey(tag);
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
    if (result.length >= MAX_TAGS) break;
  }
  return result;
}

/** Unknown `kind` values (e.g. from a newer app version) fall back to `text`. */
function sanitizeVariables(variables: unknown): VariableSpec[] {
  if (!Array.isArray(variables)) return [];
  return variables.filter(isRecord).map((v) => ({
    name: str(v.name).trim(),
    kind: VARIABLE_KINDS.includes(v.kind as VariableKind) ? (v.kind as VariableKind) : 'text',
    options: Array.isArray(v.options) ? v.options.filter((o): o is string => typeof o === 'string') : [],
    defaultValue: str(v.defaultValue),
    description: str(v.description),
    ...(v.rememberLastInput === false && { rememberLastInput: false }),
  }));
}

function isRevisionVariable(value: unknown): value is VariableSpec {
  return isRecord(value) && typeof value.name === 'string' && VARIABLE_KINDS.includes(value.kind as VariableKind) &&
    typeof value.defaultValue === 'string' && typeof value.description === 'string' &&
    Array.isArray(value.options) && value.options.every(option => typeof option === 'string') &&
    (value.rememberLastInput === undefined || typeof value.rememberLastInput === 'boolean');
}

function parseRevisionGroups(groups: Record<string, unknown>) {
  const byPrompt = new Map<string, PromptRevision[]>();
  let damaged = false;
  for (const [id, group] of Object.entries(groups)) {
    if (!Array.isArray(group)) { damaged = true; continue; }
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    const entries: PromptRevision[] = [];
    for (const entry of group) {
      if (isRecord(entry) && typeof entry.id === 'string') {
        if (seen.has(entry.id)) duplicates.add(entry.id);
        seen.add(entry.id);
      }
      if (!isRecord(entry) || entry.promptId !== id || typeof entry.id !== 'string' || !entry.id ||
        typeof entry.title !== 'string' || typeof entry.usageNote !== 'string' || typeof entry.description !== 'string' ||
        typeof entry.categoryId !== 'string' || typeof entry.template !== 'string' ||
        !isFiniteNumber(entry.savedAt) || Math.abs(entry.savedAt) > 8.64e15 ||
        !Array.isArray(entry.tags) || !entry.tags.every(value => typeof value === 'string') ||
        !Array.isArray(entry.variables) || !entry.variables.every(isRevisionVariable)) {
        damaged = true;
        continue;
      }
      entries.push({ id: entry.id, promptId: id, savedAt: entry.savedAt, title: entry.title,
        description: entry.description, usageNote: entry.usageNote, categoryId: entry.categoryId,
        tags: entry.tags, template: entry.template, variables: sanitizeVariables(entry.variables) });
    }
    if (duplicates.size) damaged = true;
    // On disk the array is insertion-ordered. Only the public listing sorts by wall-clock time.
    byPrompt.set(id, entries.filter(entry => !duplicates.has(entry.id)).slice(0, REVISION_LIMIT));
  }
  return { byPrompt, damaged };
}

function firstDuplicate(names: string[]): string | null {
  const seen = new Set<string>();
  for (const name of names) {
    if (!name) continue;
    if (seen.has(name)) return name;
    seen.add(name);
  }
  return null;
}

/**
 * The import limits, checked on save so that every export can be imported
 * again (same order as Rust, character counts): template, number of
 * variables, description, usage note, tags, then each variable's name,
 * default value, hint and options. Returns the first message, or null.
 */
function promptLimitProblem(fields: {
  id?: string;
  categoryId?: string;
  template: string;
  variables: VariableSpec[];
  description: string;
  usageNote: string;
  tags: string[];
}, preserveLegacyVariableOptions = false): string | null {
  const { maxTemplateChars, maxTextChars, maxVariables } = IMPORT_LIMITS;
  if (exceedsChars(fields.template, maxTemplateChars)) return MESSAGES.templateTooLong;
  // The larger of the list as sent and the template's own variables (like Rust): imports re-sync to the template.
  const templateNames = parseVariables(fields.template);
  if (Math.max(fields.variables.length, templateNames.length) > maxVariables) {
    return MESSAGES.tooManyVariables;
  }
  if (fields.id && exceedsChars(fields.id, maxTextChars)) return MESSAGES.promptIdTooLong;
  if (fields.categoryId && exceedsChars(fields.categoryId, maxTextChars)) return MESSAGES.categoryIdTooLong;
  if (exceedsChars(fields.description, maxTextChars)) return MESSAGES.descriptionTooLong;
  if (exceedsChars(fields.usageNote, maxTextChars)) return MESSAGES.usageNoteTooLong;
  if (fields.tags.some((tag) => exceedsChars(tag, maxTextChars))) return MESSAGES.tagTooLong;
  if (templateNames.some((name) => exceedsChars(name, maxTextChars))) return MESSAGES.variableNameTooLong;
  for (const variable of fields.variables) {
    if (exceedsChars(variable.name, maxTextChars)) return MESSAGES.variableNameTooLong;
    if (exceedsChars(variable.defaultValue, maxTextChars)) return MESSAGES.defaultValueTooLong;
    if (exceedsChars(variable.description, maxTextChars)) return MESSAGES.variableHintTooLong;
    if (!preserveLegacyVariableOptions && variable.options.length > IMPORT_LIMITS.maxVariableOptions) return MESSAGES.tooManyVariableOptions;
    if (variable.options.some((option) => exceedsChars(option, maxTextChars))) return MESSAGES.optionTooLong;
  }
  return null;
}

/** Missing fields come from `fallback`; an unknown theme value is `system`. */
function normalizeSettings(input: unknown, fallback: Settings): Settings {
  const s = isRecord(input) ? input : {};
  let theme = fallback.theme;
  if (typeof s.theme === 'string') theme = THEMES.includes(s.theme as ThemePreference) ? (s.theme as ThemePreference) : 'system';
  return {
    theme,
    language: s.language === undefined ? fallback.language :
      (typeof s.language === 'string' && ['system', 'en', 'ko', 'zh', 'ja'].includes(s.language) ? s.language as Settings['language'] : 'system'),
    globalShortcut: typeof s.globalShortcut === 'string' ? s.globalShortcut.trim() : fallback.globalShortcut,
    closeToTray: typeof s.closeToTray === 'boolean' ? s.closeToTray : fallback.closeToTray,
    // v2 fields: a library saved by an older version simply lacks them → the fallback (default) value.
    hideAfterCopy: typeof s.hideAfterCopy === 'boolean' ? s.hideAfterCopy : fallback.hideAfterCopy,
    autoPaste: typeof s.autoPaste === 'boolean' ? s.autoPaste : fallback.autoPaste,
    dockLeft: typeof s.dockLeft === 'boolean' ? s.dockLeft : fallback.dockLeft,
    dockPinned: typeof s.dockPinned === 'boolean' ? s.dockPinned : fallback.dockPinned,
  };
}

/**
 * A prompt read from storage or a file, with defaults for missing fields:
 * ids and texts trimmed, tags normalised, variables synced to the template
 * (unknown kinds → `text`). No validation.
 */
function promptFromRecord(raw: Record<string, unknown>, now: number, newId: () => string): Prompt {
  const template = str(raw.template);
  const createdAt = isFiniteNumber(raw.createdAt) ? raw.createdAt : now;
  return {
    id: str(raw.id).trim() || newId(),
    title: str(raw.title).trim(),
    description: str(raw.description).trim(),
    usageNote: str(raw.usageNote).trim(),
    categoryId: str(raw.categoryId).trim(),
    tags: normalizeTags(raw.tags),
    template,
    variables: syncVariableSpecs(template, sanitizeVariables(raw.variables)),
    favorite: raw.favorite === true,
    useCount: isFiniteNumber(raw.useCount) && raw.useCount > 0 ? Math.floor(raw.useCount) : 0,
    lastUsedAt: isFiniteNumber(raw.lastUsedAt) ? raw.lastUsedAt : null,
    createdAt,
    updatedAt: isFiniteNumber(raw.updatedAt) ? raw.updatedAt : createdAt,
  };
}

/**
 * Repairs a library read from storage (hand edits, older or newer app
 * versions) instead of calling it corrupt: unknown enum values fall back,
 * duplicate ids are dropped (prompts keep the newest `updatedAt`, categories
 * the first), categories are renumbered 0..n-1 and there is always at least
 * one, every prompt points at an existing category.
 */
function readCatalogRevision(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffff_ffff ? value : undefined;
}

function normalizeStoredLibrary(data: Record<string, unknown>, now: number, newId: () => string): Library {
  const found: Category[] = [];
  const seenCategories = new Set<string>();
  (data.categories as unknown[]).forEach((raw, index) => {
    if (!isRecord(raw)) return;
    const id = str(raw.id).trim() || newId();
    if (seenCategories.has(id)) return;
    seenCategories.add(id);
    found.push({
      id,
      name: str(raw.name).trim(),
      icon: isCategoryIcon(raw.icon) ? raw.icon : 'folder',
      order: isFiniteNumber(raw.order) ? raw.order : index,
    });
  });
  if (found.length === 0) found.push({ id: newId(), name: FALLBACK_CATEGORY_NAME, icon: 'folder', order: 0 });
  const categories = renumber(found);
  const known = new Set(categories.map((c) => c.id));

  const prompts: Prompt[] = [];
  const indexById = new Map<string, number>();
  for (const raw of data.prompts as unknown[]) {
    if (!isRecord(raw)) continue;
    const prompt = promptFromRecord(raw, now, newId);
    if (!known.has(prompt.categoryId)) prompt.categoryId = categories[0].id;
    const index = indexById.get(prompt.id);
    if (index === undefined) {
      indexById.set(prompt.id, prompts.length);
      prompts.push(prompt);
    } else if (prompt.updatedAt > prompts[index].updatedAt) {
      prompts[index] = prompt;
    }
  }

  const catalogRevision = readCatalogRevision(data.catalogRevision);
  return {
    version: 1,
    ...(catalogRevision ? { catalogRevision } : {}),
    ...(typeof data.inputGeneration === 'string' && data.inputGeneration && { inputGeneration: data.inputGeneration }),
    categories, prompts, settings: normalizeSettings(data.settings, DEFAULT_SETTINGS),
  };
}

const COPY_SUFFIX = { system: ' (사본)', ko: ' (사본)', en: ' (Copy)', zh: '（副本）', ja: '（コピー）' };

function copyTitle(title: string, language: Settings['language']): string {
  const suffix = COPY_SUFFIX[language];
  const room = TITLE_MAX_CHARS - charCount(suffix);
  const base = charCount(title) > room ? [...title].slice(0, room).join('').trimEnd() : title;
  return `${base}${suffix}`;
}

function exportFileName(path: string): string {
  if (path === BROWSER_DOWNLOAD_PATH) return EXPORT_FILE_NAME;
  const base = path.split(/[\\/]/).pop()?.trim();
  return base || EXPORT_FILE_NAME;
}

function normalStatus(): StoreStatus {
  return { mode: 'normal', message: '', preservedFiles: [], shortcutError: '' };
}

// ---------------------------------------------------------------------------
// Import file parsing + merge

interface IncomingLibrary {
  revisions?: Map<string, PromptRevision[]>;
  catalogRevision?: number;
  categories: Category[];
  prompts: Prompt[];
}

function isLongText(value: string): boolean {
  return exceedsChars(value, IMPORT_LIMITS.maxTextChars);
}

/**
 * Like Rust's parse_import: counts are checked on the file as written,
 * everything else on the normalised prompt (texts trimmed, variables re-synced
 * to the template, so their count is the template's). Import rejects ambiguous
 * or missing identities; permissive repair belongs only to stored-file loading.
 */
function parseLibraryFile(text: string, ownBackup = false): IncomingLibrary {
  if (exceedsBytes(text, IMPORT_LIMITS.maxBytes)) throw fail(MESSAGES.importTooLarge);
  const invalid = () => fail(MESSAGES.invalidImportFile);
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw invalid();
  }
  if (!isRecord(data)) throw invalid();
  if (data.version !== 1) throw invalid();
  const preserveOptions = ownBackup || data.preserveLegacyVariableOptions === true;
  if (!Array.isArray(data.categories) || !data.categories.length || !Array.isArray(data.prompts)) throw invalid();
  if (data.categories.length > IMPORT_LIMITS.maxCategories || data.prompts.length > IMPORT_LIMITS.maxPrompts) {
    throw invalid();
  }

  const strings = (raw: Record<string, unknown>, keys: string[]) =>
    keys.every((key) => raw[key] === undefined || typeof raw[key] === 'string');
  const booleans = (raw: Record<string, unknown>, keys: string[]) =>
    keys.every((key) => raw[key] === undefined || typeof raw[key] === 'boolean');
  const integer = (value: unknown) => value === undefined
    || (typeof value === 'number' && Number.isInteger(value) && value >= -(2 ** 63) && value < 2 ** 63);
  const stringList = (value: unknown) => value === undefined
    || (Array.isArray(value) && value.every((item) => typeof item === 'string'));
  if (data.settings !== undefined && (!isRecord(data.settings)
    || !strings(data.settings, ['globalShortcut'])
    || !booleans(data.settings, ['closeToTray', 'hideAfterCopy', 'autoPaste']))) throw invalid();

  const categories = data.categories.map((raw): Category => {
    if (!isRecord(raw)) throw invalid();
    if (!strings(raw, ['id', 'name']) || !integer(raw.order)) throw invalid();
    const id = str(raw.id).trim();
    const name = str(raw.name).trim();
    if (!id || !name || exceedsChars(name, CATEGORY_NAME_MAX_CHARS) || isLongText(id)) throw invalid();
    return {
      id,
      name,
      // A newer app's icon this version does not know.
      icon: isCategoryIcon(raw.icon) ? raw.icon : 'folder',
      order: isFiniteNumber(raw.order) ? raw.order : 0,
    };
  });

  const categoryIds = new Set(categories.map((category) => category.id));
  const prompts = data.prompts.map((raw): Prompt => {
    if (!isRecord(raw)) throw invalid();
    if (!strings(raw, ['id', 'title', 'description', 'usageNote', 'categoryId', 'template'])
      || !booleans(raw, ['favorite']) || !stringList(raw.tags)
      || !integer(raw.createdAt) || !integer(raw.updatedAt)
      || (raw.lastUsedAt !== null && !integer(raw.lastUsedAt))
      || (raw.useCount !== undefined && (typeof raw.useCount !== 'number' || !Number.isInteger(raw.useCount)
        || raw.useCount < 0 || raw.useCount > 0xffff_ffff))) throw invalid();
    if (raw.variables !== undefined && (!Array.isArray(raw.variables)
      || raw.variables.length > IMPORT_LIMITS.maxVariables
      || raw.variables.some((variable) => !isRecord(variable)
        || !strings(variable, ['name', 'defaultValue', 'description']) || !stringList(variable.options)
        || (!preserveOptions && Array.isArray(variable.options) && variable.options.length > IMPORT_LIMITS.maxVariableOptions)
        || !booleans(variable, ['rememberLastInput'])))) throw invalid();
    const id = str(raw.id).trim();
    if (!id) throw invalid();
    // Rust defaults are zero even when createdAt is present but updatedAt is absent.
    const prompt = promptFromRecord({ ...raw, createdAt: raw.createdAt ?? 0, updatedAt: raw.updatedAt ?? 0 }, 0, () => id);
    if (!categoryIds.has(prompt.categoryId)) throw invalid();
    if (!prompt.title || exceedsChars(prompt.title, TITLE_MAX_CHARS) || !prompt.template.trim()) throw invalid();
    if (promptLimitProblem(prompt, preserveOptions) !== null || isLongText(prompt.id) || isLongText(prompt.categoryId)) throw invalid();
    return prompt;
  });

  // Reject ambiguous identities before merge/replace can silently discard a
  // record. Rust validates these same uniqueness rules on the import file.
  if (new Set(categories.map((c) => c.id)).size !== categories.length
    || new Set(categories.map((c) => nameKey(c.name))).size !== categories.length
    || new Set(prompts.map((prompt) => prompt.id)).size !== prompts.length) throw invalid();

  let revisions: Map<string, PromptRevision[]> | undefined;
  if (data.revisions !== undefined) {
    if (!isRecord(data.revisions)) throw invalid();
    revisions = importedRevisions(data.revisions, preserveOptions);
  }
  return { catalogRevision: readCatalogRevision(data.catalogRevision), categories, prompts, revisions };
}

function hasLegacyOptions(prompt: Pick<Prompt, 'variables'>): boolean {
  return prompt.variables.some(variable => variable.options.length > IMPORT_LIMITS.maxVariableOptions);
}

function importedRevisions(groups: Record<string, unknown>, preserveOptions: boolean): Map<string, PromptRevision[]> {
  const { byPrompt, damaged } = parseRevisionGroups(groups);
  if (damaged) throw fail(MESSAGES.invalidImportFile);
  for (const [id, rows] of byPrompt) {
    if (isLongText(id) || rows.some(row => exceedsChars(row.title, TITLE_MAX_CHARS) || row.tags.length > MAX_TAGS ||
      promptLimitProblem(row, preserveOptions) !== null)) throw fail(MESSAGES.invalidImportFile);
  }
  return byPrompt;
}

function parseAutoBackup(bytes: string): IncomingLibrary {
  // The paired backup has two independently bounded JSON objects plus the
  // fixed envelope generated by autoBackup().
  if (exceedsBytes(bytes, IMPORT_LIMITS.maxBytes + MAX_HISTORY_BYTES + 128)) throw fail(MESSAGES.importTooLarge);
  let data: unknown;
  try { data = JSON.parse(bytes); } catch { throw fail(MESSAGES.invalidImportFile); }
  // Older backups contain only the library. Their history cannot be inferred
  // from the current sidecar because the same prompt IDs may have been reused.
  if (!isRecord(data) || data.autoBackupVersion !== 1) return parseLibraryFile(bytes, true);
  if (!isRecord(data.library) || !isRecord(data.revisions)) throw fail(MESSAGES.invalidImportFile);
  const library = parseLibraryFile(JSON.stringify(data.library), true);
  if (exceedsBytes(JSON.stringify(data.revisions), MAX_HISTORY_BYTES)) throw fail(MESSAGES.importTooLarge);
  return { ...library, revisions: importedRevisions(data.revisions, true) };
}

/**
 * Merges `incoming` into a copy of `base`: categories match by id, else by
 * name (NFC, case-insensitive) and keep their local name/icon; unmatched ones
 * are appended. Prompts match by id: the incoming one wins only when its
 * updatedAt is newer, and then keeps the larger useCount, the later
 * lastUsedAt and the local favourite; unmatched ones are added. Prompts
 * carry a category declared in the incoming file. Category order is renumbered
 * 0..n-1.
 */
function mergeLibrary(base: Library, incoming: IncomingLibrary): Library {
  const result = clone(base);
  const categoryIds = new Map<string, string>(); // incoming id → id in result

  for (const category of sortByOrder(incoming.categories)) {
    const match =
      result.categories.find((c) => c.id === category.id) ??
      result.categories.find((c) => nameKey(c.name) === nameKey(category.name));
    if (match) {
      if (!categoryIds.has(category.id)) categoryIds.set(category.id, match.id);
      continue;
    }
    result.categories.push({ ...category, order: maxOrder(result.categories) + 1 });
    categoryIds.set(category.id, category.id);
  }
  result.categories = renumber(result.categories);

  const indexById = new Map(result.prompts.map((p, index) => [p.id, index] as const));

  for (const prompt of incoming.prompts) {
    const mapped = categoryIds.get(prompt.categoryId);
    if (mapped === undefined) throw fail(MESSAGES.invalidImportFile);
    const next: Prompt = { ...prompt, categoryId: mapped };
    const index = indexById.get(prompt.id);
    if (index === undefined) {
      indexById.set(prompt.id, result.prompts.length);
      result.prompts.push(next);
      continue;
    }
    const local = result.prompts[index];
    // Content follows its edit timestamp. Usage can change without an edit.
    result.prompts[index] = {
      ...(next.updatedAt > local.updatedAt ? next : local),
      favorite: local.favorite,
      useCount: Math.max(local.useCount, next.useCount),
      lastUsedAt: laterOf(local.lastUsedAt, next.lastUsedAt),
    };
  }

  result.version = 1;
  return result;
}

// ---------------------------------------------------------------------------

export class MockBackend implements Backend {
  private lib: Library | null = null;
  private primaryOnly = false;
  private undoHistory = new Map<string, { epoch: number; revisionIds: string[] }>();
  private quarantinedHistory: string | undefined;
  private memoryRevisions = EMPTY_REVISIONS;
  private memoryBackup: string | null = null;
  private backupOutdated = false;
  private historyWarning = false;
  private storageBytes: string | null | undefined;
  private status: StoreStatus = normalStatus();
  /** False when unreadable stored data could not be kept aside: never overwrite it then. */
  private persist = true;
  private readonly readOnlyMessage?: string;
  private readonly storage: StorageLike | null;
  private readonly seed?: Library;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly download: (fileName: string, text: string) => void;

  constructor(options: MockBackendOptions = {}) {
    this.storage = options.storage === undefined ? browserStorage() : options.storage;
    this.readOnlyMessage = options.readOnlyMessage;
    // An explicit null is an in-memory test backend. Unavailable browser storage
    // must be reported, otherwise the user would mistake volatile edits for saves.
    if (this.readOnlyMessage || (options.storage === undefined && !this.storage)) this.markReadOnly(true);
    this.seed = options.seed;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomId;
    this.download = options.download ?? downloadTextFile;
  }

  // -- state -----------------------------------------------------------------

  /** Called under the browser lock, before dispatching any library command. */
  async refreshStorage(): Promise<void> {
    this.recoverTransaction();
    if (!this.lib || !this.storage) return;
    const raw = this.readStorageBytes();
    if (raw === undefined || raw === this.storageBytes) return;
    this.persist = true;
    this.status = normalStatus();
    if (this.readOnlyMessage) this.markReadOnly(true);
    await this.openStorage(raw);
  }

  private async state(): Promise<Library> {
    this.recoverTransaction();
    return this.lib ?? this.openStorage(this.readStorageBytes());
  }

  private readStorageBytes(): string | null | undefined {
    try {
      return this.storage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      // A failed read is not a first run. Never overwrite bytes we could not read.
      this.storageBytes = undefined;
      this.markReadOnly(true);
      return undefined;
    }
  }

  private async openStorage(raw: string | null | undefined): Promise<Library> {
    // The persisted snapshot changed. If its seed chunk fails to load, the
    // next read must retry instead of returning the previous snapshot.
    this.lib = null;
    this.storageBytes = raw;
    const stored = raw == null ? null : this.decodeStorage(raw);
    if (this.readOnlyMessage && !stored) {
      throw fail(this.readOnlyMessage);
    }
    this.lib = stored ?? await this.seedLibrary();
    if (!this.persist) return this.lib;

    if (!stored) {
      try {
        this.commit(this.lib, { initializing: true });
      } catch {
        this.markReadOnly(false);
      }
      return this.lib;
    }

    if (needsCatalogUpgrade(stored)) {
      try {
        const upgraded = planCatalogUpgradeWithSeed(stored, this.now(), await loadCatalogLibrary('ko'));
        if (!upgraded) return this.lib;
        // Keep an independent pre-upgrade snapshot, including custom content.
        if (this.storage && raw != null) {
          const base = `${STORAGE_KEY}.before-catalog-v${upgraded.catalogRevision}-${this.now()}`;
          let key = base;
          for (let n = 1; this.storage.getItem(key) !== null; n += 1) key = `${base}-${n}`;
          this.storage.setItem(key, raw);
          this.status.preservedFiles.push(key);
        }
        this.commit(upgraded);
      } catch {
        this.markReadOnly(false);
        this.status.message = '기본 프롬프트를 갱신하지 못했어요. 기존 라이브러리를 유지했어요. 저장 공간·파일 접근을 확인한 뒤 다시 실행해 주세요.';
      }
    }
    return this.lib;
  }

  private decodeStorage(raw: string): Library | null {
    let data: unknown;
    try {
      data = exceedsBytes(raw, IMPORT_LIMITS.maxBytes) ? undefined : JSON.parse(raw);
    } catch {
      data = undefined;
    }
    if (isRecord(data) && data.version === 1 && Array.isArray(data.categories) && Array.isArray(data.prompts)) {
      this.backupOutdated = data.backupOutdated === true;
      return normalizeStoredLibrary(data, this.now(), this.newId);
    }
    if (!this.persist) return null;
    // Corrupt (unparseable or an unknown version). Like the Rust side's
    // library.corrupt-<timestamp>.json: keep the bytes, start from the seed.
    const keptAs = this.keepAside(raw);
    if (keptAs) {
      this.status = { mode: 'reset', message: STORE_MESSAGES.reset, preservedFiles: [keptAs], shortcutError: '' };
    } else {
      this.persist = false;
      this.status = { mode: 'readOnly', message: STORE_MESSAGES.readOnly, preservedFiles: [], shortcutError: '' };
    }
    return null;
  }

  /** Stores `raw` under `<key>.corrupt-<now>`; returns that key, or null when storage refused. */
  private keepAside(raw: string, sourceKey = STORAGE_KEY): string | null {
    const storage = this.storage;
    if (!storage) return null;
    try {
      const base = `${sourceKey}.corrupt-${this.now()}`;
      let key = base;
      for (let n = 1; storage.getItem(key) !== null; n += 1) key = `${base}-${n}`;
      storage.setItem(key, raw);
      return key;
    } catch {
      return null;
    }
  }

  private async seedLibrary(): Promise<Library> {
    const now = this.now();
    const seed = clone(this.seed ?? await loadCatalogLibrary(resolveLocale('system')));
    return {
      version: 1,
      inputGeneration: randomId(),
      ...(seed.catalogRevision ? { catalogRevision: seed.catalogRevision } : {}),
      categories: renumber(seed.categories),
      // updatedAt 0 = never edited, so any edited copy of a seed prompt wins a merge.
      prompts: seed.prompts.map((p) => ({ ...p, createdAt: now, updatedAt: 0 })),
      settings: normalizeSettings(seed.settings, DEFAULT_SETTINGS),
    };
  }

  private markReadOnly(blocked: boolean): void {
    if (blocked) this.persist = false;
    this.status = { ...this.status, mode: 'readOnly', message: this.readOnlyMessage ?? STORE_MESSAGES.readOnly };
  }

  private assertWritable(): void {
    if (!this.persist) throw fail(`저장하지 못했어요: ${STORE_MESSAGES.readOnly}`);
  }

  private autoBackup(library: Library): string {
    const live = new Set(library.prompts.map(prompt => prompt.id));
    const revisions = Object.fromEntries([...this.revisions().byPrompt].filter(([id, entries]) => live.has(id) && entries.length));
    if (exceedsBytes(JSON.stringify(revisions), MAX_HISTORY_BYTES)) throw fail(BACKUP_WARNING);
    return JSON.stringify({ autoBackupVersion: 1, library, revisions });
  }

  private commit(next: Library, options: { history?: string; replace?: boolean; restoring?: boolean; initializing?: boolean; recoveringBackup?: boolean } = {}): void {
    this.assertWritable();
    if (next.prompts.length > IMPORT_LIMITS.maxPrompts) throw fail(MESSAGES.tooManyPrompts);
    if (next.categories.length > IMPORT_LIMITS.maxCategories) throw fail(MESSAGES.tooManyCategories);
    if (exceedsBytes(JSON.stringify(next, null, 2), IMPORT_LIMITS.maxBytes)) throw fail(MESSAGES.libraryTooLarge);
    const storage = this.storage;
    const primary = { key: STORAGE_KEY, value: JSON.stringify(next) };
    const previous = !options.initializing && this.lib;
    const rotate = previous && (options.replace || JSON.stringify(previous) !== primary.value);
    if (this.primaryOnly && options.replace && !options.recoveringBackup) throw fail(REPLACE_BACKUP_ERROR);
    if (this.primaryOnly && options.restoring) throw fail(RESTORE_SNAPSHOT_ERROR);

    let backup: string | undefined;
    if (rotate) {
      try { backup = this.autoBackup(previous); }
      catch { if (options.replace) throw fail(REPLACE_BACKUP_ERROR); }
    }
    let outdated = rotate ? backup === undefined : this.backupOutdated;
    if (storage && !this.primaryOnly) {
      const required: StorageWrite[] = [];
      const historyError = options.restoring ? RESTORE_SNAPSHOT_ERROR : '이전 버전 기록을 저장하지 못했어요.';
      if (options.replace) {
        try {
          const bytes = storage.getItem(STORAGE_KEY) ?? JSON.stringify(this.lib);
          required.push({ key: REPLACE_BACKUP_KEY, value: bytes, error: REPLACE_BACKUP_ERROR });
        } catch { throw fail(REPLACE_BACKUP_ERROR); }
      }
      if (options.history !== undefined) required.push({ key: REVISIONS_KEY, value: options.history, error: historyError });
      const writes = [...required, primary];
      if (backup !== undefined) {
        const backupError = options.replace ? REPLACE_BACKUP_ERROR : BACKUP_WARNING;
        try {
          // A set-only adapter cannot remove two newly inserted keys on rollback.
          // An empty backup slot is logically absent until the journal commits.
          if (!storage.removeItem && storage.getItem(AUTO_BACKUP_KEY) === null &&
              required.some(write => storage.getItem(write.key) === null)) {
            applyWrite(storage, { key: AUTO_BACKUP_KEY, value: '', error: backupError });
          }
          if (!storage.removeItem && options.replace && options.history !== undefined &&
              storage.getItem(REPLACE_BACKUP_KEY) === null && storage.getItem(REVISIONS_KEY) === null) {
            applyWrite(storage, { key: REVISIONS_KEY, value: EMPTY_REVISIONS, error: historyError });
          }
          writeTransaction(storage, [{ key: AUTO_BACKUP_KEY, value: backup, error: backupError }, ...writes], backupError);
        } catch (error) {
          if (options.replace || !(error instanceof Error) || error.message !== BACKUP_WARNING) throw error;
          this.recoverTransaction();
          outdated = true;
        }
      }
      if (outdated) primary.value = JSON.stringify({ ...next, backupOutdated: true });
      if (backup === undefined || outdated) writeTransaction(storage, writes, options.replace ? REPLACE_BACKUP_ERROR : historyError);
    } else {
      if (storage) applyWrite(storage, primary);
      if (backup !== undefined) this.memoryBackup = backup;
      if (options.history !== undefined) this.memoryRevisions = options.history;
    }
    if (storage) this.storageBytes = primary.value;
    this.backupOutdated = outdated;
    this.lib = next;
    if (this.status.mode === 'readOnly') this.status = normalStatus();
  }

  private recoverTransaction(): void {
    const storage = this.storage;
    if (!storage || this.primaryOnly) return;
    let raw;
    try {
      raw = storage.getItem(TX_KEY);
    } catch {
      if (this.readStorageBytes() !== undefined) throw fail(STORE_MESSAGES.readOnly);
      return;
    }
    if (!raw) return;
    // A legacy single-slot adapter returns its primary bytes for every key. It can
    // serve ordinary CRUD, but must never store a journal or history over its library.
    if (raw === storage.getItem(STORAGE_KEY) && raw === storage.getItem('promptbox.storage-probe')) {
      this.primaryOnly = true;
      return;
    }
    if (this.readOnlyMessage) throw fail(this.readOnlyMessage);
    recoverJournal(storage, raw);
  }

  private promptIndex(library: Library, id: string): number {
    const index = library.prompts.findIndex((p) => p.id === id);
    if (index < 0) throw fail(MESSAGES.promptNotFound);
    return index;
  }

  private revisionBytes(): string {
    if (this.primaryOnly) return this.memoryRevisions;
    try {
      return this.storage ? this.storage.getItem(REVISIONS_KEY) ?? EMPTY_REVISIONS : this.memoryRevisions;
    } catch {
      throw fail('버전 기록을 불러오지 못했어요');
    }
  }

  private noteMalformedHistory(bytes: string, clean: RevisionHistory): boolean {
    if (bytes === this.quarantinedHistory) return true;
    if (this.readOnlyMessage || !this.persist) return false;
    const path = this.keepAside(bytes, REVISIONS_KEY);
    if (!path) return false;
    this.quarantinedHistory = bytes;
    this.status.preservedFiles.push(path);
    const message = '저장된 버전 기록 파일이 손상되어 따로 보관하고 새로 시작했어요.';
    if (!this.status.message.includes(message)) this.status.message = [this.status.message, message].filter(Boolean).join('\n');
    try { this.writeRevisionBytes(encodeHistory(clean)); }
    catch { /* Valid rows are still readable; the original bytes have been kept aside. */ }
    return true;
  }

  private revisions(bytes = this.revisionBytes()): RevisionHistory {
    let data: unknown;
    const result: RevisionHistory = { byPrompt: new Map(), idEpochs: new Map(), deletedEpochs: new Map() };
    try { data = JSON.parse(bytes); } catch { data = null; }
    if (!isRecord(data) || data.version !== 1 || !isRecord(data.byPrompt)) {
      if (this.noteMalformedHistory(bytes, result)) return result;
      throw fail('버전 기록을 불러오지 못했어요');
    }
    if (data.idEpochs !== undefined) {
      if (!isRecord(data.idEpochs)) throw fail('버전 기록을 불러오지 못했어요');
      for (const [id, epoch] of Object.entries(data.idEpochs)) {
        if (!isEpoch(epoch)) throw fail('버전 기록을 불러오지 못했어요');
        result.idEpochs.set(id, epoch);
      }
    }
    if (data.deletedEpochs !== undefined) {
      if (!isRecord(data.deletedEpochs)) throw fail('버전 기록을 불러오지 못했어요');
      for (const [id, mark] of Object.entries(data.deletedEpochs)) {
        if (!isRecord(mark) || !isEpoch(mark.epoch) || typeof mark.fingerprint !== 'string') {
          throw fail('버전 기록을 불러오지 못했어요');
        }
        const ids = mark.clearedRevisionIds;
        if (ids !== undefined && (!Array.isArray(ids) || ids.length > REVISION_LIMIT || !ids.every(item => typeof item === 'string'))) {
          throw fail('버전 기록을 불러오지 못했어요');
        }
        result.deletedEpochs.set(id, { epoch: mark.epoch, fingerprint: mark.fingerprint,
          ...(ids !== undefined && { clearedRevisionIds: ids }) });
      }
    }
    const { byPrompt, damaged } = parseRevisionGroups(data.byPrompt);
    result.byPrompt = byPrompt;
    if (damaged) this.noteMalformedHistory(bytes, result);
    return result;
  }

  private beginGenerations(ids: string[]): string {
    this.assertWritable();
    const history = this.revisions();
    for (const id of ids) {
      history.idEpochs.set(id, nextEpoch(history, id));
      history.deletedEpochs.delete(id);
      history.byPrompt.delete(id);
    }
    return encodeHistory(history);
  }

  private commitDeletion(lib: Library, prompts: Prompt[]): void {
    this.assertWritable();
    const history = this.revisions();
    const receipts = new Map<string, { epoch: number; revisionIds: string[] }>();
    for (const prompt of prompts) {
      const epoch = history.idEpochs.get(prompt.id) ?? 0;
      history.idEpochs.set(prompt.id, epoch);
      history.deletedEpochs.set(prompt.id, { epoch, fingerprint: deletionFingerprint(prompt) });
      receipts.set(prompt.id, { epoch, revisionIds: (history.byPrompt.get(prompt.id) ?? []).map(row => row.id) });
    }
    this.commit(lib, { history: encodeHistory(history, lib.prompts) });
    this.undoHistory = receipts;
  }

  private writeRevisionBytes(bytes: string): void {
    if (this.primaryOnly) throw fail('이전 버전 기록을 저장하지 못했어요.');
    try {
      if (this.storage) this.storage.setItem(REVISIONS_KEY, bytes);
      else this.memoryRevisions = bytes;
    } catch {
      throw fail('이전 버전 기록을 저장하지 못했어요.');
    }
  }

  private pushSnapshot(history: RevisionHistory, previous: Prompt, savedAt: number): PromptRevision {
    const snapshot = { id: this.newId(), promptId: previous.id, savedAt, ...editableFields(previous) };
    const existing = history.byPrompt.get(previous.id) ?? [];
    history.byPrompt.set(previous.id, [snapshot, ...existing.slice(0, REVISION_LIMIT - 1)]);
    return snapshot;
  }

  private snapshotUpdate(previous: Prompt, savedAt: number, live = this.lib?.prompts): string {
    const history = this.revisions();
    const snapshot = this.pushSnapshot(history, previous, savedAt);
    return encodeHistory(history, live, snapshot);
  }

  // -- commands --------------------------------------------------------------

  async loadLibrary(): Promise<Library> {
    return clone(await this.state());
  }

  async changeSampleLanguage(language: SampleLanguage): Promise<SampleLanguageResult> {
    if (!isSampleLanguage(language)) throw fail('지원하지 않는 예제 언어예요.');
    const current = await this.state();
    const result = planSampleLanguageWithCatalog(current, language, await loadCatalogLibrary(language));
    if (!result.changed) return result;
    if (!this.persist) throw fail(`저장하지 못했어요: ${STORE_MESSAGES.readOnly}`);
    if (this.storage) {
      const base = `${STORAGE_KEY}.before-sample-language-${this.now()}`;
      let key = base;
      for (let n = 1; this.storage.getItem(key) !== null; n += 1) key = `${base}-${n}`;
      this.storage.setItem(key, this.storage.getItem(STORAGE_KEY) ?? JSON.stringify(current));
      this.status.preservedFiles.push(key);
    }
    this.commit(result.library);
    return clone(result);
  }

  async bulkPrompts(ids: string[], action: BulkAction, expected?: Prompt[]): Promise<Library> {
    const lib = clone(await this.state());
    const selected = new Set(ids);
    checkSelection(lib, selected, expected);
    if (!selected.size) return lib;
    if (lib.prompts.filter((p) => selected.has(p.id)).length !== selected.size) throw fail(MESSAGES.promptNotFound);
    if (action.kind === 'move' && !lib.categories.some((c) => c.id === action.categoryId)) throw fail(MESSAGES.categoryNotFound);
    const now = this.now();
    let history: string | undefined;
    if (action.kind === 'merge') {
      if (selected.size < 2) throw fail('합칠 프롬프트를 2개 이상 선택하세요.');
      const byId = new Map(lib.prompts.map((p) => [p.id, p]));
      const parts = [...selected].map((id) => byId.get(id)!);
      const first = parts[0];
      lib.prompts = lib.prompts.filter(p => !selected.has(p.id) || p.id === first.id);
      history = this.snapshotUpdate(first, now, lib.prompts);
      first.template = parts.map((p) => p.template).join('\n\n---\n\n');
      first.variables = syncVariableSpecs(first.template, parts.flatMap((p) => p.variables));
      const allTags = new Map<string, string>();
      for (const tag of parts.flatMap((p) => p.tags)) if (!allTags.has(nameKey(tag))) allTags.set(nameKey(tag), tag);
      if (allTags.size > MAX_TAGS) throw fail('태그는 20개까지 쓸 수 있어요.');
      first.tags = [...allTags.values()];
      const problem = promptLimitProblem(first);
      if (problem) throw fail(problem);
      first.updatedAt = now;

    } else if (action.kind === 'delete') lib.prompts = lib.prompts.filter((p) => !selected.has(p.id));
    else for (const prompt of lib.prompts) {
      if (!selected.has(prompt.id)) continue;
      if (action.kind === 'favorite') prompt.favorite = action.value;
      else {
        if (action.kind === 'move') prompt.categoryId = action.categoryId;
        else if (action.kind === 'addTags') {
          const merged = new Map<string, string>();
          for (const t of [...prompt.tags, ...action.tags]) if (t.trim() && !merged.has(nameKey(t))) merged.set(nameKey(t), t.trim());
          const tags = [...merged.values()];
          if (tags.length > MAX_TAGS) throw fail('태그는 20개까지 쓸 수 있어요.');
          if (prompt.tags.length === tags.length) continue;
          prompt.tags = tags;
        } else {
          const removed = new Set(action.tags.map(nameKey));
          const tags = prompt.tags.filter(t => !removed.has(nameKey(t)));
          if (prompt.tags.length === tags.length) continue;
          prompt.tags = tags;
        }
        const problem = promptLimitProblem(prompt);
        if (problem) throw fail(problem);
        prompt.updatedAt = now;
      }
    }
    this.commit(lib, { history });
    return clone(lib);
  }

  async upsertPrompt(input: Prompt, expected?: Prompt): Promise<Prompt> {
    const lib = clone(await this.state());
    if (expected) {
      const current = lib.prompts.find((p) => p.id === input.id);
      if (!current || !samePromptContent(current, expected)) throw fail(EDIT_CONFLICT);
      input = { ...input, favorite: current.favorite };
    }
    return this.savePrompt(lib, input, false);
  }

  async listPromptRevisions(promptId: string): Promise<PromptRevision[]> {
    this.recoverTransaction();
    const entries = this.revisions().byPrompt.get(promptId) ?? [];
    return entries.sort((a, b) => b.savedAt - a.savedAt);
  }

  async restorePromptRevision(promptId: string, revisionId: string, expected?: Prompt): Promise<Prompt> {
    const lib = clone(await this.state());
    const current = lib.prompts[this.promptIndex(lib, promptId)];
    if (expected && !samePromptContent(current, expected)) {
      throw fail('다른 창에서 프롬프트가 수정되어 복원하지 못했어요. 최신 내용을 확인한 뒤 다시 시도해 주세요.');
    }
    const revision = this.revisions().byPrompt.get(promptId)?.find(entry => entry.id === revisionId);
    if (!revision) throw fail('복원할 버전을 찾지 못했어요.');
    const categoryId = lib.categories.some(category => category.id === revision.categoryId) ? revision.categoryId : current.categoryId;
    return this.savePrompt(lib, { ...current, ...editableFields(revision), categoryId,
      variables: syncVariableSpecs(revision.template, revision.variables) }, true);
  }

  private savePrompt(lib: Library, input: Prompt, restoring: boolean): Prompt {
    const title = str(input.title).trim();
    if (!title) throw fail(MESSAGES.titleRequired);
    if (charCount(title) > TITLE_MAX_CHARS) throw fail(MESSAGES.titleTooLong);
    const template = str(input.template);
    if (!template.trim()) throw fail(MESSAGES.templateRequired);
    const categoryId = str(input.categoryId).trim();
    const id = str(input.id).trim();
    if (!lib.categories.some((c) => c.id === categoryId)) throw fail(MESSAGES.categoryNotFound);
    const variables = sanitizeVariables(input.variables);
    const duplicate = firstDuplicate(variables.map((v) => v.name));
    if (duplicate !== null) throw fail(MESSAGES.duplicateVariable(duplicate));
    const description = str(input.description).trim();
    const usageNote = str(input.usageNote).trim();
    const tags = normalizeTags(input.tags);
    const tooLong = promptLimitProblem({ id, categoryId, template, variables, description, usageNote, tags }, restoring);
    if (tooLong !== null) throw fail(tooLong);

    const now = this.now();
    const index = id ? lib.prompts.findIndex((p) => p.id === id) : -1;
    const existing = index >= 0 ? lib.prompts[index] : null;
    const saved: Prompt = {
      id: id || this.newId(),
      title,
      description,
      usageNote,
      categoryId,
      tags,
      template,
      variables,
      favorite: input.favorite === true,
      // Usage statistics belong to the backend; an edit never rewrites them.
      useCount: existing
        ? existing.useCount
        : isFiniteNumber(input.useCount) && input.useCount > 0
          ? Math.floor(input.useCount)
          : 0,
      lastUsedAt: existing
        ? existing.lastUsedAt
        : isFiniteNumber(input.lastUsedAt)
          ? input.lastUsedAt
          : null,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };
    if (existing) lib.prompts[index] = saved;
    else lib.prompts.push(saved);
    if (restoring && existing) {
      this.commit(lib, { history: this.snapshotUpdate(existing, now), restoring: true });
    } else {
      this.commit(lib, { history: existing ? undefined : this.beginGenerations([saved.id]) });
      if (existing && !samePromptContent(existing, saved)) {
        try {
          this.writeRevisionBytes(this.snapshotUpdate(existing, now));
          this.historyWarning = false;
        } catch {
          // Ordinary edits remain successful if only their history write failed.
          this.historyWarning = true;
          console.warn('이전 버전 기록을 저장하지 못했어요.');
        }
      }
    }
    return clone(saved);
  }

  async deletePrompt(id: string): Promise<void> {
    const lib = clone(await this.state());
    const index = this.promptIndex(lib, id);
    const deleted = lib.prompts.splice(index, 1);
    this.commitDeletion(lib, deleted);
  }

  async deletePrompts(ids: string[], expected?: Prompt[]): Promise<DeletedPrompts> {
    const lib = clone(await this.state());
    const selected = new Set(ids);
    checkSelection(lib, selected, expected);
    const deleted = lib.prompts.filter((p) => selected.has(p.id));
    if (deleted.length !== selected.size) throw fail(MESSAGES.promptNotFound);
    if (!deleted.length) return { library: lib, deleted };
    lib.prompts = lib.prompts.filter((p) => !selected.has(p.id));
    this.commitDeletion(lib, deleted);
    return clone({ library: lib, deleted });
  }

  async restorePrompts(prompts: Prompt[], expectedInputGeneration?: string): Promise<Library> {
    const current = await this.state();
    if (expectedInputGeneration !== undefined && expectedInputGeneration !== (current.inputGeneration ?? '')) {
      throw fail(SELECTION_CHANGED);
    }
    const lib = clone(current);
    if (!prompts.length) return lib;
    const restored = prompts.map((prompt) => ({
      ...prompt,
      id: str(prompt.id).trim(), title: str(prompt.title).trim(),
      description: str(prompt.description).trim(), usageNote: str(prompt.usageNote).trim(),
      categoryId: str(prompt.categoryId).trim(), tags: normalizeTags(prompt.tags),
      variables: sanitizeVariables(prompt.variables),
    }));
    const ids = new Set(lib.prompts.map((p) => p.id));
    for (const prompt of restored) {
      if (!prompt.id.trim() || ids.has(prompt.id)) throw fail('같은 ID의 프롬프트가 있어 복원하지 못했어요. 기존 항목은 그대로 유지했어요.');
      ids.add(prompt.id);
      if (!lib.categories.some((c) => c.id === prompt.categoryId)) throw fail('원래 카테고리가 없어 복원하지 못했어요.');
      if (!prompt.title.trim()) throw fail(MESSAGES.titleRequired);
      if (charCount(prompt.title) > TITLE_MAX_CHARS) throw fail(MESSAGES.titleTooLong);
      if (!prompt.template.trim()) throw fail(MESSAGES.templateRequired);
      // A stored legacy deletion may be restored only after its receipt is
      // authenticated below. Every other limit still applies to the bytes.
      const problem = promptLimitProblem(prompt, true);
      if (problem) throw fail(problem);
      const duplicate = firstDuplicate(prompt.variables.map((v) => v.name));
      if (duplicate !== null) throw fail(MESSAGES.duplicateVariable(duplicate));
    }
    const history = this.revisions();
    let consumed = false;
    for (const prompt of restored) {
      const entries = history.byPrompt.get(prompt.id) ?? [];
      const undo = this.undoHistory.get(prompt.id);
      const mark = history.deletedEpochs.get(prompt.id);
      const epoch = history.idEpochs.get(prompt.id);
      if (!mark && !undo && epoch === undefined && !entries.length) {
        if (hasLegacyOptions(prompt)) throw fail(MESSAGES.tooManyVariableOptions);
        continue;
      }
      // Identical prompt bytes can occur in different generations. A new session
      // cannot authenticate an undo for a tracked, nonzero generation by content alone.
      const receiptIds = entries.length ? entries.map(entry => entry.id) : mark?.clearedRevisionIds ?? [];
      if (!mark || mark.epoch !== epoch || (!undo && epoch > 0) || mark.fingerprint !== deletionFingerprint(prompt) ||
          (undo && (undo.epoch !== epoch || receiptIds.length !== undo.revisionIds.length ||
            receiptIds.some((id, i) => id !== undo.revisionIds[i])))) {
        throw fail(SELECTION_CHANGED);
      }
      history.deletedEpochs.delete(prompt.id);
      // Retire this deletion even for a seed prompt originally tracked at
      // epoch zero. Identical future deletions need their own live receipt.
      history.idEpochs.set(prompt.id, nextEpoch(history, prompt.id));
      consumed = true;
    }
    lib.prompts.push(...clone(restored));
    this.commit(lib, { history: consumed ? encodeHistory(history) : undefined });
    for (const prompt of restored) this.undoHistory.delete(prompt.id);
    return clone(lib);
  }

  async duplicatePrompt(id: string): Promise<Prompt> {
    const lib = clone(await this.state());
    const index = this.promptIndex(lib, id);
    const source = lib.prompts[index];
    if (hasLegacyOptions(source)) throw fail(MESSAGES.tooManyVariableOptions);
    const now = this.now();
    const copy: Prompt = {
      ...clone(source),
      id: this.newId(),
      title: copyTitle(source.title, lib.settings.language),
      favorite: false,
      useCount: 0,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    lib.prompts.splice(index + 1, 0, copy);
    this.commit(lib);
    return clone(copy);
  }

  async setFavorite(id: string, favorite: boolean): Promise<Prompt> {
    const lib = clone(await this.state());
    const prompt = lib.prompts[this.promptIndex(lib, id)];
    prompt.favorite = favorite; // updatedAt untouched
    this.commit(lib);
    return clone(prompt);
  }

  async recordPromptUse(id: string): Promise<Prompt> {
    const lib = clone(await this.state());
    const prompt = lib.prompts[this.promptIndex(lib, id)];
    prompt.useCount = Math.min(0xffff_ffff, prompt.useCount + 1);
    prompt.lastUsedAt = this.now();
    this.commit(lib);
    return clone(prompt);
  }

  async upsertCategory(input: Category): Promise<Category> {
    const lib = clone(await this.state());
    const name = str(input.name).trim();
    if (!name) throw fail(MESSAGES.categoryNameRequired);
    if (charCount(name) > CATEGORY_NAME_MAX_CHARS) throw fail(MESSAGES.categoryNameTooLong);
    const id = str(input.id).trim();
    if (isLongText(id)) throw fail(MESSAGES.categoryIdTooLong);
    const index = id ? lib.categories.findIndex((c) => c.id === id) : -1;
    const key = nameKey(name);
    if (lib.categories.some((c, i) => i !== index && nameKey(c.name) === key)) {
      throw fail(MESSAGES.categoryNameTaken);
    }
    const icon: CategoryIcon = isCategoryIcon(input.icon) ? input.icon : 'folder';
    let saved: Category;
    if (index >= 0) {
      // `order` only changes through reorderCategories.
      saved = { ...lib.categories[index], name, icon };
      lib.categories[index] = saved;
    } else {
      saved = { id: id || this.newId(), name, icon, order: maxOrder(lib.categories) + 1 };
      lib.categories.push(saved);
    }
    this.commit(lib);
    return clone(saved);
  }

  async deleteCategory(id: string, moveTo: string): Promise<Library> {
    const lib = clone(await this.state());
    const index = lib.categories.findIndex((c) => c.id === id);
    if (index < 0) throw fail(MESSAGES.categoryNotFound);
    if (lib.categories.length <= 1) throw fail(MESSAGES.lastCategory);
    if (moveTo === id || !lib.categories.some((c) => c.id === moveTo)) {
      throw fail(MESSAGES.invalidMoveTarget);
    }
    const now = this.now();
    for (const prompt of lib.prompts) {
      if (prompt.categoryId !== id) continue;
      prompt.categoryId = moveTo;
      // A changed prompt: its new category must win a later merge with an older backup.
      prompt.updatedAt = now;
    }
    lib.categories.splice(index, 1);
    this.commit(lib);
    return clone(lib);
  }

  async reorderCategories(ids: string[]): Promise<Category[]> {
    const lib = clone(await this.state());
    const byId = new Map(lib.categories.map((c) => [c.id, c] as const));
    const ordered: Category[] = [];
    for (const id of ids) {
      const category = byId.get(id);
      if (category && !ordered.includes(category)) ordered.push(category);
    }
    // Unknown ids are ignored; categories missing from `ids` keep their relative order at the end.
    for (const category of sortByOrder(lib.categories)) {
      if (!ordered.includes(category)) ordered.push(category);
    }
    ordered.forEach((category, i) => {
      category.order = i;
    });
    lib.categories = ordered;
    this.commit(lib);
    return clone(ordered);
  }

  async updateSettings(settings: Partial<Settings>): Promise<Settings> {
    const lib = clone(await this.state());
    lib.settings = normalizeSettings(settings, lib.settings);
    this.commit(lib);
    return clone(lib.settings);
  }

  async exportLibrary(path: string, ids?: string[]): Promise<void> {
    const library = clone(await this.state());
    if (ids) {
      const selected = new Set(ids);
      if (!selected.size) throw fail('내보낼 프롬프트를 선택하세요.');
      library.prompts = library.prompts.filter((p) => selected.has(p.id));
      if (library.prompts.length !== selected.size) throw fail(MESSAGES.promptNotFound);
      library.categories = library.categories.filter((c) => library.prompts.some((p) => p.categoryId === c.id));
    }
    const legacy = library.prompts.some(hasLegacyOptions);
    const document = legacy ? { ...library, preserveLegacyVariableOptions: true } : library;
    let bytes = JSON.stringify(document, null, 2);
    if (exceedsBytes(bytes, IMPORT_LIMITS.maxBytes)) bytes = JSON.stringify(document);
    try {
      const liveIds = new Set(library.prompts.map(prompt => prompt.id));
      const groups = [...this.revisions().byPrompt].filter(([id, entries]) => liveIds.has(id) && entries.length);
      if (groups.length) {
        const legacyRows = groups.some(([, entries]) => entries.some(hasLegacyOptions));
        const full = { ...document, ...(legacyRows && { preserveLegacyVariableOptions: true }), revisions: Object.fromEntries(groups) };
        let withHistory = JSON.stringify(full, null, 2);
        if (exceedsBytes(withHistory, IMPORT_LIMITS.maxBytes)) withHistory = JSON.stringify(full);
        if (!exceedsBytes(withHistory, IMPORT_LIMITS.maxBytes)) bytes = withHistory;
      }
    } catch { /* The library remains exportable when optional history is unreadable. */ }
    if (exceedsBytes(bytes, IMPORT_LIMITS.maxBytes)) throw fail(MESSAGES.libraryTooLarge);
    this.download(exportFileName(path), bytes);
  }

  async importLibrary(path: string, mode: ImportMode): Promise<Library> {
    const text = pickedFiles.get(path);
    if (text === undefined) throw fail(MESSAGES.invalidImportFile);
    const next = await this.importDocument(parseLibraryFile(text), mode);
    pickedFiles.delete(path);
    return next;
  }

  async restoreAutoBackup(): Promise<Library> {
    await this.state();
    this.assertWritable();
    const bytes = this.storage && !this.primaryOnly
      ? this.storage.getItem(AUTO_BACKUP_KEY) || this.storage.getItem(REPLACE_BACKUP_KEY) : this.memoryBackup;
    if (bytes === null) throw fail('복원할 자동 백업 파일이 없어요.');
    return this.importDocument(parseAutoBackup(bytes), 'replace', true);
  }

  async clearAllRevisions(): Promise<void> {
    await this.state();
    this.assertWritable();
    try {
      const history = this.revisions();
      if (!history.byPrompt.size) { this.historyWarning = false; return; }
      for (const [id, entries] of history.byPrompt) {
        // An explicit zero distinguishes a known legacy ID from an untracked ID.
        if (entries.length && !history.idEpochs.has(id)) history.idEpochs.set(id, 0);
        // Retain just the former IDs so a deleting window can authenticate its
        // receipt even when another window removed the revision bodies.
        const mark = history.deletedEpochs.get(id);
        if (mark && entries.length) mark.clearedRevisionIds = entries.map(entry => entry.id);
      }
      history.byPrompt.clear();
      const bytes = encodeHistory(history);
      if (this.primaryOnly) this.memoryRevisions = bytes;
      else this.writeRevisionBytes(bytes);
      this.historyWarning = false;
    } catch { throw fail('이전 버전 기록을 초기화하지 못했어요.'); }
  }

  private async importDocument(incoming: IncomingLibrary, mode: ImportMode, recoveringBackup = false): Promise<Library> {
    const current = await this.state();
    const base: Library = mode === 'replace'
      ? {
        version: 1,
        inputGeneration: randomId(),
        catalogRevision: Math.max(incoming.catalogRevision ?? 0, CATALOG_REVISION),
        categories: [],
        prompts: [],
        settings: current.settings,
      }
      : current;
    const next = mergeLibrary(base, incoming);
    const currentById = new Map(current.prompts.map(p => [p.id, p]));
    const replace = mode === 'replace';
    const added = incoming.prompts.filter(p => replace || !currentById.has(p.id));
    const overwritten = replace ? [] : next.prompts.flatMap(p => {
      const previous = currentById.get(p.id);
      return previous && p.updatedAt > previous.updatedAt && !samePromptContent(previous, p) ? [previous] : [];
    });
    let bytes: string | undefined;
    if (replace || added.length || overwritten.length) {
      const before = this.revisionBytes();
      const history = this.revisions(before);
      if (replace) {
        history.byPrompt.clear();
        history.deletedEpochs.clear();
        for (const id of history.idEpochs.keys()) history.idEpochs.set(id, nextEpoch(history, id));
      }
      for (const { id } of added) {
        if (!replace) {
          history.idEpochs.set(id, nextEpoch(history, id));
          history.deletedEpochs.delete(id);
          history.byPrompt.delete(id);
        }
        const entries = incoming.revisions?.get(id);
        if (entries?.length) history.byPrompt.set(id, entries);
      }
      for (const previous of overwritten) this.pushSnapshot(history, previous, this.now());
      const after = encodeHistory(history, next.prompts);
      if (before !== after) bytes = after;
    }
    this.commit(next, { history: bytes, replace, recoveringBackup });
    return clone(next);
  }

  async getDataDir(): Promise<string> {
    return `브라우저 저장소 (localStorage: ${STORAGE_KEY})`;
  }

  /** `normal`, or `reset` after unreadable stored data was kept aside (its key in `preservedFiles`). */
  async getStoreStatus(): Promise<StoreStatus> {
    await this.state();
    const status = clone(this.status);
    status.message = [status.message, this.backupOutdated && BACKUP_WARNING, this.historyWarning && HISTORY_WARNING].filter(Boolean).join('\n');
    try {
      if (!this.primaryOnly && this.storage?.getItem(REPLACE_BACKUP_KEY) != null) status.preservedFiles.push(REPLACE_BACKUP_KEY);
    } catch {
      // Report the library status even if the browser refuses access to the backup.
    }
    return status;
  }

  async revealDataDir(): Promise<void> {
    // Nothing to reveal in a browser.
  }
}

let shared: MockBackend | null = null;
let readOnlyBrowser: MockBackend | null = null;
const BROWSER_READ_ONLY = '이 브라우저에서는 라이브러리가 읽기 전용이에요. 편집하려면 최신 브라우저에서 localhost로 열어 주세요.';

/** The instance api.ts uses outside Tauri. */
export function getMockBackend(): MockBackend {
  if (!shared) shared = new MockBackend();
  return shared;
}

/** A first read can seed, recover, or migrate, so it takes the same lock as writes. */
export async function withBrowserLibrary<T>(run: (backend: Backend) => Promise<T>, access: 'read' | 'write'): Promise<T> {
  let acquired = false;
  try {
    const locks = navigator.locks;
    if (locks) {
      return await locks.request(STORAGE_KEY, { mode: 'exclusive' }, async () => {
        acquired = true;
        const backend = getMockBackend();
        await backend.refreshStorage();
        return run(backend);
      });
    }
  } catch (error) {
    if (acquired) throw error;
  }
  if (access === 'write') throw fail(BROWSER_READ_ONLY);
  const backend = readOnlyBrowser ??= new MockBackend({ readOnlyMessage: BROWSER_READ_ONLY });
  await backend.refreshStorage();
  return run(backend);
}

/** Drops the shared instance (tests); the next call re-reads localStorage. */
export function resetMockBackend(): void {
  shared = null;
  readOnlyBrowser = null;
}

/** Install an exclusive library lock in a test's isolated browser window. */
export function installTestLibraryLock(): void {
  let tail = Promise.resolve();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request<T>(_name: string, _options: LockOptions, run: () => Promise<T>): Promise<T> {
        const result = tail.then(run);
        tail = result.then(() => {}, () => {});
        return result;
      },
    },
  });
}
