import { t, translateError } from './i18n';
// Typed wrappers around the Rust commands (docs/ARCHITECTURE.md → "Frontend
// API layer"). Inside Tauri they call `invoke`; anywhere else (browser dev,
// Vitest) the same calls run against the localStorage mock backend.
//
// The Tauri modules below have no import-time side effects; they only touch
// `window.__TAURI_INTERNALS__` when called, and they are only called when
// `isTauri()` is true.

import { invoke, type InvokeArgs } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  BROWSER_DOWNLOAD_PATH,
  EXPORT_FILE_NAME,
  IMPORT_LIMITS,
  MESSAGES,
} from './libraryLimits';
import type { Backend } from './mockBackend';
import {
  type DiagnosticsInfo,
  type Category, type DeletedPrompts, type ImportMode, type Library, type Prompt, type PromptRevision, type Settings, type StoreStatus,
} from './types';
import { version } from '../../package.json';
import type { BulkAction } from './types';
import type { SampleLanguage, SampleLanguageResult } from './sampleCatalog';

export type { Backend } from './mockBackend';

/** Emitted by Rust after the global shortcut shows the window. */
export const FOCUS_SEARCH_EVENT = 'promptbox://focus-search';
/** Emitted by Rust (to every window) after any command that changed library.json. Payload: LibraryChangedPayload. */
export const LIBRARY_CHANGED_EVENT = 'promptbox://library-changed';
/** Emitted by Rust to the quick window each time it is shown. Payload: QuickShownPayload. */
export const QUICK_SHOWN_EVENT = 'promptbox://quick-shown';
/** Emitted by Rust to the main window when the quick popup asks it to show a prompt. Payload: { promptId: string | null }. */
export const SELECT_PROMPT_EVENT = 'promptbox://select-prompt';

/** Window labels in tauri.conf.json. */
export const MAIN_WINDOW_LABEL = 'main';
export const QUICK_WINDOW_LABEL = 'quick';

export interface LibraryChangedPayload {
  /** Label of the window whose command made the change. */
  origin: string;
}

export interface QuickShownPayload {
  /** Title of the window that was in front before the popup ('' when unknown). */
  targetTitle: string;
  generation?: number;
}

const UNKNOWN_ERROR = '알 수 없는 오류가 발생했어요.';
const CLIPBOARD_READ_ERROR = '클립보드를 읽을 수 없어요.';
const CLIPBOARD_WRITE_ERROR = '클립보드에 복사하지 못했어요.';

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Rust commands reject with a plain (Korean) string; turn anything thrown
 * into an `Error` whose `message` is that string.
 */
export function toError(error: unknown): Error {
  if (error instanceof Error) {
    const translated = translateError(error.message);
    return translated === error.message ? error : new Error(translated);
  }
  if (typeof error === 'string') return new Error(translateError(error || UNKNOWN_ERROR));
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return new Error(translateError(message));
  }
  return new Error(t(UNKNOWN_ERROR));
}

const browserLibraryChanges = new EventTarget();
let browserModule: typeof import('./mockBackend') | undefined;
async function getBrowserModule() {
  return browserModule ??= await import('./mockBackend');
}

/** Drops the cached library without clearing pending picked files. */
export function resetBrowserBackend(): void {
  browserModule?.resetMockBackend();
}

async function command<T>(
  name: string,
  args: InvokeArgs | undefined,
  browser: (backend: Backend) => Promise<T>,
  access: 'read' | 'write' = 'write',
): Promise<T> {
  try {
    if (isTauri()) return await invoke<T>(name, args);
    const result = await (await getBrowserModule()).withBrowserLibrary(browser, access);
    // The initiating tab receives no storage event. Announce a completed write
    // so the same status listener that handles native saves can show warnings.
    if (access === 'write') browserLibraryChanges.dispatchEvent(new Event(LIBRARY_CHANGED_EVENT));
    return result;
  } catch (error) {
    throw toError(error);
  }
}

// ---------------------------------------------------------------------------
// Commands

export function loadLibrary(): Promise<Library> {
  return command('load_library', undefined, (b) => b.loadLibrary(), 'read');
}

export async function getDiagnosticsInfo(): Promise<DiagnosticsInfo> {
  if (isTauri()) {
    try { return await invoke<DiagnosticsInfo>('get_diagnostics_info'); }
    catch (error) { throw toError(error); }
  }
  const [library, status] = await Promise.all([loadLibrary(), getStoreStatus()]);
  return {
    version, platform: 'browser', storeMode: status.mode,
    promptCount: library.prompts.length, categoryCount: library.categories.length,
    shortcutConfigured: Boolean(library.settings.globalShortcut),
    shortcutError: status.shortcutError ? 'registration_failed' : '',
    hasCrashLog: false, crashLogSizeBytes: 0, lastCrashAt: null,
  };
}

