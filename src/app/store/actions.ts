import { t } from '../../lib/i18n';
// Mutations go through the API and report failures with a store toast.
import * as api from '../../lib/api';
import type { SampleLanguage, SampleLanguageResult } from '../../lib/sampleCatalog';
import { STORAGE_KEY as MOCK_STORAGE_KEY } from '../../lib/libraryLimits';
import {
  emptyVariables,
  fillTemplate,
  previewSystemValues,
  systemValues,
  usesClipboard,
  type SystemValues,
} from '../../lib/template';
import {
  DEFAULT_SETTINGS,
  type BulkAction,
  type Category,
  type ImportMode,
  type Library,
  type Prompt,
  type Settings,
  type SortKey,
  type StoreStatus,
} from '../../lib/types';
import type { AppActions, AppState, DialogKind, Toast, ToastSeverity, View } from './contract';
import { commit as commitState, getSelectionRevision, getState, type Patch } from './core';
import {
  collectValueOptOuts,
  INPUT_RESET_KEY,
  writeStorage,
  loadValueOptOuts,
  publishValueOptOuts,
  saveVariableValues,
  tryLoadVariableValues,
  eraseInputScope,
  isInputStorageKey,
  storedInputScopes,
  migrateLegacyInputs,
  useInputScope,
  withoutValueFields,
  type ValueOptOuts,
  type VariableValues,
} from './persistence';
import {
  defaultDirection,
  findPrompt,
  hasTag,
  hasVariables,
  selectCategories,
  selectCategory,
  selectVariableValues,
  selectVisiblePrompts,
  templateVariables,
} from './selectors';
import { applyTheme } from './theme';

// ------------------------------------------------------------------ helpers

/** User-facing text for a rejected command (Tauri rejects with the Rust error string). */
export function errorMessage(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return t("알 수 없는 문제가 생겼어요. 다시 시도해 주세요.");
}

const TOAST_DURATION_MS: Record<Exclude<ToastSeverity, 'critical'>, number> = {
  success: 5000,
  informational: 5000,
  caution: 8000,
};

let toastSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let pendingToasts: Toast[] = [];

function getPromptContext(): string {
  return `${getSelectionRevision()}:${inputGeneration}:${quickSession}`;
}

function clearToastTimer(): void {
  if (toastTimer !== null) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
}

function showToast(input: Omit<Toast, 'id' | 'placement'> & { placement?: Toast['placement'] }): void {
  const toast: Toast = {
    id: ++toastSeq,
    severity: input.severity,
    title: input.title,
    placement: input.placement ?? 'global',
  };
  if (input.message !== undefined) toast.message = input.message;
  if (input.promptContext !== undefined) toast.promptContext = input.promptContext;
  if (input.action) {
    const action = input.action;
    toast.action = { label: action.label, onClick() {
      if (getState().toast?.id === toast.id && (!toast.promptContext || getPromptContext() === toast.promptContext)) action.onClick();
    } };
  }
  if (toast.severity === 'critical') toast.placement = 'global';
  if (getState().toast?.severity === 'critical') {
    // Only the latest transient notice is useful, but retain every unacknowledged error.
    if (toast.severity !== 'critical') pendingToasts = pendingToasts.filter(item => item.severity === 'critical');
    if (toast.placement === 'detail') toast.promptContext ??= getPromptContext();
    const transient = pendingToasts.findIndex(item => item.severity !== 'critical');
    if (toast.severity === 'critical' && transient >= 0) pendingToasts.splice(transient, 0, toast);
    else pendingToasts.push(toast);
    return;
  }
  displayToast(toast);
}

function displayToast(toast: Toast): void {
  clearToastTimer();
  commit({ toast });
  if (toast.severity === 'critical') return;
  toastTimer = setTimeout(() => {
    toastTimer = null;
    if (getState().toast?.id === toast.id) dismissToast();
  }, TOAST_DURATION_MS[toast.severity]);
}

function dismissToast(): void {
  clearToastTimer();
  let next = pendingToasts.shift();
  while (next?.promptContext && next.promptContext !== getPromptContext()) next = pendingToasts.shift();
  if (next) displayToast(next);
  else commit({ toast: null });
}

function resetContextFeedback(): Toast | null {
  pendingToasts = pendingToasts.filter(item => item.severity === 'critical');
  const toast = getState().toast;
  return toast?.severity === 'critical' ? toast : null;
}

function showError(title: string, error: unknown): void {
  showToast({ severity: 'critical', title, message: errorMessage(error) });
}

type Attempt<T> = { ok: true; value: T } | { ok: false; error: string };

/** Runs an API call; on failure shows the critical toast `title` + the error message. */
async function attempt<T>(title: string | null, run: () => Promise<T>): Promise<Attempt<T>> {
  try {
    const value = await run();
    if (getState().storeStatus?.mode === 'readOnly') await refreshStoreStatus();
    return { ok: true, value };
  } catch (error) {
    if (title !== null) showError(title, error);
    return { ok: false, error: errorMessage(error) };
  }
}

function withLibrary(update: (library: Library, state: AppState) => Patch): (state: AppState) => Patch {
  return (state) => (state.library ? update(state.library, state) : {});
}

function upsertInList<T extends { id: string }>(list: T[], item: T): T[] {
  return list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];
}

/** A delayed mutation response must not replace a newer edit, import, or deletion. */
async function reconcileMutation(before: Library | null, update: (library: Library, state: AppState) => Patch): Promise<void> {
  if (getState().library !== before) {
    await reloadLibrary();
    return;
  }
  commit(withLibrary(update));
}

async function replacePrompt(before: Library | null, prompt: Prompt): Promise<void> {
  await reconcileMutation(before, (library) => ({ library: { ...library, prompts: upsertInList(library.prompts, prompt) } }));
}

export async function changeSampleLanguage(language: SampleLanguage): Promise<Attempt<SampleLanguageResult>> {
  const before = getState().library;
  const result = await attempt(t('기본 예제 언어를 바꾸지 못했어요'), () => api.changeSampleLanguage(language));
  if (result.ok) {
    await reconcileMutation(before, () => ({ library: result.value.library }));
    await refreshStoreStatus();
  }
  return result;
}

const isVisible = (state: AppState, id: string): boolean => selectVisiblePrompts(state).some((p) => p.id === id);

/**
 * Smallest view change that makes prompt `id` visible: keep the view if it
 * already shows it, else clear the search, else open its category, else drop
 * the "only with variables" filter.
 */
function revealPatch(state: AppState, id: string): Patch {
  let patch: Patch = {};
  // A tag view whose tag just vanished becomes 전체 anyway (core.ts); start from there.
  if (state.view.kind === 'tag' && !hasTag(state, state.view.tag)) patch = { view: { kind: 'all', categoryId: null } };
  if (isVisible({ ...state, ...patch }, id)) return patch;
  const prompt = findPrompt(state, id);
  if (!prompt) return patch;
  if (state.query.trim()) {
    patch = { query: '' };
    if (isVisible({ ...state, ...patch }, id)) return patch;
  }
  patch = { ...patch, view: { kind: 'category', categoryId: prompt.categoryId } };
  if (isVisible({ ...state, ...patch }, id)) return patch;
  return { ...patch, onlyWithVariables: false };
}

/** Reveal a successfully persisted item only if it still exists after reconciliation. */
function selectSaved(id: string, extra: Patch = {}): void {
  commit((state) => findPrompt(state, id)
    ? { ...revealPatch(state, id), selectedPromptId: id, ...extra }
    : extra);
}

function currentCategoryId(state: AppState): string | null {
  return state.view.kind === 'category' ? state.view.categoryId : null;
}

