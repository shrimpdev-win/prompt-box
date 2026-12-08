import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CATALOG_REVISION } from './catalogMetadata';
import seedJson from './seed-data.json';
import {
  BROWSER_DOWNLOAD_PATH,
  IMPORT_LIMITS,
  MockBackend,
  STORAGE_KEY,
  STORE_MESSAGES,
  installTestLibraryLock,
  registerBrowserFile,
  resetMockBackend,
  withBrowserLibrary,
  type MockBackendOptions,
  type StorageLike,
} from './mockBackend';
import { DEFAULT_SETTINGS, type Category, type Library, type Prompt, type Settings, type VariableSpec } from './types';

const seedLibrary = seedJson as unknown as Library;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function makePrompt(overrides: Partial<Prompt> = {}): Prompt {
  return {
    id: 'p-new',
    title: '새 프롬프트',
    description: '',
    usageNote: '',
    categoryId: 'cat-a',
    tags: [],
    template: '{{text}}를 요약해 줘',
    variables: [{ name: 'text', kind: 'multiline', options: [], defaultValue: '', description: '' }],
    favorite: false,
    useCount: 0,
    lastUsedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

const fixture: Library = {
  version: 1,
  categories: [
    { id: 'cat-a', name: '글쓰기', icon: 'pen', order: 0 },
    { id: 'cat-b', name: 'Coding', icon: 'code', order: 1 },
  ],
  prompts: [
    makePrompt({
      id: 'p1',
      title: '요약',
      tags: ['요약'],
      useCount: 3,
      lastUsedAt: 500,
      createdAt: 1,
      updatedAt: 1,
    }),
    makePrompt({
      id: 'p2',
      title: '코드 리뷰',
      categoryId: 'cat-b',
      template: '{{code}} 리뷰',
      variables: [{ name: 'code', kind: 'multiline', options: [], defaultValue: '', description: '' }],
      favorite: true,
      createdAt: 2,
      updatedAt: 2,
    }),
  ],
  settings: { ...DEFAULT_SETTINGS },
};

let clock = 1_000_000;
const now = () => clock;

function backend(options: MockBackendOptions = {}): MockBackend {
  return new MockBackend({ seed: fixture, now, ...options });
}

async function errorOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  }
  throw new Error('expected the call to fail');
}

function storedLibrary(): Library {
  const raw = localStorage.getItem(STORAGE_KEY);
  expect(raw).not.toBeNull();
  return JSON.parse(raw as string) as Library;
}

beforeEach(() => {
  localStorage.clear();
  clock = 1_000_000;
});