/** The Windows registration, or null where desktop startup is unavailable. */
export function getStartInTray(): Promise<boolean | null> {
  return inTauri<boolean | null>(null, () => invoke('get_start_in_tray'));
}

export async function setStartInTray(enabled: boolean): Promise<boolean> {
  try { return await invoke<boolean>('set_start_in_tray', { enabled }); }
  catch (error) { throw toError(error); }
}

export function changeSampleLanguage(language: SampleLanguage): Promise<SampleLanguageResult> {
  return command('change_sample_language', { language }, b => b.changeSampleLanguage(language));
}

export function bulkPrompts(ids: string[], action: BulkAction, expected?: Prompt[]): Promise<Library> {
  const args = expected === undefined ? { ids, action } : { ids, action, expected };
  return command('bulk_prompts', args, (b) => b.bulkPrompts(ids, action, expected));
}

export function upsertPrompt(prompt: Prompt, expected?: Prompt): Promise<Prompt> {
  return command('upsert_prompt', expected ? { prompt, expected } : { prompt }, (b) => b.upsertPrompt(prompt, expected));
}

export function listPromptRevisions(promptId: string): Promise<PromptRevision[]> {
  return command('list_prompt_revisions', { promptId }, b => b.listPromptRevisions(promptId), 'read');
}

export function restorePromptRevision(promptId: string, revisionId: string, expected?: Prompt): Promise<Prompt> {
  const args = expected ? { promptId, revisionId, expected } : { promptId, revisionId };
  return command('restore_prompt_revision', args, b => b.restorePromptRevision(promptId, revisionId, expected));
}

export function restoreAutoBackup(): Promise<Library> {
  return command('restore_auto_backup', undefined, b => b.restoreAutoBackup());
}

export function clearAllRevisions(): Promise<void> {
  return command('clear_all_revisions', undefined, b => b.clearAllRevisions());
}

export function deletePrompt(id: string): Promise<void> {
  return command('delete_prompt', { id }, (b) => b.deletePrompt(id));
}

export function deletePrompts(ids: string[], expected?: Prompt[]): Promise<DeletedPrompts> {
  const args = expected === undefined ? { ids } : { ids, expected };
  return command('delete_prompts', args, (b) => b.deletePrompts(ids, expected));
}

export function restorePrompts(prompts: Prompt[], expectedInputGeneration?: string): Promise<Library> {
  const args = expectedInputGeneration === undefined ? { prompts } : { prompts, expectedInputGeneration };
  return command('restore_prompts', args, (b) => b.restorePrompts(prompts, expectedInputGeneration));
}

export function duplicatePrompt(id: string): Promise<Prompt> {
  return command('duplicate_prompt', { id }, (b) => b.duplicatePrompt(id));
}

export function setFavorite(id: string, favorite: boolean): Promise<Prompt> {
  return command('set_favorite', { id, favorite }, (b) => b.setFavorite(id, favorite));
}

export function recordPromptUse(id: string): Promise<Prompt> {
  return command('record_prompt_use', { id }, (b) => b.recordPromptUse(id));
}

export function upsertCategory(category: Category): Promise<Category> {
  return command('upsert_category', { category }, (b) => b.upsertCategory(category));
}

export function deleteCategory(id: string, moveTo: string): Promise<Library> {
  return command('delete_category', { id, moveTo }, (b) => b.deleteCategory(id, moveTo));
}

export function reorderCategories(ids: string[]): Promise<Category[]> {
  return command('reorder_categories', { ids }, (b) => b.reorderCategories(ids));
}

export function updateSettings(settings: Settings, browserPatch?: Partial<Settings>): Promise<Settings> {
  return command('update_settings', { settings, patch: browserPatch }, (b) => b.updateSettings(browserPatch ?? settings));
}

export function exportLibrary(path: string, ids?: string[]): Promise<void> {
  return command('export_library', ids ? { path, ids } : { path }, (b) => b.exportLibrary(path, ids), 'read');
}

export function importLibrary(path: string, mode: ImportMode): Promise<Library> {
  return command('import_library', { path, mode }, (b) => b.importLibrary(path, mode));
}

