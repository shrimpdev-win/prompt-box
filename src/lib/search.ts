import { getLocale, type Locale } from './i18n';
import { segmentTemplate } from './template';
import type { Prompt, SortKey } from './types';

export type SearchablePrompt = Pick<
  Prompt,
  'title' | 'description' | 'usageNote' | 'tags' | 'template'
> & { favorite?: boolean };

const WHITESPACE_RE = /\s+/g;

/** NFC, lower-case, all whitespace removed — the form both sides are compared in. */
export function normalizeSearchText(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(WHITESPACE_RE, '');
}

// Initial consonants (초성) in Hangul Compatibility Jamo, indexed like the
// syllable decomposition (U+AC00 + (initial * 21 + medial) * 28 + final).
const CHOSEONG = [
  'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ',
  'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
];
const SYLLABLE_FIRST = 0xac00;
const SYLLABLE_LAST = 0xd7a3;
const SYLLABLES_PER_INITIAL = 21 * 28;

/** Compatibility consonants ㄱ (U+3131) … ㅎ (U+314E), nothing else. */
const CONSONANTS_ONLY_RE = /^[ㄱ-ㅎ]+$/;

/** True when the (whitespace-free) query is made only of consonants like `ㅋㄷㄹㅂ`. */
export function isChoseongQuery(query: string): boolean {
  return CONSONANTS_ONLY_RE.test(normalizeSearchText(query));
}

/**
 * Replaces every Hangul syllable with its initial consonant
 * (`코드 리뷰` → `ㅋㄷㄹㅂ`); other characters are kept, then the result is
 * normalised like {@link normalizeSearchText}.
 */
export function toChoseong(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    const code = ch.codePointAt(0) ?? 0;
    out +=
      code >= SYLLABLE_FIRST && code <= SYLLABLE_LAST
        ? CHOSEONG[Math.floor((code - SYLLABLE_FIRST) / SYLLABLES_PER_INITIAL)]
        : ch;
  }
  return normalizeSearchText(out);
}

interface SearchIndex {
  title?: string;
  description?: string;
  usageNote?: string;
  template?: string;
  tags?: string[];
  titleChoseong?: string;
  tagsChoseong?: string[];
  descriptionChoseong?: string;
  usageNoteChoseong?: string;
  fuzzyWords?: string[];
  variables?: { names: Set<string>; hasUserInput: boolean };
}

// Store snapshots are immutable: edits/imports replace prompt objects. Weak
// keys release old indexes together with their snapshots, including on reload.
// Long bodies and 초성 are indexed only when a query actually needs them.
const searchIndexes = new WeakMap<SearchablePrompt, SearchIndex>();

function searchIndex(prompt: SearchablePrompt): SearchIndex {
  let index = searchIndexes.get(prompt);
  if (!index) {
    index = {};
    searchIndexes.set(prompt, index);
  }
  return index;
}

export const QUERY_RELEVANCE = { none: 0, fuzzy: 0.5, other: 1, title: 2 } as const;
type QueryRelevance = (typeof QUERY_RELEVANCE)[keyof typeof QUERY_RELEVANCE];

type QueryRanker = (prompt: SearchablePrompt, categoryName?: string) => QueryRelevance;

const filterValue = (text: string) => text.trim().normalize('NFC').toLowerCase();
const searchWords = (text: string) => filterValue(text).match(/[\p{L}\p{N}]+/gu) ?? [];

// Match abbreviations within a word. The length bound prevents a few widely
// scattered letters in a long identifier or paragraph from matching.
function isShortSubsequence(token: string, word: string): boolean {
  if (word.length < token.length || word.length > token.length * 2 + 1) return false;
  let next = 0;
  for (let i = 0; i < word.length; i++) {
    if (word[i] !== token[next]) continue;
    next++;
    if (next === token.length) return true;
  }
  return false;
}

