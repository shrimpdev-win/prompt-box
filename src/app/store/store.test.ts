// Store selectors and actions against the real src/lib/api.ts browser backend
// (localStorage mock backend). Only browser APIs that jsdom lacks are stubbed:
// navigator.clipboard, the file picker's <input type="file"> and object URLs.
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Category, type Library, type Prompt, type VariableSpec } from '../../lib/types';

import { installTestLibraryLock } from '../../lib/mockBackend';

type Store = typeof import('./index');
type Api = typeof import('../../lib/api');
type MockBackend = import('../../lib/mockBackend').MockBackend;

const clipboard = {
  writeText: vi.fn<(text: string) => Promise<void>>(),
  readText: vi.fn<() => Promise<string>>(),
};
Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });

/** Answers the hidden file input that the browser backend's pickImportPath() opens. */
function answerFilePicker(text: string | null): void {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('no file picker open');
  if (text === null) {
    input.dispatchEvent(new Event('cancel'));
    return;
  }
  const file = new File([text], 'backup.json', { type: 'application/json' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change'));
}

const LIBRARY_KEY = 'promptbox.library.v1';
const VALUES_KEY = 'promptbox.values.v1';
let inputs: typeof import('./persistence');
const storedValues = () => inputs.tryLoadVariableValues()!;

/** Simulate another webview's synchronous field writes without delivering its storage events. */
function writePeerValues(values: Record<string, Record<string, string>>, write = Storage.prototype.setItem) {
  const previous = storedValues();
  for (const id of new Set([...Object.keys(previous), ...Object.keys(values)])) {
    for (const name of new Set([...Object.keys(previous[id] ?? {}), ...Object.keys(values[id] ?? {})])) {
      const key = inputs.inputFieldKey(id, name);
      if (values[id]?.[name] !== undefined) write.call(localStorage, key, JSON.stringify(values[id][name]));
      else localStorage.removeItem(key);
    }
  }
}
const VALUE_OPT_OUTS_KEY = 'promptbox.value-opt-outs.v1';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.now();

function category(id: string, name: string, order: number, icon: Category['icon'] = 'folder'): Category {
  return { id, name, icon, order };
}

function variable(name: string, defaultValue = '', kind: VariableSpec['kind'] = 'text'): VariableSpec {
  return { name, kind, options: [], defaultValue, description: '' };
}

function prompt(id: string, overrides: Partial<Prompt> = {}): Prompt {
  return {
    id,
    title: id,
    description: '',
    usageNote: '',
    categoryId: 'cat-code',
    tags: [],
    template: '내용',
    variables: [],
    favorite: false,
    useCount: 0,
    lastUsedAt: null,
    createdAt: NOW - DAY,
    updatedAt: NOW - DAY,
    ...overrides,
  };
}

function fixture(): Library {
  return {
    version: 1,
    categories: [
      category('cat-code', '코딩', 0, 'code'),
      category('cat-write', '글쓰기', 1, 'pen'),
      category('cat-translate', '번역', 2, 'translate'),
    ],
    prompts: [
      prompt('review', {
        title: '코드 리뷰',
        tags: ['리뷰'],
        template: '{{언어}} 코드를 리뷰해줘. 특히 {{중점}}을 봐줘.\n{{코드}}',
        variables: [variable('언어', 'TypeScript'), variable('중점'), variable('코드', '', 'multiline')],
        favorite: true,
        useCount: 23,
        lastUsedAt: NOW - 2 * HOUR,
        createdAt: NOW - 30 * DAY,
      }),
      prompt('commit', {
        title: '커밋 메시지 작성',
        template: '{{diff}}를 커밋 메시지로 정리해줘',
        variables: [variable('diff')],
        useCount: 5,
        lastUsedAt: NOW - DAY,
        createdAt: NOW - 20 * DAY,
      }),
      prompt('regex', { title: '정규식 만들기', template: '정규식을 만들어줘', createdAt: NOW - 2 * DAY }),
      prompt('blog', {
        title: '블로그 초안',
        categoryId: 'cat-write',
        tags: ['초안'],
        template: '{{주제}}로 블로그 글을 써줘',
        variables: [variable('주제')],
        favorite: true,
        useCount: 9,
        lastUsedAt: NOW - 3 * DAY,
        createdAt: NOW - 10 * DAY,
      }),
      prompt('thanks', {
        title: '감사 메일',
        categoryId: 'cat-write',
        template: '감사 메일을 써줘',
        useCount: 1,
        lastUsedAt: NOW - 10 * DAY,
        createdAt: NOW - 5 * DAY,
      }),
    ],
    settings: { ...DEFAULT_SETTINGS },
  };
}

let store: Store;
let api: Api;
/** The browser backend instance api.ts talks to (for spies). */
let backend: MockBackend;

/**
 * The window half of api.ts, faked: Rust window commands are spies and the
 * cross-window events are captured so tests can fire them. Recreated per test.
 */
function createWindowApi() {
  const handlers: {
    libraryChanged?: (p: { origin: string }) => void;
    quickShown?: (p: { targetTitle: string; generation?: number }) => void;
    selectPrompt?: (p: { promptId: string | null }) => void;
  } = {};
  const listenFor =
    <K extends keyof typeof handlers>(key: K) =>
    (cb: NonNullable<(typeof handlers)[K]>) => {
      handlers[key] = cb;
      return Promise.resolve(() => {});
    };
  return {
    kind: 'library' as 'library' | 'quick',
    handlers,
    pasteToPreviousApp: vi.fn(async () => {}),
    hideMainWindow: vi.fn(async () => {}),
    hideQuickWindow: vi.fn(async () => {}),
    showLibraryWindow: vi.fn(async (_promptId: string | null) => {}),
    quitApp: vi.fn(async () => {}),
    onLibraryChanged: vi.fn(listenFor('libraryChanged')),
    onQuickShown: vi.fn(listenFor('quickShown')),
    onSelectPrompt: vi.fn(listenFor('selectPrompt')),
  };
}

let win = createWindowApi();

/**
 * Fresh modules (store + api + mock backend) over a localStorage that holds
 * `library`; `prepare` runs on the backend before init (e.g. to stub a call).
 */
async function setup(
  library: Library | null = fixture(),
  storage: Record<string, string> = {},
  prepare?: (backend: MockBackend) => void,
): Promise<void> {
  localStorage.clear();
  if (library) localStorage.setItem(LIBRARY_KEY, JSON.stringify(library));
  for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
  vi.resetModules();
  const fake = win;
  vi.doMock('../../lib/api', async (importOriginal) => ({
    ...(await importOriginal<Api>()),
    currentWindowKind: () => fake.kind,
    currentWindowLabel: () => (fake.kind === 'quick' ? 'quick' : 'main'),
    pasteToPreviousApp: fake.pasteToPreviousApp,
    hideMainWindow: fake.hideMainWindow,
    hideQuickWindow: fake.hideQuickWindow,
    showLibraryWindow: fake.showLibraryWindow,
    quitApp: fake.quitApp,
    onLibraryChanged: fake.onLibraryChanged,
    onQuickShown: fake.onQuickShown,
    onSelectPrompt: fake.onSelectPrompt,
  }));
  api = await import('../../lib/api');
  backend = (await import('../../lib/mockBackend')).getMockBackend();
  prepare?.(backend);
  inputs = await import('./persistence');
  store = await import('./index');
  await store.useActions().init();
}

const SHORTCUT_ERROR = '단축키를 등록하지 못했어요. 다른 프로그램이 사용 중일 수 있어요: CommandOrControl+Shift+Space';

const actions = () => store.useActions();
const state = () => store.getState();
const visibleIds = () => store.selectVisiblePrompts(store.getState()).map((p) => p.id);
const findPrompt = (id: string) => state().library?.prompts.find((p) => p.id === id);

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

beforeEach(async () => {
  installTestLibraryLock();
  clipboard.writeText.mockReset().mockResolvedValue(undefined);
  clipboard.readText.mockReset().mockResolvedValue('');
  document.documentElement.removeAttribute('data-theme');
  win = createWindowApi();
  await setup();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('undo across library windows', () => {
  async function openPeerStore() {
    vi.resetModules();
    const peer = await import('./index');
    await peer.useActions().init();
    return peer;
  }

  it('captures only actually deleted inputs before a peer can prune them', async () => {
    const peer = await openPeerStore();
    actions().setSessionVariableValue('review', '코드', 'private sample');
    actions().setVariableValue('review', '중점', 'remember me');
    actions().setVariableValue('commit', 'diff', 'still here');
    const remove = api.deletePrompts;
    vi.spyOn(api, 'deletePrompts').mockImplementationOnce(async () => {
      const result = await remove(['review']);
      await peer.useActions().reloadLibrary();
      await actions().reloadLibrary();
      expect(state().variableValues.review).toBeUndefined();
      return result;
    });
    expect(await actions().deletePrompts(['review', 'commit'])).toBe(true);
    expect(state().deletedPrompts?.values).toEqual({ review: { 중점: 'remember me', 코드: 'private sample' } });
    expect(state().deletedPrompts?.sessionFields).toEqual({ review: ['코드'] });
    const restore = vi.spyOn(api, 'restorePrompts');
    expect(await actions().undoDelete()).toBe(true);
    expect(restore).toHaveBeenCalledWith(expect.any(Array), '');
    expect(state().variableValues.review).toEqual({ 중점: 'remember me', 코드: 'private sample' });
    const persisted = (await import('./persistence')).loadVariableValues();
    expect(persisted.review).toEqual({ 중점: 'remember me' });
    expect(persisted.commit).toEqual({ diff: 'still here' });
  });

  it('expires reset undo when the peer edits this prompt before the storage event arrives', async () => {
    const peer = await openPeerStore();
    actions().setVariableValue('review', '중점', 'old');
    actions().resetVariableValues('review');
    peer.useActions().setVariableValue('review', '코드', 'new in peer');
    actions().undoResetVariableValues();
    expect(state().toast?.title).toBe('초기화한 뒤 입력값이 바뀌어 되돌리기를 취소했어요.');
    expect(state().variableValues.review).toEqual({ 언어: '', 코드: 'new in peer' });
    expect((await import('./persistence')).loadVariableValues().review).toEqual(state().variableValues.review);
  });

  it('rejects delete undo when the backend replaced the library before its event arrived', async () => {
    await actions().deletePrompt('review');
    const latest = { ...state().library!, inputGeneration: 'peer-replacement' };
    vi.spyOn(api, 'loadLibrary').mockResolvedValue(latest);
    const restore = vi.spyOn(api, 'restorePrompts');
    expect(await actions().undoDelete()).toBe(false);
    expect(restore).not.toHaveBeenCalled();
    expect(state().deletedPrompts).toBeNull();
  });

  it('does not replay a failed reset over a peer write hidden by the pending reset', async () => {
    const peer = await openPeerStore();
    actions().setVariableValue('commit', 'diff', 'original');
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('busy'); });
    actions().resetVariableValues('commit');
    remove.mockRestore();
    peer.useActions().setVariableValue('commit', 'diff', 'new in peer');
    actions().undoResetVariableValues();
    expect(state().variableValues.commit.diff).toBe('new in peer');
    expect((await import('./persistence')).loadVariableValues().commit.diff).toBe('new in peer');
  });

  it('restores inputs after an unrelated peer edit and retains the active error', async () => {
    const peer = await openPeerStore();
    actions().setVariableValue('review', '중점', 'original');
    actions().resetVariableValues('review');
    actions().showToast({ severity: 'critical', title: '저장 오류' });
    peer.useActions().setVariableValue('commit', 'diff', 'peer edit');
    actions().undoResetVariableValues();
    expect(state().variableValues).toEqual({ review: { 중점: 'original' }, commit: { diff: 'peer edit' } });
    expect(state().toast?.title).toBe('저장 오류');
  });
});

describe('input persistence across generations and concurrent windows', () => {
  it('isolates identical prompt ids on a real browser replacement and subsequent backup restore', async () => {
    actions().setVariableValue('review', '중점', 'before replacement');
    const pending = actions().importLibrary('replace');
    answerFilePicker(JSON.stringify({ ...fixture(), inputGeneration: 'from-import-file' }));
    await pending;
    const replacement = (await api.loadLibrary()).inputGeneration;
    expect(replacement).toEqual(expect.any(String));
    expect(replacement).not.toBe('from-import-file');
    expect(state().variableValues).toEqual({});
    actions().setVariableValue('review', '중점', 'after replacement');
    expect(await actions().restoreAutoBackup()).toBe(true);
    const restored = (await api.loadLibrary()).inputGeneration;
    expect(restored).toEqual(expect.any(String));
    expect(restored).not.toBe(replacement);
    expect(state().variableValues).toEqual({});
  });

  it.each(['review', 'commit'])('merges simultaneous independent field writes for %s without a whole-library snapshot', id => {
    const stale = storedValues();
    actions().setVariableValue('review', '코드', 'from the first window');
    expect(inputs.saveVariableValues({ [id]: { second: 'from the second window' } }, stale)).toBe(true);
    expect(storedValues().review.코드).toBe('from the first window');
    expect(storedValues()[id].second).toBe('from the second window');
    expect(localStorage.getItem(VALUES_KEY)).toBeNull();
  });

  it('cannot republish a purged private field from a stale snapshot while writing an unrelated field', async () => {
    actions().setVariableValue('review', '코드', 'private-before-opt-out');
    const stale = storedValues();
    const review = findPrompt('review')!;
    await actions().savePrompt({ ...review, variables: review.variables.map(v =>
      v.name === '코드' ? { ...v, rememberLastInput: false } : v) }, review);
    expect(inputs.saveVariableValues({ ...stale, commit: { diff: 'new input' } }, stale)).toBe(true);
    expect(Object.values(localStorage).join('')).not.toContain('private-before-opt-out');
    expect(storedValues()).toEqual({ commit: { diff: 'new input' } });
  });

  it('retires an old input namespace on a regular library event despite failing local cleanup and reusing ids', async () => {
    actions().setVariableValue('review', '중점', 'old-local-value');
    actions().setSessionVariableValue('review', '코드', 'old session');
    await actions().deletePrompt('blog');
    const updated = { ...fixture(), inputGeneration: 'new-authoritative-generation' };
    vi.spyOn(api, 'loadLibrary').mockResolvedValue(updated);
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied'); });
    await actions().reloadLibrary();
    expect(state().variableValues).toEqual({});
    expect(state().deletedPrompts).toBeNull();
    expect(state().toast?.severity).toBe('critical');
    expect(Object.values(localStorage).join('')).toContain('old-local-value');
    actions().setVariableValue('review', '중점', 'new-local-value');
    expect(storedValues()).toEqual({ review: { 중점: 'new-local-value' } });
    remove.mockRestore();
    await actions().reloadLibrary();
    expect(Object.values(localStorage).join('')).not.toContain('old-local-value');
    expect(storedValues()).toEqual({ review: { 중점: 'new-local-value' } });
  });

  it('starts cold on the backend generation even if the old namespace could not be cleaned during replacement', async () => {
    const next = { ...fixture(), inputGeneration: 'restored-at-backend' };
    const legacy = { review: { 코드: 'must-not-appear' } };
    await setup(fixture(), { [VALUES_KEY]: JSON.stringify(legacy) }, b => {
      vi.spyOn(b, 'loadLibrary').mockResolvedValue(next);
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied'); });
    });
    expect(state().status).toBe('ready');
    expect(state().variableValues).toEqual({});
    expect(storedValues()).toEqual({});
    expect(JSON.parse(localStorage.getItem(VALUES_KEY)!)).toEqual(legacy);
    expect(state().toast?.severity).toBe('critical');
  });

  it.each(['replace', 'restore'] as const)('reports failed input cleanup after a successful %s without reading the old values', async mode => {
    actions().setVariableValue('review', '코드', 'before-replacement');
    const updated = { ...fixture(), inputGeneration: 'backend-replacement' };
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('cleanup unavailable'); });
    if (mode === 'restore') {
      vi.spyOn(api, 'restoreAutoBackup').mockResolvedValue(updated);
      expect(await actions().restoreAutoBackup()).toBe(true);
    } else {
      vi.spyOn(api, 'pickImportPath').mockResolvedValue('backup.json');
      vi.spyOn(api, 'importLibrary').mockResolvedValue(updated);
      await actions().importLibrary('replace');
    }
    expect(state().library).toEqual(updated);
    expect(state().variableValues).toEqual({});
    expect(storedValues()).toEqual({});
    expect(state().toast?.severity).toBe('critical');
    actions().dismissToast();
    expect(state().toast).toBeNull();
  });

  it('retains input only in memory when the shared remembering policy cannot be verified', () => {
    localStorage.setItem(VALUE_OPT_OUTS_KEY, '{"review":42}');
    actions().setVariableValue('review', '코드', 'keep-private');
    expect(state().variableValues.review.코드).toBe('keep-private');
    expect(Object.values(localStorage).join('')).not.toContain('keep-private');
  });
});

