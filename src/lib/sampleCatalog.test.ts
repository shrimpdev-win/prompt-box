import { afterEach, describe, expect, it, vi } from 'vitest';
import previous from '../../catalog/previous-ko.json';
import { catalogs, isOriginalSample, planSampleLanguage, SAMPLE_LANGUAGES, type SampleLanguage } from './sampleCatalog';
import { getPromptCatalogEntry } from './catalogGuide';
import { fillTemplate, parseVariables } from './template';
import { MockBackend, STORAGE_KEY, type StorageLike } from './mockBackend';
import type { Library } from './types';

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });
describe('localized examples', () => {
  it.each(SAMPLE_LANGUAGES)('%s contains forty complete, usable examples with stable IDs', language => {
    const { library, guide } = catalogs[language];
    expect(library.prompts.map(p => p.id)).toEqual(catalogs.ko.library.prompts.map(p => p.id));
    expect(library.prompts).toHaveLength(40);
    for (const category of library.categories) expect(library.prompts.filter(p => p.categoryId === category.id)).toHaveLength(5);
    for (const prompt of library.prompts) {
      expect(parseVariables(prompt.template)).toEqual(prompt.variables.map(v => v.name));
      const filled = fillTemplate(prompt.template, Object.fromEntries(prompt.variables.map(v => [v.name, 'sample input'])));
      expect(parseVariables(filled)).toEqual([]);
      expect(prompt.template.length).toBeLessThan(3200);
      expect(isOriginalSample(prompt)).toBe(true);
      expect(getPromptCatalogEntry(prompt)).toMatchObject({ id: prompt.id, locale: language });
      expect(guide.entries.find(e => e.id === prompt.id)?.checks).toHaveLength(3);
      if (language !== 'ko') expect(JSON.stringify(prompt)).not.toMatch(/[가-힣\uFFFD]/u);
    }
  });

  it.each([['en-US', 'en'], ['ko-KR', 'ko'], ['zh-TW', 'zh'], ['ja-JP', 'ja'], ['fr-FR', 'en']] as const)('first run follows %s and never translates saved content on UI changes', async (system, expected) => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([system]);
    const backend = new MockBackend();
    const first = await backend.loadLibrary();
    expect(first.prompts[0].title).toBe(catalogs[expected].library.prompts[0].title);
    await backend.updateSettings({ ...first.settings, language: 'ja' });
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE']);
    expect((await new MockBackend().loadLibrary()).prompts).toEqual(first.prompts);
  });

  it('recognizes shipped Korean examples and preserves edits, history, personal entries and deletions', () => {
    const old = structuredClone(previous) as Library;
    const deleted = old.prompts.pop()!;
    old.prompts[0].useCount = 17;
    old.prompts[0].favorite = false;
    old.prompts[0].lastUsedAt = 123;
    old.prompts[0].createdAt = 90;
    old.prompts[1].title += ' my edit'; // content changed even without an edit timestamp
    old.prompts[2].updatedAt = 99; // preserve an edit that was reverted to the original text
    old.prompts[3].variables[0].defaultValue = 'personal default';
    old.prompts.push({ ...structuredClone(old.prompts[0]), id: 'personal', title: 'my own prompt' });
    const next = planSampleLanguage(old, 'en');
    expect(next.changed).toBe(36);
    expect(next.preserved).toBe(3);
    expect(next.library.prompts).toHaveLength(40);
    expect(next.library.prompts[0]).toMatchObject({ useCount: 17, favorite: false, lastUsedAt: 123, createdAt: 90, updatedAt: 0 });
    expect(next.library.prompts.slice(1, 4)).toEqual(old.prompts.slice(1, 4));
    expect(next.library.prompts[next.library.prompts.length - 1]).toEqual(old.prompts[old.prompts.length - 1]);
    expect(next.library.prompts.some(p => p.id === deleted.id)).toBe(false);
    expect(next.library.categories[0]).toEqual(old.categories[0]); // contains personal/edited work
    expect(next.library.settings).toEqual(old.settings);
    expect(old.prompts[0].title).toBe(previous.prompts[0].title);
    expect(planSampleLanguage(next.library, 'en').changed).toBe(0);
    expect(planSampleLanguage(next.library, 'ja').changed).toBe(36);
  });

  it('preserves renamed categories and avoids duplicate category names', () => {
    const old = structuredClone(catalogs.ko.library);
    old.categories[0].name = 'my coding';
    old.categories.push({ ...old.categories[1], id: 'personal-category', name: 'Writing', order: 8 });
    const next = planSampleLanguage(old, 'en').library;
    expect(next.categories[0].name).toBe('my coding');
    expect(next.categories[1].name).toBe(old.categories[1].name);
    expect(new Set(next.categories.map(c => c.name)).size).toBe(next.categories.length);
  });

  it('leaves empty and personal-only libraries empty and rejects unsupported languages', () => {
    const old = { ...structuredClone(catalogs.ko.library), prompts: [] };
    expect(planSampleLanguage(old, 'ja')).toMatchObject({ changed: 0, library: { prompts: [] } });
    expect(() => planSampleLanguage(old, 'xx' as SampleLanguage)).toThrow();
  });

  it('backs up original bytes, persists the new language, and does not create backups for no-ops', async () => {
    const raw = JSON.stringify(previous, null, 2);
    localStorage.setItem(STORAGE_KEY, raw);
    const backend = new MockBackend({ now: () => 123 });
    const result = await backend.changeSampleLanguage('ja');
    expect(result.changed).toBe(40);
    expect(localStorage.getItem(`${STORAGE_KEY}.before-sample-language-123`)).toBe(raw);
    expect((await new MockBackend().loadLibrary()).prompts).toEqual(result.library.prompts);
    await backend.changeSampleLanguage('ja');
    expect(localStorage.getItem(`${STORAGE_KEY}.before-sample-language-123-1`)).toBeNull();
  });

  it.each(['backup', 'save'])('keeps disk and memory unchanged when %s fails', async failure => {
    const raw = JSON.stringify(previous);
    const items = new Map([[STORAGE_KEY, raw]]);
    const storage: StorageLike = {
      getItem: key => items.get(key) ?? null,
      setItem: (key, value) => {
        if ((failure === 'backup') === key.includes('before-sample-language')) throw new Error('disk full');
        items.set(key, value);
      },
    };
    const backend = new MockBackend({ storage });
    const before = await backend.loadLibrary();
    await expect(backend.changeSampleLanguage('en')).rejects.toThrow();
    expect(await backend.loadLibrary()).toEqual(before);
    expect(items.get(STORAGE_KEY)).toBe(raw);
  });
});
