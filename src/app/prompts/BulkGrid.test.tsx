import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../../lib/api';
import { DEFAULT_SETTINGS } from '../../lib/types';
import { useActions } from '../store';
import { commit, createInitialState, getState } from '../store/core';
import { BulkGrid, type BulkGridDraft } from './BulkGrid';
// @ts-expect-error -- Vitest runs on Node; CSS imports are stubbed and the app omits Node types.
import { readFileSync } from 'node:fs';
import { makePrompt, TEST_CATEGORIES } from './testing';

const prompts = ['a', 'b', 'c', 'd'].map(id => makePrompt(id, { title: id, tags: ['one', 'two'] }));
const library = { version: 1 as const, prompts, categories: TEST_CATEGORIES, settings: DEFAULT_SETTINGS };
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const checkbox = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });

beforeEach(() => {
  commit({ ...createInitialState(), status: 'ready', sort: 'name', sortDirection: 'asc', library });
});
afterEach(() => {
  cleanup();
  while (getState().toast) useActions().dismissToast();
  vi.restoreAllMocks();
});

it('keeps the anchor when extending or shrinking a range', () => {
  render(<BulkGrid />);
  expect(screen.queryByRole('button', { name: '선택 삭제' })).toBeNull();
  fireEvent.click(checkbox('b 선택'));
  fireEvent.click(checkbox('d 선택'), { shiftKey: true });
  expect(checkbox('c 선택').checked).toBe(true);
  fireEvent.click(checkbox('a 선택'), { shiftKey: true });
  expect(['a', 'b', 'c', 'd'].map(id => checkbox(id + ' 선택').checked)).toEqual([true, true, false, false]);
});

it('counts active filters and sends normalized tags with the expected prompt snapshot', async () => {
  const bulk = vi.spyOn(useActions(), 'bulkPrompts').mockResolvedValue(true);
  render(<BulkGrid />);
  fireEvent.click(button('필터 펼치기'));
  fireEvent.change(screen.getByLabelText('태그 모두 포함'), { target: { value: 'one， two' } });
  expect(screen.getByRole('button', { name: /필터 접기.*1/ }).getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(checkbox('c 선택'));
  const input = screen.getByLabelText('일괄 변경할 태그');
  fireEvent.change(input, { target: { value: ',，,' } });
  expect(button('태그 추가').disabled).toBe(true);
  expect(button('태그 제거').disabled).toBe(true);
  fireEvent.change(input, { target: { value: 'X，Y, X' } });
  const add = button('태그 추가');
  act(() => { add.click(); add.click(); });
  await waitFor(() => expect(screen.queryByRole('button', { name: '태그 추가' })).toBeNull());
  expect(bulk.mock.calls).toEqual([[['c'], { kind: 'addTags', tags: ['X', 'Y'] }, [prompts[2]]]]);
});

it('opens only one export picker for repeated clicks and unlocks after cancellation', async () => {
  const picker = vi.spyOn(api, 'pickExportPath').mockResolvedValue(null);
  render(<BulkGrid />);
  fireEvent.click(checkbox('a 선택'));
  const exp = button('선택 내보내기');
  act(() => { exp.click(); exp.click(); });
  await waitFor(() => expect(exp.disabled).toBe(false));
  expect(picker).toHaveBeenCalledTimes(1);
});

it('names the surviving prompt and confirms a merge once', async () => {
  const load = vi.spyOn(api, 'loadLibrary').mockResolvedValue(library);
  const merge = vi.spyOn(useActions(), 'runBulkAction').mockResolvedValue(true);
  render(<BulkGrid />);
  fireEvent.click(checkbox('c 선택'));
  fireEvent.click(checkbox('b 선택'));
  const opener = button('합치기');
  opener.focus();
  fireEvent.click(opener);
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(/「b」.*1개.*기록/)).toBeTruthy();
  const confirm = dialog.getByRole('button', { name: '합치기' });
  act(() => { confirm.click(); confirm.click(); });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(load).toHaveBeenCalledTimes(1);
  expect(merge.mock.calls).toEqual([[['b', 'c'], { kind: 'merge' }, [prompts[1], prompts[2]]]]);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('대량 정리 목록')));
});

it.each([
  ['선택 삭제', '삭제', 'deletePrompts'],
  ['합치기', '합치기', 'bulkPrompts'],
] as const)('keeps the queued %s error without adding a selection warning for unchanged targets', async (toolbar, confirm, command) => {
  vi.spyOn(api, 'loadLibrary').mockResolvedValue(library);
  const mutation = vi.spyOn(api, command).mockRejectedValue(new Error('disk full'));
  const actions = useActions();
  actions.showToast({ severity: 'critical', title: 'existing error' });
  render(<BulkGrid />);
  fireEvent.click(checkbox('a 선택'));
  fireEvent.click(checkbox('b 선택'));
  fireEvent.click(button(toolbar));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: confirm }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  expect(mutation).toHaveBeenCalledTimes(1);
  expect(getState().toast?.title).toBe('existing error');
  act(() => actions.dismissToast());
  expect(getState().toast).toMatchObject({ severity: 'critical', message: 'disk full' });
  act(() => actions.dismissToast());
  expect(getState().toast).toBeNull();
  expect(checkbox('a 선택').checked).toBe(true);
  expect(checkbox('b 선택').checked).toBe(true);
});

