import { getLocale, t, type Locale } from '../../lib/i18n';
// Pure selectors over AppState. Results are memoised on the identity of their
// inputs, so the same state always yields the same array/object.
import { createQueryRanker, localeCollator, QUERY_RELEVANCE, sortPrompts } from '../../lib/search';
import { isSystemVariable, parseVariables } from '../../lib/template';
import type { Category, Library, Prompt, SortDirection, SortKey, UsageInsights } from '../../lib/types';
import type { AppState, Counts, TagCount, View } from './contract';

/** The 'recent' view shows at most this many prompts. */
export const RECENT_LIMIT = 30;

const EMPTY_PROMPTS: Prompt[] = [];
const EMPTY_CATEGORIES: Category[] = [];
const EMPTY_COUNTS: Counts = { all: 0, favorites: 0, recent: 0, withVariables: 0, byCategory: {} };

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

// ---------------------------------------------------------------- variables

const templateNames = new Map<string, string[]>();
const promptTemplateNames = new WeakMap<Prompt, string[]>();

/** Distinct `{{variable}}` names of a template, in order of first appearance (cached per template). */
export function templateVariables(template: string): string[] {
  let names = templateNames.get(template);
  if (!names) {
    names = parseVariables(template);
    if (templateNames.size > 2000) templateNames.clear();
    templateNames.set(template, names);
  }
  return names;
}

function templateVariablesOf(prompt: Prompt): string[] {
  let names = promptTemplateNames.get(prompt);
  if (!names) {
    names = templateVariables(prompt.template);
    promptTemplateNames.set(prompt, names);
  }
  return names;
}

/** Every variable of a prompt: the template's names, plus any extra metadata entries. */
export function promptVariableNames(prompt: Prompt): string[] {
  const names = templateVariablesOf(prompt).slice();
  for (const spec of prompt.variables) {
    if (!names.includes(spec.name) && !isSystemVariable(spec.name)) names.push(spec.name);
  }
  return names;
}

export function hasVariables(prompt: Prompt): boolean {
  return prompt.variables.length > 0 || templateVariablesOf(prompt).length > 0;
}

// --------------------------------------------------------------- categories

const sortedCategories = new WeakMap<Category[], Category[]>();

export function selectCategories(state: AppState): Category[] {
  const categories = state.library?.categories;
  if (!categories) return EMPTY_CATEGORIES;
  let sorted = sortedCategories.get(categories);
  if (!sorted) {
    sorted = categories.slice().sort((a, b) => a.order - b.order);
    sortedCategories.set(categories, sorted);
  }
  return sorted;
}

export function selectCategory(state: AppState, id: string | null): Category | null {
  if (id === null || !state.library) return null;
  return state.library.categories.find((c) => c.id === id) ?? null;
}

const categoryNameMaps = new WeakMap<Category[], Map<string, string>>();

function categoryNames(library: Library): Map<string, string> {
  let names = categoryNameMaps.get(library.categories);
  if (!names) {
    names = new Map(library.categories.map((c) => [c.id, c.name]));
    categoryNameMaps.set(library.categories, names);
  }
  return names;
}

// ------------------------------------------------------------------ prompts

export function defaultDirection(key: SortKey): SortDirection {
  return key === 'name' || key === 'category' ? 'asc' : 'desc';
}

export function selectPromptSort(state: AppState) {
  const fixed = state.view.kind === 'recent' && !state.query.trim();
  return fixed ? { sort: 'recent' as const, sortDirection: 'desc' as const, fixed }
    : { sort: state.sort, sortDirection: state.sortDirection, fixed };
}

function sortVisible(prompts: Prompt[], state: AppState, library: Library): Prompt[] {
  const { sort, sortDirection } = state;
  const sign = sortDirection === 'asc' ? 1 : -1;
  if (sort === 'category') {
    const names = categoryNames(library);
    const { compare } = localeCollator();
    return prompts.sort((a, b) => sign * compare(names.get(a.categoryId) ?? '', names.get(b.categoryId) ?? ''));
  }
  // Reverse the input as well as the result to preserve the original order of ties.
  return sortDirection === defaultDirection(sort)
    ? sortPrompts(prompts, sort)
    : sortPrompts(prompts.reverse(), sort).reverse();
}