let valuePersistenceFailed = false;
// Keep only this window's unpersisted edits. An unrelated field saved by
// another window must still win over our older in-memory snapshot.
const pendingValueEdits = new Map<string, { reset: boolean; fields: Map<string, string> }>();
type SessionValue = { value: string; rememberOnEdit?: boolean; localOverride?: boolean };
let resetSnapshot: {
  id: string;
  values: Record<string, string>;
  session: Set<string>;
  cleared: Record<string, string>;
  toastId: number;
} | null = null;
const sessionValues = new Map<string, Map<string, SessionValue>>();
let libraryValueOptOuts: ValueOptOuts | null = null;
let valuePolicyWriteFailed = false;

function mergePendingValues(stored: VariableValues): VariableValues {
  if (pendingValueEdits.size === 0) return stored;
  const merged: VariableValues = Object.assign(Object.create(null), stored);
  for (const [id, edit] of pendingValueEdits) {
    if (edit.reset && edit.fields.size === 0) {
      delete merged[id];
    } else {
      merged[id] = {
        ...(edit.reset ? {} : merged[id]),
        ...Object.fromEntries(edit.fields),
      };
    }
  }
  return merged;
}

function queueValueReset(id: string, values?: Record<string, string>): void {
  pendingValueEdits.set(id, { reset: true, fields: new Map(Object.entries(values ?? {})) });
}

function effectiveValueOptOuts(shared = loadValueOptOuts()): ValueOptOuts {
  if (!shared) return libraryValueOptOuts ?? new Map();
  if (!valuePolicyWriteFailed) return shared;
  const result = new Map(shared);
  for (const [id, names] of libraryValueOptOuts ?? []) {
    result.set(id, new Set([...(shared.get(id) ?? []), ...names]));
  }
  return result;
}

function mergeInputValues(
  stored: VariableValues | null,
  optOuts: ValueOptOuts,
  current: VariableValues | null = getState().variableValues,
): VariableValues {
  for (const [id, names] of optOuts) {
    for (const name of names) {
      if (current && Object.prototype.hasOwnProperty.call(current, id)
          && Object.prototype.hasOwnProperty.call(current[id], name)) {
        retainSessionValue(id, name, current[id][name]);
      }
      pendingValueEdits.get(id)?.fields.delete(name);
    }
  }
  const remembered = withoutValueFields(mergePendingValues(stored ?? current ?? {}), optOuts);
  if (!sessionValues.size) return remembered;
  const merged: VariableValues = Object.assign(Object.create(null), remembered);
  for (const [id, fields] of sessionValues) {
    if (stored && Object.prototype.hasOwnProperty.call(stored, id)) {
      for (const name of fields.keys()) {
        if (!fields.get(name)?.localOverride && !optOuts.get(id)?.has(name) && Object.prototype.hasOwnProperty.call(stored[id], name)) fields.delete(name);
      }
    }
    if (fields.size) {
      merged[id] = { ...merged[id], ...Object.fromEntries([...fields].map(([name, input]) => [name, input.value])) };
    } else {
      sessionValues.delete(id);
    }
  }
  return merged;
}

function setSessionValue(id: string, name: string, value: string): SessionValue {
  const fields = sessionValues.get(id) ?? new Map<string, SessionValue>();
  const input = { value };
  fields.set(name, input);
  sessionValues.set(id, fields);
  return input;
}

function retainSessionValue(id: string, name: string, value: string): SessionValue {
  const existing = sessionValues.get(id)?.get(name);
  return existing?.value === value ? existing : setSessionValue(id, name, value);
}

function freshestValues(optOuts = effectiveValueOptOuts(), stored = tryLoadVariableValues()): VariableValues {
  return mergeInputValues(stored, optOuts);
}

function sameInputFields(current: Record<string, string>, expected: Record<string, string>): boolean {
  return Object.keys(current).length === Object.keys(expected).length &&
    Object.entries(expected).every(([name, value]) =>
      Object.prototype.hasOwnProperty.call(current, name) && current[name] === value);
}

function persistValues(optOuts = effectiveValueOptOuts(), stored = tryLoadVariableValues()): void {
  const saved = stored !== null && saveVariableValues(withoutValueFields(mergePendingValues(stored), optOuts), stored);
  if (!saved && !valuePersistenceFailed) showToast({ severity: 'caution', title: t("입력값을 기억하지 못했어요"),
    message: t("현재 입력은 사용할 수 있지만 앱을 다시 열면 사라질 수 있어요. 필요한 내용은 복사해 주세요.") });
  valuePersistenceFailed = !saved;
  if (saved) pendingValueEdits.clear();
}

function commit(patch: Patch | ((state: AppState) => Patch)): void {
  const state = getState();
  let changes = typeof patch === 'function' ? patch(state) : patch;
  const library = changes.library;
  const scopeChanged = !!library && generationOf(library) !== activeInputScope;
  if (scopeChanged && library) {
    const previousScope = activeInputScope;
    activeInputScope = generationOf(library);
    useInputScope(activeInputScope);
    discardInputMemory();
    changes = { ...changes, variableValues: {}, deletedPrompts: null, toast: resetContextFeedback() };
    if (activeInputScope && previousScope !== undefined) obsoleteInputScopes.add(previousScope);
    // A fresh process can always retire v1 once the authoritative library has a generation.
    if (activeInputScope) obsoleteInputScopes.add('');
  }
  if (!library || (!scopeChanged && library.prompts === state.library?.prompts)) {
    commitState(changes);
    if (library) retryInputCleanup();
    return;
  }

  const previous = libraryValueOptOuts;
  libraryValueOptOuts = collectValueOptOuts(library.prompts);
  for (const [id, fields] of sessionValues) {
    const prompt = library.prompts.find(p => p.id === id);
    for (const [name, field] of fields) {
      if (previous?.get(id)?.has(name) && prompt?.variables.some(v => v.name === name && v.rememberLastInput !== false)) {
        field.rememberOnEdit = true;
      }
    }
  }
  const { shared, saved } = publishValueOptOuts(valuePolicyWriteFailed ? null : previous, libraryValueOptOuts);
  valuePolicyWriteFailed = !saved;
  const optOuts = effectiveValueOptOuts(shared);
  if (!optOuts.size) {
    commitState(previous === null ? { ...changes, variableValues: mergeInputValues(tryLoadVariableValues(), optOuts, null) } : changes);
    retryInputCleanup();
    return;
  }

  const stored = tryLoadVariableValues();
  const current = changes.variableValues ?? state.variableValues;
  // Values found on disk at startup are not current inputs for an opted-out field.
  const variableValues = mergeInputValues(stored, optOuts, state.library && !scopeChanged ? current : null);
  commitState({ ...changes, variableValues });
  if (stored && withoutValueFields(stored, optOuts) !== stored) persistValues(optOuts, stored);
  retryInputCleanup();
}

async function deleteWithUndo(ids: string[], expected?: Prompt[]): Promise<boolean> {
  if (!ids.length || getState().deletionBusy) return false;
  const before = getState().library;
  const generation = inputGeneration;
  commit({ deletionBusy: true });
  try {
    // A peer can receive the deletion event and prune its inputs before our command resolves.
    const current = freshestValues();
    const captured = new Map(ids.map(id => [id, {
      values: Object.prototype.hasOwnProperty.call(current, id) ? { ...current[id] } : undefined,
      session: [...(sessionValues.get(id)?.keys() ?? [])],
    }]));
    const result = await attempt(t("프롬프트를 삭제하지 못했어요"), () => api.deletePrompts(ids, expected));
    if (!result.ok) return false;
    const { library, deleted } = result.value;
    if (generation !== inputGeneration || !before || generationOf(before) !== generationOf(library)) {
      await reloadLibrary();
      return true;
    }
    const removed = new Set(deleted.map((p) => p.id));
    commit((state) => {
      const values: Record<string, Record<string, string>> = Object.create(null);
      const sessionFields: Record<string, string[]> = Object.create(null);
      const variableValues = { ...freshestValues() };
      for (const id of removed) {
        if (resetSnapshot?.id === id) resetSnapshot = null;
        const snapshot = captured.get(id);
        if (snapshot?.values) values[id] = snapshot.values;
        if (snapshot?.session.length) sessionFields[id] = snapshot.session;
        delete variableValues[id];
        sessionValues.delete(id);
        queueValueReset(id);
      }
      return {
        ...(state.library === before ? { library } : {}),
        variableValues, deletedPrompts: { prompts: deleted, values, sessionFields },
        ...((state.dialog.kind === 'prompt-delete' || state.dialog.kind === 'preview') &&
          state.dialog.targetId !== null && removed.has(state.dialog.targetId)
          ? { dialog: { kind: null, targetId: null } } : {}),
      };
    });
    persistValues();
    // Another mutation/reload may have completed while this response was in flight.
    // Re-read instead of overwriting that newer state with this transaction's snapshot.
    if (getState().library !== library) await reloadLibrary();
    return true;
  } finally {
    commit({ deletionBusy: false });
  }
}