describe('local prompt history', () => {
  const historyKey = 'promptbox.revisions.v1';
  const backupKey = `${STORAGE_KEY}.before-replace`;

  it('rotates an ordinary edit backup and restores it across browser sessions', async () => {
    const b = backend();
    const original = (await b.loadLibrary()).prompts[0];
    await expect(b.restoreAutoBackup()).rejects.toThrow('복원할 자동 백업 파일이 없어요.');
    await b.upsertPrompt({ ...original, title: 'first' });
    const firstHistory = await b.listPromptRevisions(original.id);
    await b.upsertPrompt({ ...original, title: 'second' });
    const secondHistory = await b.listPromptRevisions(original.id);
    const reopened = backend();
    expect((await reopened.restoreAutoBackup()).prompts[0].title).toBe('first');
    expect(await reopened.listPromptRevisions(original.id)).toEqual(firstHistory);
    expect((await reopened.restoreAutoBackup()).prompts[0].title).toBe('second');
    expect(await reopened.listPromptRevisions(original.id)).toEqual(secondHistory);
  });

  it('restores both prompts’ histories when only a favorite changed', async () => {
    const b = backend();
    const [a, other] = (await b.loadLibrary()).prompts;
    await b.upsertPrompt({ ...a, title: 'A edited' });
    await b.upsertPrompt({ ...other, title: 'B edited' });
    const readHistories = (s: MockBackend) => Promise.all([s.listPromptRevisions(a.id), s.listPromptRevisions(other.id)]);
    const expected = await readHistories(b);
    expect(expected.map(rows => rows.length)).toEqual([1, 1]);
    await b.setFavorite(other.id, !other.favorite);
    const reopened = backend();
    const restored = await reopened.restoreAutoBackup();
    expect(restored.prompts.find(p => p.id === other.id)?.favorite).toBe(other.favorite);
    expect(await readHistories(reopened)).toEqual(expected);
  });

  it('swaps complete backup histories without mixing prompts that share an ID across replacements', async () => {
    const b = backend();
    const [a] = (await b.loadLibrary()).prompts;
    // Both generations end at the exact same visible prompt with distinct histories.
    await b.upsertPrompt({ ...a, title: 'from library A' });
    const current = await b.upsertPrompt(a);
    const historyA = await b.listPromptRevisions(a.id);
    const historyB = [{ ...historyA[0], title: 'from library B', id: 'replacement-revision' }];
    await b.importLibrary(registerBrowserFile('B.json', JSON.stringify({
      ...await b.loadLibrary(), revisions: { [a.id]: historyB },
    })), 'replace');
    expect(await b.listPromptRevisions(a.id)).toEqual(historyB);
    const reopened = backend();
    expect((await reopened.restoreAutoBackup()).prompts[0]).toEqual(current);
    expect(await reopened.listPromptRevisions(a.id)).toEqual(historyA);
    await reopened.restoreAutoBackup();
    expect(await reopened.listPromptRevisions(a.id)).toEqual(historyB);
  });

  it('restores a bare v1 backup without borrowing history from a reused ID and can reverse the restore', async () => {
    const b = backend();
    const [prompt] = (await b.loadLibrary()).prompts;
    const current = await b.upsertPrompt({ ...prompt, title: 'edited after v1' });
    const history = await b.listPromptRevisions(prompt.id);
    expect(history).toHaveLength(1);
    localStorage.setItem(`${STORAGE_KEY}.bak`, JSON.stringify(fixture));
    const reopened = backend();
    expect((await reopened.restoreAutoBackup()).prompts[0].title).toBe(prompt.title);
    expect(await reopened.listPromptRevisions(prompt.id)).toEqual([]);
    expect((await reopened.restoreAutoBackup()).prompts[0]).toEqual(current);
    expect(await reopened.listPromptRevisions(prompt.id)).toEqual(history);
  });

  it('restores a large automatic backup and retains exportable history at the 20 MiB boundary', async () => {
    const template = '한'.repeat(100_000);
    const prompts = Array.from({ length: 65 }, (_, i) => makePrompt({ id: `large-${i}`, template, variables: [] }));
    const primary = JSON.stringify({ ...fixture, catalogRevision: CATALOG_REVISION, prompts });
    const prompt = prompts[0];
    const rows = Array.from({ length: 6 }, (_, i) => ({
      id: `revision-${i}`, promptId: prompt.id, savedAt: 10 - i, title: prompt.title,
      description: '', usageNote: '', categoryId: prompt.categoryId, tags: [], template, variables: [],
    }));
    const sidecar = JSON.stringify({ version: 1, byPrompt: { [prompt.id]: rows } });
    const size = (value: string) => new TextEncoder().encode(value).length;
    expect(size(primary)).toBeLessThan(IMPORT_LIMITS.maxBytes);
    expect(size(sidecar)).toBeLessThan(5 * 1024 * 1024);
    expect(size(primary) + size(sidecar)).toBeGreaterThan(IMPORT_LIMITS.maxBytes);
    const disk = new Map([[STORAGE_KEY, primary], [historyKey, sidecar]]);
    const storage: StorageLike = {
      getItem: key => disk.get(key) ?? null,
      setItem: (key, value) => { disk.set(key, value); },
      removeItem: key => { disk.delete(key); },
    };
    await backend({ storage }).setFavorite(prompt.id, true);
    const reopened = backend({ storage });
    const restored = await reopened.restoreAutoBackup();
    expect(restored.prompts[0].favorite).toBe(false);
    expect(await reopened.listPromptRevisions(prompt.id)).toEqual(rows);

    const exportRows = rows.slice(0, 5).map(row => ({ ...row }));
    exportRows[4].template = '';
    const revisions = { [prompt.id]: exportRows };
    const document = { ...restored, revisions };
    const remaining = IMPORT_LIMITS.maxBytes - size(JSON.stringify(document)) - 512;
    exportRows[4].template = template.slice(0, Math.floor(remaining / 3));
    expect(size(JSON.stringify(document))).toBeLessThan(IMPORT_LIMITS.maxBytes);
    expect(size(JSON.stringify(document, null, 2))).toBeGreaterThan(IMPORT_LIMITS.maxBytes);
    disk.set(historyKey, JSON.stringify({ version: 1, byPrompt: revisions }));
    const download = vi.fn();
    await backend({ storage, download }).exportLibrary(BROWSER_DOWNLOAD_PATH);
    expect(JSON.parse(download.mock.lastCall![1]).revisions).toEqual(revisions);
  }, 30_000);

  it('preserves the usable automatic backup when a corrupt primary is reset', async () => {
    const b = backend();
    const original = (await b.loadLibrary()).prompts[0];
    await b.upsertPrompt({ ...original, title: 'recover me' });
    await b.upsertPrompt({ ...original, title: 'corrupt next' });
    localStorage.setItem(STORAGE_KEY, '{broken');
    const reopened = backend();
    expect((await reopened.getStoreStatus()).mode).toBe('reset');
    expect((await reopened.restoreAutoBackup()).prompts[0].title).toBe('recover me');
  });

  it('rejects a consumed undo when another window later deletes the identical prompt', async () => {
    const owner = backend();
    const peer = backend();
    const [prompt] = (await owner.loadLibrary()).prompts;
    const first = await owner.deletePrompts([prompt.id]);
    await owner.restorePrompts(first.deleted);
    await peer.refreshStorage();
    const second = await peer.deletePrompts([prompt.id]);
    await owner.refreshStorage();
    await expect(owner.restorePrompts(first.deleted)).rejects.toThrow('선택한 항목이 변경되어');
    expect((await peer.restorePrompts(second.deleted)).prompts).toContainEqual(prompt);
  });

  it('preserves the previous in-memory backup after no-op tag changes', async () => {
    const b = backend({ storage: null });
    const original = (await b.loadLibrary()).prompts[0];
    await b.upsertPrompt({ ...original, title: 'edited' });
    await b.bulkPrompts([original.id], { kind: 'addTags', tags: [] });
    expect((await b.restoreAutoBackup()).prompts[0].title).toBe(original.title);
  });

  it('keeps the first merge snapshot, exports selected history, and clears revisions without changing prompts', async () => {
    const download = vi.fn();
    const b = backend({ download });
    const [first, second] = (await b.loadLibrary()).prompts;
    await b.upsertPrompt({ ...second, title: 'edited' });
    await b.bulkPrompts([first.id, second.id], { kind: 'merge' });
    expect((await b.listPromptRevisions(first.id))[0].template).toBe(first.template);
    expect((await b.listPromptRevisions(second.id))[0].title).toBe(second.title);
    await b.exportLibrary(BROWSER_DOWNLOAD_PATH, [first.id]);
    const file = download.mock.calls[0][1];
    const rows = await b.listPromptRevisions(first.id);
    expect(JSON.parse(file).revisions).toEqual({ [first.id]: rows });
    const replaced = await b.importLibrary(registerBrowserFile('history.json', file), 'replace');
    expect(await b.listPromptRevisions(first.id)).toEqual(rows);
    await b.clearAllRevisions();
    expect(await b.listPromptRevisions(first.id)).toEqual([]);
    expect(await b.loadLibrary()).toEqual(replaced);
    await b.deletePrompt(first.id);
    await b.importLibrary(registerBrowserFile('merge-history.json', file), 'merge');
    expect(await b.listPromptRevisions(first.id)).toEqual(rows);
  });

  it('keeps active delete undo and rejects obsolete generations after clearing revisions', async () => {
    const b = backend();
    const [a, other] = (await b.loadLibrary()).prompts;
    const edited = await b.upsertPrompt({ ...a, title: 'latest' });
    const { deleted } = await b.deletePrompts([a.id]);
    await b.clearAllRevisions();
    expect((await b.restorePrompts(deleted)).prompts).toContainEqual(edited);
    const old = await b.deletePrompts([a.id]);
    await b.upsertPrompt({ ...edited, title: 'replacement' });
    await b.bulkPrompts([other.id, a.id], { kind: 'merge' });
    await b.clearAllRevisions();
    await expect(backend().restorePrompts(old.deleted)).rejects.toThrow('선택한 항목이 변경되어');
  });

  it('honors an active delete receipt after a peer clears history, without accepting older or consumed receipts', async () => {
    const deleting = backend();
    const [seed] = (await deleting.loadLibrary()).prompts;
    const created = await deleting.upsertPrompt({ ...seed, id: 'tracked' });
    const edited = await deleting.upsertPrompt({ ...created, title: 'saved' });
    const old = await deleting.deletePrompts([edited.id]);
    const peer = backend();
    await peer.upsertPrompt(edited);
    // Make two byte-identical final prompt values with different generations.
    await peer.upsertPrompt({ ...edited, title: 'peer edit' });
    await peer.upsertPrompt(edited);
    const current = await peer.deletePrompts([edited.id]);
    expect(current.deleted).toEqual(old.deleted);
    await deleting.refreshStorage();
    await deleting.clearAllRevisions();
    await expect(deleting.restorePrompts(old.deleted)).rejects.toThrow('선택한 항목이 변경되어');
    await peer.refreshStorage();
    expect((await peer.restorePrompts(current.deleted)).prompts).toContainEqual(edited);
    expect(await peer.listPromptRevisions(edited.id)).toEqual([]);
    await expect(peer.restorePrompts(current.deleted)).rejects.toThrow();
  });

  it('retains a set-only adapter backup across instances', async () => {
    const disk = new Map<string, string>();
    const storage: StorageLike = {
      getItem: key => disk.get(key) ?? null,
      setItem: (key, value) => { disk.set(key, value); },
    };
    const b = backend({ storage });
    const [p] = (await b.loadLibrary()).prompts;
    await b.upsertPrompt({ ...p, title: 'first version' });
    await b.upsertPrompt({ ...p, title: 'second version' });
    expect((await backend({ storage }).restoreAutoBackup()).prompts[0].title).toBe('first version');
  });

  it('evicts oldest revisions to fit the UTF-8 history byte limit', async () => {
    const disk = new Map<string, string>();
    const b = backend({ storage: {
      getItem: key => disk.get(key) ?? null,
      setItem: (key, bytes) => { disk.set(key, bytes); },
      removeItem: key => { disk.delete(key); },
    } });
    const revisions = Object.fromEntries(fixture.prompts.map(p => [p.id,
      Array.from({ length: 10 }, (_, i) => ({ ...p, promptId: p.id, id: p.id + i,
        savedAt: i, template: '한'.repeat(100_000) })),
    ]));
    await b.importLibrary(registerBrowserFile('large.json', JSON.stringify({ ...fixture, revisions })), 'replace');
    expect(new TextEncoder().encode(disk.get(historyKey)!).length).toBeLessThanOrEqual(5 * 1024 * 1024);
    const retained = [...await b.listPromptRevisions('p1'), ...await b.listPromptRevisions('p2')];
    expect(retained.length).toBeLessThan(20);
    expect(retained.some(row => row.savedAt === 0)).toBe(false);
    expect(retained.filter(row => row.savedAt === 9)).toHaveLength(2);
  });

  function faultableBackend() {
    const blocked = new Set<string>();
    const instance = backend({ storage: {
      getItem: key => localStorage.getItem(key),
      removeItem: key => localStorage.removeItem(key),
      setItem: (key, value) => {
        if (blocked.has(key)) throw new DOMException('quota', 'QuotaExceededError');
        localStorage.setItem(key, value);
      },
    } });
    const bytes = () => [STORAGE_KEY, backupKey, historyKey].map(key => localStorage.getItem(key));
    return { instance, blocked, bytes };
  }

  it.each([
    ['replace', backupKey], ['replace', historyKey], ['restore', historyKey],
  ])('recovers both failures in a %s and a rejected rollback to %s after reopening', async (operation, rollbackKey) => {
    const originalBytes = new Map<string, string | null>();
    let armed = false;
    let failures = 0;
    const storage: StorageLike = {
      getItem: key => localStorage.getItem(key),
      removeItem: key => localStorage.removeItem(key),
      setItem: (key, value) => {
        const primaryFails = failures === 0 && key === STORAGE_KEY;
        const undoFails = failures === 1 && key === rollbackKey && value === originalBytes.get(key);
        if (armed && (primaryFails || undoFails)) {
          failures++;
          throw new DOMException('quota', 'QuotaExceededError');
        }
        localStorage.setItem(key, value);
      },
    };
    const b = backend({ storage });
    const token = (title: string) => registerBrowserFile('input.json', JSON.stringify({
      ...fixture, prompts: [makePrompt({ id: 'p1', title })],
    }));
    let current = (await b.importLibrary(token('B'), 'replace')).prompts[0];
    for (let i = 0; i < 10; i++) current = await b.upsertPrompt({ ...current, title: `edit ${i}` });
    const history = await b.listPromptRevisions(current.id);
    for (const key of [STORAGE_KEY, historyKey, backupKey]) originalBytes.set(key, storage.getItem(key));
    const nextToken = token('C');
    armed = true;
    const run = operation === 'replace' ? b.importLibrary(nextToken, 'replace') :
      b.restorePromptRevision(current.id, history[4].id, current);
    await expect(run).rejects.toThrow();
    expect(failures).toBe(2);
    expect(storage.getItem('promptbox.tx.v1')).toBeTruthy();
    const reopened = backend({ storage });
    expect((await reopened.loadLibrary()).prompts[0]).toEqual(current);
    for (const [key, before] of originalBytes) expect(storage.getItem(key)).toBe(before);
    expect(await reopened.listPromptRevisions(current.id)).toEqual(history);
    expect(storage.getItem('promptbox.tx.v1')).toBeNull();
  });

  it('reopens each durable write boundary on the correct side of an identical-content replacement', async () => {
    const keys = [STORAGE_KEY, backupKey, historyKey, 'promptbox.tx.v1'];
    const snapshots: Map<string, string>[] = [];
    const capture = () => snapshots.push(new Map(keys.flatMap(key => {
      const bytes = localStorage.getItem(key);
      return bytes === null ? [] : [[key, bytes] as const];
    })));
    const storage: StorageLike = {
      getItem: key => localStorage.getItem(key),
      setItem: (key, bytes) => { localStorage.setItem(key, bytes); capture(); },
      removeItem: key => { localStorage.removeItem(key); capture(); },
    };
    const b = backend({ storage });
    const initial = await b.importLibrary(registerBrowserFile('initial.json', JSON.stringify(fixture)), 'replace');
    await b.upsertPrompt({ ...initial.prompts[0], title: 'edited' });
    const current = await b.loadLibrary();
    const before = keys.slice(0, 3).map(key => storage.getItem(key));
    snapshots.length = 0;
    await b.importLibrary(registerBrowserFile('same.json', JSON.stringify(current)), 'replace');
    const after = keys.slice(0, 3).map(key => storage.getItem(key));
    const { inputGeneration: oldGeneration, ...oldLibrary } = JSON.parse(before[0]!);
    const { inputGeneration: newGeneration, ...newLibrary } = JSON.parse(after[0]!);
    expect(newLibrary).toEqual(oldLibrary);
    expect(newGeneration).not.toBe(oldGeneration);
    expect(before).not.toEqual(after);
    expect(snapshots.length).toBeGreaterThan(2);
    for (const image of snapshots) {
      const disk = new Map(image);
      const reader = backend({ storage: {
        getItem: key => disk.get(key) ?? null, setItem: (key, value) => { disk.set(key, value); },
        removeItem: key => { disk.delete(key); },
      } });
      await reader.loadLibrary();
      const recovered = keys.slice(0, 3).map(key => disk.get(key) ?? null);
      expect(recovered).toEqual(image.get(STORAGE_KEY) === after[0] ? after : before);
    }
  });

  it('keeps independent history available when a group and a row are malformed', async () => {
    const b = backend();
    const [a, q] = (await b.loadLibrary()).prompts;
    const aEdited = await b.upsertPrompt({ ...a, title: 'A edited' });
    await b.upsertPrompt({ ...q, title: 'Q edited' });
    const history = JSON.parse(localStorage.getItem(historyKey)!);
    history.byPrompt[q.id].push(null);
    history.byPrompt.broken = {};
    localStorage.setItem(historyKey, JSON.stringify(history));
    const [valid] = await b.listPromptRevisions(a.id);
    expect(valid.title).toBe(a.title);
    expect(await b.listPromptRevisions(q.id)).toHaveLength(1);
    expect((await b.getStoreStatus()).message).toContain('저장된 버전 기록 파일이 손상');
    const restored = await b.restorePromptRevision(a.id, valid.id, aEdited);
    await b.upsertPrompt({ ...restored, title: 'A again' });
    expect(await b.listPromptRevisions(a.id)).toHaveLength(3);
    await b.importLibrary(registerBrowserFile('merge.json', JSON.stringify({ ...fixture, prompts: [makePrompt({ id: 'X' })] })), 'merge');
    expect((await b.loadLibrary()).prompts.some(p => p.id === 'X')).toBe(true);
  });

  it('retains the last ten insertions when edits follow a clock rollback', async () => {
    const b = backend();
    let p = (await b.loadLibrary()).prompts[0];
    for (let i = 0; i < 10; i++) { clock++; p = await b.upsertPrompt({ ...p, title: `v${i}` }); }
    clock -= 3_600_000;
    await b.upsertPrompt({ ...p, title: 'current' });
    const history = await b.listPromptRevisions(p.id);
    expect(history).toHaveLength(10);
    expect(history[9]).toMatchObject({ title: 'v9', savedAt: clock });
    expect((await b.restorePromptRevision(p.id, history[9].id)).title).toBe('v9');
  });

  it('keeps generations separate on direct ID reuse and on an older window’s delete undo', async () => {
    const first = backend();
    const old = (await first.loadLibrary()).prompts[0];
    await first.upsertPrompt({ ...old, title: 'A' });
    const { deleted } = await first.deletePrompts([old.id]);
    const second = backend();
    const next = await second.upsertPrompt({ ...old, title: 'B' });
    expect(await second.listPromptRevisions(next.id)).toEqual([]);
    await second.upsertPrompt({ ...next, title: 'B edited' });
    await second.deletePrompts([next.id]);
    await first.refreshStorage();
    await expect(first.restorePrompts(deleted)).rejects.toThrow('선택한 항목이 변경되어');
    expect((await first.loadLibrary()).prompts.some(p => p.id === old.id)).toBe(false);
  });

  it.each(['upsert', 'merge'])('rejects stale undo after %s reuses an ID and the new generation has no history', async create => {
    const first = backend();
    const original = (await first.loadLibrary()).prompts[0];
    const a = await first.upsertPrompt({ ...original, title: 'A' });
    expect(await first.listPromptRevisions(a.id)).toHaveLength(1);
    const old = await first.deletePrompts([a.id]);
    const second = backend();
    const b = { ...a, title: 'B' };
    if (create === 'upsert') await second.upsertPrompt(b);
    else await second.importLibrary(registerBrowserFile('B.json', JSON.stringify({ ...fixture, prompts: [b] })), 'merge');
    await second.setFavorite(b.id, !b.favorite);
    const latest = await second.deletePrompts([b.id]);
    expect(await second.listPromptRevisions(b.id)).toEqual([]);
    await first.refreshStorage();
    const bytes = () => [STORAGE_KEY, historyKey].map(key => localStorage.getItem(key));
    const before = bytes();
    await expect(first.restorePrompts(old.deleted)).rejects.toThrow('선택한 항목이 변경되어');
    expect(bytes()).toEqual(before);
    expect((await first.loadLibrary()).prompts.some(p => p.id === a.id)).toBe(false);
    expect((await second.restorePrompts(latest.deleted)).prompts).toContainEqual(latest.deleted[0]);
  });

  it('restores the just-deleted generation with its exact original revision', async () => {
    const b = backend();
    const original = (await b.loadLibrary()).prompts[0];
    const edited = await b.upsertPrompt({ ...original, title: 'A' });
    const history = await b.listPromptRevisions(edited.id);
    expect(history).toHaveLength(1);
    const { deleted } = await b.deletePrompts([edited.id]);
    expect((await b.restorePrompts(deleted)).prompts).toContainEqual(edited);
    expect(await backend().listPromptRevisions(edited.id)).toEqual(history);
  });

  it('distinguishes byte-identical deletions even when both generations have zero revisions', async () => {
    const first = backend();
    const original = (await first.loadLibrary()).prompts[0];
    const saved = await first.upsertPrompt({ ...original, id: 'same-bytes', title: 'Same' });
    const old = await first.deletePrompts([saved.id]);
    const second = backend();
    await second.upsertPrompt(saved);
    const latest = await second.deletePrompts([saved.id]);
    expect(old.deleted).toEqual(latest.deleted);
    expect(await second.listPromptRevisions(saved.id)).toEqual([]);
    await first.refreshStorage();
    await expect(first.restorePrompts(old.deleted)).rejects.toThrow('선택한 항목이 변경되어');
    await expect(backend().restorePrompts(old.deleted)).rejects.toThrow('선택한 항목이 변경되어');
    expect((await second.restorePrompts(latest.deleted)).prompts).toContainEqual(saved);
  });

  it.each(['delete', 'merge'])('checks expected fields and favorite on the latest locked selection before %s', async action => {
    const a = backend();
    const selected = (await a.loadLibrary()).prompts;
    const b = backend();
    await b.setFavorite(selected[1].id, !selected[1].favorite);
    await a.refreshStorage();
    const before = localStorage.getItem(STORAGE_KEY);
    const ids = selected.map(p => p.id);
    const run = (expected: Prompt[]) => action === 'delete' ? a.deletePrompts(ids, expected) :
      a.bulkPrompts(ids, { kind: 'merge' }, expected);
    await expect(run(selected)).rejects.toThrow('선택한 항목이 변경되어');
    expect(localStorage.getItem(STORAGE_KEY)).toBe(before);
    const fresh = (await a.loadLibrary()).prompts;
    await b.recordPromptUse(fresh[0].id);
    await a.refreshStorage();
    await expect(run(fresh)).resolves.toBeDefined();
  });

  it.each([undefined, '0de7b329-b065-4aa4-bea1-5fbb51798956'])(
    'checks the input generation under the lock before applying a queued undo (%s)', async inputGeneration => {
      installTestLibraryLock();
      resetMockBackend();
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...fixture, inputGeneration }));
      const removed = await withBrowserLibrary(b => b.deletePrompts(['p1']), 'write');
      const generation = removed.library.inputGeneration ?? '';
      const different = generation ? '' : '0de7b329-b065-4aa4-bea1-5fbb51798956';
      await expect(withBrowserLibrary(b => b.restorePrompts(removed.deleted, different), 'write'))
        .rejects.toThrow('선택한 항목이 변경되어');
      // Even a legacy store with no token can still authenticate its own undo.
      const restored = await withBrowserLibrary(b => b.restorePrompts(removed.deleted, generation), 'write');
      expect(restored.prompts).toContainEqual(removed.deleted[0]);
      const again = await withBrowserLibrary(b => b.deletePrompts(['p1']), 'write');
      const file = registerBrowserFile('replacement.json', JSON.stringify(again.library));
      const replace = withBrowserLibrary(b => b.importLibrary(file, 'replace'), 'write');
      const undo = withBrowserLibrary(b => b.restorePrompts(again.deleted, generation), 'write');
      const [committed, refused] = await Promise.allSettled([replace, undo]);
      expect(committed.status).toBe('fulfilled');
      expect(refused.status).toBe('rejected');
      if (refused.status === 'rejected') expect(refused.reason.message).toContain('선택한 항목이 변경되어');
      const current = await withBrowserLibrary(b => b.loadLibrary(), 'read');
      expect(current.inputGeneration).not.toBe(generation);
      expect(current.prompts).toEqual(again.library.prompts);
    },
  );

  it('rechecks the selection after a queued edit gets the exclusive browser lock', async () => {
    installTestLibraryLock();
    resetMockBackend();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fixture));
    const prompts = (await withBrowserLibrary(b => b.loadLibrary(), 'read')).prompts;
    const ids = prompts.map(p => p.id);
    const edited = withBrowserLibrary(b => b.upsertPrompt({ ...prompts[0], title: 'other window' }), 'write');
    const deletion = withBrowserLibrary(b => b.deletePrompts(ids, prompts), 'write');
    const merge = withBrowserLibrary(b => b.bulkPrompts(ids, { kind: 'merge' }, prompts), 'write');
    const results = await Promise.allSettled([edited, deletion, merge]);
    expect(results[0].status).toBe('fulfilled');
    for (const result of results.slice(1)) {
      expect(result).toMatchObject({ status: 'rejected', reason: new Error('선택한 항목이 변경되어 작업을 취소했어요. 목록을 확인한 뒤 다시 실행해 주세요.') });
    }
    expect(storedLibrary().prompts).toHaveLength(prompts.length);
    expect(storedLibrary().prompts[0].title).toBe('other window');
  });

  it('keeps the last successful backup, library and history through repeated replace failures', async () => {
    const { instance: b, blocked, bytes } = faultableBackend();
    const incomingFile = (title: string) => registerBrowserFile('incoming.json', JSON.stringify({
      ...fixture, prompts: [makePrompt({ id: 'p1', title })],
    }));
    await b.loadLibrary();
    const firstToken = incomingFile('B');
    blocked.add(STORAGE_KEY);
    const initial = bytes();
    await expect(b.importLibrary(firstToken, 'replace')).rejects.toThrow();
    expect(bytes()).toEqual(initial);
    blocked.clear();
    const libraryB = await b.importLibrary(firstToken, 'replace');
    await b.upsertPrompt({ ...libraryB.prompts[0], title: 'B edited' });
    const before = bytes();
    const token = incomingFile('C');
    for (const failedKey of [STORAGE_KEY, historyKey, backupKey, STORAGE_KEY]) {
      blocked.add(failedKey);
      await expect(b.importLibrary(token, 'replace')).rejects.toThrow();
      expect(bytes()).toEqual(before);
      expect((await b.loadLibrary()).prompts[0].title).toBe('B edited');
      blocked.clear();
    }
    await b.importLibrary(token, 'replace');
    expect(bytes()[1]).toBe(before[0]);
    expect((await b.loadLibrary()).prompts[0].title).toBe('C');
    expect(await b.listPromptRevisions('p1')).toEqual([]);
  });

  it('commits a restore only after the snapshot and main library can both be persisted', async () => {
    const { instance: b, blocked, bytes } = faultableBackend();
    const original = (await b.loadLibrary()).prompts[0];
    const expected = await b.upsertPrompt({ ...original, title: 'latest edit' });
    const [revision] = await b.listPromptRevisions(original.id);
    const before = bytes();
    for (const key of [historyKey, STORAGE_KEY, historyKey]) {
      blocked.add(key);
      const restore = b.restorePromptRevision(original.id, revision.id, expected);
      await expect(restore).rejects.toThrow(key === historyKey
        ? '이전 버전 스냅샷을 저장하지 못해 복원을 취소했어요. 기존 프롬프트는 그대로 유지돼요.' : 'quota');
      expect(bytes()).toEqual(before);
      expect((await b.loadLibrary()).prompts[0]).toEqual(expected);
      blocked.clear();
    }
    expect((await b.restorePromptRevision(original.id, revision.id, expected)).title).toBe(original.title);
    expect((await b.listPromptRevisions(original.id))[0].title).toBe(expected.title);
  });

  it.each(['single', 'batch'])('keeps history on undo but clears it on same-ID merge after %s deletion', async method => {
    const { instance: b, blocked, bytes } = faultableBackend();
    const [original, other] = (await b.loadLibrary()).prompts;
    const edited = await b.upsertPrompt({ ...original, title: 'first generation' });
    await b.upsertPrompt({ ...other, title: 'unrelated edit' });
    const [revision] = await b.listPromptRevisions(original.id);
    const remove = () => method === 'single' ? b.deletePrompt(original.id) : b.deletePrompts([original.id]);
    await remove();
    await b.restorePrompts([edited]);
    expect(await b.listPromptRevisions(original.id)).toEqual([revision]);
    await remove();
    const token = registerBrowserFile('new-generation.json', JSON.stringify({
      ...fixture, prompts: [{ ...original, title: 'new generation' }],
    }));
    const before = bytes();
    blocked.add(STORAGE_KEY);
    await expect(b.importLibrary(token, 'merge')).rejects.toThrow();
    expect(bytes()).toEqual(before);
    blocked.clear();
    await b.importLibrary(token, 'merge');
    expect(await b.listPromptRevisions(original.id)).toEqual([]);
    await expect(b.restorePromptRevision(original.id, revision.id)).rejects.toThrow('복원할 버전을 찾지 못했어요.');
    expect(await b.listPromptRevisions(other.id)).toHaveLength(1);
  });

  it.each([0, -100])('keeps restore undo with ten revisions and a clock adjustment of %i', async adjustment => {
    const b = backend();
    let prompt = (await b.loadLibrary()).prompts[0];
    for (let i = 0; i < 10; i++) {
      clock++;
      prompt = await b.upsertPrompt({ ...prompt, title: `edit ${i}` });
    }
    const before = await b.listPromptRevisions(prompt.id);
    expect(before).toHaveLength(10);
    clock += adjustment;
    const restored = await b.restorePromptRevision(prompt.id, before[4].id, prompt);
    const history = await b.listPromptRevisions(prompt.id);
    const undo = history.find(entry => entry.title === prompt.title);
    expect(history).toHaveLength(10);
    expect(undo?.savedAt).toBe(clock);
    expect((await b.restorePromptRevision(prompt.id, undo!.id, restored)).title).toBe(prompt.title);
  });

  it('isolates duplicate IDs and unrepresentable dates while keeping valid snapshots', async () => {
    const b = backend();
    const original = (await b.loadLibrary()).prompts[0];
    await b.upsertPrompt({ ...original, title: 'newer' });
    const [valid] = await b.listPromptRevisions(original.id);
    localStorage.setItem(historyKey, JSON.stringify({ version: 1, byPrompt: { [original.id]: [
      valid, { ...valid, id: 'ambiguous' }, { ...valid, id: 'ambiguous', title: 'different' },
      { ...valid, id: 'future', savedAt: 8.64e15 + 1 }, { ...valid, id: 'past', savedAt: -8.64e15 - 1 },
      { ...valid, id: 'last-date', savedAt: 8.64e15 },
    ] } }));
    expect((await b.listPromptRevisions(original.id)).map(entry => entry.id)).toEqual(['last-date', valid.id]);
    await expect(b.restorePromptRevision(original.id, 'ambiguous')).rejects.toThrow('복원할 버전을 찾지 못했어요.');
    await expect(b.restorePromptRevision(original.id, valid.id)).resolves.toMatchObject({ title: original.title });
  });

  it('records the normalized edit fields only, newest first, across browser sessions', async () => {
    const b = backend();
    const original = (await b.loadLibrary()).prompts[0];
    await b.setFavorite(original.id, true);
    await b.recordPromptUse(original.id);
    await b.upsertPrompt({ ...original, title: `  ${original.title} ` });
    expect(await b.listPromptRevisions(original.id)).toEqual([]);
    let latest = original;
    for (let i = 1; i <= 12; i++) {
      clock++;
      latest = await b.upsertPrompt({ ...latest, title: `Version ${i}` });
    }
    const history = await backend().listPromptRevisions(original.id);
    expect(history.map(r => r.title)).toEqual(Array.from({ length: 10 }, (_, i) => `Version ${11 - i}`));
    expect(new Set(history.map(r => r.id)).size).toBe(10);
    expect(history[0]).toEqual({ id: expect.any(String), promptId: original.id, savedAt: clock,
      title: 'Version 11', description: original.description, usageNote: original.usageNote, categoryId: original.categoryId,
      template: original.template, variables: original.variables, tags: original.tags });
    expect(JSON.parse(localStorage.getItem(historyKey)!)).toEqual({ version: 1, byPrompt: { [original.id]: history } });
    expect(storedLibrary()).not.toHaveProperty('byPrompt');
  });

  it('restores editable fields, preserves current usage and favorite, and records the replaced content', async () => {
    const b = backend({ storage: null });
    const original = (await b.loadLibrary()).prompts[0];
    const edited = await b.upsertPrompt({ ...original, title: 'B', description: 'description', usageNote: 'note',
      tags: ['changed'], categoryId: 'cat-b', template: 'new template', variables: [] });
    const [revision] = await b.listPromptRevisions(original.id);
    await expect(b.restorePromptRevision(original.id, revision.id, original)).rejects.toThrow('다른 창');
    await expect(b.restorePromptRevision(original.id, 'missing')).rejects.toThrow('복원할 버전을 찾지 못했어요.');
    expect(await b.listPromptRevisions(original.id)).toHaveLength(1);
    await b.setFavorite(original.id, true);
    await b.recordPromptUse(original.id);
    await b.deleteCategory('cat-a', 'cat-b');
    clock++;
    const restored = await b.restorePromptRevision(original.id, revision.id, edited);
    expect(restored).toEqual({ ...original, updatedAt: clock, favorite: true, useCount: original.useCount + 1,
      lastUsedAt: clock - 1, categoryId: 'cat-b' });
    const [beforeRestore] = await b.listPromptRevisions(original.id);
    expect(beforeRestore).toMatchObject({ title: 'B', template: 'new template' });
    expect((await b.restorePromptRevision(original.id, beforeRestore.id, restored)).template).toBe('new template');
  });

  it('keeps history through merge and a failed replacement, then clears it on successful replacement', async () => {
    let refuseLibrary = false;
    const storage: StorageLike = {
      getItem: key => localStorage.getItem(key),
      setItem: (key, bytes) => {
        if (refuseLibrary && key === STORAGE_KEY) throw new Error('quota');
        localStorage.setItem(key, bytes);
      },
    };
    const b = backend({ storage });
    const original = (await b.loadLibrary()).prompts[0];
    await b.upsertPrompt({ ...original, title: 'edited' });
    await b.importLibrary(registerBrowserFile('merge.json', JSON.stringify(fixture)), 'merge');
    const before = localStorage.getItem(historyKey);
    const file = registerBrowserFile('replace.json', JSON.stringify(fixture));
    refuseLibrary = true;
    await expect(b.upsertPrompt(original)).rejects.toThrow('quota');
    await expect(b.importLibrary(file, 'replace')).rejects.toThrow('quota');
    expect(localStorage.getItem(historyKey)).toBe(before);
    refuseLibrary = false;
    await b.importLibrary(file, 'replace');
    expect(await backend().listPromptRevisions(original.id)).toEqual([]);
  });

  it('keeps the stale-backup warning across reopening and no-op saves until a backup succeeds', async () => {
    const { instance, blocked } = faultableBackend();
    const [p] = (await instance.loadLibrary()).prompts;
    const rotatingKey = `${STORAGE_KEY}.bak`;
    await instance.upsertPrompt({ ...p, title: 'backed-up version' });
    const before = localStorage.getItem(rotatingKey);
    blocked.add(rotatingKey);
    await instance.upsertPrompt({ ...p, title: 'latest version' });
    expect((await instance.loadLibrary()).prompts[0].title).toBe('latest version');
    expect(localStorage.getItem(rotatingKey)).toBe(before);
    expect((await instance.getStoreStatus()).message).toContain('자동 백업을 갱신하지 못했어요');
    const reopened = backend();
    expect((await reopened.getStoreStatus()).message).toContain('자동 백업을 갱신하지 못했어요');
    await reopened.bulkPrompts([p.id], { kind: 'addTags', tags: [] });
    const status = await reopened.getStoreStatus();
    // A no-op may retry the rotation, but only a successful retry can clear the warning.
    if (localStorage.getItem(rotatingKey) === before) expect(status.message).toContain('자동 백업을 갱신하지 못했어요');
    await reopened.upsertPrompt({ ...p, title: 'next version' });
    expect((await backend().getStoreStatus()).message).not.toContain('자동 백업을 갱신하지 못했어요');
    expect((await reopened.restoreAutoBackup()).prompts[0].title).toBe('latest version');
  });

  it('keeps a successful edit if only the revision write fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const b = backend({ storage: {
        getItem: key => localStorage.getItem(key),
        setItem: (key, bytes) => {
          if (key === historyKey) throw new Error('quota');
          localStorage.setItem(key, bytes);
        },
      } });
      const original = (await b.loadLibrary()).prompts[0];
      await b.upsertPrompt({ ...original, title: 'saved despite quota' });
      expect(storedLibrary().prompts[0].title).toBe('saved despite quota');
      expect(await b.listPromptRevisions(original.id)).toEqual([]);
      expect((await b.getStoreStatus()).message).toContain('변경 사항은 저장했지만 버전 기록을 저장하지 못했어요.');
    } finally {
      warn.mockRestore();
    }
  });

  it('retains the exact pre-replace v1 bytes in one discoverable backup and leaves it alone on merge', async () => {
    const b = backend();
    const key = `${STORAGE_KEY}.before-replace`;
    const original = (await b.loadLibrary()).prompts[0];
    await b.importLibrary(registerBrowserFile('merge-first.json', JSON.stringify(fixture)), 'merge');
    expect(localStorage.getItem(key)).toBeNull();
    await b.upsertPrompt({ ...original, title: 'before replacement' });
    const raw = JSON.stringify(storedLibrary(), null, 2);
    localStorage.setItem(STORAGE_KEY, raw);
    const file = () => registerBrowserFile('incoming.json', JSON.stringify(fixture));
    await b.importLibrary(file(), 'replace');
    expect(localStorage.getItem(key)).toBe(raw);
    expect((await backend().getStoreStatus()).preservedFiles).toContain(key);
    await b.importLibrary(file(), 'merge');
    expect(localStorage.getItem(key)).toBe(raw);
    const newer = localStorage.getItem(STORAGE_KEY);
    await b.importLibrary(file(), 'replace');
    expect(localStorage.getItem(key)).toBe(newer);
    expect((await b.getStoreStatus()).preservedFiles.filter(name => name === key)).toHaveLength(1);
  });

  it('keeps the live bytes, revision history and earlier backup if a replacement backup fails, then permits retry', async () => {
    const key = `${STORAGE_KEY}.before-replace`;
    let refuseBackup = false;
    const b = backend({ storage: {
      getItem: name => localStorage.getItem(name),
      setItem: (name, value) => {
        if (refuseBackup && name === key) throw new Error('quota');
        localStorage.setItem(name, value);
      },
    } });
    const file = () => registerBrowserFile('replace.json', JSON.stringify(fixture));
    const first = await b.importLibrary(file(), 'replace');
    await b.upsertPrompt({ ...first.prompts[0], title: 'current' });
    const keys = [STORAGE_KEY, historyKey, key];
    const bytes = () => keys.map(name => localStorage.getItem(name));
    const before = bytes();
    const token = file();
    refuseBackup = true;
    await expect(b.importLibrary(token, 'replace')).rejects.toThrow('교체 전 자동 백업에 실패해 기존 라이브러리를 유지했어요.');
    expect(bytes()).toEqual(before);
    refuseBackup = false;
    await b.importLibrary(token, 'replace');
    expect(localStorage.getItem(key)).toBe(before[0]);
    expect(await b.listPromptRevisions(first.prompts[0].id)).toEqual([]);
  });
});

