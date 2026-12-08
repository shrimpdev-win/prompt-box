import { describe, expect, it, vi } from 'vitest';
import { createQueryMatcher, createQueryRanker, isChoseongQuery, matchesQuery, normalizeSearchText, parseSearchQuery, QUERY_RELEVANCE, sortPrompts, toChoseong } from './search';
import { applyLanguage, getLocale } from './i18n';
import type { Prompt, SortKey } from './types';

function prompt(overrides: Partial<Prompt> = {}): Prompt {
  return {
    id: 'p',
    title: '',
    description: '',
    usageNote: '',
    categoryId: 'cat',
    tags: [],
    template: '',
    variables: [],
    favorite: false,
    useCount: 0,
    lastUsedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe('matchesQuery', () => {
  const review = prompt({
    title: '코드 리뷰 요청',
    description: 'Review a Pull Request carefully',
    usageNote: 'PR을 올리기 전에 셀프 점검할 때',
    tags: ['React', '프론트엔드'],
    template: '다음 {{언어}} 코드를 검토해 줘:\n{{코드}}',
  });

  it('matches Korean text in the title', () => {
    expect(matchesQuery(review, '리뷰')).toBe(true);
    expect(matchesQuery(review, '번역')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(matchesQuery(review, 'pull request')).toBe(true);
    expect(matchesQuery(review, 'PULL')).toBe(true);
    expect(matchesQuery(review, 'react')).toBe(true);
  });

  it('ignores whitespace on both sides', () => {
    expect(matchesQuery(review, '코드리뷰')).toBe(true);
    expect(matchesQuery(prompt({ title: '코드리뷰' }), '코드 리뷰')).toBe(true);
    expect(matchesQuery(review, '  리 뷰  ')).toBe(true);
    expect(matchesQuery(review, 'pullrequest')).toBe(true);
  });

  it('searches description, tags, usage note and template', () => {
    expect(matchesQuery(review, 'carefully')).toBe(true);
    expect(matchesQuery(review, '프론트')).toBe(true);
    expect(matchesQuery(review, '셀프 점검')).toBe(true);
    expect(matchesQuery(review, '검토해')).toBe(true);
    expect(matchesQuery(review, '{{언어}}')).toBe(true);
  });

  it('searches the category name only when given', () => {
    expect(matchesQuery(review, '개발')).toBe(false);
    expect(matchesQuery(review, '개발', '개발 · 코딩')).toBe(true);
  });

  it('does not match across field boundaries', () => {
    // title ends with "요청", description starts with "Review"
    expect(matchesQuery(review, '요청review')).toBe(false);
  });

  it('requires every term and gives title matches precedence regardless of order', () => {
    const rank = createQueryRanker('API ㄱㅂ');
    expect(rank(prompt({ title: '개발용 REST API' }))).toBe(QUERY_RELEVANCE.title);
    expect(rank(prompt({ template: 'api' }), '개발팀')).toBe(QUERY_RELEVANCE.other);
    expect(rank(prompt({ tags: ['api'], description: '개발 문서' }))).toBe(QUERY_RELEVANCE.other);
    expect(rank(prompt({ title: 'API', tags: ['지원'] }))).toBe(QUERY_RELEVANCE.none);
  });

  it('ranks subsequences after exact matches and excludes short or scattered abbreviations', () => {
    const rank = createQueryRanker('cfg api');
    expect(rank(prompt({ title: 'config', tags: ['api'] }))).toBe(QUERY_RELEVANCE.fuzzy);
    expect(rank(prompt({ template: 'cfg and api' }))).toBeGreaterThan(QUERY_RELEVANCE.fuzzy);
    expect(matchesQuery(prompt({ title: 'config' }), 'cf')).toBe(false);
    expect(matchesQuery(prompt({ title: 'c field with a long gap' }), 'cfg')).toBe(false);
  });

  it('compares NFC-normalised text', () => {
    const decomposed = '코드'.normalize('NFD');
    expect(decomposed).not.toBe('코드');
    expect(matchesQuery(prompt({ title: decomposed }), '코드')).toBe(true);
    expect(matchesQuery(prompt({ title: '코드' }), decomposed)).toBe(true);
  });

  it('matches everything for an empty or blank query', () => {
    expect(matchesQuery(review, '')).toBe(true);
    expect(matchesQuery(review, '   ')).toBe(true);
    expect(matchesQuery(prompt(), '')).toBe(true);
  });

  describe('초성 search', () => {
    it('matches the initial consonants of the title', () => {
      const p = prompt({ title: '코드 리뷰' });
      expect(matchesQuery(p, 'ㅋㄷㄹㅂ')).toBe(true);
      expect(matchesQuery(p, 'ㅋㄷ ㄹㅂ')).toBe(true);
      expect(matchesQuery(p, 'ㄹㅂ')).toBe(true);
      expect(matchesQuery(p, 'ㅋㄷㄹㅈ')).toBe(false);
    });

    it('matches the initial consonants of tags', () => {
      const p = prompt({ title: 'Proofread', tags: ['맞춤법', '교정'] });
      expect(matchesQuery(p, 'ㅁㅊㅂ')).toBe(true);
      expect(matchesQuery(p, 'ㄱㅈ')).toBe(true);
    });

    it('indexes initials in descriptions, usage notes and category names', () => {
      expect(matchesQuery(prompt({ description: '코드 리뷰' }), 'ㅋㄷㄹㅂ')).toBe(true);
      expect(matchesQuery(prompt({ usageNote: '코드 리뷰' }), 'ㅋㄷㄹㅂ')).toBe(true);
      expect(matchesQuery(prompt(), 'ㅋㄷㄹㅂ', '코드 리뷰')).toBe(true);
      expect(matchesQuery(prompt({ template: '코드 리뷰' }), 'ㅋㄷㄹㅂ')).toBe(false);
    });

    it('works with mixed scripts and double consonants', () => {
      expect(matchesQuery(prompt({ title: 'React 코드 리뷰' }), 'ㅋㄷㄹㅂ')).toBe(true);
      expect(matchesQuery(prompt({ title: '까치' }), 'ㄲㅊ')).toBe(true);
      expect(matchesQuery(prompt({ title: '까치' }), 'ㄱㅊ')).toBe(false);
    });

    it('still matches consonants written literally anywhere', () => {
      expect(matchesQuery(prompt({ template: '답장 끝에 ㅋㅋ 붙이기' }), 'ㅋㅋ')).toBe(true);
    });
  });
});

describe('structured search', () => {
  it('combines repeated filters, quoted values and title initials', () => {
    const item = prompt({ title: '코드 리뷰', tags: ['React', 'Café 개발'], favorite: true, template: '{{code}}' });
    const query = 'ㅋㄷ TAG:act tag:"café 개" cat:"제품 개발" cat:개발 fav:YES var:1';
    expect(matchesQuery(item, query.normalize('NFD'), '제품 개발팀')).toBe(true);
    expect(matchesQuery(item, query, '제품팀')).toBe(false);
    expect(matchesQuery({ ...item, tags: ['React'] }, query, '제품 개발팀')).toBe(false);
    expect(matchesQuery(item, query + ' fav:no', '제품 개발팀')).toBe(false);
  });

  it.each([['true', true], ['yes', true], ['1', true], ['false', false], ['no', false], ['0', false]] as const)(
    'parses %s and only counts template user variables', (value, enabled) => {
      const match = createQueryMatcher('fav:' + value + ' var:' + value);
      expect(match(prompt({ favorite: enabled, template: enabled ? '{{name}}' : '{{@today}}' }))).toBe(true);
      expect(match(prompt({ favorite: enabled, template: enabled ? '{{@today}}' : '{{name}}' }))).toBe(false);
    },
  );

  it('accepts unfinished quotes, Korean aliases and negation', () => {
    const item = prompt({ favorite: true, tags: ['프론트 개발'], template: '{{이름}} {{@today}}' });
    expect(matchesQuery(item, '즐겨찾기:yes 태그:"프론트 개" 카테고리:"업무 팀', '업무 팀')).toBe(true);
    expect(matchesQuery(item, '-fav:no -tag:서버 -카테고리:개발 -변수:주소', '업무 팀')).toBe(true);
    for (const query of ['-fav:yes', '-태그:개발', '-cat:업무', '-var:true', '-변수:이름']) {
      expect(matchesQuery(item, query, '업무 팀')).toBe(false);
    }
    expect(matchesQuery(item, '변수:이름 var:@TODAY')).toBe(true);
    expect(matchesQuery(item, 'var:이')).toBe(false);
    expect(matchesQuery(prompt({ template: '\\{{이름}}' }), 'var:이름')).toBe(false);
  });

  it.each(['foo:bar', 'tag:', 'cat:""', 'fav:maybe', 'cat:"word"tail'])(
    'preserves malformed or unknown syntax in ordinary search text (%s)', literal => {
      expect(parseSearchQuery('before tag:react ' + literal).text).toBe('before ' + literal);
      expect(matchesQuery(prompt({ title: literal }), literal)).toBe(true);
    },
  );
});

describe('prepared searches across immutable library snapshots', () => {
  it('reads a template once per immutable prompt for variable filters, including negative results', () => {
    const systemOnly = vi.fn(() => '{{@today}}');
    const withUserInput = vi.fn(() => '{{name}}');
    const fields = prompt({ title: '코드 리뷰' });
    const original = { ...fields, get template() { return systemOnly(); } };
    const edited = { ...fields, get template() { return withUserInput(); } };

    for (const query of ['var:true', 'var:1 ㅋㄷ', 'var:yes 리뷰']) {
      const match = createQueryMatcher(query);
      expect(match(original)).toBe(false);
      expect(match(edited)).toBe(true);
    }
    expect(matchesQuery(original, 'var:false')).toBe(true);
    expect(matchesQuery(edited, 'var:false')).toBe(false);
    expect(systemOnly).toHaveBeenCalledOnce();
    expect(withUserInput).toHaveBeenCalledOnce();
  });

  it('can reuse a query across prompts and category renames', () => {
    const matches = createQueryMatcher('개 발');
    const first = prompt({ id: 'first', title: '일정 정리' });
    const second = prompt({ id: 'second', title: '개발 계획' });
    expect(matches(first, '업무')).toBe(false);
    expect(matches(second, '업무')).toBe(true);
    expect(matches(first, '개발')).toBe(true);
    expect(matches(first, '업무')).toBe(false);
  });

  it('reads replacement content even when imported ids and timestamps are unchanged', () => {
    const original = prompt({ title: '코드 리뷰', tags: ['React'], template: '기존 내용' });
    const imported = { ...original, title: '회의 정리', tags: ['업무'], template: '새로운 내용' };
    for (const query of ['코드', 'ㅋㄷ', 'React', '기존']) {
      const matches = createQueryMatcher(query);
      expect(matches(original)).toBe(true);
      expect(matches(imported)).toBe(false);
    }
    for (const query of ['회의', 'ㅎㅇ', '업무', '새로운']) {
      const matches = createQueryMatcher(query);
      expect(matches(original)).toBe(false);
      expect(matches(imported)).toBe(true);
    }
  });

  it('keeps all fields separate and preserves NFC, literal consonants and title/tag initials across repeated queries', () => {
    const p = prompt({
      title: '코드 리뷰'.normalize('NFD'), description: 'Pull Request', usageNote: '셀프 점검',
      tags: ['맞춤법'.normalize('NFD'), 'React'], template: '답장 끝에 ㅋㅋ 붙이기\n{{언어}}',
    });
    const queries: [string, boolean][] = [
      ['코 드리뷰', true], ['ㅋㄷㄹㅂ', true], ['ㅁㅊㅂ', true], ['PULLREQUEST', true],
      ['셀 프점검', true], ['ㅋㅋ', true], ['{{언어}}', true], ['리뷰pull', false],
      ['react답장', false], ['ㅅㅍㅈㄱ', true], ['ㅎㄱ', false], ['   ', true],
    ];
    for (let repeat = 0; repeat < 3; repeat++) {
      for (const [query, expected] of queries) expect(createQueryMatcher(query)(p)).toBe(expected);
    }
  });
});

describe('search helpers', () => {
  it('normalizeSearchText lower-cases, strips whitespace and composes', () => {
    expect(normalizeSearchText(' Hello  World\n탭\t')).toBe('helloworld탭');
    expect(normalizeSearchText('한'.normalize('NFD'))).toBe('한');
  });

  it('toChoseong maps syllables to initial consonants', () => {
    expect(toChoseong('코드 리뷰')).toBe('ㅋㄷㄹㅂ');
    expect(toChoseong('A까b')).toBe('aㄲb');
  });

  it('isChoseongQuery accepts only compatibility consonants', () => {
    expect(isChoseongQuery('ㅋㄷㄹㅂ')).toBe(true);
    expect(isChoseongQuery(' ㅋㄷ ㄹㅂ ')).toBe(true);
    expect(isChoseongQuery('코ㄷ')).toBe(false);
    expect(isChoseongQuery('ㅏ')).toBe(false);
    expect(isChoseongQuery('abc')).toBe(false);
    expect(isChoseongQuery('')).toBe(false);
  });
});

describe('sortPrompts', () => {
  const a = prompt({ id: 'a', title: '나비', useCount: 5, lastUsedAt: 100, createdAt: 3, updatedAt: 10 });
  const b = prompt({ id: 'b', title: '가방', useCount: 5, lastUsedAt: 300, createdAt: 1, updatedAt: 5 });
  const c = prompt({ id: 'c', title: '다리', useCount: 9, lastUsedAt: null, createdAt: 2, updatedAt: 50 });
  const d = prompt({ id: 'd', title: 'apple', useCount: 0, lastUsedAt: null, createdAt: 4, updatedAt: 20 });
  const list = [a, b, c, d];
  const ids = (key: SortKey) => sortPrompts(list, key).map((p) => p.id);

  it('recent: lastUsedAt desc, never-used last, then updatedAt desc', () => {
    expect(ids('recent')).toEqual(['b', 'a', 'c', 'd']);
  });

  it('recent: equal lastUsedAt falls back to updatedAt', () => {
    const x = prompt({ id: 'x', lastUsedAt: 100, updatedAt: 1 });
    const y = prompt({ id: 'y', lastUsedAt: 100, updatedAt: 2 });
    expect(sortPrompts([x, y], 'recent').map((p) => p.id)).toEqual(['y', 'x']);
  });

  it('popular: useCount desc, then lastUsedAt desc', () => {
    expect(ids('popular')).toEqual(['c', 'b', 'a', 'd']);
  });

  it('popular: never-used comes after used on equal counts', () => {
    const x = prompt({ id: 'x', useCount: 2, lastUsedAt: null });
    const y = prompt({ id: 'y', useCount: 2, lastUsedAt: 5 });
    expect(sortPrompts([x, y], 'popular').map((p) => p.id)).toEqual(['y', 'x']);
  });

  it('name: Korean collation (same as localeCompare with "ko")', () => {
    const previous = getLocale();
    applyLanguage('ko');
    try {
      expect(ids('name')).toEqual(['b', 'a', 'c', 'd']); // 가방, 나비, 다리, apple
      const expected = [...list].sort((p, q) => p.title.localeCompare(q.title, 'ko')).map((p) => p.id);
      expect(ids('name')).toEqual(expected);
    } finally {
      applyLanguage(previous);
    }
  });

  it('created: createdAt desc', () => {
    expect(ids('created')).toEqual(['d', 'a', 'c', 'b']);
  });

  it('keeps input order for ties', () => {
    const x = prompt({ id: 'x', createdAt: 1 });
    const y = prompt({ id: 'y', createdAt: 1 });
    expect(sortPrompts([x, y], 'created').map((p) => p.id)).toEqual(['x', 'y']);
    expect(sortPrompts([y, x], 'created').map((p) => p.id)).toEqual(['y', 'x']);
  });

  it('never mutates the input', () => {
    const frozen = Object.freeze(list.map((p) => Object.freeze({ ...p })));
    const before = frozen.map((p) => p.id);
    for (const key of ['recent', 'popular', 'name', 'created'] as SortKey[]) {
      const sorted = sortPrompts(frozen, key);
      expect(sorted).not.toBe(frozen);
      expect(sorted).toHaveLength(frozen.length);
    }
    expect(frozen.map((p) => p.id)).toEqual(before);
  });

  it('returns a copy for an empty list', () => {
    const empty: Prompt[] = [];
    const sorted = sortPrompts(empty, 'recent');
    expect(sorted).toEqual([]);
    expect(sorted).not.toBe(empty);
  });
});