async function undoDelete(): Promise<boolean> {
  const { deletedPrompts, deletionBusy } = getState();
  if (!deletedPrompts || deletionBusy) return false;
  const before = getState().library;
  const generation = inputGeneration;
  commit({ deletionBusy: true });
  try {
    const latest = await attempt(t("삭제를 되돌리지 못했어요"), () => api.loadLibrary());
    if (!latest.ok) return false;
    if (!before || generationOf(before) !== generationOf(latest.value) || generation !== inputGeneration) {
      await reloadLibrary();
      return false;
    }
    const result = await attempt(t("삭제를 되돌리지 못했어요"), () => api.restorePrompts(deletedPrompts.prompts, generationOf(before)));
    if (!result.ok) {
      // A replacement may commit between preflight and the guarded restore.
      // Reload invalidates its undo, while a temporary failure keeps the same-generation snapshot.
      await reloadLibrary();
      return false;
    }
    if (generation !== inputGeneration || generationOf(before) !== generationOf(result.value)) {
      await reloadLibrary();
      return true;
    }
    const restoreOptOuts = collectValueOptOuts(deletedPrompts.prompts);
    for (const [id, values] of Object.entries(deletedPrompts.values)) {
      const remembered: Record<string, string> = Object.create(null);
      for (const [name, value] of Object.entries(values)) {
        if (restoreOptOuts.get(id)?.has(name) || deletedPrompts.sessionFields?.[id]?.includes(name)) {
          setSessionValue(id, name, value).localOverride = true;
        }
        else remembered[name] = value;
      }
      queueValueReset(id, remembered);
    }
    commit((state) => ({
      ...(state.library === before ? { library: result.value } : {}),
      variableValues: freshestValues(),
      deletedPrompts: null,
    }));
    persistValues();
    if (getState().library !== result.value) await reloadLibrary();
    const first = deletedPrompts.prompts[0];
    if (first) commit((state) => ({ ...revealPatch(state, first.id), selectedPromptId: first.id }));
    showToast({ severity: 'success', title: t("프롬프트 {0}개를 복원했어요", deletedPrompts.prompts.length) });
    return true;
  } finally {
    commit({ deletionBusy: false });
  }
}

// ------------------------------------------------------------ store status

async function fetchStoreStatus(): Promise<StoreStatus | null> {
  try {
    return await api.getStoreStatus();
  } catch {
    return null; // a backend that cannot tell: behave as if the library loaded normally
  }
}

function sameStatus(a: StoreStatus | null, b: StoreStatus | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

let statusRequest = 0;
/** Re-reads the store status, including recoverable warnings after a save. */
async function refreshStoreStatus(): Promise<void> {
  const request = ++statusRequest;
  const status = await fetchStoreStatus();
  if (request === statusRequest && status && !sameStatus(status, getState().storeStatus)) commit({ storeStatus: status });
}

/** The startup toast about an unusable global shortcut is shown once per session. */
let shortcutProblemShown = false;

// --------------------------------------------------------------------- init

let loading: Promise<void> | null = null;
let changedWhileLoading = false;
let pendingSelection: string | null | undefined;

function init(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    changedWhileLoading = false;
    commit({ status: 'loading', error: null, windowKind: api.currentWindowKind() });
    try {
      await listen();
      const scopes = storedInputScopes();
      const library = await api.loadLibrary();
      retireOlderInputScopes(scopes, library);
      const migrated = !!generationOf(library) || await migrateLegacyInputs(library.prompts);
      applyTheme(library.settings?.theme ?? 'system');
      // A recovered/reset/read-only library shows as a persistent bar in the shell (AppShell → StoreStatusBar).
      const storeStatus = await fetchStoreStatus();
      commit({ status: 'ready', error: null, library, storeStatus });
      if (!migrated) showToast({ severity: 'caution', title: t("입력값을 기억하지 못했어요"),
        message: t("현재 입력은 사용할 수 있지만 앱을 다시 열면 사라질 수 있어요. 필요한 내용은 복사해 주세요.") });
      if (changedWhileLoading) await reloadLibrary();
      applyPendingSelection();
      // The library window tells the user once; the popup would only repeat it on every show.
      if (storeStatus?.shortcutError && !shortcutProblemShown && getState().windowKind === 'library') {
        shortcutProblemShown = true;
        showToast({ severity: 'caution', title: t("전역 단축키를 쓸 수 없어요"), message: storeStatus.shortcutError,
          action: { label: t("설정"), onClick: () => actions.openDialog('settings') } });
      }
    } catch (error) {
      // The shell shows this as the error state (critical InfoBar + 다시 시도).
      commit({ status: 'error', error: errorMessage(error) });
    }
  })().finally(() => {
    loading = null;
  });
  return loading;
}

// ----------------------------------------------------------------- settings

export type SaveSettingsResult = { ok: true; settings: Settings } | { ok: false; error: string };

/** Settings saves run one after another, so each one starts from the settings the previous one saved. */
let settingsQueue: Promise<unknown> = Promise.resolve();

/**
 * Saves `patch` on top of the current settings and applies the theme, then
 * refreshes the store status (the shortcut registration error Settings
 * shows). Saves are queued: two quick changes never send stale values for
 * each other's fields. With `toast: false` the caller shows the error itself
 * (the settings dialog shows it inline).
 */
export function saveSettings(patch: Partial<Settings>, options: { toast?: boolean } = {}): Promise<SaveSettingsResult> {
  const run = async (): Promise<SaveSettingsResult> => {
    const before = getState().library;
    const settings: Settings = { ...(getState().library?.settings ?? DEFAULT_SETTINGS), ...patch };
    let result: SaveSettingsResult;
    try {
      const saved = await api.updateSettings(settings, patch);
      await reconcileMutation(before, (library) => ({ library: { ...library, settings: saved } }));
      applyTheme(getState().library?.settings.theme ?? saved.theme);
      result = { ok: true, settings: saved };
    } catch (error) {
      if (options.toast !== false) showError(t("설정을 저장하지 못했어요"), error);
      result = { ok: false, error: errorMessage(error) };
    }
    await refreshStoreStatus();
    return result;
  };
  const result = settingsQueue.then(run, run);
  settingsQueue = result;
  return result;
}

// ------------------------------------------------------------------ prompts

/** Latest favourite value asked for per prompt while a set_favorite call for it is on its way. */
const favoriteIntents = new Map<string, boolean>();

/**
 * Toggles against the latest intent (not the stored value, which lags while a
 * call is pending) and keeps one call per prompt in flight; when it returns,
 * the newest intent is sent if it differs.
 */
