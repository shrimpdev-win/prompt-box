import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../lib/types';
import * as api from '../../lib/api';
import { makePrompt, TEST_CATEGORIES } from '../prompts/testing';
import { getState, useActions } from '../store';
import { commit, createInitialState } from '../store/core';
import { VALUES_STORAGE_KEY } from '../store/persistence';
import { AppShell } from './AppShell';
import { DEFAULT_LAYOUT, fitLayout, TABLE_MIN_WIDTH } from './layout';
import { openHelpDialog } from './shellEvents';
import { HelpDialogs } from './HelpDialogs';

const example = makePrompt('pb3-summary-01', {
  template: '{{notes}} {{audience}} {{output}}',
  variables: ['notes', 'audience', 'output'].map(name => ({
    name, kind: 'text' as const, options: [], description: '', defaultValue: '',
  })),
});
beforeEach(() => {
  localStorage.clear();
  commit({ ...createInitialState(), status: 'ready', library: {
    version: 1, prompts: [example], categories: TEST_CATEGORIES, settings: { ...DEFAULT_SETTINGS },
  } });
});
afterEach(() => {
  cleanup();
  openHelpDialog(null);
  vi.restoreAllMocks();
});

it('opens the example, keeps existing input, and supplies the other values for this session', () => {
  useActions().setVariableValue(example.id, 'audience', '기존 독자');
  openHelpDialog('start-guide');
  render(<AppShell />);
  fireEvent.click(screen.getByRole('button', { name: '예제로 시작하기' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(getState().selectedPromptId).toBe(example.id);
  const inputs = getState().variableValues[example.id];
  expect(inputs.notes).toContain('월요일 회의');
  expect(inputs.audience).toBe('기존 독자');
  expect(inputs.output).toBeTruthy();
  expect(localStorage.getItem(VALUES_STORAGE_KEY) ?? '').not.toContain(inputs.notes);
});

it.each([true, false])('describes Quick Enter when automatic paste is %s', autoPaste => {
  vi.spyOn(api, 'isTauri').mockReturnValue(true);
  const lib = getState().library!;
  commit({ library: { ...lib, settings: { ...lib.settings, autoPaste } } });
  openHelpDialog('start-guide');
  render(<HelpDialogs />);
  const dialog = screen.getByRole('dialog', { name: '시작 안내' });
  expect(dialog.textContent).toContain('첫 번째 빈 변수로 이동');
  expect(dialog.textContent).toContain('Ctrl+Enter를 누르면 빈 값 그대로');
  expect(dialog.textContent).toContain(autoPaste ? '대상 창이 없으면 복사하고' : '모두 채웠다면 클립보드에 복사하고');
});

it('shows fixed recent order in both the rows and header after clearing a name-sorted search', () => {
  const lib = getState().library!;
  const prompts = [
    makePrompt('old', { title: 'Able', lastUsedAt: 10 }),
    makePrompt('new', { title: 'Zulu', lastUsedAt: 20 }),
  ];
  commit({ library: { ...lib, prompts }, view: { kind: 'recent', categoryId: null }, query: '본문', sort: 'name', sortDirection: 'asc' });
  render(<AppShell />);
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>('.pb-table__row[data-id]'), row => row.dataset.id);
  expect(rows()).toEqual(['old', 'new']);
  act(() => useActions().setQuery(''));
  expect(rows()).toEqual(['new', 'old']);
  const header = screen.getByRole('columnheader', { name: /최근 사용/ });
  expect(header.getAttribute('aria-sort')).toBe('descending');
  expect(within(header).getByRole<HTMLButtonElement>('button').disabled).toBe(true);
});

it('toggles the dock window from the toolbar and keeps New Prompt first', async () => {
  const popup = { closed: false, close: vi.fn(() => { popup.closed = true; }) };
  const open = vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  render(<AppShell />);
  const toolbar = within(screen.getByRole('toolbar', { name: '명령' }));
  expect(toolbar.getAllByRole('button')[0].textContent).toBe('새 프롬프트');
  const toggle = toolbar.getByRole('button', { name: '도킹 패널' });
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('true'));
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('false'));
  expect(open).toHaveBeenCalledOnce();
  expect(popup.close).toHaveBeenCalledOnce();
});

it('reopens a hidden reading pane and focuses the variable form when a row is double-clicked', () => {
  localStorage.setItem('promptbox.layout.v1', JSON.stringify({ showPane: false }));
  render(<AppShell />);
  fireEvent.doubleClick(screen.getByRole('row', { name: example.title }));
  const pane = screen.getByRole('complementary', { name: '읽기 창' });
  expect(pane.querySelector('[data-variable-field]')).toBe(document.activeElement);
  expect(getState().selectedPromptId).toBe(example.id);
});

it('opens settings from a registration error, runs a toast action, and dismisses deleted prompts', () => {
  commit({ storeStatus: { mode: 'normal', message: '', preservedFiles: [], shortcutError: '충돌' },
    deletedPrompts: { prompts: [example], values: {}, sessionFields: {} } });
  const action = vi.fn();
  render(<AppShell />);
  fireEvent.click(screen.getByRole('button', { name: /등록 안 됨/ }));
  expect(getState().dialog.kind).toBe('settings');
  act(() => { useActions().closeDialog(); useActions().showToast({
    title: '입력값을 모두 지웠어요', severity: 'informational', action: { label: '되돌리기', onClick: action },
  }); });
  fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
  expect(action).toHaveBeenCalledOnce();
  fireEvent.click(within(screen.getByRole('region', { name: '삭제 되돌리기' })).getByRole('button', { name: '알림 닫기' }));
  expect(getState().deletedPrompts).toBeNull();
});

it('fits both splitters and the table at minimum window width and retains the sidebar width in grid mode', () => {
  const { nav, pane } = fitLayout(DEFAULT_LAYOUT, 760);
  expect(760 - nav - pane - 2).toBeGreaterThanOrEqual(TABLE_MIN_WIDTH);
  expect(fitLayout({ ...DEFAULT_LAYOUT, showPane: false }, 760).nav).toBe(DEFAULT_LAYOUT.navWidth);
});