describe('seeding and persistence', () => {
  it('refuses changes that would make the exported library exceed import limits', async () => {
    const fullPrompts = Array.from({ length: IMPORT_LIMITS.maxPrompts }, (_, i) => makePrompt({ id: `p-${i}` }));
    const prompts = backend({ storage: null, seed: { ...fixture, prompts: fullPrompts } });
    await expect(prompts.duplicatePrompt('p-0')).rejects.toThrow('20,000개');
    expect((await prompts.loadLibrary()).prompts).toHaveLength(IMPORT_LIMITS.maxPrompts);

    const fullCategories = Array.from({ length: IMPORT_LIMITS.maxCategories }, (_, i) => ({
      id: `c-${i}`, name: `분류 ${i}`, icon: 'folder' as const, order: i,
    }));
    const categories = backend({ storage: null, seed: { ...fixture, categories: fullCategories, prompts: [] } });
    await expect(categories.upsertCategory({ id: '', name: '초과', icon: 'folder', order: 0 })).rejects.toThrow('500개');
    const file = registerBrowserFile('extra.json', JSON.stringify({ ...fixture, categories: [fixture.categories[0]], prompts: [] }));
    await expect(categories.importLibrary(file, 'merge')).rejects.toThrow('500개');
    expect((await categories.loadLibrary()).categories).toHaveLength(IMPORT_LIMITS.maxCategories);
  });

  it('refuses a save when valid individual templates exceed the aggregate backup byte limit', async () => {
    const large = makePrompt({ template: '가'.repeat(100_000), variables: [] });
    const b = backend({ storage: null, seed: { ...fixture, prompts: Array.from({ length: 69 }, (_, i) => ({ ...large, id: `p-${i}` })) } });
    await expect(b.upsertPrompt({ ...large, id: 'excess' })).rejects.toThrow('백업 파일 기준 20MB');
    expect((await b.loadLibrary()).prompts).toHaveLength(69);
  });

  it('never replaces an unreadable store with seed data', async () => {
    const setItem = vi.fn();
    const b = backend({ storage: { getItem: () => { throw new Error('read failed'); }, setItem } });
    const before = await b.loadLibrary();
    await expect(b.deletePrompt('p1')).rejects.toThrow('저장하지 못했어요');
    expect(await b.loadLibrary()).toEqual(before);
    expect(setItem).not.toHaveBeenCalled();
    expect((await b.getStoreStatus()).mode).toBe('readOnly');
  });

  it('reports a failed first save while keeping the seed available for reading', async () => {
    const b = backend({ storage: { getItem: () => null, setItem: () => { throw new Error('quota'); } } });
    const before = await b.loadLibrary();
    expect((await b.getStoreStatus()).mode).toBe('readOnly');
    await expect(b.setFavorite('p1', true)).rejects.toThrow('저장하지 못했어요');
    expect(await b.loadLibrary()).toEqual(before);
  });

  it('rolls back every kind of mutation on quota failure, and lets a failed import be retried', async () => {
    let refuse = false;
    const storage: StorageLike = {
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => { if (refuse) throw new Error('quota'); localStorage.setItem(key, value); },
    };
    const b = backend({ storage });
    const before = await b.loadLibrary();
    const file = registerBrowserFile('retry.json', JSON.stringify({ ...fixture, prompts: [makePrompt({ id: 'imported' })] }));
    refuse = true;
    const mutations = [
      () => b.upsertPrompt(makePrompt()), () => b.deletePrompt('p1'), () => b.duplicatePrompt('p1'),
      () => b.setFavorite('p1', true), () => b.recordPromptUse('p1'),
      () => b.upsertCategory({ id: 'new', name: 'new', icon: 'folder', order: 0 }),
      () => b.deleteCategory('cat-a', 'cat-b'), () => b.reorderCategories(['cat-b', 'cat-a']),
      () => b.updateSettings({ ...DEFAULT_SETTINGS, theme: 'dark' }),
    ];
    for (const mutate of mutations) {
      await expect(mutate()).rejects.toThrow('저장하지 못했어요');
      expect(await b.loadLibrary()).toEqual(before);
      expect(storedLibrary()).toEqual(before);
    }
    await expect(b.importLibrary(file, 'replace')).rejects.toThrow('교체 전 자동 백업에 실패해 기존 라이브러리를 유지했어요.');
    expect(storedLibrary()).toEqual(before);
    refuse = false;
    expect((await b.importLibrary(file, 'replace')).prompts[0].id).toBe('imported');
    expect((await backend().loadLibrary()).prompts[0].id).toBe('imported');
  });

  it('seeds on first load, stamping createdAt = now and updatedAt = 0 (never edited), and persists it', async () => {
    const lib = await backend().loadLibrary();
    expect(lib.version).toBe(1);
    expect(lib.categories).toEqual(fixture.categories);
    expect(lib.prompts.map((p) => p.id)).toEqual(['p1', 'p2']);
    for (const p of lib.prompts) {
      expect(p.createdAt).toBe(clock);
      expect(p.updatedAt).toBe(0);
    }
    expect(lib.prompts[0].useCount).toBe(3); // everything else comes from the seed
    expect(lib.settings).toEqual(DEFAULT_SETTINGS);
    expect(storedLibrary()).toEqual(lib);
  });

  it('seeds from seed-data.json by default', async () => {
    const lib = await new MockBackend({ now }).loadLibrary();
    expect(lib.categories.map((c) => c.id)).toEqual(
      [...seedLibrary.categories].sort((a, b) => a.order - b.order).map((c) => c.id),
    );
    expect(lib.categories.map((c) => c.order)).toEqual(lib.categories.map((_, i) => i));
    expect(lib.prompts.map((p) => p.id)).toEqual(seedLibrary.prompts.map((p) => p.id));
    expect(lib.prompts.every((p) => p.createdAt === clock && p.updatedAt === 0)).toBe(true);
  });

  it('does not re-seed once data exists', async () => {
    const first = backend();
    await first.loadLibrary();
    clock += 10_000;
    const lib = await first.loadLibrary();
    expect(lib.prompts[0].createdAt).toBe(1_000_000);
    const again = await backend().loadLibrary();
    expect(again.prompts[0].createdAt).toBe(1_000_000);
  });

  it('persists across instances through localStorage', async () => {
    const a = backend();
    await a.upsertPrompt(makePrompt({ id: 'p3', title: '번역' }));
    await a.setFavorite('p1', true);
    await a.upsertCategory({ id: '', name: '새 카테고리', icon: 'tag', order: 0 });
    const lib = await backend().loadLibrary();
    expect(lib.prompts.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    expect(lib.prompts[0].favorite).toBe(true);
    expect(lib.categories.map((c) => c.name)).toEqual(['글쓰기', 'Coding', '새 카테고리']);
  });

  it('keeps a corrupt stored library aside and starts from the seed', async () => {
    localStorage.setItem(STORAGE_KEY, '{not json');
    const lib = await backend().loadLibrary();
    expect(lib.prompts.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(localStorage.getItem(`${STORAGE_KEY}.corrupt-${clock}`)).toBe('{not json');
    expect(storedLibrary().prompts).toHaveLength(2);
  });

  it('counts an unknown library version as corrupt', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...fixture, version: 2, prompts: [] }));
    const b = backend();
    expect((await b.loadLibrary()).prompts).toHaveLength(2); // the seed
    expect((await b.getStoreStatus()).mode).toBe('reset');
  });

  it('never overwrites unreadable data it could not keep aside', async () => {
    const data = new Map<string, string>([[STORAGE_KEY, '{not json']]);
    const storage: StorageLike = {
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        if (key !== STORAGE_KEY) throw new Error('QuotaExceededError');
        data.set(key, value);
      },
    };
    const b = backend({ storage });
    await expect(b.upsertPrompt(makePrompt({ id: 'p3' }))).rejects.toThrow('저장하지 못했어요');
    expect(data.get(STORAGE_KEY)).toBe('{not json');
    expect(await b.getStoreStatus()).toMatchObject({ mode: 'readOnly', message: STORE_MESSAGES.readOnly });
  });

  it('works without storage', async () => {
    const memory = backend({ storage: null });
    await memory.deletePrompt('p2');
    expect((await memory.loadLibrary()).prompts.map((p) => p.id)).toEqual(['p1']);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('reports a normal store status, or reset with the key it kept the unreadable data under', async () => {
    expect(await backend().getStoreStatus()).toEqual({
      mode: 'normal',
      message: '',
      preservedFiles: [],
      shortcutError: '',
    });

    localStorage.clear();
    localStorage.setItem(STORAGE_KEY, '{not json');
    localStorage.setItem(`${STORAGE_KEY}.corrupt-${clock}`, 'an older one');
    const status = await backend().getStoreStatus();
    expect(status).toEqual({
      mode: 'reset',
      message: '라이브러리 파일을 읽을 수 없어 기본 라이브러리로 시작했어요. 원래 파일은 따로 보관했어요.',
      preservedFiles: [`${STORAGE_KEY}.corrupt-${clock}-1`],
      shortcutError: '',
    });
    expect(localStorage.getItem(status.preservedFiles[0])).toBe('{not json');
    expect(localStorage.getItem(`${STORAGE_KEY}.corrupt-${clock}`)).toBe('an older one');
  });

  it('repairs a stored library on load: enums, ids, category order, variables', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        categories: [
          { id: 'c-late', name: '뒤', icon: 'unicorn', order: 10 },
          { id: 'c-early', name: '앞', icon: 'pen', order: 5 },
          { id: 'c-early', name: '앞 (중복)', icon: 'code', order: 7 },
        ],
        prompts: [
          { ...makePrompt({ id: 'dup', title: '옛 버전', categoryId: 'c-late', updatedAt: 10 }) },
          {
            ...makePrompt({ id: 'kinds', title: '  변수 종류  ', categoryId: 'gone', template: '{{a}} {{b}}' }),
            variables: [
              { name: 'a', kind: 'slider', options: [], defaultValue: '1', description: '' },
              { name: 'stale', kind: 'text', options: [], defaultValue: '', description: '' },
            ],
          },
          { ...makePrompt({ id: 'dup', title: '새 버전', categoryId: 'c-late', updatedAt: 20 }) },
          { ...makePrompt({ id: 'dup', title: '더 옛 버전', categoryId: 'c-late', updatedAt: 5 }) },
        ],
        settings: { theme: 'sepia', globalShortcut: 'Alt+Shift+K', closeToTray: false },
      }),
    );
    const lib = await backend().loadLibrary();
    expect(lib.categories).toEqual([
      { id: 'c-early', name: '앞', icon: 'pen', order: 0 },
      { id: 'c-late', name: '뒤', icon: 'folder', order: 1 },
    ]);
    expect(lib.prompts.map((p) => [p.id, p.title, p.categoryId])).toEqual([
      ['dup', '새 버전', 'c-late'],
      ['kinds', '변수 종류', 'c-early'],
    ]);
    expect(lib.prompts[1].variables).toEqual([
      { name: 'a', kind: 'text', options: [], defaultValue: '1', description: '' },
      { name: 'b', kind: 'text', options: [], defaultValue: '', description: '' },
    ]);
    // Saved by v1 (no hideAfterCopy/autoPaste): the v2 fields get their defaults.
    expect(lib.settings).toEqual({
      theme: 'system',
      language: 'system',
      globalShortcut: 'Alt+Shift+K',
      closeToTray: false,
      hideAfterCopy: false,
      autoPaste: true,
    });
    expect(storedLibrary()).not.toEqual(lib); // only a successful user mutation saves repairs
  });

  it('gives a stored library without categories an 일반 category', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, categories: [], prompts: [makePrompt({ id: 'p1' })], settings: DEFAULT_SETTINGS }),
    );
    const lib = await backend({ newId: () => 'cat-general' }).loadLibrary();
    expect(lib.categories).toEqual([{ id: 'cat-general', name: '일반', icon: 'folder', order: 0 }]);
    expect(lib.prompts[0].categoryId).toBe('cat-general');
  });

  it('returns deep copies', async () => {
    const b = backend();
    const lib = await b.loadLibrary();
    lib.prompts[0].title = 'changed';
    lib.prompts[0].tags.push('x');
    lib.categories.pop();
    const saved = await b.recordPromptUse('p1');
    saved.useCount = 999;
    const fresh = await b.loadLibrary();
    expect(fresh.prompts[0].title).toBe('요약');
    expect(fresh.prompts[0].tags).toEqual(['요약']);
    expect(fresh.prompts[0].useCount).toBe(4);
    expect(fresh.categories).toHaveLength(2);
  });
});

