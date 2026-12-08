import { describe, expect, it, vi } from 'vitest';
import { applyLanguage, getLocale } from '../../lib/i18n';
import { makePrompt, spec } from '../prompts/testing';
import { altDigit, charCount, fieldSpecs, previewParts, recentLine, rowMeta, scopeResults, selectChoices } from './quickModel';

const key = (init: Partial<KeyboardEvent>) =>
  ({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, code: '', key: '', ...init }) as KeyboardEvent;

describe('quickModel', () => {
  it('altDigit reads Alt+1…9 from the main row, the numpad or the key', () => {
    expect(altDigit(key({ altKey: true, code: 'Digit3', key: '3' }))).toBe(3);
    expect(altDigit(key({ altKey: true, code: 'Numpad9' }))).toBe(9);
    expect(altDigit(key({ altKey: true, key: '1' }))).toBe(1);
    expect(altDigit(key({ altKey: true, code: 'Digit0' }))).toBeNull();
    expect(altDigit(key({ altKey: true, ctrlKey: true, code: 'Digit1' }))).toBeNull();
    expect(altDigit(key({ code: 'Digit1' }))).toBeNull();
  });

  it('scopeResults narrows search results to the scope category only while searching', () => {
    const list = [makePrompt('a'), makePrompt('b', { categoryId: 'other' })];
    const view = { kind: 'category' as const, categoryId: 'other' };
    expect(scopeResults(list, view, '')).toBe(list);
    expect(scopeResults(list, view, 'x').map((p) => p.id)).toEqual(['b']);
    expect(scopeResults(list, { kind: 'all', categoryId: null }, 'x')).toBe(list);
  });

  it('previewParts omits empty values and preserves whitespace-only values', () => {
    expect(previewParts('A {{x}} B {{y}}{{z}}', { x: '1', y: '  ', z: '' })).toEqual([
      { kind: 'text', text: 'A ' },
      { kind: 'value', name: 'x', text: '1' },
      { kind: 'text', text: ' B ' },
      { kind: 'text', text: '  ' },
    ]);
  });

  it('keeps the original spelling of unknown system variables', () => {
    expect(previewParts('A {{ @unknown }} {{x}}', { x: '' }, {})).toEqual([
      { kind: 'text', text: 'A {{ @unknown }} ' },
    ]);
  });

  it('fieldSpecs follows the template order and fills in missing metadata', () => {
    const prompt = makePrompt('a', { template: '{{b}} {{a}}', variables: [spec('a', { kind: 'multiline' })] });
    expect(fieldSpecs(prompt).map((s) => [s.name, s.kind])).toEqual([
      ['b', 'text'],
      ['a', 'multiline'],
    ]);
  });

  it('rowMeta, charCount, selectChoices, recentLine', () => {
    const now = 1_700_000_000_000;
    expect(rowMeta(makePrompt('a', { useCount: 1234, lastUsedAt: now - 5 * 60_000 }), '코딩', now)).toBe('코딩 · 1,234회 · 5분 전');
    expect(rowMeta(makePrompt('a'), '', now)).toBe('카테고리 없음 · 0회');
    expect(charCount('가나👍')).toBe(3);
    expect(selectChoices(spec('s', { kind: 'select', options: ['A'] }), '').map((o) => o.label)).toEqual(['선택하세요', 'A']);
    expect(selectChoices(spec('s', { kind: 'select', options: ['A'] }), 'A').map((o) => o.value)).toEqual(['', 'A']);
    expect(
      recentLine([
        makePrompt('a', { title: '하나', lastUsedAt: 1 }),
        makePrompt('b', { title: '둘', lastUsedAt: 3 }),
        makePrompt('c', { title: '셋', lastUsedAt: 2 }),
        makePrompt('d', { title: '넷' }),
      ]),
    ).toBe('최근: 둘 · 셋');
    expect(recentLine([])).toBe('');
  });

  it('formats the usage count using the active locale', () => {
    const previous = getLocale();
    const format = vi.spyOn(Number.prototype, 'toLocaleString');
    try {
      applyLanguage('ja');
      expect(rowMeta(makePrompt('a', { useCount: 1234 }), 'Writing')).toBe('Writing · 1,234回');
      expect(format).toHaveBeenCalledWith('ja');
    } finally {
      format.mockRestore();
      applyLanguage(previous);
    }
  });
});
