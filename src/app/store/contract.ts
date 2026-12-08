// Store contract shared by app-shell (implements it in ./index.ts) and
// prompt-views (consumes it). Owned by the lead — change only by agreement.
import type { BulkAction, Category, ImportMode, Library, Prompt, PromptRevision, Settings, SortDirection, SortKey, StoreStatus, UsageInsights } from '../../lib/types';

export type ViewKind = 'all' | 'favorites' | 'recent' | 'withVariables' | 'category' | 'tag';

export interface View {
  kind: ViewKind;
  /** Set only when kind === 'category'. */
  categoryId: string | null;
  /** Set only when kind === 'tag' (the tag text, no leading '#'). Optional so `{ kind, categoryId }` literals stay valid. */
  tag?: string | null;
}

/** Which window this store instance runs in (one JS context per window). */
export type WindowKind = 'library' | 'quick' | 'dock';

export interface TagCount {
  tag: string;
  count: number;
}

export type ToastSeverity = 'success' | 'informational' | 'caution' | 'critical';

export interface Toast {
  id: number;
  severity: ToastSeverity;
  title: string;
  message?: string;
  action?: { label: string; onClick(): void };
  /** Bound confirmations expire on selection, Quick invocation or library replacement. */
  promptContext?: string;
  /** 'detail' = shown inside the prompt detail card (copy result); 'global' = floating at the bottom of the window. */
  placement: 'detail' | 'global';
}

export type EditorState =
  | { open: false }
  | { open: true; mode: 'create'; categoryId: string | null }
  | { open: true; mode: 'edit'; promptId: string };

export type DialogKind =
  | 'settings'
  | 'category-create'
  | 'category-edit'
  | 'category-delete'
  | 'prompt-delete'
  | 'preview';

export interface DialogState {
  kind: DialogKind | null;
  /** Category id for category-*, prompt id for prompt-delete / preview. */
  targetId: string | null;
}

export interface AppState {
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  library: Library | null;
  view: View;
  /** Global search text from the title bar. Non-empty = search across all prompts. */
  query: string;
  sort: SortKey;
  sortDirection: SortDirection;
  onlyWithVariables: boolean;
  selectedPromptId: string | null;
  editor: EditorState;
  dialog: DialogState;
  toast: Toast | null;
  /** One-level undo, kept in this window until the next deletion or app exit. */
  deletedPrompts: { prompts: Prompt[]; values: Record<string, Record<string, string>>; sessionFields?: Record<string, string[]> } | null;
  deletionBusy: boolean;
  /** Last values typed per prompt: promptId → variable name → value (kept in localStorage). */
  variableValues: Record<string, Record<string, string>>;
  /** Incremented to ask the title-bar search box to take focus. */
  searchFocusTick: number;
  /**
   * How the backend loaded the library and whether the global shortcut is
   * registered (`get_store_status`): read after loading, refreshed after every
   * settings save. null until known (or when the backend cannot tell).
   */
  storeStatus: StoreStatus | null;
  /** Fixed at startup from api.currentWindowKind(). */
  windowKind: WindowKind;
  /** Quick popup only: title of the window that was in front when the popup opened ('' = unknown). */
  pasteTargetTitle: string;
}

export interface Counts {
  all: number;
  favorites: number;
  recent: number;
  withVariables: number;
  byCategory: Record<string, number>;
}

export interface AppActions {
  getPromptContext(): string;
  bulkPrompts(ids: string[], action: BulkAction, expected?: Prompt[]): Promise<boolean>;
  runBulkAction(ids: string[], action: BulkAction, expected?: Prompt[]): Promise<boolean>;
  init(): Promise<void>;

  setView(view: View): void; // clears the query and keeps/repairs the selection
  setQuery(query: string): void;
  requestSearchFocus(): void;
  setSort(sort: SortKey, direction?: SortDirection): void;
  setOnlyWithVariables(value: boolean): void;
  selectPrompt(id: string | null): void;
  /** Moves the selection within selectVisiblePrompts(); wraps at neither end. */
  moveSelection(delta: 1 | -1): void;

  openCreatePrompt(categoryId?: string | null): void;
  openEditPrompt(id: string): void;
  closeEditor(): void;
  openDialog(kind: DialogKind, targetId?: string | null): void;
  closeDialog(): void;

