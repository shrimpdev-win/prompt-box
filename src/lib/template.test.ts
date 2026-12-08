import { describe, expect, it } from 'vitest';
import {
  defaultVariableSpec,
  emptyVariables,
  fillTemplate,
  parseVariables,
  segmentTemplate,
  syncVariableSpecs,
  CLIPBOARD_PLACEHOLDER,
  CLIPBOARD_VARIABLE,
  SYSTEM_VARIABLES,
  getSystemVariables,
  previewSystemValues,
  systemValues,
  usesClipboard,
} from './template';
import type { VariableSpec } from './types';

describe('parseVariables', () => {
  it('finds variables in order of first appearance', () => {
    expect(parseVariables('{{b}} and {{a}} then {{c}}')).toEqual(['b', 'a', 'c']);
  });

  it('trims names', () => {
    expect(parseVariables('{{  topic  }} / {{\tlang }}')).toEqual(['topic', 'lang']);
  });

  it('supports Korean and other characters in names', () => {
    expect(parseVariables('{{언어}}로 번역: {{원문 텍스트}} ({{톤/스타일}})')).toEqual([
      '언어',
      '원문 텍스트',
      '톤/스타일',
    ]);
  });

  it('counts a repeated name once, even with different spacing', () => {
    expect(parseVariables('{{언어}} {{a}} {{ 언어 }} {{언어}}')).toEqual(['언어', 'a']);
  });

  it('ignores escaped braces and supports variables after even backslashes (e.g. Windows paths)', () => {
    expect(parseVariables('\\{{not}} but {{yes}}')).toEqual(['yes']);
    expect(parseVariables('\\\\{{x}}')).toEqual(['x']);
    expect(parseVariables('\\\\\\{{x}}')).toEqual([]);
    expect(parseVariables('\\\\\\\\{{x}}')).toEqual(['x']);
    expect(parseVariables('C:\\Users\\\\{{user}}\\DEV\\\\{{project}}')).toEqual(['user', 'project']);
  });

  it('treats an unclosed {{ as plain text', () => {
    expect(parseVariables('Hello {{name')).toEqual([]);
    expect(parseVariables('{{open and {{closed}}')).toEqual(['closed']);
    expect(parseVariables('{{half}')).toEqual([]);
  });

  it('does not let a variable span a newline', () => {
    expect(parseVariables('{{first\nline}}')).toEqual([]);
    expect(parseVariables('{{a\r\nb}} {{ok}}')).toEqual(['ok']);
  });

  it('rejects braces inside names and empty names', () => {
    expect(parseVariables('{{a{b}}')).toEqual([]);
    expect(parseVariables('{{}} {{   }}')).toEqual([]);
  });

  it('finds the inner variable of triple braces', () => {
    expect(parseVariables('{{{json}}}')).toEqual(['json']);
  });

  it('returns nothing for a template without variables', () => {
    expect(parseVariables('')).toEqual([]);
    expect(parseVariables('그냥 텍스트 { } }}')).toEqual([]);
  });
});

describe('segmentTemplate', () => {
  it('splits text and variables', () => {
    expect(segmentTemplate('Translate {{text}} into {{언어}}.')).toEqual([
      { kind: 'text', text: 'Translate ' },
      { kind: 'var', name: 'text' },
      { kind: 'text', text: ' into ' },
      { kind: 'var', name: '언어' },
      { kind: 'text', text: '.' },
    ]);
  });

  it('keeps every occurrence of a repeated variable', () => {
    expect(segmentTemplate('{{a}}{{a}}')).toEqual([
      { kind: 'var', name: 'a' },
      { kind: 'var', name: 'a' },
    ]);
  });

  it('renders \\{{ as a literal {{ merged into the surrounding text', () => {
    expect(segmentTemplate('Use \\{{name}} for {{x}}')).toEqual([
      { kind: 'text', text: 'Use {{name}} for ' },
      { kind: 'var', name: 'x' },
    ]);
  });

  it('keeps unclosed braces, empty names and broken variables as text', () => {
    expect(segmentTemplate('a {{b')).toEqual([{ kind: 'text', text: 'a {{b' }]);
    expect(segmentTemplate('{{ }}')).toEqual([{ kind: 'text', text: '{{ }}' }]);
    expect(segmentTemplate('{{x\ny}}')).toEqual([{ kind: 'text', text: '{{x\ny}}' }]);
  });

  it('handles triple braces', () => {
    expect(segmentTemplate('{{{k}}}')).toEqual([
      { kind: 'text', text: '{' },
      { kind: 'var', name: 'k' },
      { kind: 'text', text: '}' },
    ]);
  });

  it('returns no segments for an empty template', () => {
    expect(segmentTemplate('')).toEqual([]);
  });
});