describe('prompt revisions', () => {
  it('publishes quarantine notices after reading history and preserves a rejected read', async () => {
    const notice = { ...state().storeStatus!, message: '저장된 버전 기록 파일이 손상되어 따로 보관하고 새로 시작했어요.',
      preservedFiles: ['revisions.corrupt.json'] };
    const status = vi.spyOn(api, 'getStoreStatus').mockResolvedValueOnce(notice);
    expect(await actions().listPromptRevisions('regex')).toEqual([]);
    expect(state().storeStatus).toEqual(notice);
    const failure = new Error('revision read failed');
    vi.spyOn(api, 'listPromptRevisions').mockRejectedValueOnce(failure);
    status.mockRejectedValueOnce(new Error('status also unavailable'));
    await expect(actions().listPromptRevisions('regex')).rejects.toBe(failure);
    expect(state().storeStatus).toEqual(notice);
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('restores the selected revision, preserves usage, and makes the replaced version available', async () => {
    const original = findPrompt('regex')!;
    expect(await actions().listPromptRevisions(original.id)).toEqual([]);
    const edited = (await actions().savePrompt({ ...original, template: 'updated template' }, original))!;
    const [revision] = await actions().listPromptRevisions(original.id);
    await api.recordPromptUse(original.id);
    const restored = await actions().restorePromptRevision(original.id, revision.id, edited);
    expect(restored).toMatchObject({ id: original.id, template: original.template, useCount: original.useCount + 1 });
    expect(findPrompt(original.id)).toEqual(restored);
    expect(state().toast).toMatchObject({ severity: 'success', title: '이전 버전으로 복원했어요' });
    expect((await actions().listPromptRevisions(original.id)).map(item => item.template)).toEqual([edited.template, original.template]);
  });

  it('keeps the current prompt visible and reports a failed pre-restore snapshot', async () => {
    const original = findPrompt('regex')!;
    const edited = (await actions().savePrompt({ ...original, title: 'Keep this draft' }, original))!;
    const [revision] = await actions().listPromptRevisions(original.id);
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'promptbox.revisions.v1') throw new DOMException('quota', 'QuotaExceededError');
      setItem.call(this, key, value);
    });

    expect(await actions().restorePromptRevision(original.id, revision.id, edited)).toBeNull();
    expect(findPrompt(original.id)).toEqual(edited);
    expect(await actions().listPromptRevisions(original.id)).toEqual([revision]);
    expect(state().toast).toMatchObject({ severity: 'critical', title: '버전을 복원하지 못했어요',
      message: '이전 버전 스냅샷을 저장하지 못해 복원을 취소했어요. 기존 프롬프트는 그대로 유지돼요.' });
  });

  it('refreshes a changed prompt on a restore conflict and exposes history read failures to the dialog', async () => {
    const original = findPrompt('regex')!;
    const edited = (await actions().savePrompt({ ...original, title: 'Edited' }, original))!;
    const [revision] = await actions().listPromptRevisions(original.id);
    await api.upsertPrompt({ ...edited, title: 'Other window' }, edited);
    expect(await actions().restorePromptRevision(original.id, revision.id, edited)).toBeNull();
    expect(findPrompt(original.id)?.title).toBe('Other window');
    expect(state().toast).toMatchObject({ severity: 'critical', title: '버전을 복원하지 못했어요',
      message: '다른 창에서 프롬프트가 수정되어 복원하지 못했어요. 최신 내용을 확인한 뒤 다시 시도해 주세요.' });
    vi.spyOn(backend, 'listPromptRevisions').mockRejectedValueOnce(new Error('offline'));
    await expect(actions().listPromptRevisions(original.id)).rejects.toThrow('offline');
  });
});