  /** Persists; on success updates the library, selects the prompt and closes the editor. Returns null on error (error toast already shown). */
  savePrompt(prompt: Prompt, expected?: Prompt): Promise<Prompt | null>;
  /** Rejects on a read failure so the history view can distinguish it from an empty history. */
  listPromptRevisions(promptId: string): Promise<PromptRevision[]>;
  restorePromptRevision(promptId: string, revisionId: string, expected?: Prompt, onFailure?: (message: string) => void): Promise<Prompt | null>;
  deletePrompt(id: string): Promise<boolean>;
  deletePrompts(ids: string[], expected?: Prompt[]): Promise<boolean>;
  dismissDeletedPrompts(): void;
  undoDelete(): Promise<boolean>;
  duplicatePrompt(id: string): Promise<Prompt | null>;
  toggleFavorite(id: string): Promise<void>;

  setVariableValue(promptId: string, name: string, value: string): void;
  setSessionVariableValue(promptId: string, name: string, value: string): void;
  undoResetVariableValues(): void;
  consumeDraggedPrompt(promptId: string): Promise<void>;
  resetVariableValues(promptId: string): void;
  /**
   * Fills the template with selectVariableValues(), writes the clipboard, records the use and shows the success toast:
   * 'detail' while the prompt is still the selected one, else 'global'. A second call for the same prompt while one
   * is running returns the running one. Quick mode hides the captured Quick session after copying
   * and skips the success toast. A session change cancels any pending write or hide.
   */
  copyFilledPrompt(promptId: string, mode?: 'quick', options?: { allowEmpty?: boolean }): Promise<boolean>;
  /** Same text copyFilledPrompt would copy. */
  getFilledText(promptId: string): string;
  /** Copies the template as written (`{{variables}}` unfilled) and records the use. Toast like copyFilledPrompt. */
  copyRawPrompt(promptId: string): Promise<boolean>;
  /**
   * Quick popup: fills, writes the clipboard, records the use, then — when settings.autoPaste — api.pasteToPreviousApp()
   * (hides the popup, refocuses the previous app, sends Ctrl+V); otherwise api.hideQuickWindow(). False on error (toast shown).
   */
  pasteFilledPrompt(promptId: string, options?: { allowEmpty?: boolean }): Promise<boolean>;
  /** Moves only the category on the latest saved prompt. */
  movePrompt(promptId: string, categoryId: string): Promise<boolean>;
  /** Re-reads the library from the backend keeping view, query and selection (repaired as usual). Used when another window changed it. */
  reloadLibrary(): Promise<void>;
  /** Quick popup → hides it and shows the library window, selecting `promptId` there when given. */
  openLibraryWindow(promptId?: string | null): Promise<void>;
  hideQuickWindow(): Promise<void>;
  quitApp(): Promise<void>;

  saveCategory(category: Category): Promise<Category | null>;
  deleteCategory(id: string, moveTo: string): Promise<boolean>;
  moveCategory(id: string, delta: 1 | -1): Promise<void>;

  updateSettings(settings: Settings): Promise<boolean>;
  exportLibrary(): Promise<void>;
  importLibrary(mode: ImportMode): Promise<void>;
  restoreAutoBackup(): Promise<boolean>;
  clearAllRevisions(): Promise<boolean>;
  revealDataDir(): Promise<void>;

  showToast(toast: Omit<Toast, 'id' | 'placement'> & { placement?: Toast['placement'] }): void;
  dismissToast(): void;
}

/** What ./index.ts must export (checked with `satisfies StoreModule`). */
export interface StoreModule {
  /** Subscribes to the store. The selection is compared with `isEqual` (default: shallow equality for arrays/plain objects, Object.is otherwise), so selectors may return new arrays/objects. */
  useAppState<T>(selector: (state: AppState) => T, isEqual?: (a: T, b: T) => boolean): T;
  /** Stable object; safe in effect dependency lists. */
  useActions(): AppActions;
  getState(): AppState;

  /** View or search results, filtered (onlyWithVariables) and sorted. 'recent' view: lastUsedAt != null, newest first, max 30. */
  selectVisiblePrompts(state: AppState): Prompt[];
  selectSelectedPrompt(state: AppState): Prompt | null;
  /** Sorted by `order`. */
  selectCategories(state: AppState): Category[];
  selectCategory(state: AppState, id: string | null): Category | null;
  selectCounts(state: AppState): Counts;
  selectUsageInsights(state: AppState, now?: number): UsageInsights;
  /** Every tag in the library with its prompt count, most used first (ties: by name). */
  selectTags(state: AppState): TagCount[];
  /** '전체' | '즐겨찾기' | '최근 사용' | '변수 있음' | category name | `#${tag}` | `‘${query}’ 검색 결과` */
  selectViewTitle(state: AppState): string;
  /** Stored values merged over each variable's defaultValue (every variable of the prompt has a key). */
  selectVariableValues(state: AppState, prompt: Prompt): Record<string, string>;
}