describe('upsertPrompt', () => {
  it('creates a prompt with a new UUID when the id is empty', async () => {
    const b = backend();
    clock = 2_000_000;
    const saved = await b.upsertPrompt(
      makePrompt({ id: '', title: '  번역  ', tags: [' a ', 'b', 'A', '', 'b'], createdAt: 5, updatedAt: 5 }),
    );
    expect(saved.id).toMatch(UUID_RE);
    expect(saved.title).toBe('번역');
    expect(saved.tags).toEqual(['a', 'b']);
    expect(saved.createdAt).toBe(2_000_000);
    expect(saved.updatedAt).toBe(2_000_000);
    const lib = await b.loadLibrary();
    expect(lib.prompts[lib.prompts.length - 1]).toEqual(saved);
  });

  it('creates a prompt with the given id when it is unknown', async () => {
    const saved = await backend().upsertPrompt(makePrompt({ id: 'custom-id' }));
    expect(saved.id).toBe('custom-id');
  });

  it('keeps at most 20 tags', async () => {
    const tags = Array.from({ length: 25 }, (_, i) => `tag${i}`);
    const saved = await backend().upsertPrompt(makePrompt({ tags }));
    expect(saved.tags).toEqual(tags.slice(0, 20));
  });

  it('updates an existing prompt: createdAt and usage stats kept, updatedAt = now', async () => {
    const b = backend();
    const [p1] = (await b.loadLibrary()).prompts;
    clock = 3_000_000;
    const saved = await b.upsertPrompt({
      ...p1,
      title: '긴 글 요약',
      template: '{{text}}를 {{n}}줄로 요약',
      variables: [
        { name: 'text', kind: 'multiline', options: [], defaultValue: '', description: '' },
        { name: 'n', kind: 'select', options: ['3', '5'], defaultValue: '3', description: '' },
      ],
      useCount: 0,
      lastUsedAt: null,
      createdAt: 42,
    });
    expect(saved).toMatchObject({
      id: 'p1',
      title: '긴 글 요약',
      useCount: 3,
      lastUsedAt: 500,
      createdAt: 1_000_000,
      updatedAt: 3_000_000,
    });
    expect(saved.variables.map((v) => v.name)).toEqual(['text', 'n']);
    const lib = await b.loadLibrary();
    expect(lib.prompts).toHaveLength(2);
    expect(lib.prompts[0]).toEqual(saved);
  });

  it('validates the title', async () => {
    const b = backend();
    expect((await errorOf(b.upsertPrompt(makePrompt({ title: '' })))).message).toBe('제목을 입력하세요.');
    expect((await errorOf(b.upsertPrompt(makePrompt({ title: '  \n ' })))).message).toBe('제목을 입력하세요.');
    expect((await errorOf(b.upsertPrompt(makePrompt({ title: '가'.repeat(201) })))).message).toBe(
      '제목은 200자 이하로 입력하세요.',
    );
    await expect(b.upsertPrompt(makePrompt({ title: '가'.repeat(200) }))).resolves.toBeTruthy();
  });

  it('validates the template', async () => {
    const error = await errorOf(backend().upsertPrompt(makePrompt({ template: '   ' })));
    expect(error.message).toBe('템플릿을 입력하세요.');
  });

  it('requires an existing category', async () => {
    const error = await errorOf(backend().upsertPrompt(makePrompt({ categoryId: 'nope' })));
    expect(error.message).toBe('카테고리를 찾을 수 없어요.');
  });

  it('rejects duplicate variable names', async () => {
    const spec = { name: '언어', kind: 'text' as const, options: [], defaultValue: '', description: '' };
    const error = await errorOf(
      backend().upsertPrompt(makePrompt({ template: '{{언어}}', variables: [spec, { ...spec }] })),
    );
    expect(error.message).toBe('변수 이름이 중복됐어요: 언어');
  });

  it('enforces the import limits on save, so every export can be imported again', async () => {
    const b = backend();
    const long = '가'.repeat(2_001); // characters, not bytes: 2,001 Hangul syllables are 6,003 bytes
    const spec = (overrides: Partial<VariableSpec> = {}): VariableSpec => ({
      name: 'text',
      kind: 'text',
      options: [],
      defaultValue: '',
      description: '',
      ...overrides,
    });
    const fiftyOne = Array.from({ length: 51 }, (_, i) => `{{v${i}}}`).join(' ');
    const fiftyOneSpecs = Array.from({ length: 51 }, (_, i) => spec({ name: `v${i}` }));
    const cases: [Partial<Prompt>, string][] = [
      [{ template: `{{text}} ${'a'.repeat(100_000)}` }, '템플릿은 100,000자 이하로 입력하세요.'],
      [{ template: fiftyOne, variables: fiftyOneSpecs }, '변수는 50개까지 쓸 수 있어요.'],
      [{ template: '{{text}}', variables: fiftyOneSpecs }, '변수는 50개까지 쓸 수 있어요.'],
      [{ template: fiftyOne, variables: [] }, '변수는 50개까지 쓸 수 있어요.'],
      [{ description: long }, '한 줄 설명은 2,000자 이하로 입력하세요.'],
      [{ usageNote: long }, '‘언제 쓰나요’는 2,000자 이하로 입력하세요.'],
      [{ tags: ['짧은 태그', long] }, '태그는 2,000자 이하로 입력하세요.'],
      [{ template: `{{${long}}}`, variables: [spec({ name: long })] }, '변수 이름은 2,000자 이하로 입력하세요.'],
      [{ variables: [spec({ defaultValue: long })] }, '기본값은 2,000자 이하로 입력하세요.'],
      [{ variables: [spec({ description: long })] }, '입력 힌트는 2,000자 이하로 입력하세요.'],
      [
        { variables: [spec({ kind: 'select', options: ['하나', long], defaultValue: '하나' })] },
        '선택지는 2,000자 이하로 입력하세요.',
      ],
    ];
    for (const [overrides, message] of cases) {
      expect((await errorOf(b.upsertPrompt(makePrompt({ id: 'limits', ...overrides })))).message).toBe(message);
    }
    expect((await b.loadLibrary()).prompts.map((p) => p.id)).toEqual(['p1', 'p2']);

    // Order: duplicate variables first, then the template length, then the number of variables …
    const duplicate = [spec(), spec()];
    expect((await errorOf(b.upsertPrompt(makePrompt({ template: `{{text}}${'a'.repeat(100_001)}`, variables: duplicate })))).message).toBe(
      '변수 이름이 중복됐어요: text',
    );
    expect(
      (
        await errorOf(
          b.upsertPrompt(
            makePrompt({ template: `${fiftyOne}${'a'.repeat(100_001)}`, variables: fiftyOneSpecs, description: long }),
          ),
        )
      ).message,
    ).toBe('템플릿은 100,000자 이하로 입력하세요.');
    expect(
      (await errorOf(b.upsertPrompt(makePrompt({ template: fiftyOne, variables: fiftyOneSpecs, description: long })))).message,
    ).toBe('변수는 50개까지 쓸 수 있어요.');
    expect((await errorOf(b.upsertPrompt(makePrompt({ description: long, usageNote: long })))).message).toBe(
      '한 줄 설명은 2,000자 이하로 입력하세요.',
    );

    // Exactly at the limits is fine (surrounding spaces are trimmed first).
    const atLimit = '가'.repeat(2_000);
    const saved = await b.upsertPrompt(
      makePrompt({
        id: 'at-limits',
        template: `${Array.from({ length: 50 }, (_, i) => `{{v${i}}}`).join(' ')}`,
        variables: [],
        description: ` ${atLimit} `,
        usageNote: atLimit,
        tags: [atLimit],
      }),
    );
    expect(saved.description).toBe(atLimit);
  });

  it('does not change anything when validation fails', async () => {
    const b = backend();
    const before = await b.loadLibrary();
    await errorOf(b.upsertPrompt({ ...before.prompts[0], title: '' }));
    expect(await b.loadLibrary()).toEqual(before);
  });
});