describe('delayed responses and session transitions', () => {
  it.each(['delete', 'merge'] as const)('rejects stale confirmed %s targets at the write boundary', async kind => {
    const ids = ['review', 'commit'];
    const expected = ids.map(id => findPrompt(id)!);
    const changed = expected[1];
    if (kind === 'delete') await api.setFavorite(changed.id, !changed.favorite);
    else await api.upsertPrompt({ ...changed, template: 'Other window edit' }, changed);
    const before = await api.loadLibrary();
    const deleteCall = vi.spyOn(api, 'deletePrompts');
    const bulkCall = vi.spyOn(api, 'bulkPrompts');
    const succeeded = kind === 'delete'
      ? await actions().deletePrompts(ids, expected)
      : await actions().runBulkAction(ids, { kind }, expected);
    expect(succeeded).toBe(false);
    if (kind === 'delete') expect(deleteCall).toHaveBeenCalledExactlyOnceWith(ids, expected);
    else expect(bulkCall).toHaveBeenCalledExactlyOnceWith(ids, { kind }, expected);
    expect(await api.loadLibrary()).toEqual(before);
    expect(state().deletedPrompts).toBeNull();
    expect(state().toast).toMatchObject({ severity: 'critical',
      message: '선택한 항목이 변경되어 작업을 취소했어요. 목록을 확인한 뒤 다시 실행해 주세요.' });
  });

  it('preserves a later usage update when undoing a confirmed deletion', async () => {
    const expected = findPrompt('regex')!;
    const used = await api.recordPromptUse(expected.id);
    expect(await actions().deletePrompts([expected.id], [expected])).toBe(true);
    expect(findPrompt(expected.id)).toBeUndefined();
    expect(await actions().undoDelete()).toBe(true);
    expect(findPrompt(expected.id)).toMatchObject({ useCount: used.useCount, lastUsedAt: used.lastUsedAt });
  });

  it('preserves another window input even before its storage event has arrived', () => {
    actions().setVariableValue('review', '언어', 'Rust');
    writePeerValues({ review: { 언어: 'Rust', 중점: '다른 창 입력' }, commit: { diff: '다른 항목' } });
    actions().setVariableValue('review', '코드', '내 코드');
    expect(state().variableValues).toEqual({ review: { 언어: 'Rust', 중점: '다른 창 입력', 코드: '내 코드' }, commit: { diff: '다른 항목' } });
    actions().resetVariableValues('review');
    expect(storedValues()).toEqual({ review: { 언어: '' }, commit: { diff: '다른 항목' } });
  });

  it('erases a saved value on opt-out, keeps current input, and only remembers a new edit after re-enabling', async () => {
    actions().setVariableValue('review', '코드', '현재 입력');
    actions().setVariableValue('review', '언어', 'Rust');
    const review = findPrompt('review')!;
    const withPolicy = (rememberLastInput: boolean) => ({
      ...findPrompt('review')!,
      variables: review.variables.map((spec) => spec.name === '코드' ? { ...spec, rememberLastInput } : spec),
    });
    await actions().savePrompt(withPolicy(false), review);
    expect(state().variableValues.review).toEqual({ 코드: '현재 입력', 언어: 'Rust' });
    expect(storedValues()).toEqual({ review: { 언어: 'Rust' } });

    const write = vi.spyOn(Storage.prototype, 'setItem');
    actions().setVariableValue('review', '코드', '현재 창에만 보관');
    expect(write).not.toHaveBeenCalled();
    actions().setVariableValue('review', '중점', '기억할 값');
    expect(storedValues()).toEqual({ review: { 언어: 'Rust', 중점: '기억할 값' } });

    await actions().savePrompt(withPolicy(true), findPrompt('review'));
    actions().setVariableValue('review', '언어', 'Go');
    expect(state().variableValues.review.코드).toBe('현재 창에만 보관');
    expect(storedValues().review.코드).toBeUndefined();
    actions().setVariableValue('review', '코드', '새로 기억할 입력');
    expect(storedValues().review.코드).toBe('새로 기억할 입력');
  });

  it('clears previous input on replacement and discards stale opted-out values on a fresh start', async () => {
    actions().setVariableValue('review', '코드', '현재 입력');
    const library = fixture();
    library.prompts[0].variables[2].rememberLastInput = false;
    const importing = actions().importLibrary('replace');
    await vi.waitFor(() => expect(document.querySelector('input[type="file"]')).not.toBeNull());
    answerFilePicker(JSON.stringify(library));
    await importing;
    expect(findPrompt('review')?.variables[2].rememberLastInput).toBe(false);
    expect(state().variableValues.review).toBeUndefined();
    expect(storedValues()).toEqual({});

    await setup(library, { [VALUES_KEY]: JSON.stringify({ review: { 코드: '오래된 입력', 언어: 'Rust' } }) });
    expect(state().variableValues.review).toEqual({ 언어: 'Rust' });
    expect(storedValues()).toEqual({ review: { 언어: 'Rust' } });
  });

  it('keeps memory-only input through delete and undo without restoring it to storage', async () => {
    const library = fixture();
    library.prompts[0].variables[2].rememberLastInput = false;
    await setup(library);
    actions().setVariableValue('review', '코드', '현재 입력');
    await actions().deletePrompt('review');
    expect(state().variableValues.review).toBeUndefined();
    await actions().undoDelete();
    expect(state().variableValues.review?.코드).toBe('현재 입력');
    expect(storedValues().review).toBeUndefined();
    actions().resetVariableValues('review');
    expect(state().variableValues.review).toEqual({ 언어: '' });
  });

  it('warns on value persistence failure, keeps local input, and retries without repeating the warning', () => {
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    actions().setVariableValue('review', '언어', 'Rust');
    const warning = state().toast;
    expect(warning?.title).toBe('입력값을 기억하지 못했어요');
    actions().setVariableValue('review', '중점', '유지할 값');
    expect(state().toast).toBe(warning);
    window.dispatchEvent(new StorageEvent('storage', { key: inputs.inputFieldKey('review', '코드') }));
    expect(state().variableValues.review).toEqual({ 언어: 'Rust', 중점: '유지할 값' });
    write.mockRestore();
    actions().setVariableValue('review', '코드', '저장 재시도');
    expect(storedValues().review).toEqual({ 언어: 'Rust', 중점: '유지할 값', 코드: '저장 재시도' });
  });

  it('merges only failed local fields over values subsequently saved by another window', () => {
    actions().setVariableValue('review', '코드', '이전 코드');
    const originalWrite = Storage.prototype.setItem;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    actions().setVariableValue('review', '코드', '저장 실패한 최신 코드');
    writePeerValues({
      review: { 코드: '이전 코드', 중점: '다른 창에서 입력한 중점' },
      blog: { 주제: '다른 창에서 입력한 주제' },
    }, originalWrite);
    window.dispatchEvent(new StorageEvent('storage', { key: inputs.inputFieldKey('review', '코드') }));
    expect(state().variableValues).toEqual({
      review: { 코드: '저장 실패한 최신 코드', 중점: '다른 창에서 입력한 중점' },
      blog: { 주제: '다른 창에서 입력한 주제' },
    });
    write.mockRestore();
    // Reapplying the same input should retry the failed write too.
    actions().setVariableValue('review', '코드', '저장 실패한 최신 코드');
    expect(storedValues()).toEqual(state().variableValues);
  });

  it('keeps a failed reset while preserving other windows input and later new input in that prompt', () => {
    actions().setVariableValue('review', '코드', '초기화할 값');
    const originalWrite = Storage.prototype.setItem;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    actions().resetVariableValues('review');
    writePeerValues({ review: { 코드: '초기화할 값' }, blog: { 주제: '다른 창 입력' } }, originalWrite);
    window.dispatchEvent(new StorageEvent('storage', { key: inputs.inputFieldKey('review', '코드') }));
    expect(state().variableValues).toEqual({ review: { 언어: '' }, blog: { 주제: '다른 창 입력' } });
    write.mockRestore();
    actions().setVariableValue('review', '중점', '초기화 뒤 새 입력');
    expect(storedValues()).toEqual({
      review: { 언어: '', 중점: '초기화 뒤 새 입력' }, blog: { 주제: '다른 창 입력' },
    });
  });

  it('retains failed delete/undo value edits without overwriting unrelated window input', async () => {
    actions().setVariableValue('review', '코드', '삭제 전 입력');
    const originalWrite = Storage.prototype.setItem;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key.startsWith('promptbox.value-field.v2:')) throw new Error('quota');
      originalWrite.call(this, key, value);
    });
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    await actions().deletePrompt('review');
    writePeerValues({ review: { 코드: '삭제 전 입력' }, blog: { 주제: '다른 창 최신 주제' } }, originalWrite);
    window.dispatchEvent(new StorageEvent('storage', { key: inputs.inputFieldKey('review', '코드') }));
    expect(state().variableValues).toEqual({ blog: { 주제: '다른 창 최신 주제' } });
    await actions().undoDelete();
    expect(state().variableValues).toEqual({ review: { 코드: '삭제 전 입력' }, blog: { 주제: '다른 창 최신 주제' } });
    write.mockRestore();
    remove.mockRestore();
    actions().setVariableValue('review', '코드', '삭제 전 입력');
    expect(storedValues()).toEqual(state().variableValues);
  });

  it.each(['blocked', 'malformed', 'wrong-shape'])('preserves in-memory input when a storage event cannot read usable values: %s', (failure) => {
    actions().setVariableValue('review', '코드', '유지할 입력');
    if (failure === 'blocked') vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    else localStorage.setItem(inputs.inputFieldKey('review', '코드'), failure === 'malformed' ? '{ broken' : '[]');
    window.dispatchEvent(new StorageEvent('storage', { key: inputs.inputFieldKey('review', '코드') }));
    expect(state().variableValues.review).toEqual({ 코드: '유지할 입력' });
  });

  it('does not resurrect a deleted prompt when an earlier favorite response arrives', async () => {
    const wait = gate();
    const original = api.setFavorite;
    vi.spyOn(api, 'setFavorite').mockImplementationOnce(async (...args) => {
      const saved = await original(...args);
      await wait.promise;
      return saved;
    });
    const favorite = actions().toggleFavorite('review');
    await actions().deletePrompt('review');
    wait.release();
    await favorite;
    expect(findPrompt('review')).toBeUndefined();
    expect(state().library).toEqual(await backend.loadLibrary());
  });

  it('does not replace a newer edit with an earlier usage response', async () => {
    const wait = gate();
    const original = api.recordPromptUse;
    const record = vi.spyOn(api, 'recordPromptUse').mockImplementationOnce(async (...args) => {
      const saved = await original(...args);
      await wait.promise;
      return saved;
    });
    const copying = actions().copyFilledPrompt('review', undefined, { allowEmpty: true });
    await vi.waitFor(() => expect(record).toHaveBeenCalledOnce());
    await actions().savePrompt({ ...findPrompt('review')!, title: '사용 기록 뒤에 편집한 제목' });
    wait.release();
    await copying;
    expect(findPrompt('review')?.title).toBe('사용 기록 뒤에 편집한 제목');
    expect(findPrompt('review')?.useCount).toBe(24);
  });

  it('keeps later changes when a whole-library bulk response arrives late', async () => {
    const wait = gate();
    const original = api.bulkPrompts;
    vi.spyOn(api, 'bulkPrompts').mockImplementationOnce(async (...args) => {
      const saved = await original(...args);
      await wait.promise;
      return saved;
    });
    const moving = actions().bulkPrompts(['review'], { kind: 'move', categoryId: 'cat-write' });
    await actions().toggleFavorite('commit');
    wait.release();
    await moving;
    expect(findPrompt('commit')?.favorite).toBe(true);
    expect(findPrompt('review')?.categoryId).toBe('cat-write');
    expect(state().library).toEqual(await backend.loadLibrary());
  });

  it('an earlier save cannot close a replacement editor session', async () => {
    const wait = gate();
    const original = api.upsertPrompt;
    vi.spyOn(api, 'upsertPrompt').mockImplementationOnce(async (...args) => {
      const saved = await original(...args);
      await wait.promise;
      return saved;
    });
    actions().openEditPrompt('review');
    const saving = actions().savePrompt({ ...findPrompt('review')!, title: '이전 편집 완료' });
    actions().openEditPrompt('blog');
    wait.release();
    await saving;
    expect(state().editor).toEqual({ open: true, mode: 'edit', promptId: 'blog' });
    expect(findPrompt('review')?.title).toBe('이전 편집 완료');
  });

  it('catches changes and requested selection received during startup', async () => {
    const wait = gate();
    let waiting = false;
    const starting = setup(fixture(), {}, (instance) => {
      vi.spyOn(instance, 'getStoreStatus').mockImplementationOnce(async () => {
        waiting = true;
        await wait.promise;
        return { mode: 'normal', message: '', preservedFiles: [], shortcutError: '' };
      });
    });
    await vi.waitFor(() => expect(waiting).toBe(true));
    await backend.upsertPrompt(prompt('new-at-startup', { title: '시작 중 추가' }));
    win.handlers.libraryChanged!({ origin: 'quick' });
    win.handlers.selectPrompt!({ promptId: 'new-at-startup' });
    wait.release();
    await starting;
    expect(findPrompt('new-at-startup')).toBeDefined();
    expect(state().selectedPromptId).toBe('new-at-startup');
  });

  it('never publishes the stale third reload when local mutations keep arriving', async () => {
    const old = state().library!;
    const { commit } = await import('./core');
    let latest = old;
    let reads = 0;
    vi.spyOn(api, 'loadLibrary').mockImplementation(async () => {
      reads++;
      if (reads > 3) return latest;
      latest = { ...old, prompts: old.prompts.map((p) => p.id === 'review' ? { ...p, title: `최신 ${reads}` } : p) };
      commit({ library: latest });
      return old;
    });
    await actions().reloadLibrary();
    expect(findPrompt('review')?.title).toBe('최신 3');
    await vi.waitFor(() => expect(reads).toBe(4));
    expect(findPrompt('review')?.title).toBe('최신 3');
  });

  it('does not hide an editor opened while clipboard writing was pending', async () => {
    await store.saveSettings({ hideAfterCopy: true });
    const wait = gate();
    clipboard.writeText.mockImplementationOnce(() => wait.promise);
    const copying = actions().copyFilledPrompt('review', undefined, { allowEmpty: true });
    actions().openEditPrompt('review');
    wait.release();
    await copying;
    expect(win.hideMainWindow).not.toHaveBeenCalled();
  });

  it('does not overwrite a failed hide notification with copy success', async () => {
    await store.saveSettings({ hideAfterCopy: true });
    win.hideMainWindow.mockRejectedValueOnce(new Error('숨기기 실패'));
    expect(await actions().copyFilledPrompt('regex')).toBe(true);
    expect(state().toast).toMatchObject({ severity: 'critical', title: '창을 숨기지 못했어요' });
  });

  it('never auto-pastes a pending request into a newly opened quick session', async () => {
    win.kind = 'quick';
    await setup();
    win.handlers.quickShown!({ targetTitle: '이전 앱' });
    const wait = gate();
    clipboard.writeText.mockImplementationOnce(() => wait.promise);
    const pasting = actions().pasteFilledPrompt('review', { allowEmpty: true });
    await vi.waitFor(() => expect(clipboard.writeText).toHaveBeenCalledOnce());
    win.handlers.quickShown!({ targetTitle: '새 앱' });
    wait.release();
    expect(await pasting).toBe(false);
    expect(win.pasteToPreviousApp).not.toHaveBeenCalled();
    expect(win.hideQuickWindow).not.toHaveBeenCalled();
    expect(state().toast?.title).toBe('호출 대상이 바뀌었어요');
  });

  it('reloads literal variable and prompt names that match Object property names', async () => {
    const lib = fixture();
    lib.prompts.push(prompt('__proto__', { template: '{{constructor}} {{__proto__}}', variables: [variable('constructor'), variable('__proto__')] }));
    await setup(lib, { [VALUES_KEY]: '{"__proto__":{"constructor":"첫 값","__proto__":"둘째 값"}}' });
    expect(actions().getFilledText('__proto__')).toBe('첫 값 둘째 값');
    expect(Object.getPrototypeOf(state().variableValues)).toBeNull();
  });
});

describe('init', () => {
  it('awaits listener registration and retries a partially failed subscription', async () => {
    win = createWindowApi();
    const unsubscribe = vi.fn();
    win.onLibraryChanged.mockResolvedValueOnce(unsubscribe);
    const entered = gate();
    const waiting = gate();
    win.onSelectPrompt.mockImplementationOnce(async () => {
      entered.release();
      await waiting.promise;
      throw new Error('listen failed');
    });
    const loading = setup();
    await entered.promise;
    expect(state().status).toBe('loading');
    waiting.release();
    await loading;
    expect(state()).toMatchObject({ status: 'error', error: 'listen failed' });
    expect(unsubscribe).toHaveBeenCalledOnce();
    await actions().init();
    expect(state().status).toBe('ready');
    expect(win.onLibraryChanged).toHaveBeenCalledTimes(2);
    expect(win.onSelectPrompt).toHaveBeenCalledTimes(2);
  });

  it('loads the library and selects the first visible prompt', () => {
    expect(state().status).toBe('ready');
    expect(state().error).toBeNull();
    expect(state().library?.prompts).toHaveLength(5);
    expect(state().selectedPromptId).toBe('review');
    expect(state().storeStatus).toEqual({ mode: 'normal', message: '', preservedFiles: [], shortcutError: '' });
    expect(state().toast).toBeNull();
  });

  it('reads the store status after loading: a reset library is reported', async () => {
    await setup(null, { [LIBRARY_KEY]: '{ not json' });
    expect(state().status).toBe('ready');
    expect(state().storeStatus).toMatchObject({
      mode: 'reset',
      message: '라이브러리 파일을 읽을 수 없어 기본 라이브러리로 시작했어요. 원래 파일은 따로 보관했어요.',
    });
    expect(state().storeStatus?.preservedFiles).toHaveLength(1);
    // Not a toast: the shell shows it as a persistent bar.
    expect(state().toast).toBeNull();
  });

  it('warns once with a caution toast when the global shortcut could not be registered', async () => {
    await setup(fixture(), {}, (b) => {
      vi.spyOn(b, 'getStoreStatus').mockResolvedValue({
        mode: 'normal',
        message: '',
        preservedFiles: [],
        shortcutError: SHORTCUT_ERROR,
      });
    });
    expect(state().toast).toMatchObject({
      severity: 'caution',
      title: '전역 단축키를 쓸 수 없어요',
      message: SHORTCUT_ERROR,
      placement: 'global',
    });
    expect(state().storeStatus?.shortcutError).toBe(SHORTCUT_ERROR);

    actions().dismissToast();
    await actions().init(); // e.g. 다시 시도
    expect(state().toast).toBeNull();
  });

  it('seeds the library on first run', async () => {
    localStorage.clear();
    vi.resetModules();
    inputs = await import('./persistence');
  store = await import('./index');
    await store.useActions().init();
    const visible = store.selectVisiblePrompts(store.getState());
    expect(store.getState().status).toBe('ready');
    expect(visible.length).toBeGreaterThan(0);
    expect(store.getState().selectedPromptId).toBe(visible[0].id);
  });
});

