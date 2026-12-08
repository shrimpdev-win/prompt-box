// The tiny external store: one immutable AppState, a listener set and
// `commit`, which applies a patch and keeps derived invariants:
//   - a 'category' view always points at an existing category, a 'tag' view
//     at a tag some prompt still carries (else → 'all'),
//   - after any view/query/sort/filter/library change the selection is
//     repaired: kept if still visible; when only the library changed (the
//     selected prompt was deleted, unfavourited in 즐겨찾기, …) its neighbour
//     in the list (next, else previous); otherwise the first visible prompt
//     or null,
//   - a 'detail' toast belongs to the prompt it was shown for, so it goes
//     away when the selection changes.
import type { Prompt } from '../../lib/types';
import type { AppState } from './contract';
import { loadVariableValues } from './persistence';
import { hasTag, selectVisiblePrompts } from './selectors';
import { applyLanguage } from '../../lib/i18n';

export type Patch = Partial<AppState>;

export function createInitialState(): AppState {
  return {
    status: 'loading',
    error: null,
    library: null,
    view: { kind: 'all', categoryId: null },
    query: '',
    sort: 'recent',
    sortDirection: 'desc',
    onlyWithVariables: false,
    selectedPromptId: null,
    editor: { open: false },
    dialog: { kind: null, targetId: null },
    toast: null,
    deletedPrompts: null,
    deletionBusy: false,
    variableValues: loadVariableValues(),
    searchFocusTick: 0,
    storeStatus: null,
    windowKind: 'library',
    pasteTargetTitle: '',
  };
}

let state: AppState = createInitialState();
const listeners = new Set<() => void>();
let selectionRevision = 0;

export const getSelectionRevision = () => selectionRevision;

export function getState(): AppState {
  return state;
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The prompt after `id` in `before` that is still in `visible`, else the closest one before it. */
function neighbourOf(before: readonly Prompt[], id: string, visible: readonly Prompt[]): string | null {
  const index = before.findIndex((p) => p.id === id);
  if (index < 0) return null;
  const remaining = new Set(visible.map((p) => p.id));
  for (let i = index + 1; i < before.length; i += 1) {
    if (remaining.has(before[i].id)) return before[i].id;
  }
  for (let i = index - 1; i >= 0; i -= 1) {
    if (remaining.has(before[i].id)) return before[i].id;
  }
  return null;
}

function normalize(prev: AppState, draft: AppState): AppState {
  let next = draft;

  if (
    next.view.kind === 'category' &&
    next.library &&
    (next.library !== prev.library || next.view !== prev.view) &&
    !next.library.categories.some((c) => c.id === next.view.categoryId)
  ) {
    next = { ...next, view: { kind: 'all', categoryId: null } };
  }

  // Same for a tag: once the last prompt carrying it lost it (edit, delete, reload), the view would stay empty forever.
  if (
    next.view.kind === 'tag' &&
    next.library &&
    (next.library !== prev.library || next.view !== prev.view) &&
    !hasTag(next, next.view.tag)
  ) {
    next = { ...next, view: { kind: 'all', categoryId: null } };
  }

  const sameList =
    next.view === prev.view &&
    next.query === prev.query &&
    next.sort === prev.sort &&
    next.sortDirection === prev.sortDirection &&
    next.onlyWithVariables === prev.onlyWithVariables;
  if (next.library !== prev.library || !sameList) {
    const selected = next.selectedPromptId;
    // Only the library changed under the same list: remember where the selection was. (Read the old list
    // first: it is the one memoised, and the new one then stays memoised for the UI.)
    const before = sameList && selected !== null && selected === prev.selectedPromptId ? selectVisiblePrompts(prev) : null;
    const visible = selectVisiblePrompts(next);
    if (selected === null || !visible.some((p) => p.id === selected)) {
      const neighbour = before && selected !== null ? neighbourOf(before, selected, visible) : null;
      const repaired = neighbour ?? visible[0]?.id ?? null;
      if (repaired !== selected) next = { ...next, selectedPromptId: repaired };
    }
  }

  if (next.selectedPromptId !== prev.selectedPromptId && next.toast === prev.toast &&
      (next.toast?.placement === 'detail' || next.toast?.promptContext !== undefined)) {
    next = { ...next, toast: null };
  }

  return next;
}

/** Applies a patch (or a function of the current state returning one) and notifies subscribers. */
export function commit(patch: Patch | ((current: AppState) => Patch)): void {
  const prev = state;
  const changes = typeof patch === 'function' ? patch(prev) : patch;
  const keys = Object.keys(changes) as (keyof AppState)[];
  if (keys.every((key) => Object.is(prev[key], changes[key]))) return;
  state = normalize(prev, { ...prev, ...changes });
  if (state.selectedPromptId !== prev.selectedPromptId) selectionRevision++;
  if (state.library && state.library.settings.language !== prev.library?.settings.language) {
    applyLanguage(state.library.settings.language ?? 'system');
  }
  listeners.forEach((listener) => listener());
}
