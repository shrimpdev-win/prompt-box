import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emit } from '@tauri-apps/api/event';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import * as api from './api';
import { installTestLibraryLock, resetMockBackend } from './mockBackend';
import seedJson from './seed-data.json';
import type { Category, Library, Prompt, Settings } from './types';
import { version } from '../../package.json';
import { applyLanguage, getLocale, translateStoreMessage } from './i18n';

const seed = seedJson as unknown as Library;

async function errorOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  }
  throw new Error('expected the call to fail');
}

function setClipboard(value: Partial<Clipboard> | undefined): void {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
}

const prompt: Prompt = {
  id: 'p1',
  title: '요약',
  description: '',
  usageNote: '',
  categoryId: 'c1',
  tags: [],
  template: '{{text}}',
  variables: [{ name: 'text', kind: 'text', options: [], defaultValue: '', description: '' }],
  favorite: false,
  useCount: 0,
  lastUsedAt: null,
  createdAt: 1,
  updatedAt: 1,
};
const category: Category = { id: 'c1', name: '글쓰기', icon: 'pen', order: 0 };
const settings: Settings = {
  theme: 'dark',
  language: 'system',
  globalShortcut: 'Alt+Space',
  closeToTray: false,
  hideAfterCopy: true,
  autoPaste: false,
};