describe('selectVisiblePrompts', () => {
  it('applies each column direction and restores its default when selected afresh', async () => {
    const lib = fixture();
    lib.categories = [category('a', 'Alpha', 0), category('b', 'Beta', 1)];
    lib.prompts = [
      prompt('a', { categoryId: 'a', title: 'Alpha', favorite: false, createdAt: 1, lastUsedAt: 1, useCount: 1 }),
      prompt('b', { categoryId: 'b', title: 'Beta', favorite: true, createdAt: 2, lastUsedAt: 2, useCount: 2,
        template: '{{x}}', variables: [variable('x')] }),
    ];
    await setup(lib);
    for (const sort of ['recent', 'popular', 'name', 'created', 'favorite', 'category', 'variables'] as const) {
      actions().setSort(sort, 'asc');
      expect(visibleIds(), sort).toEqual(['a', 'b']);
      actions().setSort(sort, 'desc');
      expect(visibleIds(), sort).toEqual(['b', 'a']);
      actions().setSort(sort);
      expect(state().sortDirection, sort).toBe(sort === 'name' || sort === 'category' ? 'asc' : 'desc');
    }
  });

  it('lists every prompt in the all view, sorted by last use', () => {
    expect(visibleIds()).toEqual(['review', 'commit', 'blog', 'thanks', 'regex']);
    expect(store.selectViewTitle(state())).toBe('전체');
  });

  it('lists only favourites in the favorites view', () => {
    actions().setView({ kind: 'favorites', categoryId: null });
    expect(visibleIds()).toEqual(['review', 'blog']);
    expect(store.selectViewTitle(state())).toBe('즐겨찾기');
  });

  it('lists used prompts newest first in the recent view, whatever the sort', () => {
    actions().setSort('name');
    actions().setView({ kind: 'recent', categoryId: null });
    expect(visibleIds()).toEqual(['review', 'commit', 'blog', 'thanks']);
    expect(store.selectViewTitle(state())).toBe('최근 사용');
  });

  it('caps the recent view at 30 prompts', async () => {
    const library = fixture();
    library.prompts = Array.from({ length: 35 }, (_, i) =>
      prompt(`p${i}`, { title: `프롬프트 ${i}`, lastUsedAt: NOW - i * HOUR }),
    );
    await setup(library);
    actions().setView({ kind: 'recent', categoryId: null });
    const ids = visibleIds();
    expect(ids).toHaveLength(30);
    expect(ids[0]).toBe('p0');
    expect(ids[29]).toBe('p29');
    expect(store.selectCounts(state()).recent).toBe(30);
  });

  it('lists the prompts of one category in the category view', () => {
    actions().setView({ kind: 'category', categoryId: 'cat-write' });
    expect(visibleIds()).toEqual(['blog', 'thanks']);
    expect(store.selectViewTitle(state())).toBe('글쓰기');
  });

  it('searches across all prompts when there is a query', () => {
    actions().setView({ kind: 'category', categoryId: 'cat-write' });
    actions().setQuery('리뷰');
    expect(visibleIds()).toEqual(['review']);
    expect(store.selectViewTitle(state())).toBe('‘리뷰’ 검색 결과');
  });

  it('matches 초성 queries and category names', () => {
    actions().setQuery('ㅋㄷㄹㅂ');
    expect(visibleIds()).toEqual(['review']);
    actions().setQuery('글쓰기');
    expect(visibleIds()).toEqual(['blog', 'thanks']);
  });

  it('clears the query when the view changes', () => {
    actions().setQuery('리뷰');
    actions().setView({ kind: 'all', categoryId: null });
    expect(state().query).toBe('');
    expect(visibleIds()).toHaveLength(5);
  });

  it('filters to prompts with variables', () => {
    actions().setOnlyWithVariables(true);
    expect(visibleIds()).toEqual(['review', 'commit', 'blog']);
    actions().setView({ kind: 'recent', categoryId: null });
    expect(visibleIds()).toEqual(['review', 'commit', 'blog']);
  });

  it('sorts by use count, name and creation date', () => {
    actions().setSort('popular');
    expect(visibleIds()).toEqual(['review', 'blog', 'commit', 'thanks', 'regex']);
    actions().setSort('name');
    expect(visibleIds()).toEqual(['thanks', 'blog', 'regex', 'commit', 'review']);
    actions().setSort('created');
    expect(visibleIds()).toEqual(['regex', 'thanks', 'blog', 'commit', 'review']);
  });

  it('returns the same array for the same state', () => {
    expect(store.selectVisiblePrompts(state())).toBe(store.selectVisiblePrompts(state()));
  });

  it('counts prompts per view and category', () => {
    expect(store.selectCounts(state())).toEqual({
      all: 5,
      favorites: 2,
      recent: 4,
      withVariables: 3,
      byCategory: { 'cat-code': 3, 'cat-write': 2, 'cat-translate': 0 },
    });
  });
});

describe('selection', () => {
  it('keeps the selection while it stays visible', () => {
    actions().selectPrompt('blog');
    actions().setView({ kind: 'favorites', categoryId: null });
    expect(state().selectedPromptId).toBe('blog');
  });

  it('falls back to the first visible prompt, or null when nothing is visible', () => {
    actions().selectPrompt('commit');
    actions().setView({ kind: 'favorites', categoryId: null });
    expect(state().selectedPromptId).toBe('review');

    actions().setQuery('어디에도 없는 검색어');
    expect(state().selectedPromptId).toBeNull();
    actions().setQuery('');
    expect(state().selectedPromptId).toBe('review');

    actions().setView({ kind: 'category', categoryId: 'cat-translate' });
    expect(state().selectedPromptId).toBeNull();
  });

  it('repairs the selection when the filter hides it', () => {
    actions().selectPrompt('regex');
    actions().setOnlyWithVariables(true);
    expect(state().selectedPromptId).toBe('review');
  });

  it('selects the neighbour, not the top of the list, when the selected prompt leaves the favourites view', async () => {
    await actions().toggleFavorite('commit');
    actions().setView({ kind: 'favorites', categoryId: null });
    expect(visibleIds()).toEqual(['review', 'commit', 'blog']);
    actions().selectPrompt('blog');
    await actions().toggleFavorite('blog');
    expect(visibleIds()).toEqual(['review', 'commit']);
    expect(state().selectedPromptId).toBe('commit');
  });

  it('moves the selection without wrapping', () => {
    actions().moveSelection(-1);
    expect(state().selectedPromptId).toBe('review');
    actions().moveSelection(1);
    expect(state().selectedPromptId).toBe('commit');
    actions().selectPrompt('regex');
    actions().moveSelection(1);
    expect(state().selectedPromptId).toBe('regex');
    actions().moveSelection(-1);
    expect(state().selectedPromptId).toBe('thanks');
  });
});

describe('variable values', () => {
  it('merges stored values over the defaults and persists them', () => {
    const review = findPrompt('review')!;
    expect(store.selectVariableValues(state(), review)).toEqual({ 언어: 'TypeScript', 중점: '', 코드: '' });

    actions().setVariableValue('review', '언어', 'Rust');
    expect(store.selectVariableValues(state(), review)).toEqual({ 언어: 'Rust', 중점: '', 코드: '' });
    expect(storedValues()).toEqual({ review: { 언어: 'Rust' } });

    actions().resetVariableValues('review');
    expect(store.selectVariableValues(state(), review).언어).toBe('');
    expect(storedValues()).toEqual({ review: { 언어: '' } });
  });

  it('restores the values typed in a previous session', async () => {
    await setup(fixture(), { [VALUES_KEY]: JSON.stringify({ commit: { diff: '+ 새 줄' } }) });
    expect(actions().getFilledText('commit')).toBe('+ 새 줄를 커밋 메시지로 정리해줘');
  });
});