export function getDataDir(): Promise<string> {
  return command('get_data_dir', undefined, (b) => b.getDataDir(), 'read');
}

/** How the library was loaded this session, and why the global shortcut is not registered (if it is not). */
export function getStoreStatus(): Promise<StoreStatus> {
  return command('get_store_status', undefined, (b) => b.getStoreStatus(), 'read');
}

export function revealDataDir(): Promise<void> {
  return command('reveal_data_dir', undefined, (b) => b.revealDataDir(), 'read');
}

// Window commands

async function windowCommand(name: string, args?: InvokeArgs, browser?: () => void): Promise<void> {
  try {
    if (isTauri()) await invoke(name, args);
    else browser?.();
  } catch (error) {
    throw toError(error);
  }
}

/** Hides the quick popup, brings back the window that was in front before it and sends Ctrl+V there. */
export function pasteToPreviousApp(generation?: number): Promise<void> {
  return windowCommand('paste_to_previous_app', generation === undefined ? undefined : { generation });
}

/** Library window → hides it to the tray (used after copying when settings.hideAfterCopy). */
export function hideMainWindow(): Promise<void> {
  return windowCommand('hide_main_window');
}

export function hideQuickWindow(generation?: number): Promise<void> {
  return windowCommand('hide_quick_window', generation === undefined ? undefined : { generation });
}

/** Hides the quick popup and shows the library window; Rust then emits SELECT_PROMPT_EVENT to it. */
export function showLibraryWindow(promptId: string | null): Promise<void> {
  return windowCommand('show_library_window', { promptId });
}

/** While pinned the quick popup stays open when it loses focus. */
export function setQuickPinned(pinned: boolean): Promise<void> {
  return windowCommand('set_quick_pinned', { pinned });
}

export function quitApp(): Promise<void> {
  return windowCommand('quit_app');
}

export function setEditorDirty(dirty: boolean): Promise<void> {
  return windowCommand('set_editor_dirty', { dirty });
}
export function onQuitRequested(cb: () => void): Promise<() => void> {
  return onEvent('promptbox://quit-requested', cb);
}

export function showDockWindow(): Promise<void> {
  return windowCommand('show_dock_window', undefined, () => { window.open('?window=dock', 'promptbox-dock', 'width=360,height=800'); });
}
export function hideDockWindow(): Promise<void> {
  return windowCommand('hide_dock_window', undefined, () => { window.close(); });
}
export function configureDock(left: boolean, pinned: boolean): Promise<void> {
  return windowCommand('configure_dock', { left, pinned });
}

/**
 * Which window this JS context renders. Tauri: from the window label ('quick' → 'quick', anything else → 'library').
 * Browser dev: `?window=quick` in the URL.
 */
export function currentWindowKind(): 'library' | 'quick' | 'dock' {
  if (isTauri()) {
    try {
      const label = getCurrentWindow().label;
      return label === 'dock' ? 'dock' : label === QUICK_WINDOW_LABEL ? 'quick' : 'library';
    } catch {
      return 'library';
    }
  }
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('window') === QUICK_WINDOW_LABEL) {
    return 'quick';
  }
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('window') === 'dock') return 'dock';
  return 'library';
}

// ---------------------------------------------------------------------------
// Clipboard

export async function readClipboard(): Promise<string> {
  try {
    if (isTauri()) return await readText();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      return await navigator.clipboard.readText();
    }
  } catch {
    // reported below
  }
  throw new Error(t(CLIPBOARD_READ_ERROR));
}

export async function writeClipboard(text: string): Promise<void> {
  if (isTauri()) {
    try {
      await writeText(text);
      return;
    } catch {
      throw new Error(t(CLIPBOARD_WRITE_ERROR));
    }
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // e.g. document not focused — try the legacy path
  }
  if (copyWithExecCommand(text)) return;
  throw new Error(t(CLIPBOARD_WRITE_ERROR));
}

function copyWithExecCommand(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  textarea.remove();
  active?.focus({ preventScroll: true });
  return copied;
}

// ---------------------------------------------------------------------------
// File dialogs

const JSON_FILTERS = [{ name: 'JSON', extensions: ['json'] }];

/** Tauri: save dialog. Browser: `'browser-download'` (exportLibrary then downloads). */
export async function pickExportPath(): Promise<string | null> {
  if (!isTauri()) return BROWSER_DOWNLOAD_PATH;
  try {
    return await save({
      title: t("라이브러리 내보내기"),
      defaultPath: EXPORT_FILE_NAME,
      filters: JSON_FILTERS,
    });
  } catch (error) {
    throw toError(error);
  }
}

