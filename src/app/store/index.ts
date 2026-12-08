// App store: a tiny external store read through useSyncExternalStore.
// Contract: ./contract.ts (StoreModule). prompt-views imports only from here.
import { actions } from './actions';
import type { AppActions, StoreModule } from './contract';
import { getState as readState } from './core';
import { useAppState as useAppStateImpl } from './hooks';
import * as selectors from './selectors';

export * from './contract';

const storeModule = {
  useAppState: useAppStateImpl,
  useActions: (): AppActions => actions,
  getState: readState,
  selectVisiblePrompts: selectors.selectVisiblePrompts,
  selectSelectedPrompt: selectors.selectSelectedPrompt,
  selectCategories: selectors.selectCategories,
  selectCategory: selectors.selectCategory,
  selectCounts: selectors.selectCounts,
  selectUsageInsights: selectors.selectUsageInsights,
  selectTags: selectors.selectTags,
  selectViewTitle: selectors.selectViewTitle,
  selectVariableValues: selectors.selectVariableValues,
} satisfies StoreModule;

export const {
  useAppState,
  useActions,
  getState,
  selectVisiblePrompts,
  selectSelectedPrompt,
  selectCategories,
  selectCategory,
  selectCounts,
  selectUsageInsights,
  selectTags,
  selectViewTitle,
  selectVariableValues,
} = storeModule;

// Shell-internal helpers (not part of the contract).
export { shallowEqual } from './hooks';
export { saveSettings, type SaveSettingsResult } from './actions';
export { applyCachedTheme } from './theme';
export { RECENT_LIMIT } from './selectors';
