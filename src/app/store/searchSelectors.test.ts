import { describe, expect, it } from 'vitest';
import seedJson from '../../lib/seed-data.json';
import { applyLanguage, getLocale } from '../../lib/i18n';
import { DEFAULT_SETTINGS, type Library, type Prompt } from '../../lib/types';
import type { AppState } from './contract';
import { hasVariables, promptVariableNames, selectTags, selectUsageInsights, selectVisiblePrompts } from './selectors';

function prompt(overrides: Partial<Prompt> = {}): Prompt {
  return {
    id: 'p', title: '코드 리뷰', description: '', usageNote: '', categoryId: 'c', tags: ['React'],
    template: '리뷰할 {{코드}}', variables: [], favorite: false, useCount: 0, lastUsedAt: null,
    createdAt: 1, updatedAt: 1, ...overrides,
  };
}

function state(library: Library, query = ''): AppState {
  return {
    library, query, status: 'ready', error: null, view: { kind: 'all', categoryId: null },
    sort: 'recent', sortDirection: 'desc', onlyWithVariables: false, selectedPromptId: null, editor: { open: false },
    dialog: { kind: null, targetId: null }, toast: null, deletedPrompts: null, deletionBusy: false,
    variableValues: {}, searchFocusTick: 0,
    storeStatus: null, windowKind: 'library', pasteTargetTitle: '',
  };
}

function library(prompts = [prompt()]): Library {
  return {
    version: 1, prompts, categories: [{ id: 'c', name: '개발', icon: 'code', order: 0 }],
    settings: { ...DEFAULT_SETTINGS },
  };
}

describe('search result relevance', () => {
  it('ranks bundled catalog titles above earlier body matches', () => {
    const seed = seedJson as Library;
    const results = selectVisiblePrompts({ ...state(seed, '자료'), sort: 'created' });
    expect(results.slice(0, 2).map((p) => p.id)).toEqual(['pb3-writing-01', 'pb3-summary-02']);
    expect(results.slice(2).map((p) => p.id)).toContain('pb3-dev-00');
  });

  it('applies the chosen sort within title matches and within other matches', () => {
    const prompts = [
      prompt({ id: 'body', title: 'Release', template: 'Run a review', createdAt: 7, useCount: 9 }),
      prompt({ id: 'tag', title: 'Testing', tags: ['review'], createdAt: 8, useCount: 6 }),
      prompt({ id: 'title-older', title: 'Design review', createdAt: 1, useCount: 2 }),
      prompt({ id: 'title-newer', title: 'Code REVIEW', createdAt: 2, useCount: 1 }),
      prompt({ id: 'unmatched' }),
    ];
    const search = state(library(prompts), ' re view ');
    expect(selectVisiblePrompts({ ...search, sort: 'created' }).map((p) => p.id)).toEqual([
      'title-newer', 'title-older', 'tag', 'body',
    ]);
    expect(selectVisiblePrompts({ ...search, sort: 'popular' }).map((p) => p.id)).toEqual([
      'title-older', 'title-newer', 'body', 'tag',
    ]);
  });

  it('orders exact title, exact body and abbreviation matches before applying the column sort within each group', () => {
    const search = state(library([
      prompt({ id: 'fuzzy', title: 'review', createdAt: 10 }),
      prompt({ id: 'exact', template: 'write rvw', createdAt: 1 }),
      prompt({ id: 'title', title: 'rvw notes', createdAt: 0 }),
    ]), 'rvw');
    expect(selectVisiblePrompts({ ...search, sort: 'created' }).map(p => p.id)).toEqual(['title', 'exact', 'fuzzy']);
  });

  it('ranks Hangul title initials above tag initials', () => {
    const prompts = [
      prompt({ id: 'tag', title: '검토', tags: ['코드 리뷰'], useCount: 9 }),
      prompt({ id: 'title', title: '코드 리뷰', useCount: 1 }),
    ];
    const search = state(library(prompts), 'ㅋㄷ ㄹㅂ');
    expect(selectVisiblePrompts({ ...search, sort: 'popular' }).map((p) => p.id)).toEqual(['title', 'tag']);
  });
});