describe('outside Tauri (browser / tests)', () => {
  beforeEach(() => {
    installTestLibraryLock();
    localStorage.clear();
    resetMockBackend();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    setClipboard(undefined);
  });

  it('is not Tauri', () => {
    expect(api.isTauri()).toBe(false);
  });

  it('applies a dock patch to the latest preferences after the main window changes auto-paste', async () => {
    const stale = (await api.loadLibrary()).settings;
    const current = await api.updateSettings({ ...stale, autoPaste: false, theme: 'dark' }, { autoPaste: false, theme: 'dark' });
    const dock = { dockLeft: true, dockPinned: false };
    expect(await api.updateSettings({ ...stale, ...dock }, dock)).toEqual({ ...current, ...dock });
    expect((await api.loadLibrary()).settings).toEqual({ ...current, ...dock });
  });

  it('serializes competing browser restores and still allows history reads without Web Locks', async () => {
    const original = (await api.loadLibrary()).prompts[0];
    const edited = await api.upsertPrompt({ ...original, title: 'Revised title' }, original);
    const [revision] = await api.listPromptRevisions(original.id);
    const restore = () => api.restorePromptRevision(original.id, revision.id, edited);
    const results = await Promise.allSettled([restore(), restore()]);
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
    expect((await api.loadLibrary()).prompts[0].title).toBe(original.title);
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    expect((await api.listPromptRevisions(original.id)).map(item => item.title)).toEqual([edited.title, original.title]);
    await expect(restore()).rejects.toThrow('읽기 전용');
  });

  it('returns only non-sensitive browser diagnostics', async () => {
    const library = await api.loadLibrary();
    expect(await api.getDiagnosticsInfo()).toEqual({
      version, platform: 'browser', storeMode: 'normal',
      promptCount: library.prompts.length, categoryCount: library.categories.length,
      shortcutConfigured: true, shortcutError: '', hasCrashLog: false, crashLogSizeBytes: 0, lastCrashAt: null,
    });
  });

  it('keeps existing data readable and refuses writes without Web Locks', async () => {
    const library = await api.loadLibrary();
    const bytes = localStorage.getItem('promptbox.library.v1');
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    expect((await api.loadLibrary()).prompts).toEqual(library.prompts);
    expect((await api.getStoreStatus()).mode).toBe('readOnly');
    await expect(api.recordPromptUse(library.prompts[0].id)).rejects.toThrow('읽기 전용');
    expect(localStorage.getItem('promptbox.library.v1')).toBe(bytes);
  });

  it('retains both concurrent updates under the exclusive browser lock', async () => {
    const [prompt] = (await api.loadLibrary()).prompts;
    await Promise.all([api.recordPromptUse(prompt.id), api.setFavorite(prompt.id, !prompt.favorite)]);
    resetMockBackend();
    expect((await api.loadLibrary()).prompts[0]).toMatchObject({
      id: prompt.id, favorite: !prompt.favorite, useCount: prompt.useCount + 1,
    });
  });

  it('runs commands against the seeded localStorage backend', async () => {
    const lib = await api.loadLibrary();
    expect(lib.prompts.map((p) => p.id)).toEqual(seed.prompts.map((p) => p.id));
    const first = lib.prompts[0];
    const used = await api.recordPromptUse(first.id);
    expect(used.useCount).toBe(first.useCount + 1);
    resetMockBackend(); // a fresh instance reads localStorage again
    expect((await api.loadLibrary()).prompts[0].useCount).toBe(first.useCount + 1);
    expect(await api.getDataDir()).toContain('promptbox.library.v1');
  });

  it('reports the store status of the browser backend', async () => {
    expect(await api.getStoreStatus()).toEqual({ mode: 'normal', message: '', preservedFiles: [], shortcutError: '' });
    localStorage.setItem('promptbox.library.v1', '{broken');
    resetMockBackend();
    const status = await api.getStoreStatus();
    expect(status.mode).toBe('reset');
    expect(status.preservedFiles).toHaveLength(1);
    expect(localStorage.getItem(status.preservedFiles[0])).toBe('{broken');
  });

  it('rejects with Error objects carrying the Korean message', async () => {
    const lib = await api.loadLibrary();
    expect((await errorOf(api.upsertPrompt({ ...lib.prompts[0], title: ' ' }))).message).toBe('제목을 입력하세요.');
    expect((await errorOf(api.deletePrompt('nope'))).message).toBe('프롬프트를 찾을 수 없어요.');
  });

  it('exports through a Blob download', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:promptbox');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    const clicked: { href: string; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download });
    });

    const path = await api.pickExportPath();
    expect(path).toBe('browser-download');
    await api.exportLibrary(path as string);

    expect(clicked).toEqual([{ href: 'blob:promptbox', download: 'promptbox-backup.json' }]);
    const blob = createObjectURL.mock.calls[0][0];
    expect(JSON.parse(await blob.text())).toEqual(await api.loadLibrary());
    expect(document.querySelectorAll('a')).toHaveLength(0);
    vi.runAllTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:promptbox');
  });

  it('imports a file picked through a hidden file input', async () => {
    const backup = {
      version: 1,
      categories: [{ id: 'imported', name: '가져온 카테고리', icon: 'tag', order: 0 }],
      prompts: [],
    };
    let accept = '';
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      accept = this.accept;
      const file = new File([JSON.stringify(backup)], 'my-backup.json', { type: 'application/json' });
      Object.defineProperty(this, 'files', { value: [file], configurable: true });
      this.dispatchEvent(new Event('change'));
    });

    const path = await api.pickImportPath();
    expect(accept).toContain('.json');
    expect(accept).toContain('.bak');
    expect(path).toBe('browser-file:my-backup.json');
    expect(document.querySelectorAll('input')).toHaveLength(0);

    const lib = await api.importLibrary(path as string, 'merge');
    expect(lib.categories.map((c) => c.id)).toContain('imported');
    expect(lib.prompts).toHaveLength(seed.prompts.length);
  });

  it('returns null when the file picker is cancelled', async () => {
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (this: HTMLInputElement) {
      this.dispatchEvent(new Event('cancel'));
    });
    expect(await api.pickImportPath()).toBeNull();
    expect(document.querySelectorAll('input')).toHaveLength(0);
  });

  it('uses navigator.clipboard', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    const readText = vi.fn(async () => '붙여넣을 글');
    setClipboard({ writeText, readText });
    await api.writeClipboard('복사할 글');
    expect(writeText).toHaveBeenCalledWith('복사할 글');
    expect(await api.readClipboard()).toBe('붙여넣을 글');
  });

  it('falls back to execCommand and reports clipboard failures in Korean', async () => {
    setClipboard({
      writeText: vi.fn(async () => {
        throw new Error('NotAllowedError');
      }),
      readText: vi.fn(async () => {
        throw new Error('NotAllowedError');
      }),
    });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
    await api.writeClipboard('복사할 글');
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelectorAll('textarea')).toHaveLength(0);

    execCommand.mockReturnValue(false);
    expect((await errorOf(api.writeClipboard('x'))).message).toBe('클립보드에 복사하지 못했어요.');
    expect((await errorOf(api.readClipboard())).message).toBe('클립보드를 읽을 수 없어요.');
  });

  it('window controls and events are no-ops', async () => {
    await expect(api.windowControls.minimize()).resolves.toBeUndefined();
    await expect(api.windowControls.toggleMaximize()).resolves.toBeUndefined();
    await expect(api.windowControls.close()).resolves.toBeUndefined();
    expect(await api.windowControls.isMaximized()).toBe(false);
    const stopResize = await api.windowControls.onResized(() => {});
    const stopFocus = await api.onFocusSearch(() => {});
    expect(() => {
      stopResize();
      stopFocus();
    }).not.toThrow();
  });

  it('notifies the editing window when a saved edit has a translatable revision warning', async () => {
    const [original] = (await api.loadLibrary()).prompts;
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'promptbox.revisions.v1') throw new DOMException('quota', 'QuotaExceededError');
      write.call(this, key, value);
    });
    const refreshes: Promise<string>[] = [];
    const stop = await api.onLibraryChanged(({ origin }) => {
      expect(origin).toBe('main');
      refreshes.push(api.getStoreStatus().then(status => translateStoreMessage(status.message)));
    });
    const locale = getLocale();
    try {
      applyLanguage('en');
      const edited = await api.upsertPrompt({ ...original, title: 'Edited' });
      expect(edited.title).toBe('Edited');
      expect(await Promise.all(refreshes)).toEqual([expect.stringContaining('Your changes were saved, but version history could not be saved.')]);
      stop();
      await api.recordPromptUse(original.id);
      expect(refreshes).toHaveLength(1);
    } finally {
      stop();
      applyLanguage(locale);
    }
  });

  it('offers browser fallbacks for window commands and events', async () => {
    await expect(api.pasteToPreviousApp()).resolves.toBeUndefined();
    await expect(api.hideMainWindow()).resolves.toBeUndefined();
    await expect(api.hideQuickWindow()).resolves.toBeUndefined();
    await expect(api.showLibraryWindow('p1')).resolves.toBeUndefined();
    await expect(api.setQuickPinned(true)).resolves.toBeUndefined();
    await expect(api.quitApp()).resolves.toBeUndefined();
    const stops = await Promise.all([
      api.onLibraryChanged(() => {}),
      api.onQuickShown(() => {}),
      api.onSelectPrompt(() => {}),
    ]);
    expect(() => stops.forEach((stop) => stop())).not.toThrow();
  });

  it('tells the window kind from ?window=quick', () => {
    expect(api.currentWindowKind()).toBe('library');
    expect(api.currentWindowLabel()).toBe('main');
    window.history.replaceState(null, '', '/?window=quick');
    try {
      expect(api.currentWindowKind()).toBe('quick');
      expect(api.currentWindowLabel()).toBe('quick');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });
});