describe('syncVariableSpecs', () => {
  const lang: VariableSpec = {
    name: '언어',
    kind: 'select',
    options: ['영어', '일본어'],
    defaultValue: '영어',
    description: '번역할 언어',
  };
  const text: VariableSpec = {
    name: 'text',
    kind: 'multiline',
    options: [],
    defaultValue: '',
    description: '원문',
  };

  it('keeps existing metadata by name', () => {
    expect(syncVariableSpecs('{{text}} → {{언어}}', [lang, text])).toEqual([text, lang]);
  });

  it('adds defaults for new names', () => {
    expect(syncVariableSpecs('{{언어}} {{tone}}', [lang])).toEqual([
      lang,
      { name: 'tone', kind: 'text', options: [], defaultValue: '', description: '' },
    ]);
    expect(defaultVariableSpec('x')).toEqual({
      name: 'x',
      kind: 'text',
      options: [],
      defaultValue: '',
      description: '',
    });
  });

  it('drops specs whose variable is gone', () => {
    expect(syncVariableSpecs('only {{text}}', [lang, text])).toEqual([text]);
    expect(syncVariableSpecs('no variables', [lang, text])).toEqual([]);
  });

  it('returns specs in template order', () => {
    const result = syncVariableSpecs('{{c}} {{a}} {{b}} {{a}}', [
      defaultVariableSpec('a'),
      defaultVariableSpec('b'),
      defaultVariableSpec('c'),
    ]);
    expect(result.map((s) => s.name)).toEqual(['c', 'a', 'b']);
  });

  it('returns new objects and never mutates the input', () => {
    const specs = [lang];
    const result = syncVariableSpecs('{{언어}}', specs);
    expect(result[0]).not.toBe(lang);
    expect(result[0].options).not.toBe(lang.options);
    result[0].options.push('중국어');
    expect(lang.options).toEqual(['영어', '일본어']);
    expect(specs).toEqual([lang]);
  });

  it('uses the first spec when the input has duplicates', () => {
    const second = { ...lang, defaultValue: '일본어' };
    expect(syncVariableSpecs('{{언어}}', [lang, second])).toEqual([lang]);
  });
});

describe('fillTemplate', () => {
  it('replaces every occurrence', () => {
    expect(fillTemplate('{{a}}-{{b}}-{{a}}', { a: '1', b: '2' })).toBe('1-2-1');
  });

  it('matches names with surrounding spaces', () => {
    expect(fillTemplate('{{ 언어 }} / {{언어}}', { 언어: '영어' })).toBe('영어 / 영어');
  });

  it('allows empty values', () => {
    expect(fillTemplate('[{{x}}]', { x: '' })).toBe('[]');
  });

  it('copies escapes as literal braces and preserves backslashes before variables', () => {
    expect(fillTemplate('\\{{x}} = {{x}}', { x: '42' })).toBe('{{x}} = 42');
    expect(fillTemplate('C:\\Users\\\\{{user}}\\DEV\\\\{{project}}', { user: 'alice', project: 'app' }))
      .toBe('C:\\Users\\alice\\DEV\\app');
    expect(fillTemplate('\\\\\\{{x}}', { x: '42' })).toBe('\\{{x}}');
    expect(fillTemplate('\\\\\\\\{{x}}', { x: '42' })).toBe('\\\\42');
    expect(fillTemplate('C:\\plain\\path', {})).toBe('C:\\plain\\path');
  });

  it('keeps a variable with no value as written', () => {
    expect(fillTemplate('Hi {{ name }}!', {})).toBe('Hi {{ name }}!');
  });

  it('does not re-expand braces inside values', () => {
    expect(fillTemplate('{{a}} {{b}}', { a: '{{b}}', b: 'B' })).toBe('{{b}} B');
  });

  it('ignores inherited object keys', () => {
    expect(fillTemplate('{{constructor}}', {})).toBe('{{constructor}}');
    expect(fillTemplate('{{toString}}', { toString: 'ok' })).toBe('ok');
  });

  it('leaves text without variables untouched', () => {
    const text = '여러 줄\n그대로 { 유지 }}';
    expect(fillTemplate(text, { a: 'x' })).toBe(text);
  });
});

describe('emptyVariables', () => {
  it('lists missing, empty and blank values in template order', () => {
    const template = '{{c}} {{a}} {{b}} {{d}} {{a}}';
    expect(emptyVariables(template, { a: '', b: 'filled', c: '  ' })).toEqual(['c', 'a', 'd']);
  });

  it('returns nothing when everything is filled', () => {
    expect(emptyVariables('{{언어}} {{text}}', { 언어: '영어', text: 'hello' })).toEqual([]);
    expect(emptyVariables('no vars', {})).toEqual([]);
  });

  it('ignores inherited object keys', () => {
    expect(emptyVariables('{{constructor}}', {})).toEqual(['constructor']);
  });
});