async function toggleFavorite(id: string): Promise<void> {
  const prompt = findPrompt(getState(), id);
  if (!prompt) return;
  const pending = favoriteIntents.get(id);
  favoriteIntents.set(id, !(pending ?? prompt.favorite));
  if (pending !== undefined) return; // the call in flight picks the new intent up
  try {
    for (;;) {
      const wanted = favoriteIntents.get(id) as boolean;
      const before = getState().library;
      const result = await attempt(t("즐겨찾기를 바꾸지 못했어요"), () => api.setFavorite(id, wanted));
      if (!result.ok) return;
      if (favoriteIntents.get(id) === wanted) {
        await replacePrompt(before, result.value);
        if (favoriteIntents.get(id) === wanted) return;
      }
    }
  } finally {
    favoriteIntents.delete(id);
  }
}

/**
 * Copy/paste calls running per prompt and kind: a double click (or Ctrl+Enter
 * / Enter held) copies and counts once.
 */
const runsInFlight = new Map<string, Promise<boolean>>();

function once(key: string, run: () => Promise<boolean>): Promise<boolean> {
  const running = runsInFlight.get(key);
  if (running) return running;
  const started = run().finally(() => {
    runsInFlight.delete(key);
  });
  runsInFlight.set(key, started);
  return started;
}

type FillOptions = { allowEmpty?: boolean };

function copyFilledPrompt(promptId: string, mode?: 'quick', options?: FillOptions): Promise<boolean> {
  if (mode === 'quick') {
    return once(`quick-copy:${quickSession}:${promptId}`, () => runQuickPrompt(promptId, 'copy', options));
  }
  return once(`filled:${promptId}`, () => copyPrompt(promptId, 'filled', options));
}

function copyRawPrompt(promptId: string): Promise<boolean> {
  return once(`raw:${promptId}`, () => copyPrompt(promptId, 'raw'));
}

function pasteFilledPrompt(promptId: string, options?: FillOptions): Promise<boolean> {
  return once(`paste:${quickSession}:${promptId}`, () => runQuickPrompt(promptId, 'paste', options));
}

/** An empty clipboard is legitimate input. A rejected read cancels the operation. */
async function systemValuesFor(prompt: Prompt): Promise<SystemValues | null> {
  let clipboard = '';
  if (usesClipboard(prompt.template)) {
    try {
      clipboard = await api.readClipboard();
    } catch {
      showToast({ severity: 'critical', title: t("클립보드 변수를 채우지 못했어요"),
        message: t("클립보드를 읽지 못해 실행을 멈췄어요. 다시 시도해 주세요.") });
      return null;
    }
  }
  return systemValues(new Date(), clipboard);
}

/** The text and still-empty variables of `prompt` filled with the current values; null after showing `title` as an error. */
function filledText(state: AppState, prompt: Prompt, title: string, system: SystemValues | null): { text: string; empty: string[] } | null {
  if (!system) return null;
  try {
    const values = selectVariableValues(state, prompt);
    return { text: fillTemplate(prompt.template, values, system), empty: emptyVariables(prompt.template, values) };
  } catch (error) {
    showError(title, error);
    return null;
  }
}

function snapshotOneTimeInputs(state: AppState, prompt: Prompt): Map<string, SessionValue> | undefined {
  if (!Object.prototype.hasOwnProperty.call(state.variableValues, prompt.id)) return;
  const names = new Set([
    ...(effectiveValueOptOuts().get(prompt.id) ?? []),
    ...(sessionValues.get(prompt.id)?.keys() ?? []),
    ...prompt.variables.filter(v => v.rememberLastInput === false).map(v => v.name),
  ]);
  if (!names.size) return;

  const values = state.variableValues[prompt.id];
  const inputs = new Map<string, SessionValue>();
  for (const name of templateVariables(prompt.template)) {
    if (names.has(name) && Object.prototype.hasOwnProperty.call(values, name)) {
      inputs.set(name, retainSessionValue(prompt.id, name, values[name]));
    }
  }
  return inputs;
}

async function writeFilledClipboard(title: string, text: string, id: string, inputs?: ReadonlyMap<string, SessionValue>): Promise<boolean> {
  try {
    await api.writeClipboard(text);
    if (inputs) clearConsumedInputs(id, inputs);
    return true;
  } catch (error) {
    showError(title, error);
    return false;
  }
}

function clearConsumedInputs(id: string, inputs: ReadonlyMap<string, SessionValue>): void {
  const current = sessionValues.get(id);
  if (!current) return;
  const consumed = new Set<string>();
  for (const [name, input] of inputs) {
    // Each edit replaces the entry, even if the user types the same value again.
    if (current.get(name) !== input) continue;
    current.delete(name);
    pendingValueEdits.get(id)?.fields.delete(name);
    consumed.add(name);
  }
  if (!current.size) sessionValues.delete(id);
  if (consumed.size) {
    commit((state) => ({ variableValues: withoutValueFields(state.variableValues, new Map([[id, consumed]])) }));
  }
}

/** Records a use; a failure is only reported (the text already reached the clipboard). */
async function recordUse(promptId: string, reportFailure = true): Promise<boolean> {
  const before = getState().library;
  const used = await attempt(reportFailure ? t("사용 기록을 저장하지 못했어요") : null, () => api.recordPromptUse(promptId));
  if (used.ok) await replacePrompt(before, used.value);
  return used.ok;
}

const currentSettings = (): Settings => getState().library?.settings ?? DEFAULT_SETTINGS;

function warnMissing(id: string, context: string, empty: string[], options: FillOptions | undefined, action: NonNullable<Toast['action']>): boolean {
  if (!empty.length || options?.allowEmpty) return false;
  if (getPromptContext() === context) {
    const confirmation = getState().selectedPromptId === id ? { action, promptContext: context } : {};
    showToast({ severity: 'caution', title: t("비어 있는 변수: {0}", empty.join(', ')), ...confirmation });
  }
  return true;
}

/**
 * Library window with settings.hideAfterCopy: hide to the tray right after the
 * clipboard holds the text, so the user can paste into the app behind it.
 */
async function hideAfterCopy(start: AppState): Promise<boolean> {
  const current = getState();
  if (current.windowKind !== 'library' || !currentSettings().hideAfterCopy ||
    current.editor.open || current.dialog.kind !== null ||
    current.selectedPromptId !== start.selectedPromptId || current.query !== start.query ||
    current.view !== start.view || current.searchFocusTick !== start.searchFocusTick) return true;
  return (await attempt(t("창을 숨기지 못했어요"), () => api.hideMainWindow())).ok;
}

async function copyPrompt(promptId: string, kind: 'filled' | 'raw', options?: FillOptions): Promise<boolean> {
  const state = getState();
  const context = getPromptContext();
  const generation = inputGeneration;
  const prompt = findPrompt(state, promptId);
  if (!prompt) return false;
  const oneTimeInputs = kind === 'filled' ? snapshotOneTimeInputs(state, prompt) : undefined;
  // The detail toast belongs to this prompt's card; it is decided again once the awaits are done.
  const wasSelected = state.selectedPromptId === promptId;

  // 'raw' copies the template exactly as written: `{{variables}}` (and `\{{` escapes) untouched.
  const filled = kind === 'raw'
    ? { text: prompt.template, empty: [] }
    : filledText(state, prompt, t("복사하지 못했어요"), await systemValuesFor(prompt));
  if (generation !== inputGeneration) return false;
  if (!filled || warnMissing(promptId, context, filled.empty, options, {
    label: t("빈 값 그대로 복사"), onClick: () => { void copyFilledPrompt(promptId, undefined, { allowEmpty: true }); },
  })) return false;
  const { text, empty } = filled;

  if (!await writeFilledClipboard(t("복사하지 못했어요"), text, promptId, oneTimeInputs)) return false;
  const hidden = empty.length > 0 || await hideAfterCopy(state);

  if (!(await recordUse(promptId))) return true; // copied; the critical toast explains what failed
  if (!hidden) return true; // keep the window error visible instead of replacing it with a success toast

  const count = templateVariables(prompt.template).length;
  let message =
    empty.length > 0
      ? t("비어 있는 변수: {0}", empty.join(', '))
      : count === 0
        ? t("프롬프트가 클립보드에 있어요.")
        : kind === 'raw'
          ? t("변수 {0}개를 채우지 않은 템플릿이 클립보드에 있어요.", count)
          : t("변수 {0}개를 채운 프롬프트가 클립보드에 있어요.", count);
  // Another prompt was selected meanwhile (e.g. Ctrl+Enter, then ↓): never show it on that prompt's card.
  const placement: Toast['placement'] = wasSelected && getState().selectedPromptId === promptId ? 'detail' : 'global';
  if (placement === 'global') message = `‘${prompt.title}’ — ${message}`;
  showToast({ severity: empty.length > 0 ? 'caution' : 'success', title: t("복사했어요"), message, placement });
  return true;
}

