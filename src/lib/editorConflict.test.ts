import { describe, expect, it } from 'vitest';
import { MockBackend } from './mockBackend';

describe('editor concurrency', () => {
  it('rejects stale content and deleted originals without changing stored data', async () => {
    const backend = new MockBackend({ storage: null, now: () => 123 });
    const original = (await backend.loadLibrary()).prompts[0];
    const changed = await backend.upsertPrompt({ ...original, template: '다른 창에서 고친 내용' });
    await expect(backend.upsertPrompt({ ...original, title: '초안' }, original)).rejects.toThrow('사본으로 저장');
    expect((await backend.loadLibrary()).prompts[0]).toEqual(changed);
    await backend.deletePrompt(original.id);
    await expect(backend.upsertPrompt(original, original)).rejects.toThrow('사본으로 저장');
    expect((await backend.loadLibrary()).prompts.some((p) => p.id === original.id)).toBe(false);
  });
  it('allows an edit after usage and favorite changes and preserves both', async () => {
    const backend = new MockBackend({ storage: null });
    const original = (await backend.loadLibrary()).prompts[0];
    await backend.setFavorite(original.id, !original.favorite);
    const used = await backend.recordPromptUse(original.id);
    const saved = await backend.upsertPrompt({ ...original, title: '편집한 제목' }, original);
    expect(saved).toMatchObject({
      title: '편집한 제목',
      favorite: !original.favorite,
      useCount: used.useCount,
      lastUsedAt: used.lastUsedAt,
    });
  });
});