describe('prompt commands', () => {
  it('deletePrompt removes the prompt', async () => {
    const b = backend();
    await b.deletePrompt('p1');
    expect((await b.loadLibrary()).prompts.map((p) => p.id)).toEqual(['p2']);
    expect(storedLibrary().prompts.map((p) => p.id)).toEqual(['p2']);
  });

  it('commands on an unknown prompt fail', async () => {
    const b = backend();
    for (const call of [
      b.deletePrompt('nope'),
      b.duplicatePrompt('nope'),
      b.setFavorite('nope', true),
      b.recordPromptUse('nope'),
    ]) {
      expect((await errorOf(call)).message).toBe('프롬프트를 찾을 수 없어요.');
    }
  });

  it('duplicatePrompt copies with a new id, (사본) title and reset usage', async () => {
    const b = backend();
    await b.recordPromptUse('p2');
    clock = 4_000_000;
    const copy = await b.duplicatePrompt('p2');
    expect(copy.id).toMatch(UUID_RE);
    expect(copy).toMatchObject({
      title: '코드 리뷰 (사본)',
      categoryId: 'cat-b',
      template: '{{code}} 리뷰',
      favorite: false,
      useCount: 0,
      lastUsedAt: null,
      createdAt: 4_000_000,
      updatedAt: 4_000_000,
    });
    const lib = await b.loadLibrary();
    expect(lib.prompts.map((p) => p.id)).toEqual(['p1', 'p2', copy.id]);
    expect(lib.prompts[1]).toMatchObject({ title: '코드 리뷰', favorite: true, useCount: 1 });
    // the copy does not share arrays with the original
    expect(lib.prompts[2].variables).toEqual(lib.prompts[1].variables);
  });

  it('duplicatePrompt keeps the title within 200 characters', async () => {
    const b = backend();
    const long = await b.upsertPrompt(makePrompt({ id: 'long', title: '가'.repeat(200) }));
    const copy = await b.duplicatePrompt(long.id);
    expect(copy.title.endsWith(' (사본)')).toBe(true);
    expect([...copy.title]).toHaveLength(200);
  });

  it('setFavorite does not touch updatedAt', async () => {
    const b = backend();
    clock = 2_000_000;
    await b.upsertPrompt({ ...(await b.loadLibrary()).prompts[0], title: '요약 (수정)' }); // updatedAt 2_000_000
    clock = 5_000_000;
    const saved = await b.setFavorite('p1', true);
    expect(saved.favorite).toBe(true);
    expect(saved.updatedAt).toBe(2_000_000);
    const off = await b.setFavorite('p1', false);
    expect(off.favorite).toBe(false);
    expect(storedLibrary().prompts[0]).toMatchObject({ favorite: false, updatedAt: 2_000_000 });
  });

  it('recordPromptUse increments useCount and sets lastUsedAt', async () => {
    const b = backend();
    await b.loadLibrary(); // seeded: updatedAt 0
    clock = 6_000_000;
    const once = await b.recordPromptUse('p1');
    expect(once).toMatchObject({ useCount: 4, lastUsedAt: 6_000_000, updatedAt: 0 });
    clock = 6_500_000;
    const twice = await b.recordPromptUse('p1');
    expect(twice).toMatchObject({ useCount: 5, lastUsedAt: 6_500_000 });
    expect(storedLibrary().prompts[0].useCount).toBe(5);
  });
});

