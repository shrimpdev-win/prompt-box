import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../lib/types';
import * as api from '../../lib/api';
import { ReplaceImportDialog, requestReplaceImport } from '../dialogs/ReplaceImportDialog';
import { makePrompt, TEST_CATEGORIES } from '../prompts/testing';
import { AppShell } from '../shell/AppShell';
import { openHelpDialog } from '../shell/shellEvents';
import { getState, useActions } from '../store';
import { commit, createInitialState } from '../store/core';
import { UsageInsightsDialog } from './UsageInsightsDialog';

const prompts = [
  makePrompt('used', { title: 'Meeting', useCount: 9, lastUsedAt: Date.now(), favorite: true }),
  makePrompt('also-used', { title: 'Translate', useCount: 2, categoryId: 'cat-translate' }),
  makePrompt('unused', { title: 'Review' }),
];
const library = { version: 1 as const, prompts, categories: TEST_CATEGORIES, settings: { ...DEFAULT_SETTINGS, language: 'ko' as const } };
beforeEach(() => {
  localStorage.clear();
  commit({ ...createInitialState(), status: 'ready', library });
});
afterEach(() => {
  cleanup();
  openHelpDialog(null);
  vi.restoreAllMocks();
});

it('renders local metrics, ranked usage and category counts', () => {
  commit({ library: { ...library, categories: [...TEST_CATEGORIES].reverse().map((category, order) => ({ ...category, order })) } });
  const onSelectCategory = vi.fn();
  const onClose = vi.fn();
  render(<UsageInsightsDialog onClose={onClose} onSelectPrompt={vi.fn()} onSelectCategory={onSelectCategory} onCleanUnused={vi.fn()} />);
  for (const [label, value] of [['전체 프롬프트', '3'], ['총 사용 횟수', '11'], ['최근 30일 활성', '1'], ['아직 사용 안 함', '1'], ['변수 있는 프롬프트', '0']]) {
    expect(screen.getByText(label).nextElementSibling?.textContent).toBe(value);
  }
  const ranking = screen.getAllByRole('button', { name: /회 사용/ });
  expect(ranking.map(item => item.textContent)).toEqual(['Meeting9회 사용', 'Translate2회 사용']);
  expect(screen.getByText('2개 · 9회')).toBeTruthy();
  expect(screen.getByText('1개 · 2회')).toBeTruthy();
  const categories = screen.getAllByRole('button', { name: /개 · \d+회/ });
  expect(categories[0].textContent).toContain('9회');
  fireEvent.click(categories[1]);
  expect(onClose).toHaveBeenCalledOnce();
  expect(onSelectCategory).toHaveBeenCalledWith('cat-translate');
});