describe('inside Tauri', () => {
  let calls: [string, unknown][];
  let reply: (cmd: string, args: unknown) => unknown;

  beforeEach(() => {
    calls = [];
    reply = () => null;
    mockWindows('main');
    mockIPC(
      (cmd, args) => {
        calls.push([cmd, args]);
        return reply(cmd, args);
      },
      { shouldMockEvents: true },
    );
  });

  afterEach(() => {
    clearMocks();
    const w = window as unknown as Record<string, unknown>;
    delete w.__TAURI_INTERNALS__;
    delete w.__TAURI_EVENT_PLUGIN_INTERNALS__;
  });

  it('is Tauri', () => {
    expect(api.isTauri()).toBe(true);
  });

  it('routes diagnostics and maintenance through their native commands', async () => {
    await api.getDiagnosticsInfo();
    await api.restoreAutoBackup();
    await api.clearAllRevisions();
    expect(calls).toEqual([
      ['get_diagnostics_info', {}], ['restore_auto_backup', {}], ['clear_all_revisions', {}],
    ]);
  });

  it('passes revision IDs and the optional editor snapshot to the native commands', async () => {
    await api.listPromptRevisions('p1');
    await api.restorePromptRevision('p1', 'rev-1');
    await api.restorePromptRevision('p1', 'rev-2', prompt);
    expect(calls).toEqual([
      ['list_prompt_revisions', { promptId: 'p1' }],
      ['restore_prompt_revision', { promptId: 'p1', revisionId: 'rev-1' }],
      ['restore_prompt_revision', { promptId: 'p1', revisionId: 'rev-2', expected: prompt }],
    ]);
  });

  it('sends the confirmed bulk snapshots to native commands only when supplied', async () => {
    const ids = [prompt.id];
    const expected = [prompt];
    const action = { kind: 'merge' } as const;
    await api.deletePrompts(ids);
    await api.deletePrompts(ids, expected);
    await api.bulkPrompts(ids, action);
    await api.bulkPrompts(ids, action, expected);
    await api.bulkPrompts(ids, action, []);
    expect(calls).toEqual([
      ['delete_prompts', { ids }],
      ['delete_prompts', { ids, expected }],
      ['bulk_prompts', { ids, action }],
      ['bulk_prompts', { ids, action, expected }],
      ['bulk_prompts', { ids, action, expected: [] }],
    ]);
  });

  it('invokes every command by name with camelCase args', async () => {
    await api.loadLibrary();
    await api.upsertPrompt(prompt);
    await api.deletePrompt('p1');
    await api.duplicatePrompt('p1');
    await api.setFavorite('p1', true);
    await api.recordPromptUse('p1');
    await api.upsertCategory(category);
    await api.deleteCategory('c1', 'c2');
    await api.reorderCategories(['c2', 'c1']);
    await api.restorePrompts([prompt]);
    await api.restorePrompts([prompt], '');
    await api.restorePrompts([prompt], 'previous-generation');
    await api.updateSettings(settings);
    await api.updateSettings(settings, { dockLeft: true, dockPinned: false });
    await api.updateSettings(settings, {});
    await api.exportLibrary('C:\\backup.json');
    await api.importLibrary('C:\\backup.json', 'replace');
    await api.getDataDir();
    await api.getStoreStatus();
    await api.revealDataDir();
    expect(calls).toEqual([
      ['load_library', {}],
      ['upsert_prompt', { prompt }],
      ['delete_prompt', { id: 'p1' }],
      ['duplicate_prompt', { id: 'p1' }],
      ['set_favorite', { id: 'p1', favorite: true }],
      ['record_prompt_use', { id: 'p1' }],
      ['upsert_category', { category }],
      ['delete_category', { id: 'c1', moveTo: 'c2' }],
      ['reorder_categories', { ids: ['c2', 'c1'] }],
      ['restore_prompts', { prompts: [prompt] }],
      ['restore_prompts', { prompts: [prompt], expectedInputGeneration: '' }],
      ['restore_prompts', { prompts: [prompt], expectedInputGeneration: 'previous-generation' }],
      ['update_settings', { settings, patch: undefined }],
      ['update_settings', { settings, patch: { dockLeft: true, dockPinned: false } }],
      ['update_settings', { settings, patch: {} }],
      ['export_library', { path: 'C:\\backup.json' }],
      ['import_library', { path: 'C:\\backup.json', mode: 'replace' }],
      ['get_data_dir', {}],
      ['get_store_status', {}],
      ['reveal_data_dir', {}],
    ]);
  });

  it('invokes the v2 window commands', async () => {
    await api.pasteToPreviousApp();
    await api.hideMainWindow();
    await api.hideQuickWindow();
    await api.showLibraryWindow('p1');
    await api.showLibraryWindow(null);
    await api.setQuickPinned(true);
    await api.quitApp();
    expect(calls).toEqual([
      ['paste_to_previous_app', {}],
      ['hide_main_window', {}],
      ['hide_quick_window', {}],
      ['show_library_window', { promptId: 'p1' }],
      ['show_library_window', { promptId: null }],
      ['set_quick_pinned', { pinned: true }],
      ['quit_app', {}],
    ]);
  });

  it('tells the window kind from the window label', () => {
    expect(api.currentWindowKind()).toBe('library');
    expect(api.currentWindowLabel()).toBe('main');
    mockWindows('quick');
    expect(api.currentWindowKind()).toBe('quick');
    expect(api.currentWindowLabel()).toBe('quick');
  });

  it('listens to the v2 events with their payloads', async () => {
    const changed = vi.fn();
    const shown = vi.fn();
    const select = vi.fn();
    const stops = await Promise.all([api.onLibraryChanged(changed), api.onQuickShown(shown), api.onSelectPrompt(select)]);
    await emit(api.LIBRARY_CHANGED_EVENT, { origin: 'quick' });
    await emit(api.QUICK_SHOWN_EVENT, { targetTitle: '메모장' });
    await emit(api.SELECT_PROMPT_EVENT, { promptId: 'p1' });
    expect(changed).toHaveBeenCalledWith({ origin: 'quick' });
    expect(shown).toHaveBeenCalledWith({ targetTitle: '메모장' });
    expect(select).toHaveBeenCalledWith({ promptId: 'p1' });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stops.forEach((stop) => stop());
    vi.restoreAllMocks();
  });

  it('passes results through', async () => {
    reply = (cmd) => (cmd === 'get_data_dir' ? 'C:\\Users\\me\\AppData\\Roaming\\PromptBox' : prompt);
    expect(await api.getDataDir()).toBe('C:\\Users\\me\\AppData\\Roaming\\PromptBox');
    expect(await api.setFavorite('p1', true)).toEqual(prompt);
  });

  it('turns Rust error strings into Error objects', async () => {
    reply = () => {
      throw '같은 이름의 카테고리가 이미 있어요.';
    };
    const error = await errorOf(api.upsertCategory(category));
    expect(error.message).toBe('같은 이름의 카테고리가 이미 있어요.');

    reply = () => Promise.reject({ message: '가져올 파일 형식이 올바르지 않아요.' });
    expect((await errorOf(api.importLibrary('x.json', 'merge'))).message).toBe('가져올 파일 형식이 올바르지 않아요.');

    reply = () => Promise.reject(42);
    expect((await errorOf(api.loadLibrary())).message).toBe('알 수 없는 오류가 발생했어요.');
  });

  it('uses the clipboard plugin', async () => {
    reply = (cmd) => (cmd === 'plugin:clipboard-manager|read_text' ? '클립보드 내용' : null);
    await api.writeClipboard('복사');
    expect(await api.readClipboard()).toBe('클립보드 내용');
    expect(calls).toEqual([
      ['plugin:clipboard-manager|write_text', { label: undefined, text: '복사' }],
      ['plugin:clipboard-manager|read_text', {}],
    ]);

    reply = () => {
      throw 'The clipboard contents were not available in the requested format.';
    };
    expect((await errorOf(api.readClipboard())).message).toBe('클립보드를 읽을 수 없어요.');
    expect((await errorOf(api.writeClipboard('x'))).message).toBe('클립보드에 복사하지 못했어요.');
  });

  it('uses the dialog plugin with a JSON filter', async () => {
    reply = (cmd) =>
      cmd === 'plugin:dialog|save' ? 'D:\\백업\\promptbox-backup.json' : 'D:\\백업\\old.json';
    expect(await api.pickExportPath()).toBe('D:\\백업\\promptbox-backup.json');
    expect(await api.pickImportPath()).toBe('D:\\백업\\old.json');
    const [save, open] = calls as [string, { options: Record<string, unknown> }][];
    expect(save[0]).toBe('plugin:dialog|save');
    expect(save[1].options).toMatchObject({
      defaultPath: 'promptbox-backup.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    expect(open[0]).toBe('plugin:dialog|open');
    expect(open[1].options).toMatchObject({
      multiple: false,
      directory: false,
      filters: [{ name: 'JSON', extensions: ['json', 'bak'] }],
    });
  });

  it('returns null when a dialog is cancelled', async () => {
    reply = () => null;
    expect(await api.pickExportPath()).toBeNull();
    expect(await api.pickImportPath()).toBeNull();
  });

  it('listens to promptbox://focus-search', async () => {
    const cb = vi.fn();
    const unlisten = await api.onFocusSearch(cb);
    await emit('promptbox://focus-search');
    expect(cb).toHaveBeenCalledTimes(1);
    vi.spyOn(console, 'warn').mockImplementation(() => {}); // the IPC mock warns about the removed callback
    unlisten();
    await emit('promptbox://focus-search');
    expect(cb).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('subscribes to native close requests and can stop listening', async () => {
    const cb = vi.fn();
    const unlisten = await api.onCloseRequested(cb);
    await emit('promptbox://close-requested');
    expect(cb.mock.calls).toEqual([[]]);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    unlisten();
    await emit('promptbox://close-requested');
    expect(cb).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('wraps native startup registration failures as errors', async () => {
    reply = () => { throw 'Windows 시작 설정을 사용할 수 없어요.'; };
    for (const request of [() => api.getStartInTray(), () => api.setStartInTray(true)]) {
      expect(await errorOf(request())).toEqual(new Error('Windows 시작 설정을 사용할 수 없어요.'));
    }
  });

  it('drives the current window', async () => {
    reply = (cmd) => (cmd === 'plugin:window|is_maximized' ? true : null);
    await api.windowControls.minimize();
    await api.windowControls.toggleMaximize();
    await api.windowControls.close();
    expect(await api.windowControls.isMaximized()).toBe(true);
    expect(calls).toEqual([
      ['plugin:window|minimize', { label: 'main' }],
      ['plugin:window|toggle_maximize', { label: 'main' }],
      ['plugin:window|close', { label: 'main' }],
      ['plugin:window|is_maximized', { label: 'main' }],
    ]);
  });

  it('reports the maximized state after a resize', async () => {
    reply = (cmd) => (cmd === 'plugin:window|is_maximized' ? true : null);
    const cb = vi.fn();
    const unlisten = await api.windowControls.onResized(cb);
    await emit('tauri://resize', { width: 1280, height: 800 });
    await vi.waitFor(() => expect(cb).toHaveBeenCalledWith(true));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    unlisten();
    vi.restoreAllMocks();
  });
});