describe('categories', () => {
  it('creates a category with order = max + 1 and a new UUID', async () => {
    const b = backend();
    const saved = await b.upsertCategory({ id: '', name: '  번역  ', icon: 'translate', order: 0 });
    expect(saved).toMatchObject({ name: '번역', icon: 'translate', order: 2 });
    expect(saved.id).toMatch(UUID_RE);
    const next = await b.upsertCategory({ id: 'cat-c', name: '마케팅', icon: 'megaphone', order: 0 });
    expect(next).toEqual({ id: 'cat-c', name: '마케팅', icon: 'megaphone', order: 3 });
  });

  it('updates name and icon but keeps the order', async () => {
    const b = backend();
    const saved = await b.upsertCategory({ id: 'cat-b', name: '개발', icon: 'chart', order: 99 });
    expect(saved).toEqual({ id: 'cat-b', name: '개발', icon: 'chart', order: 1 });
    expect((await b.loadLibrary()).categories[1]).toEqual(saved);
  });

  it('allows renaming a category to a different case of its own name', async () => {
    const saved = await backend().upsertCategory({ id: 'cat-b', name: 'CODING', icon: 'code', order: 1 });
    expect(saved.name).toBe('CODING');
  });

  it('compares category names after NFC and case folding', async () => {
    const b = backend();
    await b.upsertCategory({ id: 'cat-cafe', name: 'Café', icon: 'chat', order: 0 });
    const decomposed = (name: string): Category => ({ id: '', name, icon: 'folder', order: 0 });
    expect((await errorOf(b.upsertCategory(decomposed('CAFÉ')))).message).toBe('같은 이름의 카테고리가 이미 있어요.');
    expect((await errorOf(b.upsertCategory(decomposed('글쓰기'.normalize('NFD'))))).message).toBe(
      '같은 이름의 카테고리가 이미 있어요.',
    );
    await expect(b.upsertCategory(decomposed('Cafe'))).resolves.toMatchObject({ name: 'Cafe' });
  });

  it('validates category names', async () => {
    const b = backend();
    const cat = (name: string): Category => ({ id: '', name, icon: 'folder', order: 0 });
    expect((await errorOf(b.upsertCategory(cat('  ')))).message).toBe('카테고리 이름을 입력하세요.');
    expect((await errorOf(b.upsertCategory(cat('가'.repeat(41))))).message).toBe(
      '카테고리 이름은 40자 이하로 입력하세요.',
    );
    expect((await errorOf(b.upsertCategory(cat('coding')))).message).toBe('같은 이름의 카테고리가 이미 있어요.');
    expect((await errorOf(b.upsertCategory({ ...cat(' 글쓰기 '), id: 'cat-b' }))).message).toBe(
      '같은 이름의 카테고리가 이미 있어요.',
    );
    await expect(b.upsertCategory(cat('가'.repeat(40)))).resolves.toBeTruthy();
  });

  it('deleteCategory moves its prompts, stamping them updatedAt = now, and returns the library', async () => {
    const b = backend();
    await b.loadLibrary(); // seeded: updatedAt 0
    clock = 7_000_000;
    const lib = await b.deleteCategory('cat-b', 'cat-a');
    expect(lib.categories.map((c) => c.id)).toEqual(['cat-a']);
    expect(lib.prompts.map((p) => [p.id, p.categoryId, p.updatedAt])).toEqual([
      ['p1', 'cat-a', 0], // not moved: untouched
      ['p2', 'cat-a', 7_000_000],
    ]);
    expect(storedLibrary()).toEqual(lib);
  });

  it('deleteCategory refuses the last category', async () => {
    const b = backend();
    await b.deleteCategory('cat-b', 'cat-a');
    expect((await errorOf(b.deleteCategory('cat-a', 'cat-a'))).message).toBe('마지막 카테고리는 삭제할 수 없어요.');
    expect((await b.loadLibrary()).categories).toHaveLength(1);
  });

  it('deleteCategory validates its arguments', async () => {
    const b = backend();
    expect((await errorOf(b.deleteCategory('nope', 'cat-a'))).message).toBe('카테고리를 찾을 수 없어요.');
    expect((await errorOf(b.deleteCategory('cat-b', 'cat-b'))).message).toBe('옮길 카테고리를 다시 골라주세요.');
    expect((await errorOf(b.deleteCategory('cat-b', 'nope'))).message).toBe('옮길 카테고리를 다시 골라주세요.');
    expect((await b.loadLibrary()).categories).toHaveLength(2);
  });

  it('reorderCategories sets order = index', async () => {
    const b = backend();
    await b.upsertCategory({ id: 'cat-c', name: '번역', icon: 'translate', order: 0 });
    const result = await b.reorderCategories(['cat-c', 'cat-a', 'cat-b']);
    expect(result.map((c) => [c.id, c.order])).toEqual([
      ['cat-c', 0],
      ['cat-a', 1],
      ['cat-b', 2],
    ]);
    expect((await b.loadLibrary()).categories).toEqual(result);
  });

  it('reorderCategories ignores unknown ids and appends missing ones', async () => {
    const b = backend();
    await b.upsertCategory({ id: 'cat-c', name: '번역', icon: 'translate', order: 0 });
    const result = await b.reorderCategories(['cat-b', 'ghost', 'cat-b']);
    expect(result.map((c) => [c.id, c.order])).toEqual([
      ['cat-b', 0],
      ['cat-a', 1],
      ['cat-c', 2],
    ]);
  });
});