describe('system variables', () => {
  it('keeps a cached weekday formatter aligned with the current local calendar date after a zone change', () => {
    // The same instant is Wednesday in Los Angeles and Thursday in Seoul.
    const instant = new Date('2026-12-03T03:00:00Z');
    const localDate = (day: number) => Object.assign(new Date(instant), {
      getFullYear: () => 2026, getMonth: () => 11, getDate: () => day,
    });
    const west = systemValues(localDate(2), '', 'en');
    const east = systemValues(localDate(3), '', 'en');
    expect([west['@today'], west['@weekday'], west['@요일']]).toEqual(['2026-12-02', 'Wednesday', 'Wednesday']);
    expect([east['@today'], east['@weekday'], east['@요일']]).toEqual(['2026-12-03', 'Thursday', 'Thursday']);
  });
  const at = new Date(2026, 9, 30, 9, 5); // Friday, local time

  it('are not input variables', () => {
    expect(parseVariables('{{@클립보드}} {{주제}} {{ @오늘 }} {{@없는것}} {{메일@주소}}')).toEqual(['주제', '메일@주소']);
    expect(emptyVariables('{{@클립보드}} {{a}}', { a: 'x' })).toEqual([]);
    expect(syncVariableSpecs('{{@오늘}} {{a}}', [defaultVariableSpec('@오늘')]).map((s) => s.name)).toEqual(['a']);
  });

  it('are segmented separately from input variables', () => {
    expect(segmentTemplate('{{@요일}}에 {{a}}')).toEqual([
      { kind: 'system', name: '@요일' },
      { kind: 'text', text: '에 ' },
      { kind: 'var', name: 'a' },
    ]);
  });

  it('fill from the system values; unknown ones and a missing map stay as written', () => {
    const system = systemValues(at, '복사한 글', 'ko');
    expect(system).toMatchObject({ '@클립보드': '복사한 글', '@오늘': '2026-10-30', '@지금': '2026-10-30 09:05', '@요일': '금요일' });
    expect(fillTemplate('{{@오늘}}({{@요일}}) {{@지금}}: {{@클립보드}} {{@없는것}} {{a}}', { a: 'A' }, system))
      .toBe('2026-10-30(금요일) 2026-10-30 09:05: 복사한 글 {{@없는것}} A');
    expect(fillTemplate('{{@오늘}} {{a}}', { a: 'A' })).toBe('{{@오늘}} A');
    // An input value with the same name never fills a system variable.
    expect(fillTemplate('{{@오늘}}', { '@오늘': '사용자 값' }, system)).toBe('2026-10-30');
  });

  it('names the clipboard in previews and reports when it is needed', () => {
    expect(previewSystemValues(at)[CLIPBOARD_VARIABLE]).toBe(CLIPBOARD_PLACEHOLDER);
    expect(usesClipboard('요약: {{ @클립보드 }}')).toBe(true);
    expect(usesClipboard('\\{{@클립보드}} {{@오늘}}')).toBe(false);
  });

  it('every listed system variable gets a value', () => {
    const system = systemValues(at, '');
    for (const { name } of SYSTEM_VARIABLES) expect(Object.prototype.hasOwnProperty.call(system, name)).toBe(true);
  });

  it.each([
    ['ko', '금요일'], ['en', 'Friday'], ['ja', '金曜日'], ['zh', '星期五'],
  ] as const)('fills both spellings for %s, leaving unknown and escaped tokens literal', (locale, weekday) => {
    const values = systemValues(at, 'copied', locale);
    const variables = getSystemVariables(locale);
    expect(variables.map(v => v.name)).toEqual(locale === 'ko'
      ? ['@클립보드', '@오늘', '@지금', '@요일'] : ['@clipboard', '@today', '@now', '@weekday']);
    expect(Object.keys(values)).toHaveLength(8);
    for (const { name, alias } of variables) expect(values[name]).toBe(values[alias]);
    expect(fillTemplate('{{@clipboard}} {{@today}} {{@now}} {{@weekday}} {{@foo}} \\{{@clipboard}}', {}, values))
      .toBe(`copied 2026-10-30 2026-10-30 09:05 ${weekday} {{@foo}} {{@clipboard}}`);
    expect(previewSystemValues(at, locale)['@weekday']).toBe(weekday);
    expect(usesClipboard('{{ @clipboard }}')).toBe(true);
    expect(usesClipboard('\\{{@clipboard}} {{@foo}}')).toBe(false);
  });
});
