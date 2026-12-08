import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../../lib/api';
import seedJson from '../../lib/seed-data.json';
import { CLIPBOARD_PLACEHOLDER } from '../../lib/template';
import type { Library } from '../../lib/types';
import { commit } from '../store/core';
import { makePrompt } from '../prompts/testing';
import { QuickApp } from './QuickApp';

vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof api>()),
  currentWindowKind: () => 'quick',
  loadLibrary: vi.fn(),
  onLibraryChanged: vi.fn(async () => () => {}),
  onQuickShown: vi.fn(async () => () => {}),
  getStoreStatus: vi.fn(async () => ({ mode: 'normal', message: '', shortcutError: '', preservedFiles: [] })),
  readClipboard: vi.fn(async () => 'private clipboard contents'),
  writeClipboard: vi.fn(async () => {}),
  recordPromptUse: vi.fn(),
  hideQuickWindow: vi.fn(async () => {}),
}));

const seed = seedJson as Library;

beforeEach(() => {
  vi.clearAllMocks();
  commit({ library: null, query: '', selectedPromptId: null, variableValues: {}, toast: null });
});
afterEach(cleanup);

const preview = () => screen.getByRole('document', { name: '완성본 미리보기' });
const copy = () => fireEvent.click(screen.getByRole('button', { name: '빈 값 그대로 복사' }));

it('ranks catalog titles in Quick and copies the exact preview with empty seed variables', async () => {
  const titleMatches = seed.prompts.filter(({ id }) => id === 'pb3-writing-01' || id === 'pb3-summary-02');
  vi.mocked(api.loadLibrary).mockResolvedValue(seed);
  vi.mocked(api.recordPromptUse).mockResolvedValue(titleMatches[0]);
  render(<QuickApp />);
  const results = await screen.findByRole('listbox', { name: '결과' });

  fireEvent.change(screen.getByRole('combobox', { name: '프롬프트 찾기' }), { target: { value: '자료' } });
  const options = within(results).getAllByRole('option');
  expect(options.slice(0, 2).map((option) => option.querySelector('.pb-quick__row-title')?.textContent)).toEqual(
    titleMatches.map(({ title }) => title),
  );
  expect(options[0].getAttribute('aria-selected')).toBe('true');
  expect(within(screen.getByRole('group', { name: '빈 변수' })).getAllByRole('button').length).toBeGreaterThan(0);
  const completedText = preview().textContent;
  expect(completedText).not.toContain('{{');

  copy();
  await waitFor(() => expect(api.recordPromptUse).toHaveBeenCalledOnce());
  expect(api.writeClipboard).toHaveBeenCalledExactlyOnceWith(completedText);
  expect(api.readClipboard).not.toHaveBeenCalled();
  expect(api.hideQuickWindow).not.toHaveBeenCalled();
});

it('keeps system clipboard contents private until the copy action runs', async () => {
  const prompt = makePrompt('system-clipboard', { template: 'Clipboard: {{@클립보드}}; variable: {{empty}}' });
  vi.mocked(api.loadLibrary).mockResolvedValue({ ...seed, prompts: [prompt] });
  vi.mocked(api.recordPromptUse).mockResolvedValue(prompt);
  render(<QuickApp />);
  await screen.findByRole('document', { name: '완성본 미리보기' });

  const masked = `Clipboard: ${CLIPBOARD_PLACEHOLDER}; variable: `;
  expect(preview().textContent).toBe(masked);
  expect(api.readClipboard).not.toHaveBeenCalled();
  expect(within(screen.getByRole('group', { name: '빈 변수' })).getAllByRole('button')).toHaveLength(1);

  copy();
  await waitFor(() => expect(api.recordPromptUse).toHaveBeenCalledOnce());
  expect(api.readClipboard).toHaveBeenCalledOnce();
  expect(api.writeClipboard).toHaveBeenCalledExactlyOnceWith('Clipboard: private clipboard contents; variable: ');
  expect(api.hideQuickWindow).not.toHaveBeenCalled();
  expect(preview().textContent).toBe(masked);
});