function createTextRanker(query: string): QueryRanker {
  const tokens = [...new Set(filterValue(query).split(/\s+/).filter(Boolean))].map(text => {
    const initials = CONSONANTS_ONLY_RE.test(text);
    return { text, initials, fuzzy: !initials && /^[\p{L}\p{N}]{3,}$/u.test(text) };
  });
  if (!tokens.length) return () => QUERY_RELEVANCE.other;
  const categories = new Map<string, { text: string; initials: string; words: string[] }>();

  return (prompt, categoryName = '') => {
    const index = searchIndex(prompt);
    const title = index.title ??= normalizeSearchText(prompt.title);
    let rank: QueryRelevance = QUERY_RELEVANCE.title;

    for (const token of tokens) {
      const q = token.text;
      if (title.includes(q) || (token.initials && (index.titleChoseong ??= toChoseong(prompt.title)).includes(q))) continue;

      let category = categories.get(categoryName);
      if (!category) {
        category = { text: normalizeSearchText(categoryName), initials: toChoseong(categoryName), words: searchWords(categoryName) };
        categories.set(categoryName, category);
      }
      const exact = category.text.includes(q)
        || (index.tags ??= prompt.tags.map(normalizeSearchText)).some(tag => tag.includes(q))
        || (index.description ??= normalizeSearchText(prompt.description)).includes(q)
        || (index.usageNote ??= normalizeSearchText(prompt.usageNote)).includes(q)
        || (token.initials && (
          category.initials.includes(q)
          || (index.tagsChoseong ??= prompt.tags.map(toChoseong)).some(tag => tag.includes(q))
          || (index.descriptionChoseong ??= toChoseong(prompt.description)).includes(q)
          || (index.usageNoteChoseong ??= toChoseong(prompt.usageNote)).includes(q)))
        || (index.template ??= normalizeSearchText(prompt.template)).includes(q);
      if (exact) {
        if (rank === QUERY_RELEVANCE.title) rank = QUERY_RELEVANCE.other;
        continue;
      }
      if (!token.fuzzy) return QUERY_RELEVANCE.none;
      const words = index.fuzzyWords ??= [...new Set(
        [prompt.title, ...prompt.tags, prompt.description, prompt.usageNote, prompt.template].flatMap(searchWords),
      )];
      if (!words.some(word => isShortSubsequence(q, word)) && !category.words.some(word => isShortSubsequence(q, word))) {
        return QUERY_RELEVANCE.none;
      }
      rank = QUERY_RELEVANCE.fuzzy;
    }
    return rank;
  };
}

const filterFields: Record<string, string> = {
  tag: 'tag', 태그: 'tag', cat: 'cat', 카테고리: 'cat',
  fav: 'fav', 즐겨찾기: 'fav', var: 'var', 변수: 'var',
};