describe('settings, export and data dir', () => {
  it.each([['en', ' (Copy)'], ['ko', ' (사본)'], ['zh', '（副本）'], ['ja', '（コピー）'], ['system', ' (사본)']] as const)(
    'keeps dock settings and localizes the copy suffix for %s', async (language, suffix) => {
      const b = backend();
      await b.updateSettings({ language, dockLeft: false, dockPinned: true });
      const reopened = backend();
      expect((await reopened.loadLibrary()).settings).toMatchObject({ dockLeft: false, dockPinned: true });
      expect((await reopened.duplicatePrompt('p1')).title).toBe('요약' + suffix);
    });

  it('round-trips a stored v1 select with 201 options through full, selected and automatic backups', async () => {
    const options = Array.from({ length: 201 }, (_, i) => `choice-${i}`);
    const p = makePrompt();
    const spec: VariableSpec = { ...p.variables[0], kind: 'select', options, defaultValue: options[200] };
    const legacy = { ...p, variables: [spec] };
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...fixture, prompts: [legacy] }));
    const download = vi.fn();
    const b = backend({ download });
    const [loaded] = (await b.loadLibrary()).prompts;
    expect(loaded.variables[0]).toEqual(spec);
    await b.setFavorite(loaded.id, !loaded.favorite);
    expect((await b.restoreAutoBackup()).prompts[0].variables[0]).toEqual(spec);
    for (const ids of [undefined, [loaded.id]]) {
      await b.exportLibrary(BROWSER_DOWNLOAD_PATH, ids);
      const json = JSON.parse(download.mock.lastCall![1]);
      expect(json.preserveLegacyVariableOptions).toBe(true);
      const imported = await backend({ storage: null }).importLibrary(registerBrowserFile('legacy.json', JSON.stringify(json)), 'replace');
      expect(imported.prompts[0].variables[0]).toEqual(spec);
      delete json.preserveLegacyVariableOptions;
      await expect(b.importLibrary(registerBrowserFile('raw.json', JSON.stringify(json)), 'replace')).rejects.toThrow();
      json.preserveLegacyVariableOptions = true;
      json.prompts[0].variables[0].options[200] = 'x'.repeat(IMPORT_LIMITS.maxTextChars + 1);
      await expect(b.importLibrary(registerBrowserFile('invalid.json', JSON.stringify(json)), 'replace')).rejects.toThrow();
    }
    await expect(b.upsertPrompt({ ...loaded, id: 'new' })).rejects.toThrow('선택지는 200개까지');
  });

  it('restores legacy choices from a delete receipt and from history after the live option count is reduced', async () => {
    const options = Array.from({ length: 201 }, (_, i) => `choice-${i}`);
    const prompt = makePrompt();
    const spec: VariableSpec = { ...prompt.variables[0], kind: 'select', options, defaultValue: options[200] };
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...fixture, prompts: [{ ...prompt, variables: [spec] }] }));
    const download = vi.fn();
    const b = backend({ download });
    const { deleted } = await b.deletePrompts([prompt.id]);
    const [restored] = (await b.restorePrompts(deleted)).prompts;
    expect(restored.variables[0]).toEqual(spec);
    await b.upsertPrompt({ ...restored, variables: [{ ...spec, options: options.slice(0, 200), defaultValue: options[0] }] });
    for (const ids of [undefined, [prompt.id]]) {
      await b.exportLibrary(BROWSER_DOWNLOAD_PATH, ids);
      const json = JSON.parse(download.mock.lastCall![1]);
      expect(json.preserveLegacyVariableOptions).toBe(true);
      const copy = backend({ storage: null });
      await copy.importLibrary(registerBrowserFile('snapshots.json', JSON.stringify(json)), 'replace');
      const [row] = await copy.listPromptRevisions(prompt.id);
      expect((await copy.restorePromptRevision(prompt.id, row.id)).variables[0]).toEqual(spec);
      delete json.preserveLegacyVariableOptions;
      await expect(copy.importLibrary(registerBrowserFile('ordinary.json', JSON.stringify(json)), 'replace')).rejects.toThrow();
    }
  });

  it('checks option counts on save and on raw imports before unused variables are removed', async () => {
    const b = backend();
    const p = makePrompt();
    const variable = { ...p.variables[0], kind: 'select' as const,
      options: Array.from({ length: IMPORT_LIMITS.maxVariableOptions }, (_, i) => String(i)) };
    await b.upsertPrompt({ ...p, variables: [variable] });
    const oversized = { ...p, variables: [{ ...variable, options: [...variable.options, 'overflow'] }] };
    await expect(b.upsertPrompt(oversized)).rejects.toThrow('선택지는 200개까지 넣을 수 있어요.');
    const file = registerBrowserFile('oversized.json', JSON.stringify({ ...fixture, prompts: [{ ...oversized, template: 'plain' }] }));
    await expect(b.importLibrary(file, 'replace')).rejects.toThrow('가져올 파일 형식이 올바르지 않아요.');
  });

  it('keeps edit timestamps for tag operations that change nothing', async () => {
    const b = backend();
    const p = (await b.loadLibrary()).prompts[0];
    for (const action of [{ kind: 'addTags', tags: [' ', ...p.tags] }, { kind: 'removeTags', tags: ['absent'] }] as const) {
      clock++;
      expect((await b.bulkPrompts([p.id], { kind: action.kind, tags: [...action.tags] })).prompts[0]).toEqual(p);
    }
  });
  it('updateSettings saves and returns the settings', async () => {
    const b = backend();
    const settings = {
      theme: 'dark',
      language: 'system',
      globalShortcut: 'Alt+Space',
      closeToTray: false,
      hideAfterCopy: true,
      autoPaste: false,
    } as const;
    const saved = await b.updateSettings(settings);
    expect(saved).toEqual(settings);
    expect((await backend().loadLibrary()).settings).toEqual(saved);
  });

  it('updateSettings keeps the stored value of a missing or mistyped field', async () => {
    const b = backend();
    await b.updateSettings({ ...DEFAULT_SETTINGS, hideAfterCopy: true, autoPaste: false });
    const partial = { theme: 'light', globalShortcut: 'Alt+K', closeToTray: true, autoPaste: 'yes' } as unknown as Settings;
    const saved = await b.updateSettings(partial);
    expect(saved).toEqual({
      theme: 'light',
      language: 'system',
      globalShortcut: 'Alt+K',
      closeToTray: true,
      hideAfterCopy: true,
      autoPaste: false,
    });
  });

  it('exportLibrary downloads the pretty-printed library', async () => {
    const download = vi.fn();
    const b = backend({ download });
    await b.exportLibrary(BROWSER_DOWNLOAD_PATH);
    expect(download).toHaveBeenCalledTimes(1);
    const [fileName, text] = download.mock.calls[0] as [string, string];
    expect(fileName).toBe('promptbox-backup.json');
    expect(text).toBe(JSON.stringify(await b.loadLibrary(), null, 2));
  });

  it('getDataDir and revealDataDir work', async () => {
    const b = backend();
    expect(await b.getDataDir()).toContain(STORAGE_KEY);
    await expect(b.revealDataDir()).resolves.toBeUndefined();
  });
});

