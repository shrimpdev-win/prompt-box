import { describe, expect, it } from 'vitest';
import type { Category, Prompt } from '../../lib/types';
import {
  buildPrompt,
  commitTagInput,
  draftFromPrompt,
  draftTags,
  emptyDraft,
  isDraftValid,
  optionsTextOf,
  removeTag,
  renameVariable,
  resolveCategoryId,
  setTagInput,
  setTemplate,
  setVariableOptionsText,
  splitList,
  updateVariable,
  validateDraft,
  type PromptDraft,
} from './editorModel';

const categories: Category[] = [
  { id: 'cat-coding', name: '코딩', icon: 'code', order: 0 },
  { id: 'cat-translate', name: '번역', icon: 'translate', order: 1 },
];
const categoryIds = categories.map((c) => c.id);

function samplePrompt(overrides: Partial<Prompt> = {}): Prompt {
  return {
    id: 'p-review',
    title: '코드 리뷰',
    description: '버그·성능·가독성 순서로',
    usageNote: 'PR 올리기 전',
    categoryId: 'cat-coding',
    tags: ['리뷰'],
    template: '너는 {{언어}} 개발자야.\n{{코드}}',
    variables: [
      { name: '언어', kind: 'select', options: ['TypeScript', 'Python'], defaultValue: 'TypeScript', description: '' },
      { name: '코드', kind: 'multiline', options: [], defaultValue: '', description: '리뷰할 코드' },
    ],
    favorite: true,
    useCount: 23,
    lastUsedAt: 1_700_000_000_000,
    createdAt: 1_600_000_000_000,
    updatedAt: 1_650_000_000_000,
    ...overrides,
  };
}

describe('splitList', () => {
  it('trims, drops empty parts and duplicates, accepts full-width commas', () => {
    expect(splitList(' a, b,,a , c ，d ')).toEqual(['a', 'b', 'c', 'd']);
    expect(splitList('   ')).toEqual([]);
  });
});

describe('variable names that match object properties', () => {
  it.each(['__proto__', 'constructor', 'toString'])('retains and validates settings for %s like any other variable', (name) => {
    let draft = setTemplate({ ...emptyDraft('cat-coding'), title: '특수 이름' }, `{{${name}}}`);
    expect(optionsTextOf(draft, draft.variables[0])).toBe('');
    expect(validateDraft(draft, categoryIds).defaults[name]).toBeUndefined();
    draft = updateVariable(draft, name, { kind: 'select', defaultValue: '선택 A' });
    expect(validateDraft(draft, categoryIds).options[name]).toBe('선택지를 하나 이상 입력하세요.');
    draft = setVariableOptionsText(draft, name, '선택 A, 선택 B, ');
    draft = setTemplate(draft, '잠시 변수 삭제');
    draft = setTemplate(draft, `{{${name}}}`);
    expect(draft.variables[0]).toMatchObject({ name, kind: 'select', options: ['선택 A', '선택 B'], defaultValue: '선택 A' });
    expect(optionsTextOf(draft, draft.variables[0])).toBe('선택 A, 선택 B, ');
    expect(isDraftValid(validateDraft(draft, categoryIds))).toBe(true);
    const reopened = draftFromPrompt(buildPrompt(draft, null, 'saved'));
    expect(optionsTextOf(reopened, reopened.variables[0])).toBe('선택 A, 선택 B');
    expect(Object.prototype.hasOwnProperty.call(reopened.memory, name)).toBe(true);
  });
});

describe('resolveCategoryId', () => {
  it('takes the first existing candidate, else the first category', () => {
    expect(resolveCategoryId([null, 'cat-translate'], categories)).toBe('cat-translate');
    expect(resolveCategoryId(['gone', undefined], categories)).toBe('cat-coding');
    expect(resolveCategoryId([], [])).toBe('');
  });
});

describe('setTemplate', () => {
  it('lists variables in order of first appearance', () => {
    const draft = setTemplate(emptyDraft('cat-coding'), '{{b}} {{a}} {{b}} \\{{c}}');
    expect(draft.variables.map((v) => v.name)).toEqual(['b', 'a']);
    expect(draft.variables[0]).toEqual({ name: 'b', kind: 'text', options: [], defaultValue: '', description: '' });
  });

  it('keeps the settings of a variable that briefly disappears while typing', () => {
    let draft = setTemplate(emptyDraft('cat-coding'), '{{언어}} {{코드}}');
    draft = updateVariable(draft, '언어', { kind: 'select', description: '언어 고르기' });
    draft = setVariableOptionsText(draft, '언어', 'TS, Python');
    draft = setTemplate(draft, '{{언어} {{코드}}');
    expect(draft.variables.map((v) => v.name)).toEqual(['코드']);
    draft = setTemplate(draft, '{{언어}} {{코드}}');
    expect(draft.variables[0]).toEqual({
      name: '언어',
      kind: 'select',
      options: ['TS', 'Python'],
      defaultValue: '',
      description: '언어 고르기',
    });
  });
});