/**
 * Quick popup: fill → clipboard → paste into the previous app
 * (settings.autoPaste) or just hide. No success toast: the popup is gone by
 * then. On failure the critical toast stays in the popup (Rust hides it only
 * when pasting actually starts), and says whether the text is on the clipboard.
 */
async function runQuickPrompt(promptId: string, action: 'paste' | 'copy', options?: FillOptions): Promise<boolean> {
  const session = quickSession;
  const context = getPromptContext();
  const libraryGeneration = inputGeneration;
  const generation = quickGeneration;
  const state = getState();
  const prompt = findPrompt(state, promptId);
  if (!prompt) return false;
  const oneTimeInputs = snapshotOneTimeInputs(state, prompt);
  const failureTitle = action === 'paste' ? t("붙여넣지 못했어요") : t("복사하지 못했어요");
  const filled = filledText(state, prompt, failureTitle, await systemValuesFor(prompt));
  if (context !== getPromptContext()) {
    showToast({ severity: 'caution', title: t("호출 대상이 바뀌었어요") });
    return false;
  }
  if (!filled || warnMissing(promptId, context, filled.empty, options, {
    label: action === 'paste' ? t("빈 값 그대로 붙여넣기") : t("빈 값 그대로 복사"),
    onClick: () => {
      if (session !== quickSession) return;
      if (action === 'paste') void pasteFilledPrompt(promptId, { allowEmpty: true });
      else void copyFilledPrompt(promptId, 'quick', { allowEmpty: true });
    },
  })) return false;
  if (!await writeFilledClipboard(failureTitle, filled.text, promptId, oneTimeInputs)) return false;
  if (context !== getPromptContext()) {
    const recorded = libraryGeneration === inputGeneration && await recordUse(promptId, false);
    const message = t("이전 프롬프트는 클립보드에 있어요. 현재 창에서는 다시 선택해 주세요.");
    showToast({ severity: 'caution', title: t("호출 대상이 바뀌었어요"),
      message: recorded ? message : `${message} ${t("사용 기록을 저장하지 못했어요")}` });
    return false;
  }

  const autoPaste = action === 'paste' && currentSettings().autoPaste;
  try {
    if (autoPaste) await api.pasteToPreviousApp(generation);
    else if (!filled.empty.length) await api.hideQuickWindow(generation);
  } catch (error) {
    const recorded = await recordUse(promptId, false);
    const reason = errorMessage(error);
    const message = /Ctrl\s*\+\s*V/i.test(reason) ? reason : t("{0} 프롬프트는 클립보드에 복사해 두었어요.", reason);
    showToast({
      severity: 'critical',
      title: autoPaste ? t("붙여넣지 못했어요") : t("창을 숨기지 못했어요"),
      message: recorded ? message : `${message} ${t("사용 기록을 저장하지 못했어요")}`,
    });
    return false;
  }
  // The clipboard write counts as a use. Dispatch the paste before starting the durable save.
  if (await recordUse(promptId) && filled.empty.length) {
    const message = t("비어 있는 변수: {0}", filled.empty.join(', '));
    if (autoPaste && session === quickSession) pendingQuickWarning = message;
    showToast({ severity: 'caution', title: t("복사했어요"), message });
  }
  return true;
}

// ---------------------------------------------------------- other windows

/** One reload at a time; a change announced while one runs reloads once more afterwards. */
let reloading: Promise<void> | null = null;
let reloadAgain = false;

function reloadLibrary(): Promise<void> {
  if (reloading) {
    reloadAgain = true;
    return reloading;
  }
  reloading = (async () => {
    do {
      reloadAgain = false;
      await reloadOnce();
    } while (reloadAgain);
  })().finally(() => {
    reloading = null;
  });
  return reloading;
}

function pruneOrphanInputs(library: Library): void {
  const ids = new Set(library.prompts.map(prompt => prompt.id));
  const stored = tryLoadVariableValues();
  for (const id of sessionValues.keys()) if (!ids.has(id)) sessionValues.delete(id);
  for (const id of pendingValueEdits.keys()) if (!ids.has(id)) pendingValueEdits.delete(id);
  if (resetSnapshot && !ids.has(resetSnapshot.id)) resetSnapshot = null;
  if (stored) {
    const orphans = Object.keys(stored).filter(id => !ids.has(id));
    if (orphans.length) {
      for (const id of orphans) queueValueReset(id);
      persistValues(effectiveValueOptOuts(), stored);
    }
  }
  const current = getState().variableValues;
  if (Object.keys(current).some(id => !ids.has(id))) {
    commit({ variableValues: Object.fromEntries(Object.entries(current).filter(([id]) => ids.has(id))) });
  }
}

let inputGeneration = 0;
let activeInputScope: string | undefined;
const obsoleteInputScopes = new Set<string>();
let cleanupWarningShown = false;
let cleanupTimer: ReturnType<typeof setTimeout> | undefined;

function generationOf(library: Library): string {
  return library.inputGeneration ?? '';
}

function retireOlderInputScopes(scopes: Set<string>, library: Library): void {
  const current = generationOf(library);
  if (current) for (const scope of scopes) if (scope !== current) obsoleteInputScopes.add(scope);
}

function retryInputCleanup(retry = true): void {
  for (const scope of obsoleteInputScopes) {
    if (scope === activeInputScope || eraseInputScope(scope)) obsoleteInputScopes.delete(scope);
  }
  if (!obsoleteInputScopes.size) {
    clearTimeout(cleanupTimer);
    cleanupTimer = undefined;
    cleanupWarningShown = false;
    return;
  }
  if (!cleanupWarningShown) {
    cleanupWarningShown = true;
    showToast({ severity: 'critical', title: t("이전 라이브러리의 입력값을 지우지 못했어요. 새 라이브러리에는 사용되지 않으며 정리를 다시 시도해요.") });
  }
  if (retry && cleanupTimer === undefined) {
    cleanupTimer = setTimeout(() => { cleanupTimer = undefined; retryInputCleanup(false); }, 1000);
  }
}

function discardInputMemory(): void {
  inputGeneration++;
  sessionValues.clear();
  pendingValueEdits.clear();
  resetSnapshot = null;
  pendingQuickWarning = null;
  libraryValueOptOuts = null;
  valuePolicyWriteFailed = false;
  valuePersistenceFailed = false;
}

function forgetLibraryInputs(): void {
  discardInputMemory();
  commit({ variableValues: {}, deletedPrompts: null, toast: resetContextFeedback() });
}

function clearReplacedInputs(): void {
  const stored = tryLoadVariableValues() ?? getState().variableValues;
  forgetLibraryInputs();
  for (const id of Object.keys(stored)) queueValueReset(id);
  persistValues();
  // A replacement can reuse prompt IDs. Peers must discard session values and undo snapshots too.
  writeStorage(INPUT_RESET_KEY, crypto.randomUUID());
}