describe('one-time inputs', () => {
  function useWithEmpty(use: 'copyFilledPrompt' | 'pasteFilledPrompt') {
    return use === 'pasteFilledPrompt' ? actions().pasteFilledPrompt('review', { allowEmpty: true })
      : actions().copyFilledPrompt('review', undefined, { allowEmpty: true });
  }

  beforeEach(async () => {
    const library = fixture();
    const review = library.prompts[0];
    review.variables[0].rememberLastInput = false;
    review.variables[1].rememberLastInput = false;
    review.template += '\n{{@클립보드}}';
    win.kind = 'quick';
    await setup(library);
  });

  it.each(['copyFilledPrompt', 'pasteFilledPrompt'] as const)('%s clears consumed overrides for the next use', async (use) => {
    actions().setVariableValue('review', '언어', 'Rust');
    actions().setVariableValue('review', '중점', '이번 한 번');
    actions().setVariableValue('review', '코드', '기억할 값');

    await expect(useWithEmpty(use)).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenLastCalledWith(expect.stringContaining('Rust 코드를'));
    expect(state().variableValues.review).toEqual({ 코드: '기억할 값' });
    expect(storedValues()).toEqual({ review: { 코드: '기억할 값' } });

    await expect(useWithEmpty(use)).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenLastCalledWith(expect.stringContaining('TypeScript 코드를'));
  });

  it.each(['copyFilledPrompt', 'pasteFilledPrompt'] as const)('%s keeps edits made after filling started, including retyped text', async (use) => {
    actions().setVariableValue('review', '언어', 'Rust');
    actions().setVariableValue('review', '중점', '이번 한 번');
    const waiting = gate();
    clipboard.readText.mockImplementationOnce(async () => {
      await waiting.promise;
      return '';
    });
    const using = useWithEmpty(use);
    expect(clipboard.writeText).not.toHaveBeenCalled();
    actions().setVariableValue('review', '언어', 'Go');
    actions().setVariableValue('review', '언어', 'Rust');
    waiting.release();

    await expect(using).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenLastCalledWith(expect.stringContaining('이번 한 번'));
    expect(state().variableValues.review).toEqual({ 언어: 'Rust' });
  });

  it('keeps overrides on raw copy and on failed clipboard writes', async () => {
    actions().setVariableValue('review', '언어', 'Rust');
    await expect(actions().copyRawPrompt('review')).resolves.toBe(true);
    expect(state().variableValues.review).toEqual({ 언어: 'Rust' });

    for (const use of ['copyFilledPrompt', 'pasteFilledPrompt'] as const) {
      clipboard.writeText.mockRejectedValueOnce(new Error('NotAllowedError'));
      await expect(useWithEmpty(use)).resolves.toBe(false);
      expect(state().variableValues.review).toEqual({ 언어: 'Rust' });
    }
    expect(win.pasteToPreviousApp).not.toHaveBeenCalled();
  });

  it('consumes sensitive inputs before a pending paste reports failure', async () => {
    actions().setVariableValue('review', '중점', 'once');
    const wait = gate();
    win.pasteToPreviousApp.mockImplementationOnce(async () => { await wait.promise; throw new Error('denied'); });
    const pending = actions().pasteFilledPrompt('review', { allowEmpty: true });
    await vi.waitFor(() => expect(win.pasteToPreviousApp).toHaveBeenCalledOnce());
    expect(state().variableValues.review?.중점).toBeUndefined();
    wait.release();
    expect(await pending).toBe(false);
    expect(findPrompt('review')?.useCount).toBe(24);
  });

  it('consumes only the copied inputs if Quick reopens during the clipboard write', async () => {
    actions().setVariableValue('review', '언어', 'old');
    actions().setVariableValue('review', '중점', 'kept in clipboard');
    const wait = gate();
    clipboard.writeText.mockImplementationOnce(() => wait.promise);
    const pending = actions().pasteFilledPrompt('review', { allowEmpty: true });
    await vi.waitFor(() => expect(clipboard.writeText).toHaveBeenCalledOnce());
    win.handlers.quickShown!({ targetTitle: 'Next window', generation: 2 });
    actions().setVariableValue('review', '언어', 'new');
    wait.release();
    expect(await pending).toBe(false);
    expect(state().variableValues.review).toEqual({ 언어: 'new' });
    expect(win.pasteToPreviousApp).not.toHaveBeenCalled();
  });

  it('consumes a drag without reading or writing the clipboard', async () => {
    const review = findPrompt('review')!;
    await actions().savePrompt({ ...review, template: '{{언어}} {{코드}}' }, review);
    actions().setVariableValue('review', '언어', 'once');
    actions().setVariableValue('review', '코드', 'saved');
    const record = vi.spyOn(backend, 'recordPromptUse');
    await actions().consumeDraggedPrompt('review');
    expect(state().variableValues.review).toEqual({ 코드: 'saved' });
    expect(storedValues()).toEqual({ review: { 코드: 'saved' } });
    expect(record).toHaveBeenCalledExactlyOnceWith('review');
    expect(clipboard.readText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });
});

describe('fill policy and input lifecycle', () => {
  it.each(['copy', 'quick copy', 'paste'] as const)('requires explicit consent for an empty %s', async kind => {
    const record = vi.spyOn(backend, 'recordPromptUse');
    const run = (allowEmpty?: boolean) => {
      const options = allowEmpty ? { allowEmpty } : undefined;
      if (kind === 'paste') return actions().pasteFilledPrompt('review', options);
      return actions().copyFilledPrompt('review', kind === 'quick copy' ? 'quick' : undefined, options);
    };
    expect(await run()).toBe(false);
    const toast = state().toast!;
    expect(toast.severity).toBe('caution');
    expect([toast.title, toast.message].join(' ')).toContain('중점, 코드');
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(win.pasteToPreviousApp).not.toHaveBeenCalled();
    expect(win.hideQuickWindow).not.toHaveBeenCalled();
    expect(await run(true)).toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledExactlyOnceWith('review');
    if (kind === 'quick copy') expect(win.hideQuickWindow).not.toHaveBeenCalled();
  });

  it('keeps the library open for an explicit empty copy even with hideAfterCopy enabled', async () => {
    const lib = fixture();
    lib.settings.hideAfterCopy = true;
    await setup(lib);
    expect(await actions().copyFilledPrompt('review', undefined, { allowEmpty: true })).toBe(true);
    expect(win.hideMainWindow).not.toHaveBeenCalled();
    expect(state().toast).toMatchObject({ severity: 'caution', message: '비어 있는 변수: 중점, 코드' });
  });

  it('presents an empty-value warning when Quick next appears after auto-paste', async () => {
    win.kind = 'quick';
    await setup();
    win.handlers.quickShown!({ targetTitle: 'First window', generation: 1 });
    expect(await actions().pasteFilledPrompt('review', { allowEmpty: true })).toBe(true);
    expect(win.pasteToPreviousApp).toHaveBeenCalledExactlyOnceWith(1);
    actions().showToast({ severity: 'critical', title: '설정 오류' });
    win.handlers.quickShown!({ targetTitle: 'Next window', generation: 2 });
    expect(state().toast).toMatchObject({ severity: 'critical', title: '설정 오류' });
    actions().dismissToast();
    win.handlers.quickShown!({ targetTitle: 'Third window', generation: 3 });
    expect(state().toast).toMatchObject({ severity: 'caution', message: '비어 있는 변수: 중점, 코드' });
  });

  it('undoes clearing defaults and both kinds of overrides without persisting sensitive input', async () => {
    const lib = fixture();
    lib.prompts[0].variables[2].rememberLastInput = false;
    await setup(lib);
    actions().setVariableValue('review', '중점', 'saved');
    actions().setVariableValue('review', '코드', 'once');
    actions().resetVariableValues('review');
    expect(store.selectVariableValues(state(), findPrompt('review')!)).toEqual({ 언어: '', 중점: '', 코드: '' });
    expect(state().toast?.action?.label).toBe('되돌리기');
    state().toast!.action!.onClick();
    expect(store.selectVariableValues(state(), findPrompt('review')!)).toEqual({ 언어: 'TypeScript', 중점: 'saved', 코드: 'once' });
    expect(storedValues()).toEqual({ review: { 중점: 'saved' } });
    actions().setVariableValue('review', '코드', 'new');
    actions().undoResetVariableValues();
    expect(state().variableValues.review.코드).toBe('new');
  });

  it('keeps private edits out of storage while shared opt-out metadata is removed during deletion', async () => {
    const lib = fixture();
    lib.prompts[0].variables[2].rememberLastInput = false;
    await setup(lib);
    localStorage.setItem(VALUE_OPT_OUTS_KEY, '{}');
    actions().setVariableValue('review', '코드', 'first private edit');
    expect(Object.values(localStorage).join('')).not.toContain('first private edit');
    actions().setVariableValue('review', '코드', 'second private edit');
    actions().setVariableValue('review', '중점', 'saved');
    expect(state().variableValues.review.코드).toBe('second private edit');
    expect(storedValues()).toEqual({ review: { 중점: 'saved' } });
  });

  it('prunes orphan inputs after another window deletes a prompt', async () => {
    actions().setVariableValue('review', '중점', 'removed');
    actions().setVariableValue('commit', 'diff', 'preserved');
    await api.deletePrompts(['review']);
    win.handlers.libraryChanged!({ origin: 'quick' });
    await vi.waitFor(() => expect(findPrompt('review')).toBeUndefined());
    expect(state().variableValues).toEqual({ commit: { diff: 'preserved' } });
    expect(storedValues()).toEqual({ commit: { diff: 'preserved' } });
  });

  it('drops both undo histories and all old inputs when replacement reuses prompt ids', async () => {
    const lib = fixture();
    lib.prompts[0].variables[2].rememberLastInput = false;
    await setup(lib);
    actions().setVariableValue('review', '중점', 'old');
    actions().setVariableValue('review', '코드', 'private');
    actions().resetVariableValues('review');
    await actions().deletePrompt('blog');
    const save = Storage.prototype.setItem;
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key.startsWith('promptbox.value-field.v2:')) throw new Error('temporarily unavailable');
      save.call(this, key, value);
    });
    actions().setVariableValue('commit', 'diff', 'unsaved override');
    storage.mockRestore();
    const pending = actions().importLibrary('replace');
    answerFilePicker(JSON.stringify(lib));
    await pending;
    expect(state().deletedPrompts).toBeNull();
    actions().undoResetVariableValues();
    expect(state().variableValues).toEqual({});
    expect(storedValues()).toEqual({});
    actions().setVariableValue('review', '중점', 'new');
    expect(storedValues()).toEqual({ review: { 중점: 'new' } });
  });

  it('dismisses deletion undo explicitly and invalidates it when its category disappears', async () => {
    await actions().deletePrompt('commit');
    expect(state().deletedPrompts).not.toBeNull();
    actions().dismissDeletedPrompts();
    expect(state().deletedPrompts).toBeNull();
    await actions().deletePrompt('review');
    expect(state().deletedPrompts).not.toBeNull();
    expect(await actions().deleteCategory('cat-code', 'cat-write')).toBe(true);
    expect(state().deletedPrompts).toBeNull();
  });

  it('restores a deleted sample input only to this session', async () => {
    actions().setSessionVariableValue('review', '코드', 'sample text');
    actions().setVariableValue('review', '중점', 'remembered');
    expect(await actions().deletePrompt('review')).toBe(true);
    expect(await actions().undoDelete()).toBe(true);
    expect(state().variableValues.review).toEqual({ 중점: 'remembered', 코드: 'sample text' });
    expect(storedValues()).toEqual({ review: { 중점: 'remembered' } });
    actions().setVariableValue('review', '코드', 'edited sample');
    actions().setVariableValue('review', '언어', 'Go');
    expect(storedValues()).toEqual({ review: { 중점: 'remembered', 언어: 'Go' } });
  });

  it('forgets old local inputs and undo histories when another window replaces the library', async () => {
    const lib = fixture();
    lib.prompts[0].variables[2].rememberLastInput = false;
    await setup(lib);
    actions().setVariableValue('review', '코드', 'old private input');
    actions().setVariableValue('commit', 'diff', 'old remembered input');
    actions().resetVariableValues('commit');
    await actions().deletePrompt('blog');
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(lib));
    writePeerValues({});
    window.dispatchEvent(new StorageEvent('storage', { key: 'promptbox.input-reset.v1', newValue: 'new library' }));
    expect(state().deletedPrompts).toBeNull();
    expect(state().variableValues).toEqual({});
    actions().undoResetVariableValues();
    expect(state().variableValues).toEqual({});
    await vi.waitFor(() => expect(findPrompt('blog')).toBeDefined());
    actions().setVariableValue('commit', 'diff', 'new');
    expect(state().variableValues).toEqual({ commit: { diff: 'new' } });
    expect(storedValues()).toEqual({ commit: { diff: 'new' } });
  });
});

describe('copyFilledPrompt', () => {
  it('copies the filled prompt, records the use and shows the detail toast', async () => {
    actions().setVariableValue('review', '중점', '에러 처리');
    actions().setVariableValue('review', '코드', 'const a = 1;');
    const before = Date.now();

    await expect(actions().copyFilledPrompt('review', undefined, { allowEmpty: true })).resolves.toBe(true);

    expect(clipboard.writeText).toHaveBeenCalledWith('TypeScript 코드를 리뷰해줘. 특히 에러 처리을 봐줘.\nconst a = 1;');
    expect(state().toast).toMatchObject({
      severity: 'success',
      title: '복사했어요',
      message: '변수 3개를 채운 프롬프트가 클립보드에 있어요.',
      placement: 'detail',
    });
    const review = findPrompt('review')!;
    expect(review.useCount).toBe(24);
    expect(review.lastUsedAt).toBeGreaterThanOrEqual(before);
  });

  it('fills system variables on use and accepts a successfully read empty clipboard', async () => {
    const library = fixture();
    library.prompts.push(prompt('summary', { title: '요약', template: '{{@오늘}} 요약: {{@클립보드}}' }));
    await setup(library);
    clipboard.readText.mockResolvedValueOnce('복사해 둔 글');
    await expect(actions().copyFilledPrompt('summary')).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenLastCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2} 요약: 복사해 둔 글$/));
    // Shown, not used: the clipboard is only named and never read.
    expect(actions().getFilledText('summary')).toMatch(/요약: ‹클립보드›$/);
    // No input variables, so nothing is reported as empty.
    expect(state().toast).toMatchObject({ severity: 'success', message: '‘요약’ — 프롬프트가 클립보드에 있어요.' });

    clipboard.readText.mockResolvedValueOnce('');
    await expect(actions().copyFilledPrompt('summary')).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenLastCalledWith(expect.stringMatching(/ 요약: $/));
    // A prompt without `{{@클립보드}}` never reads the clipboard.
    clipboard.readText.mockClear();
    await actions().copyFilledPrompt('regex');
    expect(clipboard.readText).not.toHaveBeenCalled();
  });

  it('aborts copy, paste and AI handoff without side effects after a clipboard read failure', async () => {
    const library = fixture();
    library.prompts[0].template = '{{@클립보드}}';
    await setup(library);
    const record = vi.spyOn(backend, 'recordPromptUse');
    const open = vi.spyOn(window, 'open');
    clipboard.readText.mockRejectedValue(new Error('denied'));
    for (const run of [
      () => actions().copyFilledPrompt('review', undefined, { allowEmpty: true }),
      () => actions().pasteFilledPrompt('review', { allowEmpty: true }),
    ]) {
      expect(await run()).toBe(false);
      expect(state().toast).toMatchObject({ severity: 'critical', title: '클립보드 변수를 채우지 못했어요',
        message: '클립보드를 읽지 못해 실행을 멈췄어요. 다시 시도해 주세요.' });
    }
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(win.pasteToPreviousApp).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['paste', 'copy'])('does not overwrite a new Quick session clipboard during an old %s read', async action => {
    win.kind = 'quick';
    const library = fixture();
    library.prompts[0].template = '{{@클립보드}}';
    await setup(library);
    const record = vi.spyOn(backend, 'recordPromptUse');
    const wait = gate();
    clipboard.readText.mockImplementationOnce(async () => { await wait.promise; return 'old'; });
    win.handlers.quickShown!({ targetTitle: 'first', generation: 1 });
    const pending = action === 'copy' ? actions().copyFilledPrompt('review', 'quick') : actions().pasteFilledPrompt('review', { allowEmpty: true });
    win.handlers.quickShown!({ targetTitle: 'new', generation: 2 });
    wait.release();
    expect(await pending).toBe(false);
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(win.pasteToPreviousApp).not.toHaveBeenCalled();
    expect(win.hideQuickWindow).not.toHaveBeenCalled();
  });

  it('hides only the captured Quick generation after a copy-only write', async () => {
    win.kind = 'quick';
    await setup();
    win.handlers.quickShown!({ targetTitle: 'A', generation: 1 });
    const wait = gate();
    clipboard.writeText.mockImplementationOnce(() => wait.promise);
    const pending = actions().copyFilledPrompt('regex', 'quick');
    await vi.waitFor(() => expect(clipboard.writeText).toHaveBeenCalledOnce());
    win.handlers.quickShown!({ targetTitle: 'B', generation: 2 });
    wait.release();
    expect(await pending).toBe(false);
    expect(win.hideQuickWindow).not.toHaveBeenCalled();
    expect(findPrompt('regex')!.useCount).toBe(1);
    expect(await actions().copyFilledPrompt('regex', 'quick')).toBe(true);
    expect(win.hideQuickWindow).toHaveBeenCalledExactlyOnceWith(2);
    expect(win.pasteToPreviousApp).not.toHaveBeenCalled();
  });

  it('says so when the prompt has no variables', async () => {
    actions().selectPrompt('regex');
    await actions().copyFilledPrompt('regex');
    expect(clipboard.writeText).toHaveBeenCalledWith('정규식을 만들어줘');
    expect(state().toast).toMatchObject({
      severity: 'success',
      message: '프롬프트가 클립보드에 있어요.',
      placement: 'detail',
    });
  });

  it('ignores a second copy of the same prompt while the first one is still running', async () => {
    const first = actions().copyFilledPrompt('review', undefined, { allowEmpty: true });
    const second = actions().copyFilledPrompt('review', undefined, { allowEmpty: true }); // double click / held Ctrl+Enter
    expect(second).toBe(first);
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(findPrompt('review')!.useCount).toBe(24);

    await actions().copyFilledPrompt('review', undefined, { allowEmpty: true }); // finished: the next copy counts again
    expect(clipboard.writeText).toHaveBeenCalledTimes(2);
    expect(findPrompt('review')!.useCount).toBe(25);
  });

  it('shows the copy toast globally when another prompt got selected meanwhile (Ctrl+Enter, then ↓)', async () => {
    const done = actions().copyFilledPrompt('review', undefined, { allowEmpty: true });
    actions().moveSelection(1);
    await done;
    expect(state().selectedPromptId).toBe('commit');
    expect(state().toast).toMatchObject({ severity: 'caution', title: '복사했어요', placement: 'global' });
    expect(state().toast?.message).toBe('‘코드 리뷰’ — 비어 있는 변수: 중점, 코드');
  });

  it('never puts the copy toast on the card of a prompt that was not copied', async () => {
    expect(state().selectedPromptId).toBe('review');
    await actions().copyFilledPrompt('regex');
    expect(state().toast).toMatchObject({
      severity: 'success',
      message: '‘정규식 만들기’ — 프롬프트가 클립보드에 있어요.',
      placement: 'global',
    });
  });

  it('warns about empty variables', async () => {
    await actions().copyFilledPrompt('review', undefined, { allowEmpty: true });
    expect(state().toast).toMatchObject({
      severity: 'caution',
      title: '복사했어요',
      message: '비어 있는 변수: 중점, 코드',
      placement: 'detail',
    });
  });

  it('shows a critical global toast when the clipboard fails', async () => {
    // Clipboard API refused and no execCommand fallback in jsdom: the api reports its Korean error.
    clipboard.writeText.mockRejectedValueOnce(new Error('NotAllowedError'));
    await expect(actions().copyFilledPrompt('regex')).resolves.toBe(false);
    expect(state().toast).toMatchObject({
      severity: 'critical',
      message: '클립보드에 복사하지 못했어요.',
      placement: 'global',
    });
    expect(findPrompt('regex')!.useCount).toBe(0);
  });

  it('drops the detail toast when another prompt is selected', async () => {
    actions().selectPrompt('regex');
    await actions().copyFilledPrompt('regex');
    expect(state().toast?.placement).toBe('detail');
    actions().selectPrompt('blog');
    expect(state().toast).toBeNull();
  });
});

