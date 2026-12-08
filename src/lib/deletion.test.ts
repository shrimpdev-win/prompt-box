import { describe, expect, it } from 'vitest';
import { MockBackend } from './mockBackend';
import seed from './seed-data.json';

describe('delete and restore transactions', () => {
  it('captures current content once, restores exact usage metadata, and preserves unrelated changes', async () => {
    const backend = new MockBackend({ storage: null });
    const before = await backend.loadLibrary();
    const first = await backend.recordPromptUse(before.prompts[0].id);
    const batch = await backend.deletePrompts([first.id, first.id, before.prompts[1].id]);
    expect(batch.deleted).toEqual([first, before.prompts[1]]);
    await backend.setFavorite(before.prompts[2].id, true);
    const restored = await backend.restorePrompts(batch.deleted);
    expect(restored.prompts.find((p) => p.id === first.id)).toEqual(first);
    expect(restored.prompts.find((p) => p.id === before.prompts[2].id)?.favorite).toBe(true);
  });

  it('rejects stale deletion, conflicting ids and missing categories without partially changing a batch', async () => {
    const backend = new MockBackend({ storage: null });
    const before = await backend.loadLibrary();
    await expect(backend.deletePrompts([before.prompts[0].id, 'missing'])).rejects.toThrow();
    expect(await backend.loadLibrary()).toEqual(before);
    const batch = await backend.deletePrompts(before.prompts.slice(0, 2).map((p) => p.id));
    const after = await backend.loadLibrary();
    await expect(backend.restorePrompts([...batch.deleted, before.prompts[2]])).rejects.toThrow('같은 ID');
    expect(await backend.loadLibrary()).toEqual(after);
    await expect(backend.restorePrompts([batch.deleted[0], { ...batch.deleted[1], categoryId: 'missing' }])).rejects.toThrow('원래 카테고리');
    expect(await backend.loadLibrary()).toEqual(after);
    await expect(backend.restorePrompts([batch.deleted[0], batch.deleted[0]])).rejects.toThrow('같은 ID');
    expect(await backend.loadLibrary()).toEqual(after);
  });

  it('keeps memory and disk unchanged after failed deletion or restoration writes and allows retry', async () => {
    let stored = JSON.stringify(seed);
    let blocked = false;
    const backend = new MockBackend({ storage: {
      getItem: () => stored,
      setItem: (_, text) => { if (blocked) throw new Error('disk full'); stored = text; },
    } });
    const before = await backend.loadLibrary();
    blocked = true;
    await expect(backend.deletePrompts([before.prompts[0].id])).rejects.toThrow('disk full');
    expect(await backend.loadLibrary()).toEqual(before);
    blocked = false;
    const batch = await backend.deletePrompts([before.prompts[0].id]);
    const disk = stored;
    blocked = true;
    await expect(backend.restorePrompts(batch.deleted)).rejects.toThrow('disk full');
    expect(stored).toBe(disk);
    expect(await backend.loadLibrary()).toEqual(batch.library);
    blocked = false;
    await backend.restorePrompts(batch.deleted);
    expect((await backend.loadLibrary()).prompts.find((p) => p.id === before.prompts[0].id)).toEqual(before.prompts[0]);
  });
});