async function reloadOnce(): Promise<void> {
  // Before the first load (or after it failed) init owns loading the library.
  if (getState().status !== 'ready') return;
  // A local change committed while the read was on its way may be newer than what was read: read again.
  for (let tries = 0; tries < 3; tries += 1) {
    const before = getState().library;
    const scopes = storedInputScopes();
    let library: Library;
    try {
      library = await api.loadLibrary();
    } catch (error) {
      showError(t("라이브러리를 다시 읽지 못했어요"), error);
      return;
    }
    if (getState().library !== before) {
      if (tries === 2) setTimeout(() => void reloadLibrary(), 50);
      continue;
    }
    if (!generationOf(library)) await migrateLegacyInputs(library.prompts);
    if (getState().library !== before) continue;
    retireOlderInputScopes(scopes, library);
    // View, query and selection stay; core.ts repairs them (vanished category/tag → 전체, deleted prompt → neighbour).
    commit((state) => {
      const patch: Patch = { library };
      const target = state.dialog.targetId;
      const gone =
        target !== null &&
        (state.dialog.kind?.startsWith('category-')
          ? !library.categories.some((c) => c.id === target)
          : (state.dialog.kind === 'prompt-delete' || state.dialog.kind === 'preview') &&
            !library.prompts.some((p) => p.id === target));
      if (gone) patch.dialog = { kind: null, targetId: null };
      return patch;
    });
    pruneOrphanInputs(library);
    // Same settings in every window: a theme chosen in the other window applies here too.
    applyTheme(library.settings?.theme ?? 'system');
    applyPendingSelection();
    return;
  }
}

/** Library window: the quick popup asked to show `promptId` here. */
function showRequestedPrompt(promptId: string | null): void {
  pendingSelection = promptId;
  if (getState().status !== 'ready') return;
  if (promptId !== null && !findPrompt(getState(), promptId)) {
    void reloadLibrary();
    return;
  }
  applyPendingSelection();
}

function applyPendingSelection(): void {
  if (pendingSelection === undefined) return;
  const promptId = pendingSelection;
  pendingSelection = undefined;
  commit((state) => {
    const patch: Patch = { query: '', view: { kind: 'all', categoryId: null } };
    const prompt = promptId === null ? null : findPrompt(state, promptId);
    if (!prompt) return patch;
    // 전체 shows every prompt except those the "only with variables" filter hides.
    if (state.onlyWithVariables && !hasVariables(prompt)) patch.onlyWithVariables = false;
    return { ...patch, selectedPromptId: prompt.id };
  });
}

let pendingQuickWarning: string | null = null;
let quickSession = 0;
let quickGeneration: number | undefined;
/** Quick popup was just shown: start fresh on the most recently used prompt, cursor in the search box. */
function startQuickSession(targetTitle: string, generation?: number): void {
  quickSession += 1;
  quickGeneration = generation;
  commit({
    pasteTargetTitle: targetTitle,
    query: '',
    view: { kind: 'all', categoryId: null },
    sort: 'recent',
    sortDirection: 'desc',
    toast: resetContextFeedback(),
  });
  commit((state) => ({ selectedPromptId: selectVisiblePrompts(state)[0]?.id ?? null }));
  actions.requestSearchFocus();
  if (pendingQuickWarning && getState().toast?.severity !== 'critical') {
    showToast({ severity: 'caution', title: t("복사했어요"), message: pendingQuickWarning });
    pendingQuickWarning = null;
  }
}

let listening = false;

/** Registers the cross-window listeners once per JS context (init may run again after an error). */
async function listen(): Promise<void> {
  if (listening) return;
  listening = true;
  const kind = getState().windowKind;
  const own = api.currentWindowLabel();
  const subscriptions: Array<() => void> = [];
  try {
    subscriptions.push(await api.onLibraryChanged(({ origin }) => {
      void refreshStoreStatus();
      if (origin === own) return;
      if (getState().status === 'loading') changedWhileLoading = true;
      else void reloadLibrary();
    }));
    if (kind === 'library') {
      subscriptions.push(await api.onSelectPrompt(({ promptId }) => showRequestedPrompt(promptId)));
    } else if (kind === 'quick') {
      subscriptions.push(await api.onQuickShown(({ targetTitle, generation }) => startQuickSession(targetTitle ?? '', generation)));
    }
  } catch (error) {
    listening = false;
    subscriptions.forEach(unlisten => unlisten());
    throw error;
  }

  if (typeof window === 'undefined') return;
  window.addEventListener('storage', (event) => {
    if ((event.key === INPUT_RESET_KEY && !activeInputScope) || event.key === null) {
      forgetLibraryInputs();
      if (event.key === INPUT_RESET_KEY) {
        if (getState().status === 'loading') changedWhileLoading = true;
        else void reloadLibrary();
        return;
      }
    }
    // key null = the whole storage was cleared.
    if (event.key === null || isInputStorageKey(event.key)) {
      const stored = tryLoadVariableValues();
      if (stored !== null && getState().library) {
        const optOuts = effectiveValueOptOuts();
        commit({ variableValues: mergeInputValues(stored, optOuts) });
        if (withoutValueFields(stored, optOuts) !== stored) persistValues(optOuts, stored);
      }
    }
    // The browser lock protects library operations. Storage events announce changes to the UI.
    if (!api.isTauri() && (event.key === MOCK_STORAGE_KEY || event.key === null)) {
      if (getState().status === 'loading') changedWhileLoading = true;
      else void reloadLibrary();
    }
  });
}

// ------------------------------------------------------------------ actions