describe('search selector cache lifetime', () => {
  it('returns the newest used prompts after clearing a search that sorted by name', () => {
    const lib = library([
      prompt({ id: 'old', title: 'Able', lastUsedAt: 1 }),
      prompt({ id: 'new', title: 'Zulu', lastUsedAt: 2 }),
      prompt({ id: 'never', title: 'Never' }),
    ]);
    const app: AppState = { ...state(lib, '리뷰'), view: { kind: 'recent', categoryId: null }, sort: 'name', sortDirection: 'asc' };
    expect(selectVisiblePrompts(app).map(p => p.id)).toEqual(['old', 'never', 'new']);
    expect(selectVisiblePrompts({ ...app, query: '' }).map(p => p.id)).toEqual(['new', 'old']);
  });

  it('reorders names and equal-count tags when the active locale changes on the same snapshot', () => {
    const names = ['사과', 'Apple', '阿', '中', 'あ', 'éclair'];
    const app = { ...state(library(names.map(title => prompt({ id: title, title, tags: [title] })))), sort: 'name' as const, sortDirection: 'asc' as const };
    const previous = getLocale();
    try {
      for (const locale of ['ko', 'en', 'zh', 'ja', 'ko'] as const) {
        applyLanguage(locale);
        const expected = [...names].sort(new Intl.Collator(locale === 'zh' ? 'zh-CN' : locale).compare);
        expect(selectVisiblePrompts(app).map(p => p.title)).toEqual(expected);
        expect(selectTags(app).map(tag => tag.tag)).toEqual(expected);
      }
    } finally {
      applyLanguage(previous);
    }
  });

  it('ranks only surviving smart-filter results and refreshes renamed categories', () => {
    const original = library([
      prompt({ id: 'body', title: 'Body', description: 'review', favorite: true, useCount: 5 }),
      prompt({ id: 'title', title: 'Review', favorite: true }),
      prompt({ id: 'excluded', title: 'Review', favorite: false }),
    ]);
    const app = state(original, 'review cat:개발 fav:yes');
    expect(selectVisiblePrompts(app).map(p => p.id)).toEqual(['title', 'body']);
    const renamed = { ...original, categories: [{ ...original.categories[0], name: '일반' }] };
    expect(selectVisiblePrompts({ ...app, library: renamed })).toEqual([]);
  });
  it('updates active results when a category is renamed without replacing its prompts', () => {
    const initial = library();
    const previous = state(initial, '개발');
    expect(selectVisiblePrompts(previous)).toEqual(initial.prompts);
    const renamed = { ...initial, categories: [{ ...initial.categories[0], name: '업무' }] };
    expect(selectVisiblePrompts({ ...previous, library: renamed })).toEqual([]);
    expect(selectVisiblePrompts({ ...previous, library: renamed, query: '업무' })).toEqual(initial.prompts);
  });

  it('refreshes results and the variable filter after replacement imports with identical ids/timestamps', () => {
    const initial = library();
    const previous = { ...state(initial, '리뷰'), onlyWithVariables: true };
    expect(selectVisiblePrompts(previous)).toHaveLength(1);
    const replacement = library([prompt({ title: '일정 정리', template: '할 일 목록', tags: ['업무'] })]);
    const next = { ...previous, library: replacement };
    expect(selectVisiblePrompts(next)).toEqual([]);
    expect(selectVisiblePrompts({ ...next, query: '일정' })).toEqual([]);
    expect(selectVisiblePrompts({ ...next, query: '일정', onlyWithVariables: false })).toEqual(replacement.prompts);
    expect(selectVisiblePrompts({ ...previous, library: library([]) })).toEqual([]);
  });

  it('retains the visible array when only library settings change', () => {
    const initial = library();
    const previous = state(initial, 'ㅋㄷ');
    const visible = selectVisiblePrompts(previous);
    const next = { ...previous, library: { ...initial, settings: { ...initial.settings } } };
    expect(selectVisiblePrompts(next)).toBe(visible);
  });

  it('keeps variable detection accurate beyond the shared template cache size and after edits', () => {
    const prompts = Array.from({ length: 2_100 }, (_, i) => prompt({
      id: `p${i}`, template: i % 2 ? `기록 ${i}: {{항목}}` : `기록 ${i}: \\{{리터럴}}`,
    }));
    for (let repeat = 0; repeat < 2; repeat++) {
      expect(prompts.filter(hasVariables)).toHaveLength(1_050);
    }
    expect(promptVariableNames(prompts[1])).toEqual(['항목']);
    const names = promptVariableNames(prompts[1]);
    names.push('caller mutation');
    expect(promptVariableNames(prompts[1])).toEqual(['항목']);
    expect(hasVariables({ ...prompts[1], template: '변수 삭제' })).toBe(false);
    expect(hasVariables({ ...prompts[0], template: '{{새 변수}}' })).toBe(true);
  });
});

describe('local usage insights', () => {
  const windowMs = 30 * 86_400_000;

  it('summarizes saved usage, top eight with recency tiebreaks and categories in library order', () => {
    const now = windowMs + 100;
    const used = Array.from({ length: 9 }, (_, i) => prompt({
      id: String(i), useCount: i < 2 ? 20 : i, lastUsedAt: 99 + i, template: '{{@today}}', categoryId: 'c',
    }));
    const lib = library([...used, prompt({ categoryId: 'other' })]);
    lib.categories.unshift({ id: 'other', name: '기타', order: 10, icon: 'code' });
    lib.categories.push({ id: 'empty', name: '비어 있음', order: 2, icon: 'code' });
    const app = state(lib, 'nonmatching');
    const result = selectUsageInsights(app, now);
    expect(result).toMatchObject({
      totalPrompts: 10, totalUses: 75, activeLast30Days: 8, unusedPrompts: 1, promptsWithVariables: 1,
      categories: [
        { categoryId: 'other', name: '기타', promptCount: 1, totalUses: 0 },
        { categoryId: 'c', name: '개발', promptCount: 9, totalUses: 75 },
        { categoryId: 'empty', name: '비어 있음', promptCount: 0, totalUses: 0 },
      ],
    });
    expect(result.topPrompts.map(p => p.id)).toEqual(['1', '0', '8', '7', '6', '5', '4', '3']);
    expect(selectUsageInsights(app, now + 1).activeLast30Days).toBe(7);
    expect(selectUsageInsights(app, now - 1).activeLast30Days).toBe(9);
  });

  it('returns an empty summary before a library is loaded', () => {
    expect(selectUsageInsights({ ...state(library()), library: null })).toEqual({
      totalPrompts: 0, totalUses: 0, activeLast30Days: 0, unusedPrompts: 0, promptsWithVariables: 0,
      categories: [], topPrompts: [],
    });
  });
});
