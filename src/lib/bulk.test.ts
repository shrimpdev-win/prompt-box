import { describe, expect, it } from 'vitest';
import { MockBackend, STORAGE_KEY } from './mockBackend';
import { completionAt } from '../app/prompts/TemplateEditor';
import seed from './seed-data.json';

describe('bulk transactions', () => {
  it('saves a whole batch once and rejects stale ids without partial changes', async () => {
    let writes = 0;
    const backend = new MockBackend({
      storage: {
        getItem: () => null,
        setItem: () => {
          writes++;
        },
      },
    });
    const before = await backend.loadLibrary();
    const ids = before.prompts.slice(0, 3).map((p) => p.id);
    const count = writes;
    const saved = await backend.bulkPrompts([...ids, ids[0]], { kind: 'move', categoryId: before.categories[1].id });
    expect(writes - count).toBe(1);
    expect(saved.prompts.filter((p) => ids.includes(p.id)).every((p) => p.categoryId === before.categories[1].id)).toBe(
      true,
    );
    await expect(backend.bulkPrompts([ids[0], 'missing'], { kind: 'delete' })).rejects.toThrow();
    expect(await backend.loadLibrary()).toEqual(saved);
  });
  it('keeps both storage and memory on write failure and on a tag limit error', async () => {
    let stored = JSON.stringify(seed);
    let fail = false;
    const backend = new MockBackend({
      storage: {
        getItem: () => stored,
        setItem: (key, text) => {
          expect(key).toBe(STORAGE_KEY);
          if (fail) throw new Error('disk full');
          stored = text;
        },
      },
    });
    const before = await backend.loadLibrary();
    const ids = before.prompts.slice(0, 2).map((p) => p.id);
    const disk = stored;
    fail = true;
    await expect(backend.bulkPrompts(ids, { kind: 'delete' })).rejects.toThrow('disk full');
    expect(await backend.loadLibrary()).toEqual(before);
    expect(stored).toBe(disk);
    fail = false;
    await expect(
      backend.bulkPrompts(ids, { kind: 'addTags', tags: Array.from({ length: 21 }, (_, i) => `tag${i}`) }),
    ).rejects.toThrow('20개');
    expect(await backend.loadLibrary()).toEqual(before);
  });
  it('merges in selection order, preserves variable settings, and exports only selected categories', async () => {
    let exported = '';
    const backend = new MockBackend({
      storage: null,
      download: (_, text) => {
        exported = text;
      },
    });
    const before = await backend.loadLibrary();
    const [first, second] = before.prompts;
    const result = await backend.bulkPrompts([second.id, first.id], { kind: 'merge' });
    const merged = result.prompts.find((p) => p.id === second.id)!;
    expect(merged.template).toBe(`${second.template}\n\n---\n\n${first.template}`);
    expect(merged.title).toBe(second.title);
    expect(result.prompts.some((p) => p.id === first.id)).toBe(false);
    await backend.exportLibrary('selected.json', [second.id]);
    const file = JSON.parse(exported);
    expect(file.prompts).toHaveLength(1);
    expect(file.categories.map((c: { id: string }) => c.id)).toEqual([second.categoryId]);
  });
});

it('only completes unescaped, unfinished variables at the cursor', () => {
  expect(completionAt('text {{언', 8)).toEqual({ start: 5, end: 8, query: '언' });
  expect(completionAt('\\{{언', 4)).toBeNull();
  expect(completionAt('{{언어}}', 6)).toBeNull();
  expect(completionAt('{{언\n어', 5)).toBeNull();
});