it('explains empty usage and hides cleanup for an empty library', () => {
  commit({ library: { ...library, prompts: [] } });
  render(<UsageInsightsDialog onClose={vi.fn()} onSelectPrompt={vi.fn()} onSelectCategory={vi.fn()} onCleanUnused={vi.fn()} />);
  expect(screen.getByText('아직 사용 기록이 없어요. 프롬프트를 복사하거나 붙여넣어 보세요.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '미사용 프롬프트 정리하기' })).toBeNull();
});

it('opens the unused grid from an already filtered grid, synchronizes counts and navigates to a ranked prompt', async () => {
  const actions = useActions();
  render(<AppShell />);
  fireEvent.click(screen.getByRole('button', { name: '대량 정리' }));
  act(() => { actions.setView({ kind: 'favorites', categoryId: null }); actions.setQuery('Meeting'); });
  fireEvent.change(screen.getByLabelText('태그 모두 포함'), { target: { value: 'filter' } });
  expect(screen.getByText('상위 검색·보기 필터가 함께 적용돼 있어요.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '상위 필터까지 모두 초기화' }));
  expect(screen.getAllByText('전체 3개 중 결과 3개 · 선택 0개')).toHaveLength(2);
  act(() => { actions.setQuery('Meeting'); actions.setOnlyWithVariables(true); });
  fireEvent.click(within(screen.getByRole('menubar')).getByRole('menuitem', { name: '보기' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: '사용 현황' }));
  fireEvent.click(screen.getByRole('button', { name: '미사용 프롬프트 정리하기' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getAllByText('전체 3개 중 결과 1개 · 선택 0개')).toHaveLength(2);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Review 선택' }));
  expect(screen.getAllByText('전체 3개 중 결과 1개 · 선택 1개')).toHaveLength(2);
  act(() => openHelpDialog('insights'));
  fireEvent.click(screen.getByRole('button', { name: /Translate.*2회 사용/ }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(getState().selectedPromptId).toBe('also-used');
  expect(document.activeElement).toBe(screen.getByRole('row', { name: 'Translate' }));
  expect(within(screen.getByLabelText('읽기 창')).getByRole('heading', { name: 'Translate' })).toBeTruthy();
  const list = vi.spyOn(actions, 'listPromptRevisions').mockResolvedValue([]);
  fireEvent.click(screen.getByRole('button', { name: '기록' }));
  await screen.findByText('아직 저장된 이전 기록이 없어요.');
  expect(list).toHaveBeenCalledWith('also-used');
});

it.each(['favorites', 'recent'] as const)('returns from an empty %s view to the library', view => {
  commit({ library: { ...library, prompts: [prompts[2]] }, view: { kind: view, categoryId: null } });
  render(<AppShell />);
  fireEvent.click(screen.getByRole('button', { name: '전체 프롬프트 보기' }));
  expect(screen.getByRole('row', { name: 'Review' })).toBeTruthy();
});

it.each(['delete', 'merge'] as const)('cancels %s after a selected prompt changes', async kind => {
  const actions = useActions();
  const bulk = vi.spyOn(actions, 'bulkPrompts').mockResolvedValue(true);
  const remove = vi.spyOn(actions, 'deletePrompts').mockResolvedValue(true);
  const changed = { ...library, prompts: prompts.map((p, i) => i === 0 ? { ...p, title: 'Changed' } : p) };
  const load = vi.spyOn(api, 'loadLibrary').mockResolvedValue(changed);
  render(<AppShell />);
  fireEvent.click(screen.getByRole('button', { name: '대량 정리' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '검색 결과 전체 선택' }));
  fireEvent.click(screen.getByRole('button', { name: kind === 'merge' ? '합치기' : '선택 삭제' }));
  // Exercise both an already delivered update and one still waiting for its storage event.
  if (kind === 'merge') act(() => commit({ library: changed }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: kind === 'merge' ? '합치기' : '삭제' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByText('선택한 항목이 변경되어 작업을 취소했어요. 목록을 확인한 뒤 다시 실행해 주세요.')).toBeTruthy();
  expect(bulk).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  if (kind === 'delete') expect(load).toHaveBeenCalled();
});

it('cancels deletion when a target leaves the star filter, and allows a newly confirmed selection', async () => {
  const actions = useActions();
  const bulk = vi.spyOn(actions, 'bulkPrompts').mockResolvedValue(true);
  const remove = vi.spyOn(actions, 'deletePrompts').mockResolvedValue(true);
  const changed = { ...library, prompts: prompts.map(p => ({ ...p, favorite: p.id === 'unused' })) };
  vi.spyOn(api, 'loadLibrary').mockResolvedValue(changed);
  actions.setView({ kind: 'favorites', categoryId: null });
  render(<AppShell />);
  fireEvent.click(screen.getByRole('button', { name: '대량 정리' }));
  async function confirmDelete(name: string, beforeConfirm?: () => void) {
    fireEvent.click(screen.getByRole('checkbox', { name }));
    fireEvent.click(screen.getByRole('button', { name: '선택 삭제' }));
    beforeConfirm?.();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }
  await confirmDelete('Meeting 선택', () => act(() => commit({ library: changed })));
  expect(bulk).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  await confirmDelete('Review 선택');
  expect(bulk).not.toHaveBeenCalled();
  expect(remove.mock.calls).toEqual([[['unused'], [changed.prompts[2]]]]);
});

it('keeps the live replacement summary open after backup and only imports on confirmation', async () => {
  const backup = vi.spyOn(useActions(), 'exportLibrary').mockResolvedValue();
  const replace = vi.spyOn(useActions(), 'importLibrary').mockResolvedValue();
  requestReplaceImport();
  render(<ReplaceImportDialog />);
  expect(screen.getByText('현재 라이브러리: 프롬프트 3개, 카테고리 2개, 즐겨찾기 1개')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '먼저 백업 내보내기' }));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: '파일 선택' }).disabled).toBe(false));
  expect(backup).toHaveBeenCalledOnce();
  expect(replace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '파일 선택' }));
  expect(replace).toHaveBeenCalledWith('replace');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