/**
 * Tauri: open dialog. Browser: a hidden file input; the file's text is kept in
 * memory and `'browser-file:<name>'` is returned for `importLibrary`.
 * `null` when the user cancels.
 */
export async function pickImportPath(): Promise<string | null> {
  if (isTauri()) {
    try {
      const selected = await open({
        title: t("라이브러리 가져오기"),
        multiple: false,
        directory: false,
        filters: [{ name: 'JSON', extensions: ['json', 'bak'] }],
      });
      return typeof selected === 'string' ? selected : null;
    } catch (error) {
      throw toError(error);
    }
  }
  const file = await pickBrowserFile();
  return file ? (await getBrowserModule()).registerBrowserFile(file.name, file.text) : null;
}

function pickBrowserFile(): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.bak,application/json';
    input.style.display = 'none';
    input.addEventListener(
      'change',
      () => {
        const file = input.files?.[0];
        input.remove();
        if (!file) {
          resolve(null);
          return;
        }
        if (file.size > IMPORT_LIMITS.maxBytes) {
          reject(new Error(MESSAGES.importTooLarge));
          return;
        }
        file.text().then(
          (text) => resolve({ name: file.name, text }),
          () => reject(new Error(MESSAGES.invalidImportFile)),
        );
      },
      { once: true },
    );
    input.addEventListener(
      'cancel',
      () => {
        input.remove();
        resolve(null);
      },
      { once: true },
    );
    document.body.appendChild(input);
    input.click();
  });
}

// ---------------------------------------------------------------------------
// Events & window

/** Calls `cb` whenever Rust asks the shell to focus the search box. Resolves to an unlisten function. */
export async function onFocusSearch(cb: () => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  try {
    return await listen(FOCUS_SEARCH_EVENT, () => cb());
  } catch (error) {
    throw toError(error);
  }
}

async function onEvent<T>(name: string, cb: (payload: T) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  try {
    return await listen<T>(name, (event) => cb(event.payload));
  } catch (error) {
    throw toError(error);
  }
}

export function onCloseRequested(cb: () => void): Promise<() => void> {
  return onEvent('promptbox://close-requested', () => cb());
}

export function onLibraryChanged(cb: (payload: LibraryChangedPayload) => void): Promise<() => void> {
  if (isTauri()) return onEvent(LIBRARY_CHANGED_EVENT, cb);
  const listener = () => cb({ origin: currentWindowLabel() });
  browserLibraryChanges.addEventListener(LIBRARY_CHANGED_EVENT, listener);
  return Promise.resolve(() => browserLibraryChanges.removeEventListener(LIBRARY_CHANGED_EVENT, listener));
}

export function onQuickShown(cb: (payload: QuickShownPayload) => void): Promise<() => void> {
  return onEvent(QUICK_SHOWN_EVENT, cb);
}

export function onSelectPrompt(cb: (payload: { promptId: string | null }) => void): Promise<() => void> {
  return onEvent(SELECT_PROMPT_EVENT, cb);
}

/** Label of this window ('main' in the browser). */
export function currentWindowLabel(): string {
  const kind = currentWindowKind();
  return kind === 'library' ? MAIN_WINDOW_LABEL : kind;
}

export interface WindowControls {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  /** Close request — Rust decides between hiding to the tray and quitting. */
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  /** `cb` receives the new maximized state after each resize. Resolves to an unlisten function. */
  onResized(cb: (maximized: boolean) => void): Promise<() => void>;
}

async function inTauri<T>(fallback: T, run: () => Promise<T>): Promise<T> {
  if (!isTauri()) return fallback;
  try {
    return await run();
  } catch (error) {
    throw toError(error);
  }
}

/** Custom title-bar buttons. Every method is a no-op outside Tauri. */
export const windowControls: WindowControls = {
  minimize: () => inTauri(undefined, () => getCurrentWindow().minimize()),
  toggleMaximize: () => inTauri(undefined, () => getCurrentWindow().toggleMaximize()),
  close: () => inTauri(undefined, () => getCurrentWindow().close()),
  isMaximized: () => inTauri(false, () => getCurrentWindow().isMaximized()),
  onResized: (cb) =>
    inTauri<() => void>(
      () => {},
      () => {
        const win = getCurrentWindow();
        return win.onResized(() => {
          win.isMaximized().then(cb, () => {});
        });
      },
    ),
};
