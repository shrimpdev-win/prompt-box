import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSearchQuery } from '../../lib/search';
import { makePrompt, TEST_CATEGORIES } from '../prompts/testing';
import * as fake from '../quick/testing';

vi.mock('../store', async () => (await import('../quick/testing')).storeMock);
vi.mock('../../lib/api', () => ({ exportLibrary: vi.fn(), pickExportPath: vi.fn() }));
const { BulkGrid } = await import('../prompts/BulkGrid');
const { SearchBox } = await import('./SearchBox');

beforeEach(() => {
  fake.resetActions();
  fake.resetState(fake.makeState(['a', 'b', 'c', 'd'].map((id) => makePrompt(id)), TEST_CATEGORIES));
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => window.setTimeout(() => run(0), 0));
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Bulk list keyboard entry', () => {
  it.each([
    ['즐겨찾기:false', false],
    ['-fav:true', false],
    ['-즐겨찾기:"no"', true],
    ['즐겨찾기:YES', true],
    ['fav:true -즐겨찾기:true', false],
  ] as const)('uses the same favorite predicate as search for %s', (filter, active) => {
    const query = `memo ${filter} 태그:"fav:true notes"`;
    fake.setState({ query });
    render(<SearchBox blocked={false} />);
    act(() => screen.getByRole('searchbox').focus());
    const chip = screen.getByRole('button', { name: '즐겨찾기' });
    expect(chip.getAttribute('aria-pressed')).toBe(String(active));
    fireEvent.click(chip);
    expect(parseSearchQuery(fake.getState().query)).toMatchObject({
      favorites: active ? [] : [true], text: 'memo', tags: ['fav:true notes'],
    });
  });

  it('adds a favorite filter without consuming an unfinished quoted tag value', () => {
    fake.setState({ query: 'tag:"two words' });
    render(<SearchBox blocked={false} />);
    act(() => screen.getByRole('searchbox').focus());
    fireEvent.click(screen.getByRole('button', { name: '즐겨찾기' }));
    expect(parseSearchQuery(fake.getState().query)).toMatchObject({ favorites: [true], tags: ['two words'] });
  });

  it('commits initial consonants during composition and keeps unfinished syllables local', () => {
    render(<SearchBox blocked={false} />);
    const search = screen.getByRole('searchbox');
    fireEvent.input(search, { target: { value: 'ㅍㄹ' }, isComposing: true });
    expect(fake.getState().query).toBe('ㅍㄹ');
    fireEvent.input(search, { target: { value: '프' }, isComposing: true });
    expect(fake.getState().query).toBe('ㅍㄹ');
    fireEvent.compositionEnd(search);
    expect(fake.getState().query).toBe('프');
  });

  it('shows common filters on focus and keeps the active variables badge after focus leaves', () => {
    render(<SearchBox blocked={false} />);
    const search = screen.getByRole('searchbox');
    act(() => search.focus());
    const filters = screen.getByRole('group', { name: '검색 필터' });
    const favorite = within(filters).getByRole('button', { name: '즐겨찾기' });
    fireEvent.click(favorite);
    expect(fake.getState().query).toBe('fav:true');
    fireEvent.click(favorite);
    expect(fake.getState().query).toBe('');
    fireEvent.click(within(filters).getByRole('button', { name: '태그:' }));
    expect(fake.getState().query).toBe('tag:');
    act(() => { fake.setState({ onlyWithVariables: true }); search.blur(); });
    expect(screen.queryByRole('group', { name: '검색 필터' })).toBeNull();
    expect(screen.getByRole('button', { name: '변수 있는 것만 ×' })).toBeTruthy();
  });

  it('moves from library search into bulk results with Enter or ArrowDown without changing the hidden prompt selection', () => {
    render(<><SearchBox blocked={false} /><BulkGrid /></>);
    const search = screen.getByRole('searchbox');
    const first = screen.getByRole('checkbox', { name: '프롬프트 a 선택' });
    for (const key of ['Enter', 'ArrowDown']) {
      act(() => search.focus());
      fireEvent.keyDown(search, { key });
      expect(document.activeElement).toBe(first);
    }
    expect(fake.actions.selectPrompt).not.toHaveBeenCalled();
    act(() => search.focus());
    fireEvent.keyDown(search, { key: 'ArrowDown', shiftKey: true });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 });
    expect(document.activeElement).toBe(search);
  });

  it('starts at the first row from the list container or header and follows the actual focused name button', async () => {
    render(<BulkGrid />);
    const scroll = screen.getByLabelText('대량 정리 목록');
    const first = screen.getByRole('checkbox', { name: '프롬프트 a 선택' });
    for (const entry of [scroll, screen.getByRole('checkbox', { name: '검색 결과 전체 선택' })]) {
      act(() => entry.focus());
      fireEvent.keyDown(entry, { key: 'ArrowDown' });
      await waitFor(() => expect(document.activeElement).toBe(first));
    }
    const name = within(screen.getByRole('table')).getByRole('button', { name: '프롬프트 c' });
    act(() => name.focus());
    fireEvent.keyDown(name, { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: '프롬프트 d 선택' })));
  });
});