describe('prompts', () => {
  it('toggles a favourite and persists it', async () => {
    await actions().toggleFavorite('commit');
    expect(findPrompt('commit')!.favorite).toBe(true);
    expect(store.selectCounts(state()).favorites).toBe(3);
    expect((await api.loadLibrary()).prompts.find((p) => p.id === 'commit')!.favorite).toBe(true);

    await actions().toggleFavorite('commit');
    expect(findPrompt('commit')!.favorite).toBe(false);
  });

  it('sends the latest intent when the star is clicked again before the first call returns', async () => {
    const setFavorite = vi.spyOn(backend, 'setFavorite');
    const first = actions().toggleFavorite('commit'); // false → true
    const second = actions().toggleFavorite('commit'); // and back to false
    await Promise.all([first, second]);
    expect(setFavorite.mock.calls.map(([, favorite]) => favorite)).toEqual([true, false]);
    expect(findPrompt('commit')!.favorite).toBe(false);
    expect((await api.loadLibrary()).prompts.find((p) => p.id === 'commit')!.favorite).toBe(false);

    // Three quick clicks end up starred, with one call per change of mind at most.
    setFavorite.mockClear();
    await Promise.all([
      actions().toggleFavorite('commit'),
      actions().toggleFavorite('commit'),
      actions().toggleFavorite('commit'),
    ]);
    expect(setFavorite.mock.calls.map(([, favorite]) => favorite)).toEqual([true]);
    expect(findPrompt('commit')!.favorite).toBe(true);
  });

  it('saves a new prompt, closes the editor and reveals it', async () => {
    actions().setView({ kind: 'favorites', categoryId: null });
    actions().openCreatePrompt();
    expect(state().editor).toEqual({ open: true, mode: 'create', categoryId: null });

    const saved = await actions().savePrompt(prompt('new', { title: '번역 다듬기', categoryId: 'cat-translate' }));

    expect(saved?.title).toBe('번역 다듬기');
    expect(state().editor).toEqual({ open: false });
    expect(state().selectedPromptId).toBe(saved!.id);
    expect(state().view).toEqual({ kind: 'category', categoryId: 'cat-translate' });
    expect(visibleIds()).toContain(saved!.id);
  });

  it('opens the editor for the current category', () => {
    actions().setView({ kind: 'category', categoryId: 'cat-write' });
    actions().openCreatePrompt();
    expect(state().editor).toEqual({ open: true, mode: 'create', categoryId: 'cat-write' });
    actions().closeEditor();
    actions().openEditPrompt('blog');
    expect(state().editor).toEqual({ open: true, mode: 'edit', promptId: 'blog' });
  });

  it('reports a rejected save as a critical toast and returns null', async () => {
    actions().openEditPrompt('regex');
    const result = await actions().savePrompt({ ...findPrompt('regex')!, title: '   ' });
    expect(result).toBeNull();
    expect(state().toast).toMatchObject({ severity: 'critical', placement: 'global', message: '제목을 입력하세요.' });
    expect(state().editor).toEqual({ open: true, mode: 'edit', promptId: 'regex' });
  });

  it('deletes a prompt and selects its neighbour: the next one, else the previous one', async () => {
    actions().setVariableValue('commit', 'diff', 'x');
    actions().selectPrompt('commit');
    await expect(actions().deletePrompt('commit')).resolves.toBe(true);
    expect(visibleIds()).toEqual(['review', 'blog', 'thanks', 'regex']);
    expect(state().selectedPromptId).toBe('blog');
    expect(state().variableValues.commit).toBeUndefined();

    actions().selectPrompt('regex'); // the last one
    await actions().deletePrompt('regex');
    expect(state().selectedPromptId).toBe('thanks');
  });

  it('duplicates a prompt and selects the copy', async () => {
    const copy = await actions().duplicatePrompt('blog');
    expect(copy?.title).toBe('블로그 초안 (사본)');
    expect(state().selectedPromptId).toBe(copy!.id);
    expect(visibleIds()).toContain(copy!.id);
  });

  it('undoes a batch with saved metadata and filled values, even after another toast', async () => {
    actions().setVariableValue('review', '언어', 'Rust');
    const before = findPrompt('review');
    expect(await actions().bulkPrompts(['review', 'commit'], { kind: 'delete' })).toBe(true);
    expect(findPrompt('review')).toBeUndefined();
    expect(state().variableValues.review).toBeUndefined();
    actions().showToast({ severity: 'success', title: '다른 작업' });
    expect(await actions().undoDelete()).toBe(true);
    expect(findPrompt('review')).toEqual(before);
    expect(state().variableValues.review).toEqual({ 언어: 'Rust' });
    expect(state().deletedPrompts).toBeNull();
    expect(storedValues().review).toEqual({ 언어: 'Rust' });
  });

  it('keeps undo available after save failure and refuses an overlapping undo', async () => {
    await actions().deletePrompt('review');
    const restore = vi.spyOn(backend, 'restorePrompts').mockRejectedValueOnce(new Error('disk full'));
    expect(await actions().undoDelete()).toBe(false);
    expect(state().deletedPrompts?.prompts[0].id).toBe('review');
    expect(state().deletionBusy).toBe(false);
    const running = actions().undoDelete();
    expect(await actions().undoDelete()).toBe(false);
    expect(await running).toBe(true);
    expect(restore).toHaveBeenCalledTimes(2);
  });

  it('retains the previous undo on a rejected delete and only replaces it on successful deletion', async () => {
    await actions().deletePrompt('review');
    expect(await actions().deletePrompt('missing')).toBe(false);
    expect(state().deletedPrompts?.prompts[0].id).toBe('review');
    await actions().deletePrompt('commit');
    await actions().undoDelete();
    expect(findPrompt('review')).toBeUndefined();
    expect(findPrompt('commit')).toBeDefined();
  });

  it('takes the undo snapshot from the latest backend contents, and never overwrites a re-created item', async () => {
    const latest = await backend.upsertPrompt({ ...findPrompt('review')!, title: '다른 창에서 바뀐 제목' });
    await actions().deletePrompt('review');
    expect(state().deletedPrompts?.prompts[0]).toEqual(latest);
    await backend.upsertPrompt({ ...latest, title: '현재 유지해야 할 내용' });
    expect(await actions().undoDelete()).toBe(false);
    expect((await backend.loadLibrary()).prompts.find((p) => p.id === 'review')?.title).toBe('현재 유지해야 할 내용');
  });

  it('restores filled values for imported ids that also name Object prototype properties', async () => {
    await actions().savePrompt({ ...findPrompt('review')!, id: '__proto__' });
    actions().setVariableValue('__proto__', '언어', 'Rust');
    await actions().deletePrompt('__proto__');
    await actions().undoDelete();
    expect(Object.prototype.hasOwnProperty.call(state().variableValues, '__proto__')).toBe(true);
    expect(state().variableValues.__proto__).toEqual({ 언어: 'Rust' });
  });

  it('does not replace newer library state when delete/undo responses arrive late', async () => {
    let releaseDelete!: () => void;
    const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve; });
    const originalDelete = api.deletePrompts;
    vi.spyOn(api, 'deletePrompts').mockImplementationOnce(async (ids) => {
      const result = await originalDelete(ids);
      await deleteGate;
      return result;
    });
    const deleting = actions().deletePrompt('review');
    await actions().savePrompt({ ...findPrompt('blog')!, title: '삭제 응답 전 저장' });
    releaseDelete();
    await deleting;
    expect(findPrompt('blog')?.title).toBe('삭제 응답 전 저장');
    expect(findPrompt('review')).toBeUndefined();

    let releaseRestore!: () => void;
    const restoreGate = new Promise<void>((resolve) => { releaseRestore = resolve; });
    const originalRestore = api.restorePrompts;
    vi.spyOn(api, 'restorePrompts').mockImplementationOnce(async (prompts) => {
      const result = await originalRestore(prompts);
      await restoreGate;
      return result;
    });
    const restoring = actions().undoDelete();
    await actions().savePrompt({ ...findPrompt('blog')!, title: '복구 응답 전 저장' });
    releaseRestore();
    await restoring;
    expect(findPrompt('blog')?.title).toBe('복구 응답 전 저장');
    expect(findPrompt('review')).toBeDefined();
  });
});

describe('categories', () => {
  it('sorts categories by order', () => {
    expect(store.selectCategories(state()).map((c) => c.id)).toEqual(['cat-code', 'cat-write', 'cat-translate']);
    expect(store.selectCategory(state(), 'cat-write')?.name).toBe('글쓰기');
    expect(store.selectCategory(state(), 'nope')).toBeNull();
  });

  it('adds a category', async () => {
    const saved = await actions().saveCategory({ id: 'cat-new', name: '마케팅', icon: 'megaphone', order: 3 });
    expect(saved?.id).toBe('cat-new');
    expect(store.selectCategories(state()).map((c) => c.name)).toEqual(['코딩', '글쓰기', '번역', '마케팅']);
  });

  it('rejects a duplicate category name with a toast', async () => {
    const saved = await actions().saveCategory({ id: 'cat-dup', name: '코딩', icon: 'code', order: 3 });
    expect(saved).toBeNull();
    expect(state().toast).toMatchObject({ severity: 'critical', message: '같은 이름의 카테고리가 이미 있어요.' });
  });

  it('deletes a category, moving its prompts and leaving its view', async () => {
    actions().setView({ kind: 'category', categoryId: 'cat-code' });
    actions().openDialog('category-delete', 'cat-code');

    await expect(actions().deleteCategory('cat-code', 'cat-write')).resolves.toBe(true);

    expect(store.selectCategories(state()).map((c) => c.id)).toEqual(['cat-write', 'cat-translate']);
    expect(findPrompt('review')!.categoryId).toBe('cat-write');
    expect(state().view).toEqual({ kind: 'category', categoryId: 'cat-write' });
    expect(store.selectCounts(state()).byCategory['cat-write']).toBe(5);
    expect(state().dialog).toEqual({ kind: null, targetId: null });
  });

  it('refuses to delete the last category', async () => {
    const library = fixture();
    library.categories = [category('cat-code', '코딩', 0)];
    library.prompts = [prompt('only')];
    await setup(library);
    await expect(actions().deleteCategory('cat-code', 'cat-code')).resolves.toBe(false);
    expect(state().toast?.severity).toBe('critical');
    expect(store.selectCategories(state())).toHaveLength(1);
  });

  it('moves a category by swapping it with its neighbour', async () => {
    await actions().moveCategory('cat-write', -1);
    expect(store.selectCategories(state()).map((c) => c.id)).toEqual(['cat-write', 'cat-code', 'cat-translate']);
    await actions().moveCategory('cat-write', -1);
    await actions().moveCategory('cat-translate', 1);
    expect(store.selectCategories(state()).map((c) => c.id)).toEqual(['cat-write', 'cat-code', 'cat-translate']);
    await actions().moveCategory('cat-code', 1);
    expect(store.selectCategories(state()).map((c) => c.id)).toEqual(['cat-write', 'cat-translate', 'cat-code']);
  });
});