/** Only the field the kind uses: `categoryId` for 'category', `tag` (trimmed, no leading '#') for 'tag'. */
function cleanView(view: View): View {
  if (view.kind === 'category') return { kind: 'category', categoryId: view.categoryId };
  if (view.kind === 'tag') {
    const tag = (view.tag ?? '').trim().replace(/^#+/, '').trim();
    // An empty tag shows nothing; core.ts would turn it into 전체 anyway.
    return tag ? { kind: 'tag', categoryId: null, tag } : { kind: 'all', categoryId: null };
  }
  return { kind: view.kind, categoryId: null };
}

async function runBulkAction(ids: string[], action: BulkAction, expected?: Prompt[]): Promise<boolean> {
  if (action.kind === 'delete') return deleteWithUndo(ids, expected);
  const before = getState().library;
  const result = await attempt(t("일괄 변경을 저장하지 못했어요"), () => api.bulkPrompts(ids, action, expected));
  if (!result.ok) return false;
  await reconcileMutation(before, () => ({ library: result.value }));
  showToast({ severity: 'success', title: t("{0}개 변경을 저장했어요", new Set(ids).size) });
  return true;
}

/** Share the in-flight result until the native operation settles. */
function guard<Args extends unknown[], Result>(key: (...args: Args) => string, run: (...args: Args) => Promise<Result>) {
  const pending = new Map<string, Promise<Result>>();
  return (...args: Args): Promise<Result> => {
    const id = key(...args);
    const active = pending.get(id);
    if (active) return active;
    const result = run(...args).finally(() => pending.delete(id));
    pending.set(id, result);
    return result;
  };
}

export const actions: AppActions = {
  getPromptContext,
  init,

  setView(view: View) {
    commit({ view: cleanView(view), query: '',
      ...(view.kind === 'recent' ? { sort: 'recent', sortDirection: 'desc' } : {}) });
  },

  setQuery(query: string) {
    commit({ query });
  },

  requestSearchFocus() {
    commit((state) => ({ searchFocusTick: state.searchFocusTick + 1 }));
  },

  setSort(sort: SortKey, direction = defaultDirection(sort)) {
    commit({ sort, sortDirection: direction });
  },

  setOnlyWithVariables(value: boolean) {
    commit({ onlyWithVariables: value });
  },

  selectPrompt(id: string | null) {
    commit({ selectedPromptId: id });
  },

  moveSelection(delta: 1 | -1) {
    const state = getState();
    const visible = selectVisiblePrompts(state);
    if (visible.length === 0) return;
    const index = visible.findIndex((p) => p.id === state.selectedPromptId);
    const nextIndex =
      index === -1 ? (delta > 0 ? 0 : visible.length - 1) : Math.min(visible.length - 1, Math.max(0, index + delta));
    if (nextIndex !== index) commit({ selectedPromptId: visible[nextIndex].id });
  },

  openCreatePrompt(categoryId?: string | null) {
    const state = getState();
    const target = categoryId === undefined ? currentCategoryId(state) : categoryId;
    commit({ editor: { open: true, mode: 'create', categoryId: target ?? null } });
  },

  openEditPrompt(id: string) {
    commit({ editor: { open: true, mode: 'edit', promptId: id } });
  },

  closeEditor() {
    commit({ editor: { open: false } });
  },

  openDialog(kind: DialogKind, targetId?: string | null) {
    commit({ dialog: { kind, targetId: targetId ?? null } });
  },

  closeDialog() {
    commit({ dialog: { kind: null, targetId: null } });
  },

  async savePrompt(prompt: Prompt, expected?: Prompt) {
    const before = getState();
    const result = await attempt(t("프롬프트를 저장하지 못했어요"), () => api.upsertPrompt(prompt, expected));
    if (!result.ok) {
      if (expected) await reloadLibrary();
      return null;
    }
    await replacePrompt(before.library, result.value);
    // A delayed save from an earlier editor must not close a replacement session.
    if (getState().editor === before.editor) selectSaved(result.value.id, { editor: { open: false } });
    return result.value;
  },

  async listPromptRevisions(promptId) {
    try {
      return await api.listPromptRevisions(promptId);
    } finally {
      // A read can quarantine damaged history without emitting a library change event.
      await refreshStoreStatus();
    }
  },

  async restorePromptRevision(promptId, revisionId, expected, onFailure) {
    const before = getState().library;
    const result = await attempt(null, () => api.restorePromptRevision(promptId, revisionId, expected));
    if (!result.ok) {
      if (expected) await reloadLibrary();
      showToast({ severity: 'critical', title: t("버전을 복원하지 못했어요"), message: result.error });
      onFailure?.(result.error);
      return null;
    }
    await replacePrompt(before, result.value);
    showToast({ severity: 'success', title: t("이전 버전으로 복원했어요") });
    return result.value;
  },

  async deletePrompt(id: string) {
    return deleteWithUndo([id]);
  },
  deletePrompts: deleteWithUndo,

  undoDelete,
  dismissDeletedPrompts() { commit({ deletedPrompts: null }); },

  duplicatePrompt: guard((id: string) => id, async (id: string) => {
    const before = getState().library;
    const result = await attempt(t("프롬프트를 복제하지 못했어요"), () => api.duplicatePrompt(id));
    if (!result.ok) return null;
    await replacePrompt(before, result.value);
    selectSaved(result.value.id);
    return result.value;
  }),

  toggleFavorite,

  setVariableValue(promptId: string, name: string, value: string) {
    if (resetSnapshot?.id === promptId) resetSnapshot = null;
    const sharedPolicy = loadValueOptOuts();
    const optOuts = new Map(effectiveValueOptOuts(sharedPolicy));
    const stored = tryLoadVariableValues();
    const spec = findPrompt(getState(), promptId)?.variables.find(v => v.name === name);
    const session = sessionValues.get(promptId);
    const rememberAgain = session?.get(name)?.rememberOnEdit && spec && spec.rememberLastInput !== false && !optOuts.get(promptId)?.has(name);
    const sessionOnly = !sharedPolicy || !stored || optOuts.get(promptId)?.has(name) || spec?.rememberLastInput === false || (session?.has(name) && !rememberAgain);
    if (rememberAgain) session.delete(name);
    if (sessionOnly && !optOuts.get(promptId)?.has(name)) {
      optOuts.set(promptId, new Set([...(optOuts.get(promptId) ?? []), name]));
    }
    const allValues = freshestValues(optOuts, stored);
    const current = Object.prototype.hasOwnProperty.call(allValues, promptId) ? allValues[promptId] : undefined;
    if (sessionOnly) {
      const wasOverride = session?.get(name)?.localOverride;
      setSessionValue(promptId, name, value).localOverride = wasOverride;
      commit({ variableValues: { ...allValues, [promptId]: { ...current, [name]: value } } });
      if (stored && withoutValueFields(stored, optOuts) !== stored) persistValues(optOuts, stored);
      return;
    }
    if (session && !session.size) sessionValues.delete(promptId);
    if (current && Object.prototype.hasOwnProperty.call(current, name) && current[name] === value) {
      if (valuePersistenceFailed) {
        commit({ variableValues: allValues });
        persistValues(optOuts, stored);
      }
      return;
    }
    const pending = pendingValueEdits.get(promptId) ?? { reset: false, fields: new Map<string, string>() };
    pending.fields.set(name, value);
    pendingValueEdits.set(promptId, pending);
    const values = { ...current };
    Object.defineProperty(values, name, { value, enumerable: true, writable: true, configurable: true });
    commit({ variableValues: { ...allValues, [promptId]: values } });
    persistValues(optOuts, stored);
  },

  setSessionVariableValue(id, name, value) {
    const all = freshestValues();
    setSessionValue(id, name, value).localOverride = true;
    commit({ variableValues: { ...all, [id]: { ...all[id], [name]: value } } });
  },

  resetVariableValues(id) {
    const prompt = findPrompt(getState(), id);
    if (!prompt) return;
    const stored = tryLoadVariableValues();
    const optOuts = effectiveValueOptOuts();
    const current = freshestValues(optOuts, stored);
    const values = Object.prototype.hasOwnProperty.call(current, id) ? current[id] : {};
    if (!Object.keys(values).length && !prompt.variables.some(v => v.defaultValue)) return;
    const defaults = prompt.variables.filter(v => v.defaultValue);
    const blanks = Object.fromEntries(defaults.map(v => [v.name, '']));
    const session = new Set(sessionValues.get(id)?.keys());
    sessionValues.delete(id);
    for (const spec of defaults) {
      if (optOuts.get(id)?.has(spec.name)) setSessionValue(id, spec.name, '');
    }
    queueValueReset(id, blanks);
    const variableValues = { ...current };
    if (defaults.length) variableValues[id] = blanks;
    else delete variableValues[id];
    commit({ variableValues });
    persistValues(optOuts, stored);
    const toastId = toastSeq + 1;
    resetSnapshot = { id, values: { ...values }, session, cleared: blanks, toastId };
    showToast({ severity: 'informational', title: t("입력값을 모두 지웠어요"),
      action: { label: t("되돌리기"), onClick: () => { if (resetSnapshot?.toastId === toastId) actions.undoResetVariableValues(); } } });
  },

  undoResetVariableValues() {
    const snapshot = resetSnapshot;
    resetSnapshot = null;
    if (!snapshot || !findPrompt(getState(), snapshot.id)) return;
    const { id, values, session, cleared } = snapshot;
    const stored = tryLoadVariableValues();
    const optOuts = effectiveValueOptOuts();
    // A failed local reset may still mask a successful write in another window.
    const disk = stored && Object.prototype.hasOwnProperty.call(stored, id) ? stored[id] : {};
    const expectedOnDisk = Object.fromEntries(Object.entries(cleared).filter(([name]) => !optOuts.get(id)?.has(name)));
    const diskMatches = stored !== null && sameInputFields(disk, expectedOnDisk);
    if (stored && !diskMatches && pendingValueEdits.get(id)?.reset) pendingValueEdits.delete(id);
    const current = freshestValues(optOuts, stored);
    const latest = Object.prototype.hasOwnProperty.call(current, id) ? current[id] : {};
    if (!diskMatches || !sameInputFields(latest, cleared)) {
      commit({ variableValues: current });
      showToast({ severity: 'caution', title: stored === null
        ? t("최신 입력값을 확인할 수 없어 되돌리기를 취소했어요.")
        : t("초기화한 뒤 입력값이 바뀌어 되돌리기를 취소했어요.") });
      return;
    }
    const remembered: Record<string, string> = Object.create(null);
    sessionValues.delete(id);
    for (const [name, value] of Object.entries(values)) {
      if (session.has(name) || optOuts.get(id)?.has(name) || libraryValueOptOuts?.get(id)?.has(name)) {
        setSessionValue(id, name, value).localOverride = true;
      }
      else remembered[name] = value;
    }
    queueValueReset(id, remembered);
    commit({ variableValues: mergeInputValues(stored, optOuts, null) });
    persistValues(optOuts, stored);
    if (getState().toast?.id === snapshot.toastId) dismissToast();
  },

  getFilledText(promptId: string) {
    const state = getState();
    const prompt = findPrompt(state, promptId);
    if (!prompt) return '';
    try {
      return fillTemplate(prompt.template, selectVariableValues(state, prompt), previewSystemValues());
    } catch {
      return prompt.template;
    }
  },

  copyFilledPrompt,
  async consumeDraggedPrompt(id) {
    const state = getState();
    const prompt = findPrompt(state, id);
    if (!prompt) return;
    const inputs = snapshotOneTimeInputs(state, prompt);
    if (inputs) clearConsumedInputs(id, inputs);
    await recordUse(id);
  },

  async saveCategory(category: Category) {
    const before = getState().library;
    const result = await attempt(t("카테고리를 저장하지 못했어요"), () => api.upsertCategory(category));
    if (!result.ok) return null;
    const saved = result.value;
    await reconcileMutation(before, (library) => ({ library: { ...library, categories: upsertInList(library.categories, saved) } }));
    return saved;
  },

  async deleteCategory(id: string, moveTo: string) {
    const before = getState().library;
    const result = await attempt(t("카테고리를 삭제하지 못했어요"), () => api.deleteCategory(id, moveTo));
    if (!result.ok) return false;
    const library = result.value;
    await reconcileMutation(before, (_, state) => ({ library,
      ...(state.view.kind === 'category' && state.view.categoryId === id
        ? { view: { kind: 'category', categoryId: moveTo } as View } : {}),
    }));
    commit((state) => {
      const patch: Patch = {};
      if (state.view.kind === 'category' && state.view.categoryId === id) {
        patch.view = { kind: 'category', categoryId: moveTo };
      }
      if (state.deletedPrompts?.prompts.some(p => p.categoryId === id)) patch.deletedPrompts = null;
      if (state.dialog.kind?.startsWith('category-') && state.dialog.targetId === id) {
        patch.dialog = { kind: null, targetId: null };
      }
      return patch;
    });
    return true;
  },

  moveCategory: guard((_id: string, _delta: 1 | -1) => 'categories', async (id: string, delta: 1 | -1) => {
    const before = getState().library;
    const ids = selectCategories(getState()).map((c) => c.id);
    const from = ids.indexOf(id);
    const to = from + delta;
    if (from === -1 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    const result = await attempt(t("카테고리 순서를 바꾸지 못했어요"), () => api.reorderCategories(ids));
    if (!result.ok) return;
    const categories = result.value;
    await reconcileMutation(before, (library) => ({ library: { ...library, categories } }));
  }),

  async updateSettings(settings: Settings) {
    const result = await saveSettings(settings);
    return result.ok;
  },

  exportLibrary: guard(() => 'export', async () => {
    const picked = await attempt(t("내보내지 못했어요"), () => api.pickExportPath());
    if (!picked.ok || picked.value === null) return;
    const path = picked.value;
    const result = await attempt(t("내보내지 못했어요"), () => api.exportLibrary(path));
    if (!result.ok) return;
    const count = getState().library?.prompts.length ?? 0;
    showToast({ severity: 'success', title: t("내보냈어요"), message: t("프롬프트 {0}개를 파일로 저장했어요.", count) });
  }),

  importLibrary: guard((_mode: ImportMode) => 'import', async (mode: ImportMode) => {
    const picked = await attempt(t("가져오지 못했어요"), () => api.pickImportPath());
    if (!picked.ok || picked.value === null) return;
    const path = picked.value;
    const before = getState().library;
    const result = await attempt(t("가져오지 못했어요"), () => api.importLibrary(path, mode));
    if (!result.ok) return;
    const library = result.value;
    if (mode === 'replace' && !generationOf(library)) clearReplacedInputs();
    await reconcileMutation(before, () => ({ library }));
    applyTheme(getState().library?.settings.theme ?? 'system');
    if (obsoleteInputScopes.size || (mode === 'replace' && valuePersistenceFailed)) return;
    showToast({
      severity: 'success',
      title: t("가져왔어요"),
      message: t("이제 프롬프트 {0}개, 카테고리 {1}개가 있어요.", library.prompts.length, library.categories.length),
    });
  }),

  restoreAutoBackup: guard(() => 'backup', async () => {
    const before = getState().library;
    const result = await attempt(t("직전 자동 백업 복원"), () => api.restoreAutoBackup());
    if (!result.ok) return false;
    if (!generationOf(result.value)) clearReplacedInputs();
    await reconcileMutation(before, () => ({ library: result.value }));
    applyTheme(currentSettings().theme);
    await refreshStoreStatus();
    if (!obsoleteInputScopes.size && !valuePersistenceFailed) showToast({ severity: 'success', title: t("직전 자동 백업에서 복원했어요.") });
    return true;
  }),

  clearAllRevisions: guard(() => 'history', async () => {
    const result = await attempt(t("이전 버전 기록을 초기화하지 못했어요."), () => api.clearAllRevisions());
    if (!result.ok) return false;
    await refreshStoreStatus();
    showToast({ severity: 'success', title: t("저장된 버전 기록을 모두 비웠어요.") });
    return true;
  }),

  async revealDataDir() {
    await attempt(t("데이터 폴더를 열지 못했어요"), () => api.revealDataDir());
  },

  showToast,
  dismissToast,

  copyRawPrompt,
  pasteFilledPrompt,

  async movePrompt(promptId: string, categoryId: string) {
    const state = getState();
    const prompt = findPrompt(state, promptId);
    const target = selectCategory(state, categoryId);
    if (!prompt || !target) return false;
    if (prompt.categoryId === categoryId) return true;
    const result = await attempt(t("프롬프트를 옮기지 못했어요"), () => api.bulkPrompts([promptId], { kind: 'move', categoryId }));
    if (!result.ok) return false;
    // Like a file moved out of an Explorer folder: the view stays, so in the old category's view the
    // selection goes to the neighbour (core.ts).
    await reconcileMutation(state.library, () => ({ library: result.value }));
    showToast({ severity: 'success', title: t("옮겼어요"), message: t("‘{0}’ — ‘{1}’ 카테고리로 옮겼어요.", prompt.title, target.name) });
    return true;
  },

  reloadLibrary,

  runBulkAction,
  bulkPrompts: runBulkAction,

  async openLibraryWindow(promptId?: string | null) {
    await attempt(t("라이브러리 창을 열지 못했어요"), () => api.showLibraryWindow(promptId ?? null));
  },

  async hideQuickWindow() {
    await attempt(t("창을 숨기지 못했어요"), () => api.hideQuickWindow());
  },

  async quitApp() {
    await attempt(t("프롬프트박스를 끝내지 못했어요"), () => api.quitApp());
  },
};