describe('renameVariable', () => {
  it('renames only live tokens and moves settings and raw option text atomically', () => {
    const source = '{{톤}} \\{{톤}} \\\\{{ 톤 }} {{@오늘}} {{b}}';
    let draft = setTemplate(emptyDraft('cat-coding'), source);
    draft = updateVariable(draft, '톤', { kind: 'select', description: 'hint', defaultValue: 'A', rememberLastInput: false });
    draft = setVariableOptionsText(draft, '톤', 'A, B, ');
    const next = renameVariable(draft, '톤', ' __proto__ ');
    expect(next.template).toBe('{{__proto__}} \\{{톤}} \\\\{{__proto__}} {{@오늘}} {{b}}');
    expect(next.variables[0]).toEqual({ ...draft.variables[0], name: '__proto__' });
    expect(next.memory.__proto__).toEqual(next.variables[0]);
    expect(next.optionsText.__proto__).toBe('A, B, ');
    expect(Object.prototype.hasOwnProperty.call(next.memory, '톤')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(next.optionsText, '톤')).toBe(false);
    expect(draft.template).toBe(source);
    for (const invalid of ['b', ' ', '@system', 'a{b', 'a\nb']) {
      expect(renameVariable(draft, '톤', invalid)).toBe(draft);
    }
  });
});

describe('tags', () => {
  it('turns text before a comma into tags and keeps the rest in the box', () => {
    let draft = setTagInput(emptyDraft('cat-coding'), '리뷰, TypeScript,');
    expect(draft.tags).toEqual(['리뷰', 'TypeScript']);
    expect(draft.tagInput).toBe('');
    draft = setTagInput(draft, 'typescript, 성능');
    expect(draft.tags).toEqual(['리뷰', 'TypeScript']);
    expect(draft.tagInput).toBe('성능');
    expect(draftTags(draft)).toEqual(['리뷰', 'TypeScript', '성능']);
    draft = commitTagInput(draft);
    expect(draft.tags).toEqual(['리뷰', 'TypeScript', '성능']);
    expect(draft.tagInput).toBe('');
    expect(removeTag(draft, 'TypeScript').tags).toEqual(['리뷰', '성능']);
  });
});

describe('validateDraft', () => {
  it('requires a title and a template', () => {
    const errors = validateDraft(emptyDraft('cat-coding'), categoryIds);
    expect(errors.title).toBe('제목을 입력하세요.');
    expect(errors.template).toBe('템플릿을 입력하세요.');
    expect(isDraftValid(errors)).toBe(false);
  });

  it('accepts a complete draft', () => {
    const draft = setTemplate({ ...emptyDraft('cat-coding'), title: '제목' }, '본문 {{x}}');
    expect(isDraftValid(validateDraft(draft, categoryIds))).toBe(true);
  });

  it('requires options for a select variable', () => {
    let draft = setTemplate({ ...emptyDraft('cat-coding'), title: '제목' }, '{{톤}}');
    draft = updateVariable(draft, '톤', { kind: 'select' });
    expect(validateDraft(draft, categoryIds).options).toEqual({ 톤: '선택지를 하나 이상 입력하세요.' });
    draft = setVariableOptionsText(draft, '톤', ' , ');
    expect(isDraftValid(validateDraft(draft, categoryIds))).toBe(false);
    draft = setVariableOptionsText(draft, '톤', '정중하게, 친근하게');
    expect(isDraftValid(validateDraft(draft, categoryIds))).toBe(true);
  });

  it('clears deleted defaults immediately and allows exactly 200 options', () => {
    const base = draftFromPrompt(samplePrompt());
    const values = Array.from({ length: 200 }, (_, i) => String(i)).join(',');
    const draft = setVariableOptionsText(base, '언어', values);
    expect(draft.variables[0].defaultValue).toBe('');
    expect(validateDraft(draft, categoryIds).options['언어']).toBeUndefined();
    const over = setVariableOptionsText(draft, '언어', values + ',200');
    expect(validateDraft(over, categoryIds).options['언어']).toBe('선택지는 200개까지 넣을 수 있어요.');
  });

  it('checks the title length, tag count and category', () => {
    const base = setTemplate({ ...emptyDraft('cat-coding'), title: '제목' }, '본문');
    expect(validateDraft({ ...base, title: '가'.repeat(201) }, categoryIds).title).toBe('제목은 200자까지 쓸 수 있어요.');
    expect(validateDraft({ ...base, title: '가'.repeat(200) }, categoryIds).title).toBeUndefined();
    const tags = Array.from({ length: 21 }, (_, i) => `t${i}`);
    expect(validateDraft({ ...base, tags }, categoryIds).tags).toBe('태그는 20개까지 넣을 수 있어요.');
    expect(validateDraft({ ...base, categoryId: 'gone' }, categoryIds).categoryId).toBe('카테고리를 고르세요.');
  });

  it('applies the backend limits (characters, not UTF-16 units) and blocks saving past them', () => {
    const base = setTemplate({ ...emptyDraft('cat-coding'), title: '제목' }, '{{코드}} 리뷰');
    const long = '가'.repeat(2_001);
    const atLimit = '😀'.repeat(2_000); // 4,000 UTF-16 units, 2,000 characters
    const check = (draft: PromptDraft) => validateDraft(draft, categoryIds);

    expect(check({ ...base, description: long }).description).toBe('한 줄 설명은 2,000자 이하로 입력하세요.');
    expect(check({ ...base, description: atLimit }).description).toBeUndefined();
    expect(check({ ...base, usageNote: long }).usageNote).toBe('‘언제 쓰나요’는 2,000자 이하로 입력하세요.');
    expect(check({ ...base, tags: ['짧음', long] }).tags).toBe('태그는 2,000자 이하로 입력하세요.');
    expect(check({ ...base, tagInput: long }).tags).toBe('태그는 2,000자 이하로 입력하세요.');
    expect(check(setTemplate(base, `{{코드}}${'a'.repeat(100_000)}`)).template).toBe('템플릿은 100,000자 이하로 입력하세요.');
    expect(check(setTemplate(base, `{{${long}}}`)).template).toBe('변수 이름은 2,000자 이하로 입력하세요.');
    expect(check(updateVariable(base, '코드', { defaultValue: long })).defaults).toEqual({
      코드: '기본값은 2,000자 이하로 입력하세요.',
    });
    expect(check(updateVariable(base, '코드', { description: long })).hints).toEqual({
      코드: '입력 힌트는 2,000자 이하로 입력하세요.',
    });
    const select = setVariableOptionsText(updateVariable(base, '코드', { kind: 'select' }), '코드', `짧음, ${long}`);
    expect(check(select).options).toEqual({ 코드: '선택지는 2,000자 이하로 입력하세요.' });

    for (const draft of [
      { ...base, description: long },
      { ...base, usageNote: long },
      updateVariable(base, '코드', { defaultValue: long }),
      updateVariable(base, '코드', { description: long }),
      select,
    ]) {
      expect(isDraftValid(check(draft))).toBe(false);
    }
  });

  it('allows at most 50 distinct variables in a template', () => {
    const base = { ...emptyDraft('cat-coding'), title: '제목' };
    const names = (count: number) => Array.from({ length: count }, (_, i) => `{{변수${i}}}`).join(' ');
    const fifty = setTemplate(base, `${names(50)} {{변수0}}`);
    expect(fifty.variables).toHaveLength(50);
    expect(isDraftValid(validateDraft(fifty, categoryIds))).toBe(true);
    const fiftyOne = setTemplate(base, names(51));
    expect(validateDraft(fiftyOne, categoryIds).template).toBe('변수는 50개까지 쓸 수 있어요.');
    expect(isDraftValid(validateDraft(fiftyOne, categoryIds))).toBe(false);
  });
});