it('warns when a failed operation reloads a changed selected prompt', async () => {
  const updated = prompts.map(prompt => prompt.id === 'a' ? { ...prompt, template: 'edited elsewhere' } : prompt);
  vi.spyOn(api, 'loadLibrary').mockResolvedValueOnce(library).mockResolvedValue({ ...library, prompts: updated });
  vi.spyOn(useActions(), 'deletePrompts').mockResolvedValue(false);
  render(<BulkGrid />);
  fireEvent.click(checkbox('a 선택'));
  fireEvent.click(button('선택 삭제'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(getState().toast).toMatchObject({ severity: 'caution', title: expect.stringContaining('선택한 항목이 변경') });
});

it.each(['before', 'after'])('clears completed mutations when remounting %s completion', async timing => {
  let finish!: (saved: boolean) => void;
  const bulk = vi.spyOn(useActions(), 'bulkPrompts').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const retained = { current: null as BulkGridDraft | null };
  const { rerender } = render(<BulkGrid retained={retained} />);
  fireEvent.click(checkbox('a 선택'));
  fireEvent.click(button('즐겨찾기 추가'));
  rerender(<div />);
  if (timing === 'before') {
    rerender(<BulkGrid retained={retained} />);
    const favorite = button('즐겨찾기 추가');
    expect(favorite.disabled).toBe(true);
    fireEvent.click(favorite);
    expect(bulk).toHaveBeenCalledTimes(1);
  }
  await act(async () => finish(true));
  if (timing === 'after') rerender(<BulkGrid retained={retained} />);
  expect(checkbox('a 선택').checked).toBe(false);
  expect(checkbox('a 선택').disabled).toBe(false);
  expect(retained.current?.selected.size).toBe(0);
});

it('preserves an open export picker and the selected items across a view switch', async () => {
  let cancel!: (path: null) => void;
  const picker = vi.spyOn(api, 'pickExportPath').mockImplementation(() => new Promise(resolve => { cancel = resolve; }));
  const retained = { current: null as BulkGridDraft | null };
  const { rerender } = render(<BulkGrid key="first" retained={retained} />);
  fireEvent.click(checkbox('b 선택'));
  fireEvent.click(button('선택 내보내기'));
  rerender(<BulkGrid key="second" retained={retained} />);
  expect(button('선택 내보내기').disabled).toBe(true);
  fireEvent.click(button('선택 내보내기'));
  await act(async () => cancel(null));
  expect(picker).toHaveBeenCalledTimes(1);
  expect(checkbox('b 선택').checked).toBe(true);
  expect(button('선택 내보내기').disabled).toBe(false);
});

it('keeps a confirmed delete locked during the preflight read after remounting', async () => {
  let finishRead!: (loaded: typeof library) => void;
  vi.spyOn(api, 'loadLibrary').mockImplementation(() => new Promise(resolve => { finishRead = resolve; }));
  const remove = vi.spyOn(useActions(), 'deletePrompts').mockResolvedValue(true);
  const retained = { current: null as BulkGridDraft | null };
  const { rerender } = render(<BulkGrid key="first" retained={retained} />);
  fireEvent.click(checkbox('a 선택'));
  fireEvent.click(button('선택 삭제'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));
  rerender(<BulkGrid key="second" retained={retained} />);
  expect(button('선택 삭제').disabled).toBe(true);
  await act(async () => finishRead(library));
  expect(remove.mock.calls).toEqual([[['a'], [prompts[0]]]]);
  expect(checkbox('a 선택').checked).toBe(false);
});

it('returns keyboard focus to the list after dismissing the selection toolbar', () => {
  render(<BulkGrid />);
  fireEvent.click(checkbox('a 선택'));
  const clear = button('선택 해제');
  clear.focus();
  fireEvent.click(clear);
  const list = screen.getByLabelText('대량 정리 목록');
  expect(document.activeElement).toBe(list);
  fireEvent.keyDown(list, { ctrlKey: true, code: 'KeyA', key: 'a' });
  expect(checkbox('검색 결과 전체 선택').checked).toBe(true);
});

it('leaves focus on a filter that removes the selected row', () => {
  render(<BulkGrid />);
  fireEvent.click(button('필터 펼치기'));
  fireEvent.click(checkbox('a 선택'));
  button('선택 해제').focus();
  const filter = screen.getByLabelText('태그 모두 포함');
  act(() => filter.focus());
  fireEvent.change(filter, { target: { value: 'missing' } });
  expect(screen.queryByRole('button', { name: '선택 해제' })).toBeNull();
  expect(document.activeElement).toBe(filter);
});

it('gives narrow header and body rows the same content-independent column tracks', () => {
  render(<BulkGrid />);
  for (const row of screen.getAllByRole('row')) expect(row.classList.contains('pb-bulk__row')).toBe(true);
  const bulkStyles: string = readFileSync('src/app/prompts/BulkGrid.css', 'utf8');
  const columns = bulkStyles.match(/@container\s*\(max-width:\s*600px\)\s*\{\s*\.pb-bulk__row\s*\{\s*grid-template-columns:\s*([^;]+)/)?.[1];
  expect(columns).toMatch(/^\d+px\s+minmax\(0,\s*2fr\)\s+minmax\(0,\s*1fr\)\s+\d+(?:px|rem)$/);
});