export function parseSearchQuery(raw: string) {
  const tags: string[] = [];
  const excludedTags: string[] = [];
  const categories: string[] = [];
  const excludedCategories: string[] = [];
  const favorites: boolean[] = [];
  const variables: boolean[] = [];
  const variableNames: string[] = [];
  const excludedVariableNames: string[] = [];
  const words: string[] = [];
  // Quoted filter values continue to the end while the user is still typing.
  for (const token of raw.match(/(?:[^\s"]+|"[^"]*(?:"|$))+/g) ?? []) {
    const match = /^(-?)([^:\s"]+):(?:"([^"]*)"?|([^\s"]+))$/.exec(token);
    if (match) {
      const field = filterFields[filterValue(match[2])];
      const value = filterValue(match[3] ?? match[4]);
      const negative = match[1] === '-';
      if (value && field === 'tag') {
        (negative ? excludedTags : tags).push(value);
        continue;
      }
      if (value && field === 'cat') {
        (negative ? excludedCategories : categories).push(value);
        continue;
      }
      if ((field === 'fav' || field === 'var') && /^(true|yes|1|false|no|0)$/.test(value)) {
        (field === 'fav' ? favorites : variables).push(/^(true|yes|1)$/.test(value) !== negative);
        continue;
      }
      if (value && field === 'var') {
        (negative ? excludedVariableNames : variableNames).push(value);
        continue;
      }
    }
    words.push(token);
  }
  return { text: words.join(' '), tags, excludedTags, categories, excludedCategories, favorites, variables, variableNames, excludedVariableNames };
}

function indexVariables(template: string) {
  const names = new Set<string>();
  let hasUserInput = false;
  for (const segment of segmentTemplate(template)) {
    if (segment.kind === 'text') continue;
    names.add(filterValue(segment.name));
    if (segment.kind === 'var') hasUserInput = true;
  }
  return { names, hasUserInput };
}

/** Apply structured filters first, then rank the remaining text using the ordinary search index. */
export function createQueryRanker(query: string): QueryRanker {
  if (!query.includes(':')) return createTextRanker(query);
  const { text, tags, excludedTags, categories, excludedCategories, favorites, variables, variableNames, excludedVariableNames } = parseSearchQuery(query);
  const rank = createTextRanker(text);
  return (prompt, categoryName) => {
    if (!favorites.every(value => value === Boolean(prompt.favorite))) return QUERY_RELEVANCE.none;
    if (categories.length || excludedCategories.length) {
      const name = filterValue(categoryName ?? '');
      if (!categories.every(value => name.includes(value)) || excludedCategories.some(value => name.includes(value))) return QUERY_RELEVANCE.none;
    }
    if (tags.length || excludedTags.length) {
      const names = prompt.tags.map(filterValue);
      const matchesTag = (value: string) => names.some(name => name.includes(value));
      if (!tags.every(matchesTag) || excludedTags.some(matchesTag)) return QUERY_RELEVANCE.none;
    }
    if (variables.length || variableNames.length || excludedVariableNames.length) {
      const index = searchIndex(prompt);
      const fields = index.variables ??= indexVariables(prompt.template);
      if (!variables.every(value => fields.hasUserInput === value)
        || !variableNames.every(value => fields.names.has(value))
        || excludedVariableNames.some(value => fields.names.has(value))) return QUERY_RELEVANCE.none;
    }
    return rank(prompt, categoryName);
  };
}

export function createQueryMatcher(query: string): (prompt: SearchablePrompt, categoryName?: string) => boolean {
  const rank = createQueryRanker(query);
  return (prompt, categoryName) => rank(prompt, categoryName) !== QUERY_RELEVANCE.none;
}

/**
 * Matches every query token against the indexed fields of an immutable prompt.
 * Use createQueryMatcher when searching a whole library.
 */
export function matchesQuery(
  prompt: SearchablePrompt,
  query: string,
  categoryName?: string,
): boolean {
  return createQueryMatcher(query)(prompt, categoryName);
}

type SortablePrompt = Pick<Prompt, 'title' | 'useCount' | 'lastUsedAt' | 'createdAt' | 'updatedAt'>
  & Partial<Pick<Prompt, 'favorite' | 'categoryId' | 'variables'>>;

/** Descending by timestamp, `null` (never) last. */
function compareNullableDesc(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

const collators = new Map<Locale, Intl.Collator>();
export function localeCollator(): Intl.Collator {
  const locale = getLocale();
  let collator = collators.get(locale);
  if (!collator) {
    collator = new Intl.Collator(locale === 'zh' ? 'zh-CN' : locale);
    collators.set(locale, collator);
  }
  return collator;
}

const COMPARATORS: Record<Exclude<SortKey, 'name'>, (a: SortablePrompt, b: SortablePrompt) => number> = {
  recent: (a, b) => compareNullableDesc(a.lastUsedAt, b.lastUsedAt) || b.updatedAt - a.updatedAt,
  popular: (a, b) => b.useCount - a.useCount || compareNullableDesc(a.lastUsedAt, b.lastUsedAt),
  created: (a, b) => b.createdAt - a.createdAt,
  favorite: (a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)),
  category: (a, b) => localeCollator().compare(a.categoryId ?? '', b.categoryId ?? ''),
  variables: (a, b) => (b.variables?.length ?? 0) - (a.variables?.length ?? 0),
};

/**
 * Returns a new sorted array (the input is not touched). Ties keep their
 * input order.
 * - `recent`: lastUsedAt desc (never used last), then updatedAt desc
 * - `popular`: useCount desc, then lastUsedAt desc
 * - `name`: title in the active locale
 * - `created`: createdAt desc
 */
export function sortPrompts<T extends SortablePrompt>(list: readonly T[], key: SortKey): T[] {
  const copy = [...list];
  if (key === 'name') {
    const { compare } = localeCollator();
    return copy.sort((a, b) => compare(a.title, b.title));
  }
  const comparator = COMPARATORS[key];
  return comparator ? copy.sort(comparator) : copy;
}
