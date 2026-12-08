import { describe, expect, it, vi } from 'vitest';
import { IMPORT_LIMITS, MockBackend, registerBrowserFile, STORAGE_KEY } from './mockBackend';
import seed from './seed-data.json';

function memoryStorage(initial = JSON.stringify(seed)) {
  const files = new Map<string, string>([[STORAGE_KEY, initial]]);
  return {
    files,
    getItem: (key: string) => files.get(key) ?? null,
    setItem: (key: string, value: string) => { files.set(key, value); },
  };
}

describe('storage and export boundaries', () => {
  it('preserves oversized stored JSON before reset and stays read-only if preservation fails', async () => {
    const oversized = JSON.stringify(seed).padEnd(IMPORT_LIMITS.maxBytes + 1, ' ');
    const storage = memoryStorage(oversized);
    const backend = new MockBackend({ storage, now: () => 42 });
    await backend.loadLibrary();
    const status = await backend.getStoreStatus();
    expect(status.mode).toBe('reset');
    expect(status.preservedFiles).toHaveLength(1);
    expect(storage.files.get(status.preservedFiles[0])).toBe(oversized);
    expect(storage.files.get(STORAGE_KEY)).not.toBe(oversized);

    const refused = new MockBackend({ storage: {
      getItem: (key) => key === STORAGE_KEY ? oversized : null,
      setItem: () => { throw new Error('quota exhausted'); },
    } });
    const library = await refused.loadLibrary();
    expect((await refused.getStoreStatus()).mode).toBe('readOnly');
    await expect(refused.setFavorite(library.prompts[0].id, false)).rejects.toThrow('저장하지 못했어요');
  });

  it('rejects empty subset export without invoking download, while full empty libraries round-trip', async () => {
    let exported = '';
    const download = vi.fn((_: string, text: string) => { exported = text; });
    const backend = new MockBackend({ storage: null, download });
    const before = await backend.loadLibrary();
    await expect(backend.exportLibrary('backup.json', [])).rejects.toThrow('내보낼 프롬프트를 선택하세요');
    expect(download).not.toHaveBeenCalled();
    await backend.deletePrompts(before.prompts.map((p) => p.id));
    await backend.exportLibrary('backup.json');
    const imported = await backend.importLibrary(registerBrowserFile('empty.json', exported), 'replace');
    expect(imported.prompts).toEqual([]);
    expect(imported.categories.length).toBeGreaterThan(0);
  });

  it('rejects over-limit template names without metadata, prompt ids, and category ids without writing', async () => {
    const storage = memoryStorage();
    const backend = new MockBackend({ storage });
    const before = await backend.loadLibrary();
    const disk = storage.files.get(STORAGE_KEY);
    const long = '가'.repeat(IMPORT_LIMITS.maxTextChars + 1);
    const prompt = { ...before.prompts[0], id: 'new', template: `{{${long}}}`, variables: [] };
    await expect(backend.upsertPrompt(prompt)).rejects.toThrow('변수 이름은');
    await expect(backend.restorePrompts([prompt])).rejects.toThrow('변수 이름은');
    await expect(backend.upsertPrompt({ ...before.prompts[0], id: long })).rejects.toThrow('프롬프트 ID는');
    await expect(backend.upsertCategory({ ...before.categories[0], id: long, name: '새 분류' })).rejects.toThrow('카테고리 ID는');
    expect(await backend.loadLibrary()).toEqual(before);
    expect(storage.files.get(STORAGE_KEY)).toBe(disk);
  });

  it('allows a variable name at the limit to save, export, and import', async () => {
    let exported = '';
    const backend = new MockBackend({ storage: null, download: (_, text) => { exported = text; } });
    const before = await backend.loadLibrary();
    const name = '가'.repeat(IMPORT_LIMITS.maxTextChars);
    const saved = await backend.upsertPrompt({ ...before.prompts[0], id: 'boundary', template: `{{${name}}}`, variables: [] });
    await backend.exportLibrary('selected.json', [saved.id]);
    const imported = await backend.importLibrary(registerBrowserFile('boundary.json', exported), 'replace');
    expect(imported.prompts[0].variables[0].name).toBe(name);
  });

  it('normalizes mutation ids like Rust so padded ids update the same records', async () => {
    const storage = memoryStorage();
    const backend = new MockBackend({ storage });
    const before = await backend.loadLibrary();
    const original = before.prompts[0];
    const saved = await backend.upsertPrompt({
      ...original, id: ` ${original.id} `, categoryId: ` ${original.categoryId} `, title: 'updated',
    });
    expect(saved.id).toBe(original.id);
    expect(saved.categoryId).toBe(original.categoryId);
    const category = await backend.upsertCategory({ ...before.categories[0], id: ` ${before.categories[0].id} `, name: '새 이름' });
    expect(category.id).toBe(before.categories[0].id);
    const reopened = await new MockBackend({ storage }).loadLibrary();
    expect(reopened.prompts).toHaveLength(before.prompts.length);
    expect(reopened.categories).toHaveLength(before.categories.length);
    expect(reopened.prompts.find((p) => p.id === original.id)?.title).toBe('updated');
  });

  it('rejects restored ids that collide after trimming without partially restoring or changing disk', async () => {
    const storage = memoryStorage();
    const backend = new MockBackend({ storage });
    const before = await backend.loadLibrary();
    const disk = storage.files.get(STORAGE_KEY);
    const disguised = { ...before.prompts[0], id: ` ${before.prompts[0].id} `, title: 'must not replace original' };
    const fresh = { ...before.prompts[1], id: 'new-prompt' };
    await expect(backend.restorePrompts([fresh, disguised])).rejects.toThrow('같은 ID');
    expect(await backend.loadLibrary()).toEqual(before);
    expect(storage.files.get(STORAGE_KEY)).toBe(disk);
  });

  it('rejects duplicate import ids and normalized category names instead of silently dropping rows', async () => {
    const storage = memoryStorage();
    const backend = new MockBackend({ storage });
    const before = await backend.loadLibrary();
    const disk = storage.files.get(STORAGE_KEY);
    const ambiguous = [
      { ...before, prompts: [before.prompts[0], { ...before.prompts[0], title: 'different row' }] },
      { ...before, categories: [before.categories[0], { ...before.categories[0], name: 'different category' }] },
      { ...before, categories: [{ ...before.categories[0], name: '가나다' }, { ...before.categories[1], name: '가나다'.normalize('NFD') }] },
    ];
    for (const library of ambiguous) {
      for (const mode of ['merge', 'replace'] as const) {
        await expect(backend.importLibrary(registerBrowserFile('ambiguous.json', JSON.stringify(library)), mode)).rejects.toThrow('형식이 올바르지');
      }
    }
    expect(await backend.loadLibrary()).toEqual(before);
    expect(storage.files.get(STORAGE_KEY)).toBe(disk);
  });

  it('rejects incomplete import identities and mistyped fields in both modes without applying partial repairs', async () => {
    const storage = memoryStorage();
    const backend = new MockBackend({ storage });
    const before = await backend.loadLibrary();
    const disk = storage.files.get(STORAGE_KEY);
    const p = before.prompts[0];
    const invalid: unknown[] = [
      { categories: before.categories, prompts: [p] },
      { ...before, categories: [] },
      { ...before, categories: [{ ...before.categories[0], id: ' ' }] },
      { ...before, prompts: [{ ...p, id: '' }] },
      { ...before, prompts: [{ ...p, categoryId: 'not-declared-in-file' }] },
      { ...before, prompts: [{ ...p, tags: ['tag', 7] }] },
      { ...before, prompts: [{ ...p, favorite: 'yes' }] },
      { ...before, prompts: [{ ...p, useCount: -1 }] },
      { ...before, prompts: [{ ...p, useCount: 0x1_0000_0000 }] },
      { ...before, prompts: [{ ...p, updatedAt: 1.5 }] },
      { ...before, prompts: [{ ...p, variables: [{ name: 'unused', options: [7] }] }] },
      { ...before, settings: null },
    ];
    for (const library of invalid) {
      for (const mode of ['merge', 'replace'] as const) {
        await expect(backend.importLibrary(registerBrowserFile('invalid-shape.json', JSON.stringify(library)), mode)).rejects.toThrow('형식이 올바르지');
      }
    }
    expect(await backend.loadLibrary()).toEqual(before);
    expect(storage.files.get(STORAGE_KEY)).toBe(disk);
  });

  it('uses Rust timestamp defaults and keeps the maximum use count exportable after another use', async () => {
    let exported = '';
    const backend = new MockBackend({ storage: null, now: () => 12345, download: (_, text) => { exported = text; } });
    const incoming = {
      version: 1, categories: [{ id: 'c', name: '분류' }],
      prompts: [{ id: 'p', title: '제목', categoryId: 'c', template: '내용', createdAt: 99, useCount: 0xffff_ffff }],
    };
    const imported = await backend.importLibrary(registerBrowserFile('defaults.json', JSON.stringify(incoming)), 'replace');
    expect(imported.prompts[0]).toMatchObject({ createdAt: 99, updatedAt: 0, useCount: 0xffff_ffff });
    expect((await backend.recordPromptUse('p')).useCount).toBe(0xffff_ffff);
    await backend.exportLibrary('backup.json');
    const restored = await backend.importLibrary(registerBrowserFile('round-trip.json', exported), 'replace');
    expect(restored.prompts[0].useCount).toBe(0xffff_ffff);
  });
});
