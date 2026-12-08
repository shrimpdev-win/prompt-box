import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../../lib/api';
import { DEFAULT_SETTINGS, type Library } from '../../lib/types';
import { makePrompt, spec, TEST_CATEGORIES } from '../prompts/testing';
import { actions } from './actions';
import { commit, createInitialState, getState } from './core';
import { VALUE_OPT_OUTS_STORAGE_KEY } from './persistence';

const prompt = makePrompt('a', { template: '{{name}}', variables: [spec('name', { defaultValue: 'default' })] });
const library: Library = { version: 1, prompts: [prompt, makePrompt('b')], categories: TEST_CATEGORIES, settings: DEFAULT_SETTINGS };

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(VALUE_OPT_OUTS_STORAGE_KEY, '{}');
  commit({ ...createInitialState(), library, status: 'ready', selectedPromptId: 'a' });
  vi.spyOn(api, 'loadLibrary').mockResolvedValue(library);
  vi.spyOn(api, 'recordPromptUse').mockResolvedValue(prompt);
  vi.spyOn(api, 'writeClipboard').mockResolvedValue();
});

afterEach(() => {
  while (getState().toast) actions.dismissToast();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each(['copy', 'quick copy', 'paste'] as const)('expires the %s confirmation after selecting another prompt and returning', async kind => {
  actions.setVariableValue('a', 'name', '');
  if (kind === 'paste') await actions.pasteFilledPrompt('a');
  else await actions.copyFilledPrompt('a', kind === 'quick copy' ? 'quick' : undefined);
  const confirmation = getState().toast?.action;
  expect(confirmation).toBeDefined();
  actions.selectPrompt('b');
  expect(getState().toast).toBeNull();
  actions.selectPrompt('a');
  confirmation!.onClick();
  await Promise.resolve();
  expect(api.writeClipboard).not.toHaveBeenCalled();
});

it('retains unacknowledged errors and starts the transient timer only when its notice appears', () => {
  vi.useFakeTimers();
  actions.showToast({ severity: 'critical', title: 'first' });
  actions.showToast({ severity: 'success', title: 'saved' });
  actions.showToast({ severity: 'critical', title: 'second' });
  vi.advanceTimersByTime(60_000);
  expect(getState().toast?.title).toBe('first');
  actions.dismissToast();
  expect(getState().toast?.title).toBe('second');
  actions.dismissToast();
  expect(getState().toast?.title).toBe('saved');
  vi.advanceTimersByTime(5000);
  expect(getState().toast).toBeNull();
});

it('discards a queued confirmation if selection changes before the critical error is dismissed', async () => {
  actions.setVariableValue('a', 'name', '');
  actions.showToast({ severity: 'critical', title: 'error' });
  await actions.copyFilledPrompt('a');
  actions.selectPrompt('b');
  actions.selectPrompt('a');
  actions.dismissToast();
  expect(getState().toast).toBeNull();
});

it('expires a held confirmation across a library replacement that reuses the selected prompt id', async () => {
  actions.setVariableValue('a', 'name', '');
  await actions.copyFilledPrompt('a');
  const old = getState().toast?.action;
  const oldContext = actions.getPromptContext();
  expect(old).toBeDefined();
  vi.spyOn(api, 'restoreAutoBackup').mockResolvedValue({ ...library, prompts: [...library.prompts] });
  vi.spyOn(api, 'getStoreStatus').mockResolvedValue({ mode: 'normal', message: '', shortcutError: '', preservedFiles: [] });
  expect(await actions.restoreAutoBackup()).toBe(true);
  expect(actions.getPromptContext()).not.toBe(oldContext);
  expect(getState().selectedPromptId).toBe('a');
  old!.onClick();
  expect(api.writeClipboard).not.toHaveBeenCalled();
});