function computeVisiblePrompts(state: AppState): Prompt[] {
  const library = state.library;
  if (!library) return EMPTY_PROMPTS;
  const query = state.query.trim();

  if (query) {
    const names = categoryNames(library);
    const rank = createQueryRanker(query);
    const titleMatches: Prompt[] = [];
    const otherMatches: Prompt[] = [];
    const fuzzyMatches: Prompt[] = [];
    for (const prompt of library.prompts) {
      const relevance = rank(prompt, names.get(prompt.categoryId));
      if (relevance === QUERY_RELEVANCE.none || (state.onlyWithVariables && !hasVariables(prompt))) continue;
      if (relevance === QUERY_RELEVANCE.title) titleMatches.push(prompt);
      else if (relevance === QUERY_RELEVANCE.fuzzy) fuzzyMatches.push(prompt);
      else otherMatches.push(prompt);
    }
    return [titleMatches, otherMatches, fuzzyMatches].flatMap(group => sortVisible(group, state, library));
  }

  let list: Prompt[];
  switch (state.view.kind) {
    case 'favorites':
      list = library.prompts.filter((p) => p.favorite);
      break;
    case 'recent':
      list = sortPrompts(library.prompts.filter(p => p.lastUsedAt !== null), 'recent').slice(0, RECENT_LIMIT);
      return state.onlyWithVariables ? list.filter(hasVariables) : list;
    case 'withVariables':
      list = library.prompts.filter(hasVariables);
      break;
    case 'category': {
      const categoryId = state.view.categoryId;
      list = library.prompts.filter((p) => p.categoryId === categoryId);
      break;
    }
    case 'tag': {
      const key = tagKey(state.view.tag ?? '');
      list = key ? library.prompts.filter((p) => p.tags.some((t) => tagKey(t) === key)) : [];
      break;
    }
    default:
      list = library.prompts.slice();
  }

  if (state.onlyWithVariables) list = list.filter(hasVariables);
  return sortVisible(list, state, library);
}

interface VisibleMemo {
  sortLocale: Locale | null;
  prompts: Prompt[] | undefined;
  categories: Category[] | undefined;
  view: View;
  query: string;
  sort: AppState['sort'];
  sortDirection: SortDirection;
  onlyWithVariables: boolean;
  result: Prompt[];
}

let visibleMemo: VisibleMemo | null = null;

export function selectVisiblePrompts(state: AppState): Prompt[] {
  const memo = visibleMemo;
  const sortLocale = state.sort === 'name' || state.sort === 'category' ? getLocale() : null;
  if (
    memo &&
    memo.prompts === state.library?.prompts &&
    memo.categories === state.library?.categories &&
    memo.view === state.view &&
    memo.query === state.query &&
    memo.sortDirection === state.sortDirection && memo.sort === state.sort && memo.sortLocale === sortLocale &&
    memo.onlyWithVariables === state.onlyWithVariables
  ) {
    return memo.result;
  }
  const result = computeVisiblePrompts(state);
  visibleMemo = {
    sortLocale,
    prompts: state.library?.prompts,
    categories: state.library?.categories,
    view: state.view,
    query: state.query,
    sort: state.sort,
    sortDirection: state.sortDirection,
    onlyWithVariables: state.onlyWithVariables,
    result,
  };
  return result;
}

export function findPrompt(state: AppState, id: string | null): Prompt | null {
  if (id === null || !state.library) return null;
  return state.library.prompts.find((p) => p.id === id) ?? null;
}

export function selectSelectedPrompt(state: AppState): Prompt | null {
  return findPrompt(state, state.selectedPromptId);
}

// ------------------------------------------------------------------- counts

const countsMemo = new WeakMap<Library, Counts>();

export function selectCounts(state: AppState): Counts {
  const library = state.library;
  if (!library) return EMPTY_COUNTS;
  let counts = countsMemo.get(library);
  if (!counts) {
    const byCategory: Record<string, number> = {};
    for (const c of library.categories) byCategory[c.id] = 0;
    let favorites = 0;
    let used = 0;
    let withVariables = 0;
    for (const p of library.prompts) {
      if (p.favorite) favorites += 1;
      if (hasVariables(p)) withVariables += 1;
      if (p.lastUsedAt !== null) used += 1;
      byCategory[p.categoryId] = (hasOwn(byCategory, p.categoryId) ? byCategory[p.categoryId] : 0) + 1;
    }
    counts = { all: library.prompts.length, favorites, recent: Math.min(used, RECENT_LIMIT), withVariables, byCategory };
    countsMemo.set(library, counts);
  }
  return counts;
}

const ACTIVE_WINDOW_MS = 30 * 86_400_000;
const EMPTY_INSIGHTS: UsageInsights = {
  totalPrompts: 0, totalUses: 0, activeLast30Days: 0, unusedPrompts: 0, promptsWithVariables: 0,
  topPrompts: [], categories: [],
};
const insightsMemo = new WeakMap<Library, { from: number; through: number; result: UsageInsights }>();