describe('importLibrary', () => {
  function file(content: unknown): string {
    return registerBrowserFile('backup.json', typeof content === 'string' ? content : JSON.stringify(content));
  }

  it('changes input generation only on replacement, even when prompt IDs and incoming generations match', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fixture));
    const b = backend();
    const incoming = { ...fixture, inputGeneration: '0de7b329-b065-4aa4-bea1-5fbb51798956' };
    expect(await b.loadLibrary()).not.toHaveProperty('inputGeneration');
    expect(await b.importLibrary(file(incoming), 'merge')).not.toHaveProperty('inputGeneration');
    await b.setFavorite('p1', true);
    expect(storedLibrary()).not.toHaveProperty('inputGeneration');

    const first = await b.importLibrary(file(incoming), 'replace');
    expect(first.inputGeneration).toMatch(UUID_RE);
    expect(first.inputGeneration).not.toBe(incoming.inputGeneration);
    await b.setFavorite('p1', true);
    expect((await b.importLibrary(file(incoming), 'merge')).inputGeneration).toBe(first.inputGeneration);
    const other = backend();
    expect((await other.loadLibrary()).inputGeneration).toBe(first.inputGeneration);
    const second = await other.importLibrary(file(first), 'replace');
    await b.refreshStorage();
    expect((await b.loadLibrary()).inputGeneration).toBe(second.inputGeneration);
    const restored = await b.restoreAutoBackup();
    const again = await b.restoreAutoBackup();
    const generations = [first, second, restored, again].map(library => library.inputGeneration);
    for (const value of generations) expect(value).toMatch(UUID_RE);
    expect(new Set(generations).size).toBe(4);
    expect((await backend().loadLibrary()).inputGeneration).toBe(again.inputGeneration);
  });

  it('keeps the committed generation through a failed replace and a failed backup restore', async () => {
    let refusePrimary = false;
    const storage: StorageLike = {
      getItem: key => localStorage.getItem(key),
      setItem: (key, value) => {
        if (refusePrimary && key === STORAGE_KEY) throw new Error('quota');
        localStorage.setItem(key, value);
      },
      removeItem: key => localStorage.removeItem(key),
    };
    const b = backend({ storage });
    const before = await b.importLibrary(file(fixture), 'replace');
    refusePrimary = true;
    await expect(b.importLibrary(file(before), 'replace')).rejects.toThrow();
    await expect(b.restoreAutoBackup()).rejects.toThrow();
    expect(await b.loadLibrary()).toEqual(before);
    expect(await backend({ storage }).loadLibrary()).toEqual(before);
  });

  it('assigns a fresh generation when a corrupt primary is replaced by the seed', async () => {
    const first = await backend().loadLibrary();
    expect(first.inputGeneration).toMatch(UUID_RE);
    localStorage.setItem(STORAGE_KEY, '{broken');
    const reset = await backend().loadLibrary();
    expect(reset.inputGeneration).toMatch(UUID_RE);
    expect(reset.inputGeneration).not.toBe(first.inputGeneration);
    expect((await backend().loadLibrary()).inputGeneration).toBe(reset.inputGeneration);
  });

  it('normalizes and exports variable opt-outs and treats them as editor changes', async () => {
    const download = vi.fn();
    const b = backend({ download });
    const original = (await b.loadLibrary()).prompts[0];
    const edited = {
      ...original,
      template: '{{text}} {{legacy}} {{new}}',
      variables: [
        { ...original.variables[0], name: ' legacy ', rememberLastInput: true },
        { ...original.variables[0], name: ' text ', rememberLastInput: false },
      ],
    };
    await b.importLibrary(file({ ...fixture, prompts: [edited] }), 'replace');
    await b.exportLibrary(BROWSER_DOWNLOAD_PATH);
    const exported: Library = JSON.parse(download.mock.calls[0][1]);
    expect(exported.prompts[0].variables.map((spec) => [spec.name, spec.rememberLastInput])).toEqual([
      ['text', false], ['legacy', undefined], ['new', undefined],
    ]);

    const saved = exported.prompts[0];
    const stale = { ...saved, variables: saved.variables.map((spec) => ({ ...spec, rememberLastInput: true })) };
    await expect(b.upsertPrompt({ ...stale, title: 'Stale edit' }, stale)).rejects.toThrow('다른 창에서');
  });

  it('rejects files that are not a library', async () => {
    const b = backend();
    const bad = [
      '{oops',
      '[]',
      { version: 1, categories: [] },
      { version: 2, categories: [], prompts: [] },
      { version: 1, categories: [{ id: 'x' }], prompts: [] },
      { version: 1, categories: [], prompts: [{ id: 'x', title: '', template: 'a' }] },
      { version: 1, categories: [], prompts: ['nope'] },
    ];
    for (const content of bad) {
      expect((await errorOf(b.importLibrary(file(content), 'merge'))).message).toBe(
        '가져올 파일 형식이 올바르지 않아요.',
      );
    }
    expect((await errorOf(b.importLibrary('browser-file:never-picked.json', 'merge'))).message).toBe(
      '가져올 파일 형식이 올바르지 않아요.',
    );
    expect((await b.loadLibrary()).prompts).toHaveLength(2);
  });

  it('rejects a file over 20 MB (UTF-8 bytes) with its own message', async () => {
    const b = backend();
    const tooLarge = 'x'.repeat(IMPORT_LIMITS.maxBytes + 1);
    expect((await errorOf(b.importLibrary(file(tooLarge), 'merge'))).message).toBe(
      '가져올 파일이 너무 커요. 20MB 이하만 가져올 수 있어요.',
    );
    // 7 million Hangul syllables: 7M UTF-16 units but 21M bytes.
    const wide = '가'.repeat(7_000_000);
    expect((await errorOf(b.importLibrary(file(wide), 'merge'))).message).toBe(
      '가져올 파일이 너무 커요. 20MB 이하만 가져올 수 있어요.',
    );
  });

  it('rejects files over the import limits', async () => {
    const b = backend();
    const category = (i: number) => ({ id: `c${i}`, name: `카테고리 ${i}`, icon: 'folder', order: i });
    const prompt = (overrides: Record<string, unknown>) => ({ ...makePrompt({ id: 'x', categoryId: 'c0', updatedAt: 1 }), ...overrides });
    const manyVariables = Array.from({ length: 51 }, (_, i) => `{{v${i}}}`).join(' ');
    const long = 'a'.repeat(IMPORT_LIMITS.maxTextChars + 1);
    const tooMuch = [
      { categories: Array.from({ length: 501 }, (_, i) => category(i)), prompts: [] },
      { categories: [category(0)], prompts: Array.from({ length: 20_001 }, (_, i) => prompt({ id: `p${i}` })) },
      { categories: [category(0)], prompts: [prompt({ template: 'a'.repeat(100_001) })] },
      { categories: [category(0)], prompts: [prompt({ description: long })] },
      { categories: [category(0)], prompts: [prompt({ usageNote: long })] },
      { categories: [category(0)], prompts: [prompt({ tags: [long] })] },
      { categories: [category(0)], prompts: [prompt({ title: '가'.repeat(201) })] },
      { categories: [category(0)], prompts: [prompt({ template: manyVariables, variables: [] })] },
      {
        categories: [category(0)],
        prompts: [prompt({ variables: Array.from({ length: 51 }, (_, i) => ({ name: `v${i}`, kind: 'text' })) })],
      },
      {
        categories: [category(0)],
        prompts: [prompt({ variables: [{ name: 'text', kind: 'text', options: [], defaultValue: long, description: '' }] })],
      },
      { categories: [{ ...category(0), name: '가'.repeat(41) }], prompts: [] },
    ];
    for (const content of tooMuch) {
      expect((await errorOf(b.importLibrary(file({ version: 1, ...content }), 'merge'))).message).toBe(
        '가져올 파일 형식이 올바르지 않아요.',
      );
    }
    expect((await b.loadLibrary()).prompts).toHaveLength(2);

    // Right at the limits is fine.
    const atLimits = {
      version: 1,
      categories: [category(0)],
      prompts: [
        prompt({
          template: `${Array.from({ length: 50 }, (_, i) => `{{v${i}}}`).join(' ')} ${'a'.repeat(1000)}`,
          description: 'b'.repeat(IMPORT_LIMITS.maxTextChars),
        }),
      ],
    };
    const lib = await b.importLibrary(file(atLimits), 'merge');
    expect(lib.prompts.find((p) => p.id === 'x')?.variables).toHaveLength(50);
  });

  it('checks lengths like Rust: on the normalised prompt, after variables are re-synced to the template', async () => {
    const b = backend();
    const long = 'a'.repeat(IMPORT_LIMITS.maxTextChars + 1);
    const base = { version: 1, categories: [{ id: 'cat-a', name: '글쓰기', icon: 'pen', order: 0 }] };
    const unusedSpec = {
      ...makePrompt({ id: 'unused', template: '{{text}}', updatedAt: 1 }),
      variables: [
        { name: 'text', kind: 'text', options: [], defaultValue: '', description: '' },
        { name: 'gone', kind: 'text', options: [], defaultValue: long, description: long },
      ],
    };
    const lib = await b.importLibrary(file({ ...base, prompts: [unusedSpec] }), 'merge');
    expect(lib.prompts.find((p) => p.id === 'unused')?.variables.map((v) => v.name)).toEqual(['text']);

    for (const prompt of [makePrompt({ id: long, updatedAt: 1 }), makePrompt({ id: 'x', categoryId: long, updatedAt: 1 })]) {
      expect((await errorOf(b.importLibrary(file({ ...base, prompts: [prompt] }), 'merge'))).message).toBe(
        '가져올 파일 형식이 올바르지 않아요.',
      );
    }
    const longCategoryId = { version: 1, categories: [{ id: long, name: '긴 id', icon: 'pen', order: 0 }], prompts: [] };
    expect((await errorOf(b.importLibrary(file(longCategoryId), 'merge'))).message).toBe('가져올 파일 형식이 올바르지 않아요.');
  });

  it('consumes the picked file', async () => {
    const b = backend();
    const path = file({ version: 1, categories: fixture.categories, prompts: [] });
    expect(path).toBe('browser-file:backup.json');
    await b.importLibrary(path, 'merge');
    expect((await errorOf(b.importLibrary(path, 'merge'))).message).toBe('가져올 파일 형식이 올바르지 않아요.');
  });

  it('merge: matches categories by id, then by name (case-insensitive), adds the rest', async () => {
    const b = backend();
    await b.loadLibrary(); // seeded at 1_000_000
    const lib = await b.importLibrary(
      file({
        version: 1,
        categories: [
          { id: 'cat-a', name: '다른 이름', icon: 'pen', order: 0 },
          { id: 'x-coding', name: 'coding', icon: 'code', order: 1 },
          { id: 'x-new', name: '새 카테고리', icon: 'sparkle', order: 2 },
        ],
        prompts: [
          makePrompt({ id: 'q1', title: 'in a', categoryId: 'cat-a', updatedAt: 10 }),
          makePrompt({ id: 'q2', title: 'in coding', categoryId: 'x-coding', updatedAt: 10 }),
          makePrompt({ id: 'q3', title: 'in new', categoryId: 'x-new', updatedAt: 10 }),
        ],
        settings: { theme: 'dark', globalShortcut: '', closeToTray: false, hideAfterCopy: true, autoPaste: false },
      }),
      'merge',
    );
    expect(lib.categories).toEqual([
      { id: 'cat-a', name: '글쓰기', icon: 'pen', order: 0 },
      { id: 'cat-b', name: 'Coding', icon: 'code', order: 1 },
      { id: 'x-new', name: '새 카테고리', icon: 'sparkle', order: 2 },
    ]);
    const categoryOf = Object.fromEntries(lib.prompts.map((p) => [p.id, p.categoryId]));
    expect(categoryOf).toEqual({
      p1: 'cat-a',
      p2: 'cat-b',
      q1: 'cat-a',
      q2: 'cat-b',
      q3: 'x-new',
    });
    expect(lib.settings).toEqual(DEFAULT_SETTINGS); // merge keeps local settings
    expect(storedLibrary()).toEqual(lib);
  });

  it('merge: a prompt with a known id wins only when its updatedAt is newer', async () => {
    const b = backend();
    const [, p2] = (await b.loadLibrary()).prompts; // seeded: updatedAt 0
    clock = 1_500_000;
    await b.upsertPrompt({ ...p2, description: '로컬에서 고침' }); // p2 updatedAt = 1_500_000
    const lib = await b.importLibrary(
      file({
        version: 1,
        categories: fixture.categories,
        prompts: [
          makePrompt({ id: 'p1', title: '새 버전', updatedAt: 2_000_000 }),
          makePrompt({ id: 'p2', title: '옛 버전', categoryId: 'cat-b', updatedAt: 999_999 }),
          makePrompt({ id: 'p9', title: '추가', updatedAt: 5 }),
        ],
      }),
      'merge',
    );
    expect(lib.prompts.map((p) => [p.id, p.title])).toEqual([
      ['p1', '새 버전'],
      ['p2', '코드 리뷰'],
      ['p9', '추가'],
    ]);
    expect(lib.prompts[0].updatedAt).toBe(2_000_000);
    expect(lib.prompts[2].updatedAt).toBe(5);
  });

  it('merge: any edited copy of a seed prompt wins (seed prompts are never-edited, updatedAt 0)', async () => {
    const b = backend();
    await b.loadLibrary();
    const lib = await b.importLibrary(
      file({ version: 1, categories: fixture.categories, prompts: [makePrompt({ id: 'p2', title: '다른 PC에서 고침', categoryId: 'cat-b', updatedAt: 1 })] }),
      'merge',
    );
    expect(lib.prompts[1].title).toBe('다른 PC에서 고침');
  });

  it('merge: a winning prompt keeps the larger useCount, the later lastUsedAt and the local favourite', async () => {
    const b = backend();
    await b.loadLibrary(); // p1: useCount 3, lastUsedAt 500, favorite false; p2: favorite true, never used
    const lib = await b.importLibrary(
      file({
        version: 1,
        categories: fixture.categories,
        prompts: [
          makePrompt({ id: 'p1', title: '요약 v2', favorite: true, useCount: 1, lastUsedAt: 900, updatedAt: 10 }),
          makePrompt({ id: 'p2', title: '리뷰 v2', categoryId: 'cat-b', useCount: 8, lastUsedAt: 300, updatedAt: 10 }),
        ],
      }),
      'merge',
    );
    expect(lib.prompts[0]).toMatchObject({ title: '요약 v2', favorite: false, useCount: 3, lastUsedAt: 900 });
    expect(lib.prompts[1]).toMatchObject({ title: '리뷰 v2', favorite: true, useCount: 8, lastUsedAt: 300 });
  });

  it('merge: matches categories by name after NFC and renumbers the order', async () => {
    const b = backend();
    await b.upsertCategory({ id: 'cat-c', name: '번역', icon: 'translate', order: 0 }); // order 2
    await b.deleteCategory('cat-b', 'cat-a'); // orders 0, 2 now
    const lib = await b.importLibrary(
      file({
        version: 1,
        categories: [
          { id: 'x-writing', name: '글쓰기'.normalize('NFD'), icon: 'pen', order: 0 },
          { id: 'x-new', name: '새 카테고리', icon: 'not-an-icon', order: 1 },
        ],
        prompts: [makePrompt({ id: 'q1', categoryId: 'x-writing', updatedAt: 1 })],
      }),
      'merge',
    );
    expect(lib.categories).toEqual([
      { id: 'cat-a', name: '글쓰기', icon: 'pen', order: 0 },
      { id: 'cat-c', name: '번역', icon: 'translate', order: 1 },
      { id: 'x-new', name: '새 카테고리', icon: 'folder', order: 2 },
    ]);
    expect(lib.prompts.find((p) => p.id === 'q1')?.categoryId).toBe('cat-a');
  });

  it('merge: an incoming prompt without updatedAt never overwrites', async () => {
    const b = backend();
    await b.loadLibrary();
    const raw = { ...makePrompt({ id: 'p1', title: '날짜 없음' }) } as Partial<Prompt>;
    delete raw.updatedAt;
    const lib = await b.importLibrary(file({ version: 1, categories: fixture.categories, prompts: [raw] }), 'merge');
    expect(lib.prompts[0].title).toBe('요약');
  });

  it('merge: fills defaults and syncs variables for hand-written prompts', async () => {
    const b = backend();
    const lib = await b.importLibrary(
      file({
        version: 1,
        categories: fixture.categories,
        prompts: [
          {
            id: 'minimal',
            title: '최소',
            template: '{{a}} {{b}}',
            categoryId: 'cat-b',
            tags: [' x ', 'x'],
            variables: [{ name: 'b', kind: 'slider', options: [], defaultValue: '', description: '' }],
          },
        ],
      }),
      'merge',
    );
    const added = lib.prompts[2];
    expect(added.id).toBe('minimal');
    expect(added).toMatchObject({
      title: '최소',
      categoryId: 'cat-b',
      description: '',
      usageNote: '',
      tags: ['x'],
      favorite: false,
      useCount: 0,
      lastUsedAt: null,
      createdAt: 0,
      updatedAt: 0,
    });
    expect(added.variables.map((v) => [v.name, v.kind])).toEqual([
      ['a', 'text'],
      ['b', 'text'],
    ]);
  });

  it('replace: swaps categories and prompts, keeps local settings', async () => {
    const b = backend();
    const local = { theme: 'light', language: 'system', globalShortcut: 'Alt+K', closeToTray: true, hideAfterCopy: true, autoPaste: false } as const;
    await b.updateSettings(local);
    const lib = await b.importLibrary(
      file({
        version: 1,
        categories: [
          { id: 'n2', name: '둘', icon: 'chat', order: 5 },
          { id: 'n1', name: '하나', icon: 'not-an-icon', order: 1 },
        ],
        prompts: [
          makePrompt({ id: 'r1', categoryId: 'n2', favorite: true, useCount: 7, lastUsedAt: 77, updatedAt: 3 }),
          makePrompt({ id: 'r2', categoryId: 'n1', updatedAt: 3 }),
        ],
        settings: { theme: 'dark', globalShortcut: '', closeToTray: false, hideAfterCopy: false, autoPaste: true },
      }),
      'replace',
    );
    expect(lib.categories).toEqual([
      { id: 'n1', name: '하나', icon: 'folder', order: 0 },
      { id: 'n2', name: '둘', icon: 'chat', order: 1 },
    ]);
    expect(lib.prompts.map((p) => [p.id, p.categoryId])).toEqual([
      ['r1', 'n2'],
      ['r2', 'n1'],
    ]);
    expect(lib.prompts[0]).toMatchObject({ favorite: true, useCount: 7, lastUsedAt: 77, updatedAt: 3 });
    expect(lib.settings).toEqual(local);
    expect(await backend().loadLibrary()).toEqual(lib);
  });

  it('replace: refuses a file without categories and leaves the library alone', async () => {
    const b = backend();
    const before = await b.loadLibrary();
    const error = await errorOf(
      b.importLibrary(file({ version: 1, categories: [], prompts: [makePrompt()] }), 'replace'),
    );
    expect(error.message).toBe('가져올 파일 형식이 올바르지 않아요.');
    expect(await b.loadLibrary()).toEqual(before);
  });

  it('round-trips an export through replace', async () => {
    const download = vi.fn();
    const b = backend({ download });
    await b.recordPromptUse('p1');
    await b.exportLibrary(BROWSER_DOWNLOAD_PATH);
    const exported = (download.mock.calls[0] as [string, string])[1];
    const before = await b.loadLibrary();
    await b.deletePrompt('p2');
    const lib = await b.importLibrary(file(exported), 'replace');
    expect(lib).toEqual({ ...before, inputGeneration: expect.stringMatching(UUID_RE), catalogRevision: CATALOG_REVISION });
    expect(lib.inputGeneration).not.toBe(before.inputGeneration);
  });
});
