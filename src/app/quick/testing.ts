// Fake store for the quick-popup tests (not a test file itself). Implements the slice of the store
// contract the popup uses, with every action a vi.fn, so the tests do not depend on the real store.
import { useRef, useSyncExternalStore } from 'react';
import { vi } from 'vitest';
import { fillTemplate, parseVariables } from '../../lib/template';
import { DEFAULT_SETTINGS, type Category, type Library, type Prompt } from '../../lib/types';
import type { AppActions, AppState } from '../store/contract';
import { selectVisiblePrompts } from '../store/selectors';

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    const rb = b as Record<string, unknown>;
    return ka.length === Object.keys(b).length && ka.every((k) => Object.is((a as Record<string, unknown>)[k], rb[k]));
  }
  return false;
}

export function makeState(prompts: Prompt[], categories: Category[], overrides: Partial<AppState> = {}): AppState {
  const library: Library = { version: 1, categories, prompts, settings: { ...DEFAULT_SETTINGS } };
  return {
    status: 'ready',
    error: null,
    library,
    view: { kind: 'all', categoryId: null },
    query: '',
    sort: 'recent',
    sortDirection: 'desc',
    onlyWithVariables: false,
    selectedPromptId: prompts[0]?.id ?? null,
    editor: { open: false },
    dialog: { kind: null, targetId: null },
    toast: null,
    deletedPrompts: null,
    deletionBusy: false,
    variableValues: {},
    searchFocusTick: 0,
    storeStatus: null,
    windowKind: 'quick',
    pasteTargetTitle: 'AI 채팅 — 웹 브라우저',
    ...overrides,
  };
}

let state: AppState = makeState([], []);
let selectionRevision = 0;
const listeners = new Set<() => void>();

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState>): void {
  if ('selectedPromptId' in patch && state.selectedPromptId !== patch.selectedPromptId) selectionRevision++;
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function resetState(next: AppState): void {
  state = next;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppState<T>(selector: (s: AppState) => T, isEqual: (a: T, b: T) => boolean = shallowEqual): T {
  const cache = useRef<{ value: T } | null>(null);
  return useSyncExternalStore(subscribe, () => {
    const next = selector(state);
    if (cache.current && isEqual(cache.current.value, next)) return cache.current.value;
    cache.current = { value: next };
    return next;
  });
}

export function selectCategories(s: AppState): Category[] {
  return s.library?.categories ?? [];
}

export function selectVariableValues(s: AppState, prompt: Prompt): Record<string, string> {
  const stored = s.variableValues[prompt.id] ?? {};
  const values: Record<string, string> = {};
  for (const name of parseVariables(prompt.template)) {
    values[name] = name in stored ? stored[name] : (prompt.variables.find((v) => v.name === name)?.defaultValue ?? '');
  }
  return values;
}

function findPrompt(id: string): Prompt | undefined {
  return state.library?.prompts.find((p) => p.id === id);
}

function makeActions() {
  return {
    getPromptContext: () => `${selectionRevision}:${state.searchFocusTick}`,
    init: vi.fn(async () => {}),
    setView: vi.fn((view: AppState['view']) => setState({ view, query: '' })),
    setQuery: vi.fn((query: string) => setState({ query })),
    selectPrompt: vi.fn((id: string | null) => setState({ selectedPromptId: id })),
    setVariableValue: vi.fn((promptId: string, name: string, value: string) =>
      setState({ variableValues: { ...state.variableValues, [promptId]: { ...state.variableValues[promptId], [name]: value } } }),
    ),
    getFilledText: vi.fn((promptId: string) => {
      const prompt = findPrompt(promptId);
      return prompt ? fillTemplate(prompt.template, selectVariableValues(state, prompt)) : '';
    }),
    pasteFilledPrompt: vi.fn(async (_id: string) => true),
    copyFilledPrompt: vi.fn(async (_id: string) => true),
    openLibraryWindow: vi.fn(async (_id?: string | null) => {}),
    hideQuickWindow: vi.fn(async () => {}),
    showToast: vi.fn(),
    dismissToast: vi.fn(() => setState({ toast: null })),
    consumeDraggedPrompt: vi.fn(async (_id: string) => {}),
    requestSearchFocus: vi.fn(() => setState({ searchFocusTick: state.searchFocusTick + 1 })),
  };
}

export type FakeActions = ReturnType<typeof makeActions>;

export let actions: FakeActions = makeActions();

export function resetActions(): FakeActions {
  actions = makeActions();
  return actions;
}

/** What `vi.mock('../store', …)` returns. */
export const storeMock = {
  getState,
  saveSettings: vi.fn(async () => ({ ok: true })),
  useAppState,
  useActions: () => actions as unknown as AppActions,
  selectVisiblePrompts,
  selectCategories,
  selectVariableValues,
};