export function selectUsageInsights(state: AppState, now = Date.now()): UsageInsights {
  const library = state.library;
  if (!library) return EMPTY_INSIGHTS;
  const memo = insightsMemo.get(library);
  if (memo && memo.from <= now && now <= memo.through) return memo.result;

  const categories = library.categories.map(({ id, name }) => ({ categoryId: id, name, promptCount: 0, totalUses: 0 }));
  const byCategory = new Map(categories.map(category => [category.categoryId, category]));
  const used: Prompt[] = [];
  let through = Infinity;
  const result: UsageInsights = { ...EMPTY_INSIGHTS, totalPrompts: library.prompts.length, categories };
  for (const prompt of library.prompts) {
    result.totalUses += prompt.useCount;
    if (prompt.useCount === 0) result.unusedPrompts++;
    if (prompt.useCount > 0) used.push(prompt);
    if (templateVariablesOf(prompt).length > 0) result.promptsWithVariables++;
    if (prompt.lastUsedAt !== null && now - prompt.lastUsedAt <= ACTIVE_WINDOW_MS) {
      result.activeLast30Days++;
      through = Math.min(through, prompt.lastUsedAt + ACTIVE_WINDOW_MS);
    }
    const category = byCategory.get(prompt.categoryId);
    if (category) {
      category.promptCount++;
      category.totalUses += prompt.useCount;
    }
  }
  result.topPrompts = sortPrompts(used, 'popular').slice(0, 8);
  insightsMemo.set(library, { from: now, through, result });
  return result;
}

// --------------------------------------------------------------------- tags

/**
 * Identity of a tag across prompts. The backend de-duplicates tags within one
 * prompt case-insensitively after NFC, so `React` on one prompt and `react` on
 * another are the same tag here too (one nav entry, one tag view).
 */
export function tagKey(tag: string): string {
  return tag.trim().normalize('NFC').toLocaleLowerCase();
}

const EMPTY_TAGS: TagCount[] = [];
const tagsMemo = new WeakMap<Prompt[], { locale: Locale; tags: TagCount[] }>();

/**
 * Every tag with the number of prompts carrying it: most used first, ties in
 * the active locale's name order. Each tag is shown with its first spelling in the library.
 */
export function selectTags(state: AppState): TagCount[] {
  const prompts = state.library?.prompts;
  if (!prompts) return EMPTY_TAGS;
  const locale = getLocale();
  const cached = tagsMemo.get(prompts);
  if (cached?.locale === locale) return cached.tags;
  const byKey = new Map<string, TagCount>();
  for (const p of prompts) {
    const seen = new Set<string>();
    for (const tag of p.tags) {
      const key = tagKey(tag);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const entry = byKey.get(key);
      if (entry) entry.count += 1;
      else byKey.set(key, { tag: tag.trim(), count: 1 });
    }
  }
  const { compare } = localeCollator();
  const tags = [...byKey.values()].sort((a, b) => b.count - a.count || compare(a.tag, b.tag));
  tagsMemo.set(prompts, { locale, tags });
  return tags;
}

/** Whether some prompt still carries `tag` (a 'tag' view on a vanished tag falls back to 전체). */
export function hasTag(state: AppState, tag: string | null | undefined): boolean {
  const key = tagKey(tag ?? '');
  return key !== '' && selectTags(state).some((t) => tagKey(t.tag) === key);
}

// -------------------------------------------------------------------- title

export function selectViewTitle(state: AppState): string {
  const query = state.query.trim();
  if (query) return t("‘{0}’ 검색 결과", query);
  switch (state.view.kind) {
    case 'favorites':
      return t("즐겨찾기");
    case 'recent':
      return t("최근 사용");
    case 'withVariables':
      return t("변수 있음");
    case 'category':
      return selectCategory(state, state.view.categoryId)?.name ?? t("전체");
    case 'tag':
      return state.view.tag ? `#${state.view.tag}` : t("전체");
    default:
      return t("전체");
  }
}

// ---------------------------------------------------------- variable values

export function selectVariableValues(state: AppState, prompt: Prompt): Record<string, string> {
  const stored = hasOwn(state.variableValues, prompt.id) ? state.variableValues[prompt.id] : undefined;
  const values: Record<string, string> = {};
  for (const name of promptVariableNames(prompt)) {
    let value: string;
    if (stored && hasOwn(stored, name)) {
      value = stored[name];
    } else {
      value = prompt.variables.find((v) => v.name === name)?.defaultValue ?? '';
    }
    Object.defineProperty(values, name, { value, enumerable: true, writable: true, configurable: true });
  }
  return values;
}