describe('import and export', () => {
  it.each([
    ['duplicatePrompt', () => actions().duplicatePrompt('regex')],
    ['reorderCategories', () => actions().moveCategory('cat-code', 1)],
    ['pickExportPath', () => actions().exportLibrary()],
    ['pickImportPath', () => actions().importLibrary('merge')],
    ['restoreAutoBackup', () => actions().restoreAutoBackup()],
    ['clearAllRevisions', () => actions().clearAllRevisions()],
  ] as const)('coalesces concurrent %s requests and unlocks after a failure', async (method, run) => {
    const request = vi.spyOn(api, method).mockRejectedValue(new Error('test failure'));
    await Promise.all([run(), run()]);
    expect(request).toHaveBeenCalledOnce();
    await run();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('replaces the library from a picked file', async () => {
    const backup = fixture();
    backup.categories = [category('cat-x', '가져온 카테고리', 0)];
    backup.prompts = [prompt('imported', { title: '가져온 프롬프트', categoryId: 'cat-x' })];
    actions().setView({ kind: 'category', categoryId: 'cat-code' });

    const done = actions().importLibrary('replace');
    answerFilePicker(JSON.stringify(backup));
    await done;

    expect(state().library?.prompts.map((p) => p.id)).toEqual(['imported']);
    expect(state().view).toEqual({ kind: 'all', categoryId: null });
    expect(state().selectedPromptId).toBe('imported');
    expect(state().toast).toMatchObject({ severity: 'success', title: '가져왔어요', placement: 'global' });
  });

  it('merges a picked file into the library', async () => {
    const backup = fixture();
    backup.prompts = [prompt('extra', { title: '추가 프롬프트', categoryId: 'cat-write' })];

    const done = actions().importLibrary('merge');
    answerFilePicker(JSON.stringify(backup));
    await done;

    expect(state().library?.prompts).toHaveLength(6);
    expect(store.selectCounts(state()).byCategory['cat-write']).toBe(3);
  });

  it('reports an unreadable file', async () => {
    const done = actions().importLibrary('merge');
    answerFilePicker('{ not json');
    await done;
    expect(state().toast).toMatchObject({ severity: 'critical', title: '가져오지 못했어요' });
    expect(state().library?.prompts).toHaveLength(5);
  });

  it('does nothing when the file picker is cancelled', async () => {
    const done = actions().importLibrary('merge');
    answerFilePicker(null);
    await done;
    expect(state().toast).toBeNull();
    expect(state().library?.prompts).toHaveLength(5);
  });

  it('exports the library', async () => {
    const createObjectURL = vi.fn(() => 'blob:promptbox');
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    await actions().exportLibrary();

    expect(createObjectURL).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    expect(state().toast).toMatchObject({
      severity: 'success',
      title: '내보냈어요',
      message: '프롬프트 5개를 파일로 저장했어요.',
    });
    click.mockRestore();
  });
});

describe('settings and theme', () => {
  it('sends the changed fields alongside backwards-compatible full settings over native IPC', async () => {
    const previous = state().library!.settings;
    const invoke = vi.fn(async (command: string, args?: { patch?: Partial<typeof previous> }) => {
      if (command === 'update_settings') return { ...previous, autoPaste: false, ...args?.patch };
      return state().storeStatus;
    });
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    try {
      expect((await store.saveSettings({ dockLeft: true })).ok).toBe(true);
      expect(invoke.mock.calls.find(([command]) => command === 'update_settings')?.[1]).toEqual({
        settings: { ...previous, dockLeft: true }, patch: { dockLeft: true },
      });
      expect(state().library!.settings).toMatchObject({ autoPaste: false, dockLeft: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a peer’s auto-paste change when a stale dock saves its position', async () => {
    const previous = state().library!.settings;
    await backend.updateSettings({ autoPaste: false, dockPinned: false });
    const save = vi.spyOn(api, 'updateSettings');
    expect((await store.saveSettings({ dockLeft: true })).ok).toBe(true);
    expect(save).toHaveBeenCalledWith({ ...previous, dockLeft: true }, { dockLeft: true });
    expect((await api.loadLibrary()).settings).toMatchObject({ autoPaste: false, dockLeft: true, dockPinned: false });
    expect(state().library!.settings.autoPaste).toBe(false);
  });

  it('applies the theme from the loaded settings', async () => {
    const library = fixture();
    library.settings.theme = 'dark';
    await setup(library);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('switches <html data-theme> when the theme setting changes', async () => {
    const settings = state().library!.settings;
    await expect(actions().updateSettings({ ...settings, theme: 'light' })).resolves.toBe(true);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(state().library!.settings.theme).toBe('light');

    await actions().updateSettings({ ...settings, theme: 'system' });
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('queues settings saves, so a quick second change does not undo the first', async () => {
    const theme = store.saveSettings({ theme: 'dark' });
    const tray = store.saveSettings({ closeToTray: false });
    await expect(Promise.all([theme, tray])).resolves.toMatchObject([{ ok: true }, { ok: true }]);
    expect(state().library!.settings).toMatchObject({ theme: 'dark', closeToTray: false });
    expect((await api.loadLibrary()).settings).toMatchObject({ theme: 'dark', closeToTray: false });
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('re-reads the store status after every settings save (the shortcut registration error)', async () => {
    const getStoreStatus = vi.spyOn(backend, 'getStoreStatus');
    getStoreStatus.mockResolvedValueOnce({ mode: 'normal', message: '', preservedFiles: [], shortcutError: SHORTCUT_ERROR });
    await store.saveSettings({ globalShortcut: 'Alt+Shift+K' });
    expect(getStoreStatus).toHaveBeenCalledTimes(1);
    expect(state().storeStatus?.shortcutError).toBe(SHORTCUT_ERROR);

    await actions().updateSettings({ ...state().library!.settings, globalShortcut: 'Alt+Shift+J' });
    expect(getStoreStatus).toHaveBeenCalledTimes(2);
    expect(state().storeStatus?.shortcutError).toBe('');
  });
});

describe('toasts and dialogs', () => {
  it('auto-dismisses success after 5 s and keeps critical until dismissed', () => {
    vi.useFakeTimers();
    actions().showToast({ severity: 'success', title: '완료' });
    expect(state().toast).toMatchObject({ severity: 'success', title: '완료', placement: 'global' });
    vi.advanceTimersByTime(4999);
    expect(state().toast).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(state().toast).toBeNull();

    actions().showToast({ severity: 'critical', title: '실패', message: '이유' });
    vi.advanceTimersByTime(7999);
    expect(state().toast?.title).toBe('실패');
    vi.advanceTimersByTime(60000);
    expect(state().toast?.title).toBe('실패');
    actions().dismissToast();
    expect(state().toast).toBeNull();
  });

  it('dismisses a toast and opens/closes dialogs', () => {
    actions().showToast({ severity: 'informational', title: '알림' });
    actions().dismissToast();
    expect(state().toast).toBeNull();

    actions().openDialog('settings');
    expect(state().dialog).toEqual({ kind: 'settings', targetId: null });
    actions().closeDialog();
    expect(state().dialog).toEqual({ kind: null, targetId: null });
  });

  it('counts search focus requests', () => {
    const before = state().searchFocusTick;
    actions().requestSearchFocus();
    expect(state().searchFocusTick).toBe(before + 1);
  });
});

describe('useAppState', () => {
  it('keeps returning the cached selection while it is shallow-equal', async () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return store.useAppState((s) => store.selectVisiblePrompts(s).filter((p) => p.favorite));
    });
    const first = result.current;
    const rendersAfterMount = renders;
    expect(first.map((p) => p.id)).toEqual(['review', 'blog']);

    act(() => actions().requestSearchFocus());
    expect(result.current).toBe(first);
    expect(renders).toBe(rendersAfterMount);

    await act(() => actions().toggleFavorite('commit'));
    expect(result.current.map((p) => p.id)).toEqual(['review', 'commit', 'blog']);
  });

  it('returns a stable actions object', () => {
    expect(store.useActions()).toBe(store.useActions());
  });
});

// ------------------------------------------------------------------- v2

function tagged(): Library {
  const library = fixture();
  const tags: Record<string, string[]> = {
    review: ['리뷰', '코드'],
    commit: ['코드', 'Git'],
    regex: ['코드', 'git'], // same tag as 'Git' on another prompt
    blog: ['초안', '리뷰'],
    thanks: ['메일'],
  };
  library.prompts = library.prompts.map((p) => ({ ...p, tags: tags[p.id] }));
  return library;
}

describe('withVariables and tag views', () => {
  it('lists prompts with variables in the 변수 있음 view', () => {
    actions().setView({ kind: 'withVariables', categoryId: null });
    expect(visibleIds()).toEqual(['review', 'commit', 'blog']);
    expect(store.selectViewTitle(state())).toBe('변수 있음');
    expect(store.selectCounts(state()).withVariables).toBe(3);
  });

  it('counts tags, most used first, ties in Korean order (Hangul before Latin), case-insensitively merged', async () => {
    await setup(tagged());
    expect(store.selectTags(state())).toEqual([
      { tag: '코드', count: 3 },
      { tag: '리뷰', count: 2 },
      { tag: 'Git', count: 2 },
      { tag: '메일', count: 1 },
      { tag: '초안', count: 1 },
    ]);
  });

  it('memoises the tag list per prompt list', async () => {
    await setup(tagged());
    const tags = store.selectTags(state());
    expect(store.selectTags(state())).toBe(tags);
    await store.saveSettings({ theme: 'dark' }); // a new library object, same prompts
    expect(store.selectTags(state())).toBe(tags);
    await actions().toggleFavorite('thanks');
    expect(store.selectTags(state())).not.toBe(tags);
    expect(store.selectTags(state())).toEqual(tags);
  });

  it('shows the prompts of one tag, titled #tag', async () => {
    await setup(tagged());
    actions().setQuery('메일');
    actions().setView({ kind: 'tag', categoryId: 'ignored', tag: ' #git ' });
    expect(state().view).toEqual({ kind: 'tag', categoryId: null, tag: 'git' });
    expect(state().query).toBe('');
    expect(visibleIds()).toEqual(['commit', 'regex']);
    expect(store.selectViewTitle(state())).toBe('#git');
  });

  it('falls back to 전체 for a tag nobody carries, now or after the last one loses it', async () => {
    await setup(tagged());
    actions().setView({ kind: 'tag', categoryId: null, tag: '없는 태그' });
    expect(state().view).toEqual({ kind: 'all', categoryId: null });
    actions().setView({ kind: 'tag', categoryId: null, tag: '' });
    expect(state().view.kind).toBe('all');

    actions().setView({ kind: 'tag', categoryId: null, tag: '메일' });
    expect(visibleIds()).toEqual(['thanks']);
    await actions().savePrompt({ ...findPrompt('thanks')!, tags: [] });
    expect(state().view).toEqual({ kind: 'all', categoryId: null });
    expect(state().selectedPromptId).toBe('thanks');
  });
});

describe('copyRawPrompt', () => {
  it('copies the template as written, records the use and shows the detail toast', async () => {
    actions().setVariableValue('review', '중점', '에러 처리');
    await expect(actions().copyRawPrompt('review')).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith('{{언어}} 코드를 리뷰해줘. 특히 {{중점}}을 봐줘.\n{{코드}}');
    expect(findPrompt('review')!.useCount).toBe(24);
    expect(state().toast).toMatchObject({
      severity: 'success',
      title: '복사했어요',
      message: '변수 3개를 채우지 않은 템플릿이 클립보드에 있어요.',
      placement: 'detail',
    });
  });

  it('runs once per prompt at a time, independently of a filled copy', async () => {
    const first = actions().copyRawPrompt('review');
    expect(actions().copyRawPrompt('review')).toBe(first);
    expect(actions().copyFilledPrompt('review', undefined, { allowEmpty: true })).not.toBe(first);
    await first;
    expect(clipboard.writeText).toHaveBeenCalledTimes(2);
  });
});

describe('hideAfterCopy', () => {
  it('leaves the library window open by default', async () => {
    expect(state().library!.settings).toMatchObject({ hideAfterCopy: false, autoPaste: true });
    await actions().copyFilledPrompt('regex');
    expect(win.hideMainWindow).not.toHaveBeenCalled();
  });

  it('hides the library window after a successful copy, filled or raw', async () => {
    await store.saveSettings({ hideAfterCopy: true });
    await actions().copyFilledPrompt('regex');
    await actions().copyRawPrompt('review');
    expect(win.hideMainWindow).toHaveBeenCalledTimes(2);

    clipboard.writeText.mockRejectedValueOnce(new Error('NotAllowedError'));
    await actions().copyFilledPrompt('regex');
    expect(win.hideMainWindow).toHaveBeenCalledTimes(2);
  });

  it('never hides the library window from the quick popup', async () => {
    win.kind = 'quick';
    const library = fixture();
    library.settings.hideAfterCopy = true;
    await setup(library);
    await actions().copyFilledPrompt('regex');
    expect(win.hideMainWindow).not.toHaveBeenCalled();
  });
});

describe('pasteFilledPrompt', () => {
  beforeEach(async () => {
    win.kind = 'quick';
    await setup();
  });

  it('fills, copies, records the use and pastes into the previous app', async () => {
    actions().setVariableValue('commit', 'diff', '+ 한 줄');
    await expect(actions().pasteFilledPrompt('commit')).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith('+ 한 줄를 커밋 메시지로 정리해줘');
    expect(findPrompt('commit')!.useCount).toBe(6);
    expect(win.pasteToPreviousApp).toHaveBeenCalledTimes(1);
    expect(win.hideQuickWindow).not.toHaveBeenCalled();
    expect(state().toast).toBeNull();
  });

  it('only copies and hides the popup when autoPaste is off', async () => {
    await store.saveSettings({ autoPaste: false });
    await expect(actions().pasteFilledPrompt('regex')).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith('정규식을 만들어줘');
    expect(win.pasteToPreviousApp).not.toHaveBeenCalled();
    expect(win.hideQuickWindow).toHaveBeenCalledTimes(1);
  });

  it('dispatches the paste before starting the durable usage write', async () => {
    const record = vi.spyOn(api, 'recordPromptUse');
    win.pasteToPreviousApp.mockImplementationOnce(async () => {
      expect(record).not.toHaveBeenCalled();
    });
    await expect(actions().pasteFilledPrompt('regex')).resolves.toBe(true);
    expect(record).toHaveBeenCalledExactlyOnceWith('regex');
  });

  it('keeps the popup open with a critical toast when the clipboard fails', async () => {
    clipboard.writeText.mockRejectedValueOnce(new Error('NotAllowedError'));
    await expect(actions().pasteFilledPrompt('regex')).resolves.toBe(false);
    expect(state().toast).toMatchObject({ severity: 'critical', title: '붙여넣지 못했어요', message: '클립보드에 복사하지 못했어요.' });
    expect(win.pasteToPreviousApp).not.toHaveBeenCalled();
    expect(findPrompt('regex')!.useCount).toBe(0);
  });

  it('says the text is on the clipboard when pasting fails', async () => {
    win.pasteToPreviousApp.mockRejectedValueOnce(new Error('이전 창을 찾을 수 없어요.'));
    await expect(actions().pasteFilledPrompt('regex')).resolves.toBe(false);
    expect(state().toast).toMatchObject({
      severity: 'critical',
      title: '붙여넣지 못했어요',
      message: '이전 창을 찾을 수 없어요. 프롬프트는 클립보드에 복사해 두었어요.',
    });
    expect(findPrompt('regex')!.useCount).toBe(1);
  });

  it.each([
    '관리자 권한 창에는 자동 붙여넣기를 할 수 없어요. 클립보드에 복사해 두었으니 직접 Ctrl+V로 붙여넣어 주세요.',
    'Automatic paste failed. Press Ctrl + V to paste.',
  ])('keeps existing manual paste guidance verbatim: %s', async reason => {
    win.pasteToPreviousApp.mockRejectedValueOnce(new Error(reason));
    await expect(actions().pasteFilledPrompt('regex')).resolves.toBe(false);
    expect(state().toast).toMatchObject({ severity: 'critical', message: reason });
  });

  it('reports the paste and usage failures in a single toast after a successful copy', async () => {
    const { subscribe } = await import('./core');
    const titles = new Set<string>();
    const unsubscribe = subscribe(() => { if (state().toast) titles.add(state().toast!.title); });
    win.pasteToPreviousApp.mockRejectedValueOnce(new Error('이전 창을 찾을 수 없어요.'));
    const record = vi.spyOn(backend, 'recordPromptUse').mockRejectedValueOnce(new Error('disk full'));
    expect(await actions().pasteFilledPrompt('regex')).toBe(false);
    unsubscribe();
    expect([...titles]).toEqual(['붙여넣지 못했어요']);
    expect(record).toHaveBeenCalledExactlyOnceWith('regex');
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith('정규식을 만들어줘');
    expect(state().toast).toMatchObject({ severity: 'critical', title: '붙여넣지 못했어요',
      message: '이전 창을 찾을 수 없어요. 프롬프트는 클립보드에 복사해 두었어요. 사용 기록을 저장하지 못했어요' });
  });

  it('pastes once while Enter is held', async () => {
    const first = actions().pasteFilledPrompt('regex');
    expect(actions().pasteFilledPrompt('regex')).toBe(first);
    await first;
    expect(win.pasteToPreviousApp).toHaveBeenCalledTimes(1);
  });
});

describe('movePrompt', () => {
  it('moves the latest stored content without restoring stale content from this window', async () => {
    const stale = findPrompt('commit')!;
    await backend.upsertPrompt({ ...stale, template: '다른 창의 새 본문' });
    expect(findPrompt('commit')!.template).toBe(stale.template);
    await expect(actions().movePrompt('commit', 'cat-write')).resolves.toBe(true);
    expect(findPrompt('commit')!).toMatchObject({ categoryId: 'cat-write', template: '다른 창의 새 본문' });
  });
  it('moves a prompt to another category and selects its neighbour in the old view', async () => {
    actions().setView({ kind: 'category', categoryId: 'cat-code' });
    actions().selectPrompt('commit');
    await expect(actions().movePrompt('commit', 'cat-write')).resolves.toBe(true);
    expect(findPrompt('commit')!.categoryId).toBe('cat-write');
    expect((await api.loadLibrary()).prompts.find((p) => p.id === 'commit')!.categoryId).toBe('cat-write');
    expect(visibleIds()).toEqual(['review', 'regex']);
    expect(state().selectedPromptId).toBe('regex');
    expect(state().toast).toMatchObject({
      severity: 'success',
      title: '옮겼어요',
      message: '‘커밋 메시지 작성’ — ‘글쓰기’ 카테고리로 옮겼어요.',
    });
  });

  it('does nothing for the same category and refuses an unknown one', async () => {
    const upsert = vi.spyOn(backend, 'bulkPrompts');
    await expect(actions().movePrompt('commit', 'cat-code')).resolves.toBe(true);
    await expect(actions().movePrompt('commit', 'cat-nope')).resolves.toBe(false);
    await expect(actions().movePrompt('nope', 'cat-write')).resolves.toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('reports a failed move', async () => {
    vi.spyOn(backend, 'bulkPrompts').mockRejectedValueOnce(new Error('저장하지 못했어요: 디스크가 가득 찼어요.'));
    await expect(actions().movePrompt('commit', 'cat-write')).resolves.toBe(false);
    expect(state().toast).toMatchObject({ severity: 'critical', title: '프롬프트를 옮기지 못했어요' });
    expect(findPrompt('commit')!.categoryId).toBe('cat-code');
  });
});

describe('other windows', () => {
  it('honors an opt-out purge even when the values event beats the library update', async () => {
    actions().setVariableValue('review', '코드', '이 창의 입력');
    const review = findPrompt('review')!;
    await backend.upsertPrompt({
      ...review,
      variables: review.variables.map((spec) => spec.name === '코드' ? { ...spec, rememberLastInput: false } : spec),
    });
    localStorage.setItem(VALUE_OPT_OUTS_KEY, JSON.stringify({ review: ['코드'] }));
    writePeerValues({ review: { 언어: 'Rust' } });
    window.dispatchEvent(new StorageEvent('storage', { key: inputs.inputFieldKey('review', '코드') }));
    expect(findPrompt('review')?.variables[2].rememberLastInput).toBeUndefined();
    expect(state().variableValues.review).toEqual({ 언어: 'Rust', 코드: '이 창의 입력' });

    actions().setVariableValue('review', '코드', '라이브러리 갱신 전 입력');
    expect(storedValues().review).toEqual({ 언어: 'Rust' });
    win.handlers.libraryChanged!({ origin: 'quick' });
    await vi.waitFor(() => expect(findPrompt('review')?.variables[2].rememberLastInput).toBe(false));
    expect(state().variableValues.review?.코드).toBe('라이브러리 갱신 전 입력');

    writePeerValues({ review: { 언어: 'Go', 코드: '다른 창의 오래된 입력' } });
    window.dispatchEvent(new StorageEvent('storage', { key: inputs.inputFieldKey('review', '코드') }));
    expect(state().variableValues.review).toEqual({ 언어: 'Go', 코드: '라이브러리 갱신 전 입력' });
    expect(storedValues()).toEqual({ review: { 언어: 'Go' } });

    localStorage.setItem(VALUE_OPT_OUTS_KEY, '{}');
    writePeerValues({ review: { 코드: '다시 기억한 다른 창 입력' } });
    window.dispatchEvent(new StorageEvent('storage', { key: inputs.inputFieldKey('review', '코드') }));
    expect(findPrompt('review')?.variables[2].rememberLastInput).toBe(false);
    expect(state().variableValues.review).toEqual({ 코드: '다시 기억한 다른 창 입력' });
    expect(storedValues()).toEqual({ review: { 코드: '다시 기억한 다른 창 입력' } });
  });

  it('sets windowKind at init and listens once, even when init runs again', async () => {
    expect(state().windowKind).toBe('library');
    await actions().init();
    expect(win.onLibraryChanged).toHaveBeenCalledTimes(1);
    expect(win.onSelectPrompt).toHaveBeenCalledTimes(1);
    expect(win.onQuickShown).not.toHaveBeenCalled();

    win = createWindowApi();
    win.kind = 'quick';
    await setup();
    expect(state().windowKind).toBe('quick');
    expect(win.onQuickShown).toHaveBeenCalledTimes(1);
    expect(win.onSelectPrompt).not.toHaveBeenCalled();
  });

  it('reloads the library when another window changed it, keeping view and selection', async () => {
    actions().setView({ kind: 'favorites', categoryId: null });
    actions().selectPrompt('blog');
    await backend.upsertPrompt({ ...findPrompt('blog')!, title: '블로그 초안 v2' }); // the quick window's backend call
    const load = vi.spyOn(backend, 'loadLibrary');

    win.handlers.libraryChanged!({ origin: 'main' }); // our own change: already applied
    expect(load).not.toHaveBeenCalled();

    win.handlers.libraryChanged!({ origin: 'quick' });
    await vi.waitFor(() => expect(findPrompt('blog')!.title).toBe('블로그 초안 v2'));
    expect(state().view).toEqual({ kind: 'favorites', categoryId: null });
    expect(state().selectedPromptId).toBe('blog');
  });

  it('repairs selection, view and dialogs after a reload', async () => {
    actions().setView({ kind: 'category', categoryId: 'cat-write' });
    actions().selectPrompt('blog');
    actions().openDialog('preview', 'blog');
    await backend.deletePrompt('blog');
    await actions().reloadLibrary();
    expect(state().selectedPromptId).toBe('thanks');
    expect(state().dialog).toEqual({ kind: null, targetId: null });

    await backend.deleteCategory('cat-write', 'cat-code');
    await actions().reloadLibrary();
    expect(state().view).toEqual({ kind: 'all', categoryId: null });
  });

  it('applies a theme chosen in the other window', async () => {
    await backend.updateSettings({ ...state().library!.settings, theme: 'dark' });
    await actions().reloadLibrary();
    expect(state().library!.settings.theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('reloads again when another change arrives during a reload', async () => {
    const load = vi.spyOn(backend, 'loadLibrary');
    const first = actions().reloadLibrary();
    const second = actions().reloadLibrary();
    expect(second).toBe(first);
    await first;
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('reports a failed reload and keeps the library', async () => {
    vi.spyOn(backend, 'loadLibrary').mockRejectedValueOnce(new Error('라이브러리를 읽지 못했어요.'));
    await actions().reloadLibrary();
    expect(state().toast).toMatchObject({ severity: 'critical', title: '라이브러리를 다시 읽지 못했어요' });
    expect(state().library?.prompts).toHaveLength(5);
  });

  it('picks up variable values typed in the other window', () => {
    writePeerValues({ commit: { diff: '다른 창' } });
    window.dispatchEvent(new StorageEvent('storage', { key: inputs.inputFieldKey('review', '코드') }));
    expect(actions().getFilledText('commit')).toBe('다른 창를 커밋 메시지로 정리해줘');
    window.dispatchEvent(new StorageEvent('storage', { key: 'something.else' }));
    expect(state().variableValues).toEqual({ commit: { diff: '다른 창' } });
  });

  it('library window: shows the prompt the quick popup asked for', () => {
    actions().setView({ kind: 'favorites', categoryId: null });
    actions().setOnlyWithVariables(true);
    actions().setQuery('리뷰');
    win.handlers.selectPrompt!({ promptId: 'regex' });
    expect(state()).toMatchObject({
      view: { kind: 'all', categoryId: null },
      query: '',
      onlyWithVariables: false,
      selectedPromptId: 'regex',
    });

    win.handlers.selectPrompt!({ promptId: null });
    expect(state().selectedPromptId).toBe('regex');
  });

  it('quick popup: every show starts fresh on the most recent prompt with the search focused', async () => {
    win.kind = 'quick';
    await setup();
    actions().setView({ kind: 'category', categoryId: 'cat-write' });
    actions().setSort('name');
    actions().setQuery('감사');
    actions().showToast({ severity: 'critical', title: '지난번 오류' });
    const tick = state().searchFocusTick;

    win.handlers.quickShown!({ targetTitle: '제목 없음 - 메모장' });

    expect(state()).toMatchObject({
      pasteTargetTitle: '제목 없음 - 메모장',
      query: '',
      view: { kind: 'all', categoryId: null },
      sort: 'recent',
      selectedPromptId: 'review',
      toast: { severity: 'critical', title: '지난번 오류' },
      searchFocusTick: tick + 1,
    });

    actions().selectPrompt('thanks');
    actions().dismissToast();
    win.handlers.quickShown!({ targetTitle: '' });
    expect(state().selectedPromptId).toBe('review');
    expect(state().toast).toBeNull();
  });

  it('quick popup: no startup toast about the global shortcut', async () => {
    win.kind = 'quick';
    await setup(fixture(), {}, (b) => {
      vi.spyOn(b, 'getStoreStatus').mockResolvedValue({
        mode: 'normal',
        message: '',
        preservedFiles: [],
        shortcutError: SHORTCUT_ERROR,
      });
    });
    expect(state().toast).toBeNull();
    expect(state().storeStatus?.shortcutError).toBe(SHORTCUT_ERROR);
  });

  it('opens the library window, hides the popup and quits through the backend', async () => {
    await actions().openLibraryWindow('commit');
    await actions().openLibraryWindow();
    await actions().hideQuickWindow();
    await actions().quitApp();
    expect(win.showLibraryWindow.mock.calls).toEqual([['commit'], [null]]);
    expect(win.hideQuickWindow).toHaveBeenCalledTimes(1);
    expect(win.quitApp).toHaveBeenCalledTimes(1);

    win.quitApp.mockRejectedValueOnce(new Error('끝낼 수 없어요.'));
    await actions().quitApp();
    expect(state().toast).toMatchObject({ severity: 'critical', title: '프롬프트박스를 끝내지 못했어요', message: '끝낼 수 없어요.' });
  });
});
