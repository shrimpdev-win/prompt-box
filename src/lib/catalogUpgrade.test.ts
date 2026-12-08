import { beforeEach, describe, expect, it } from 'vitest';
import legacyJson from '../../e2e/fixtures/legacy-library.json';
import v2Json from '../../e2e/fixtures/catalog-v2-library.json';
import seedJson from './seed-data.json';
import fingerprints from './legacy-catalog.json';
import { catalogFingerprint, planCatalogUpgrade } from './catalogUpgrade';
import { MockBackend, registerBrowserFile, STORAGE_KEY, type StorageLike } from './mockBackend';
import type { Library } from './types';

const oldLibrary = () => structuredClone(legacyJson) as Library;
const seed = seedJson as Library;

describe('bundled catalog replacement', () => {
  beforeEach(() => localStorage.clear());

  it('recognizes the same legacy fingerprint as Rust and removes used/favorited originals', () => {
    const old = oldLibrary();
    expect(catalogFingerprint(old.prompts[0])).toBe(fingerprints['p-polish-writing']);
    old.prompts[0].favorite = false;
    old.prompts[0].useCount = 12;
    old.prompts[0].lastUsedAt = 100;
    const next = planCatalogUpgrade(old, 1234)!;
    expect(next.prompts.map(p => p.id)).toEqual(seed.prompts.map(p => p.id));
    expect(next.prompts.every(p => p.createdAt === 1234 && p.updatedAt === 0)).toBe(true);
    expect(next.settings).toEqual(old.settings);
    expect(old.prompts[0].id).toBe('p-polish-writing');
  });

  it.each(['title', 'template', 'usageNote'] as const)('preserves a changed %s even when updatedAt is zero', field => {
    const old = oldLibrary();
    old.prompts[0][field] += ' 직접 편집';
    const next = planCatalogUpgrade(old, 1234)!;
    expect(next.prompts[0]).toEqual(old.prompts[0]);
    expect(next.prompts).toHaveLength(seed.prompts.length + 1);
  });

  it('preserves variable edits, personal prompts, ID collisions and settings', () => {
    const old = oldLibrary();
    old.prompts[0].variables[0].defaultValue = '부드러운';
    const personal = { ...structuredClone(old.prompts[0]), id: 'mine' };
    const collision = { ...structuredClone(personal), id: 'pb3-dev-00' };
    old.prompts.push(personal, collision);
    old.settings.theme = 'dark';
    const next = planCatalogUpgrade(old, 1)!;
    expect(next.prompts.slice(0, 3)).toEqual(old.prompts);
    expect(next.prompts.filter(p => p.id === collision.id)).toEqual([collision]);
    expect(next.settings).toEqual(old.settings);
  });

  it('reuses renamed category IDs and matching names without rearranging personal categories', () => {
    const old = oldLibrary();
    old.categories.find(c => c.id === 'cat-coding')!.name = '나의 개발';
    old.categories.find(c => c.id === 'cat-study')!.id = 'custom-study';
    const next = planCatalogUpgrade(old, 1)!;
    expect(next.categories).toEqual(old.categories);
    expect(next.prompts.find(p => p.id === 'pb3-study-00')?.categoryId).toBe('custom-study');
    expect(next.prompts.find(p => p.id === 'pb3-dev-00')?.categoryId).toBe('cat-coding');
  });

  it('does not refill deleted new prompts or inject content into empty/personal-only libraries', () => {
    const next = planCatalogUpgrade(oldLibrary(), 1)!;
    next.prompts = [];
    expect(planCatalogUpgrade(next, 2)).toBeNull();
    delete next.catalogRevision;
    expect(planCatalogUpgrade(next, 2)).toBeNull();
    next.prompts = [{ ...oldLibrary().prompts[0], id: 'personal' }];
    expect(planCatalogUpgrade(next, 2)).toBeNull();
    const future = { ...oldLibrary(), catalogRevision: 99 };
    expect(planCatalogUpgrade(future, 2)).toBeNull();
  });

  it('backs up original bytes, persists once and preserves the marker across replace imports', async () => {
    const raw = JSON.stringify(oldLibrary(), null, 2);
    localStorage.setItem(STORAGE_KEY, raw);
    const backend = new MockBackend({ now: () => 100 });
    const next = await backend.loadLibrary();
    expect(next.catalogRevision).toBe(3);
    expect(localStorage.getItem(`${STORAGE_KEY}.before-catalog-v3-100`)).toBe(raw);
    expect((await new MockBackend().loadLibrary())).toEqual(next);
    await backend.importLibrary(registerBrowserFile('old.json', raw), 'replace');
    expect((await new MockBackend().loadLibrary()).prompts).toHaveLength(1);
    expect((await new MockBackend().loadLibrary()).catalogRevision).toBe(3);
  });

  it.each(['backup', 'commit'])('keeps the old library if %s fails and retries after recovery', async failure => {
    const raw = JSON.stringify(oldLibrary());
    const data = new Map([[STORAGE_KEY, raw]]);
    let failing = true;
    const storage: StorageLike = {
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => {
        if (failing && ((failure === 'backup') === (key !== STORAGE_KEY))) throw new Error('disk full');
        data.set(key, value);
      },
    };
    const backend = new MockBackend({ storage, now: () => 100 });
    expect((await backend.loadLibrary()).prompts).toEqual(oldLibrary().prompts);
    expect(data.get(STORAGE_KEY)).toBe(raw);
    expect((await backend.getStoreStatus()).mode).toBe('readOnly');
    failing = false;
    expect((await new MockBackend({ storage }).loadLibrary()).catalogRevision).toBe(3);
  });

  it('replaces revision 2 originals while preserving edits, usage and previous backups', async () => {
    // Keep the old fixture without language to exercise defaulting during load.
    const old = structuredClone(v2Json) as unknown as Library;
    for (const prompt of old.prompts) {
      expect(catalogFingerprint(prompt)).toBe((fingerprints as Record<string, string>)[prompt.id]);
    }
    expect(planCatalogUpgrade(old, 100)?.prompts.map(p => p.id)).toEqual(seed.prompts.map(p => p.id));
    old.prompts[0].template += '\n내 프로젝트 규칙';
    old.prompts[0].useCount = 7;
    old.prompts[0].lastUsedAt = 99;
    old.settings.theme = 'dark';
    const raw = JSON.stringify(old);
    localStorage.setItem(STORAGE_KEY, raw);
    const previousBackup = `${STORAGE_KEY}.before-catalog-v2-10`;
    localStorage.setItem(previousBackup, 'previous backup');
    const next = await new MockBackend({ now: () => 100 }).loadLibrary();
    expect(next.catalogRevision).toBe(3);
    expect(next.prompts).toHaveLength(41);
    expect(next.prompts[0]).toEqual(old.prompts[0]);
    expect(next.prompts.some(p => p.id === old.prompts[1].id)).toBe(false);
    expect(next.settings).toEqual({ ...old.settings, language: 'system' });
    expect(localStorage.getItem(`${STORAGE_KEY}.before-catalog-v3-100`)).toBe(raw);
    expect(localStorage.getItem(previousBackup)).toBe('previous backup');
    expect(await new MockBackend().loadLibrary()).toEqual(next);
  });
});