describe('buildPrompt', () => {
  it('builds a new prompt with zero counters and trimmed fields', () => {
    let draft = emptyDraft('cat-translate');
    draft = { ...draft, title: '  번역  ', description: ' 한 줄 ', usageNote: ' 언제 ' };
    draft = setTagInput(draft, '영어, 번역');
    draft = setTemplate(draft, '{{문장}}을 {{톤}} 번역해줘');
    draft = updateVariable(draft, '톤', { kind: 'select', defaultValue: '없는 값', description: ' 말투 ' });
    draft = setVariableOptionsText(draft, '톤', '정중하게, 친근하게');
    draft = updateVariable(draft, '문장', { defaultValue: 'Hello' });

    expect(buildPrompt(draft, null, 'new-id')).toEqual({
      id: 'new-id',
      title: '번역',
      description: '한 줄',
      usageNote: '언제',
      categoryId: 'cat-translate',
      tags: ['영어', '번역'],
      template: '{{문장}}을 {{톤}} 번역해줘',
      variables: [
        { name: '문장', kind: 'text', options: [], defaultValue: 'Hello', description: '' },
        { name: '톤', kind: 'select', options: ['정중하게', '친근하게'], defaultValue: '', description: '말투' },
      ],
      favorite: false,
      useCount: 0,
      lastUsedAt: null,
      createdAt: 0,
      updatedAt: 0,
    });
  });

  it('keeps id, favourite, counters and timestamps when editing', () => {
    const prompt = samplePrompt();
    let draft = draftFromPrompt(prompt);
    draft = { ...draft, title: '코드 리뷰 v2' };
    draft = updateVariable(draft, '언어', { kind: 'text' });
    const built = buildPrompt(draft, prompt, 'ignored');
    expect(built).toEqual({
      ...prompt,
      title: '코드 리뷰 v2',
      variables: [
        { name: '언어', kind: 'text', options: [], defaultValue: 'TypeScript', description: '' },
        prompt.variables[1],
      ],
    });
  });

  it('round-trips an unchanged prompt', () => {
    const prompt = samplePrompt();
    expect(buildPrompt(draftFromPrompt(prompt), prompt, prompt.id)).toEqual(prompt);
  });
});
