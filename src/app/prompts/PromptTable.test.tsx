import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Prompt, type SortKey } from '../../lib/types';
import { getState, useActions } from '../store';
import { commit, createInitialState } from '../store/core';
import { AppShell } from '../shell/AppShell';
import { LAYOUT_STORAGE_KEY } from '../shell/layout';
import { PromptTable } from './PromptTable';
import { makePrompt, TEST_CATEGORIES } from './testing';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function load(prompts: Prompt[]) {
  commit({ ...createInitialState(), status: 'ready', selectedPromptId: prompts[0].id,
    library: { version: 1, categories: TEST_CATEGORIES, prompts, settings: { ...DEFAULT_SETTINGS, language: 'ko' } } });
}

function open(prompts: Prompt[]) {
  load(prompts);
  const startFill = vi.fn();
  render(<PromptTable onStartFill={startFill} />);
  return startFill;
}

it('sorts with all six headers, toggles direction and announces the selected order', () => {
  open([makePrompt('a'), makePrompt('b')]);
  const expected: SortKey[] = ['favorite', 'name', 'category', 'variables', 'popular', 'recent'];
  screen.getAllByRole('columnheader').forEach((header, index) => {
    const key = expected[index];
    const button = within(header).getByRole('button');
    fireEvent.click(button);
    const ascending = key === 'name' || key === 'category';
    expect(getState().sort).toBe(key);
    expect(header.getAttribute('aria-sort')).toBe(ascending ? 'ascending' : 'descending');
    fireEvent.click(button);
    expect(header.getAttribute('aria-sort')).toBe(ascending ? 'descending' : 'ascending');
  });
});

it('keeps recent-view headers in sync with the rows after sorting a search and clearing it', () => {
  open([
    makePrompt('old', { title: 'Able', lastUsedAt: 1000, tags: ['both'] }),
    makePrompt('new', { title: 'Zulu', lastUsedAt: 2000, tags: ['both'] }),
  ]);
  const actions = useActions();
  const recent = screen.getByRole('columnheader', { name: '최근 사용' });
  const name = screen.getByRole('columnheader', { name: '이름' });
  const ids = () => within(screen.getAllByRole('rowgroup')[1]).getAllByRole('row').map(row => row.dataset.id);
  act(() => actions.setView({ kind: 'recent', categoryId: null }));
  expect(recent.getAttribute('aria-sort')).toBe('descending');
  expect(ids()).toEqual(['new', 'old']);
  act(() => actions.setQuery('both'));
  fireEvent.click(within(name).getByRole('button'));
  expect(name.getAttribute('aria-sort')).toBe('ascending');
  expect(ids()).toEqual(['old', 'new']);
  act(() => actions.setQuery(''));
  expect(recent.getAttribute('aria-sort')).toBe('descending');
  expect(name.getAttribute('aria-sort')).toBe('none');
  expect(within(name).getByRole<HTMLButtonElement>('button').disabled).toBe(true);
  expect(ids()).toEqual(['new', 'old']);
});

it('restores focus to the selected neighbor on external deletion only while the table owns it', () => {
  const prompts = Array.from({ length: 240 }, (_, index) => makePrompt(String(index).padStart(3, '0')));
  load(prompts);
  render(<><input type="search" /><PromptTable onStartFill={vi.fn()} /></>);
  const selected = () => screen.getByRole('row', { selected: true });
  selected().focus();
  fireEvent.keyDown(selected(), { key: 'End' });
  expect(document.activeElement?.getAttribute('data-id')).toBe('239');
  act(() => commit({ library: { ...getState().library!, prompts: prompts.slice(0, -1) } }));
  expect(selected().dataset.id).toBe('238');
  expect(document.activeElement).toBe(selected());
  const search = screen.getByRole('searchbox');
  search.focus();
  act(() => commit({ library: { ...getState().library!, prompts: prompts.slice(0, -2) } }));
  expect(selected().dataset.id).toBe('237');
  expect(document.activeElement).toBe(search);
});

it('opens the hidden reading pane on double-click and focuses the first fill field', () => {
  localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ showPane: false }));
  try {
    load([makePrompt('plain'), makePrompt('fill', { template: '{{first}} {{second}}' })]);
    render(<AppShell />);
    expect(screen.queryByRole('article')).toBeNull();
    fireEvent.doubleClick(screen.getByRole('row', { name: '프롬프트 fill' }));
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('채우기');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'first' }));
  } finally {
    localStorage.removeItem(LAYOUT_STORAGE_KEY);
  }
});

it('double-click starts the fill workflow for template variables and copies system-only prompts directly', () => {
  const startFill = open([makePrompt('field', { template: '{{name}}' }), makePrompt('system', { template: '{{@today}}' })]);
  const copy = vi.spyOn(useActions(), 'copyFilledPrompt').mockResolvedValue(true);
  fireEvent.doubleClick(screen.getByRole('row', { name: '프롬프트 field' }));
  expect(startFill).toHaveBeenCalledWith('field');
  expect(copy).not.toHaveBeenCalled();
  fireEvent.doubleClick(screen.getByRole('row', { name: '프롬프트 system' }));
  expect(copy).toHaveBeenCalledWith('system');
  expect(getState().editor.open).toBe(false);
});

it('focuses the newly mounted End row and clamps the virtual viewport after filtering', () => {
  const prompts = Array.from({ length: 300 }, (_, i) => makePrompt(String(i).padStart(3, '0')));
  open(prompts);
  const rows = screen.getAllByRole('rowgroup')[1];
  Object.defineProperty(rows, 'clientHeight', { configurable: true, value: 280 });
  // The shared scroll box can contain a header or padding in addition to the rows.
  Object.defineProperty(rows, 'scrollHeight', { configurable: true, get: () => getState().library!.prompts.length * 28 + 32 });
  const first = within(rows).getByRole('row', { selected: true });
  first.focus();
  fireEvent.keyDown(first, { key: 'End' });
  expect(document.activeElement).toBe(within(rows).getByRole('row', { selected: true }));
  expect(document.activeElement).not.toBe(first);
  rows.scrollTop = 8000;
  fireEvent.scroll(rows);
  act(() => commit({ library: { ...getState().library!, prompts: prompts.slice(0, 110) } }));
  expect(rows.scrollTop).toBe(110 * 28 + 32 - 280);
  expect(within(rows).queryByRole('row', { name: '프롬프트 109' })).toBeTruthy();
  expect(within(rows).queryByRole('row', { name: '프롬프트 105' })).toBeTruthy();
  act(() => commit({ library: { ...getState().library!, prompts: prompts.slice(0, 3) } }));
  expect(rows.scrollTop).toBe(0);
});
