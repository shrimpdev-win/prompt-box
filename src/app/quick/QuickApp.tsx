import { t, translateStoreMessage, useLocale } from '../../lib/i18n';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { setQuickPinned } from '../../lib/api';
import type { Prompt } from '../../lib/types';
import { InfoBar } from '../../ui';
import {
  getState,
  selectCategories,
  selectVariableValues,
  selectVisiblePrompts,
  useActions,
  useAppState,
  type AppState,
} from '../store';
import { QuickFillPane } from './QuickFillPane';
import { QuickResults } from './QuickResults';
import { QuickSearchRow } from './QuickSearchRow';
import { altDigit, fieldSpecs, hasTextSelection, isBlank, recentLine, scopeResults, sortLabel } from './quickModel';
import './quick.css';

const EMPTY_VALUES: Record<string, string> = {};

const selectStatus = (s: AppState) => s.status;
const selectError = (s: AppState) => s.error;
const selectQuery = (s: AppState) => s.query;
const selectView = (s: AppState) => s.view;
const selectSort = (s: AppState) => s.sort;
const selectSelectedId = (s: AppState) => s.selectedPromptId;
const selectFocusTick = (s: AppState) => s.searchFocusTick;
const selectTargetTitle = (s: AppState) => s.pasteTargetTitle;
const selectAutoPaste = (s: AppState) => s.library?.settings?.autoPaste ?? true;
const selectPrompts = (s: AppState): Prompt[] => s.library?.prompts ?? [];
const selectToast = (s: AppState) => s.toast;

/** The popup's result list: the store's visible prompts, narrowed to the scope category while searching. */
function selectResults(state: AppState): Prompt[] {
  return scopeResults(selectVisiblePrompts(state), state.view, state.query);
}

type Run = 'paste' | 'copy';

/**
 * B · quick popup (docs/ARCHITECTURE.md "v2 B · quick popup"): search → fill → Enter pastes into the app
 * that was in front. Keyboard-first; every key in the map is handled on `window` so it works wherever the
 * focus is inside the popup.
 */
export function QuickApp() {
  const locale = useLocale();
  const actions = useActions();
  const started = useRef(false);
  useEffect(() => {
    // Once per mount, also under StrictMode's double effects.
    if (started.current) return;
    started.current = true;
    void actions.init();
  }, [actions]);

  const status = useAppState(selectStatus);
  const error = useAppState(selectError);
  const query = useAppState(selectQuery);
  const view = useAppState(selectView);
  const sort = useAppState(selectSort);
  const selectedId = useAppState(selectSelectedId);
  const promptContext = useAppState(() => actions.getPromptContext());
  const focusTick = useAppState(selectFocusTick);
  const targetTitle = useAppState(selectTargetTitle);
  const autoPaste = useAppState(selectAutoPaste);
  const primaryAction: Run = autoPaste && targetTitle ? 'paste' : 'copy';
  const storeStatus = useAppState((s) => s.storeStatus);
  const toast = useAppState(selectToast);
  const categories = useAppState(selectCategories);
  const allPrompts = useAppState(selectPrompts);
  const results = useAppState(selectResults);
  const selected = results.find((p) => p.id === selectedId) ?? null;
  const values = useAppState((s) => (selected ? selectVariableValues(s, selected) : EMPTY_VALUES));
  const restored = useAppState((s) =>
    selected ? Object.prototype.hasOwnProperty.call(s.variableValues, selected.id) : false,
  );

  const searchRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLElement>(null);
  const baseId = useId();
  const listboxId = `${baseId}-results`;
  const optionId = useCallback((index: number) => `${baseId}-option-${index}`, [baseId]);

  // What the search box shows. While the IME composes (ㅋ → 코 → 콛 → 코드) it runs ahead of the store, which
  // only gets committed text: filtering on 콛 would empty the list and drop the selection.
  const [text, setText] = useState(query);
  const [lastQuery, setLastQuery] = useState(query);
  if (query !== lastQuery) {
    // The store changed the query itself (popup shown again, scope change): show that.
    setLastQuery(query);
    if (query !== text) setText(query);
  }

  const [pinned, setPinned] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [fieldFocus, setFieldFocus] = useState<{ promptId: string; tick: number } | null>(null);

  // Focus the search box on start and whenever the store asks (popup shown again).
  useEffect(() => {
    const input = searchRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusTick]);

  // A selection outside the (scoped) results moves to the first result.
  const firstId = results[0]?.id ?? null;
  useEffect(() => {
    if (status === 'ready' && selected === null && firstId !== null) actions.selectPrompt(firstId);
  }, [actions, status, selected, firstId]);

  const search = useCallback(
    (value: string) => {
      setText(value);
      actions.setQuery(value);
      // Typing puts the selection back on the best (first) match.
      const first = selectResults(getState())[0];
      if (first && getState().selectedPromptId !== first.id) actions.selectPrompt(first.id);
    },
    [actions],
  );

  const changeScope = useCallback(
    (categoryId: string | null) => {
      const keep = text;
      actions.setView(categoryId ? { kind: 'category', categoryId } : { kind: 'all', categoryId: null });
      // setView clears the query; the popup keeps what was typed.
      if (keep) search(keep);
    },
    [actions, search, text],
  );

  const run = useCallback(
    async (kind: Run, promptId: string, allowEmpty = false, context = promptContext) => {
      if (busyRef.current || actions.getPromptContext() !== context) return;
      busyRef.current = true;
      setBusy(true);
      try {
        if (kind === 'paste') {
          if (allowEmpty) await actions.pasteFilledPrompt(promptId, { allowEmpty: true });
          else await actions.pasteFilledPrompt(promptId);
        } else {
          if (allowEmpty) await actions.copyFilledPrompt(promptId, 'quick', { allowEmpty: true });
          else await actions.copyFilledPrompt(promptId, 'quick');
        }
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [actions, promptContext],
  );

  const togglePin = useCallback(() => {
    const next = !pinned;
    setPinned(next);
    setQuickPinned(next).catch(() => {
      setPinned(!next);
      actions.showToast({ severity: 'critical', title: t("창을 고정하지 못했어요"), placement: 'global' });
    });
  }, [actions, pinned]);

  const openLibrary = useCallback(() => {
    const state = getState();
    const match = selectResults(state).find((prompt) => prompt.id === state.selectedPromptId);
    void actions.openLibraryWindow(match?.id ?? null);
  }, [actions]);

  async function retryLoading() {
    if (retrying) return;
    setRetrying(true);
    try {
      await actions.init();
      if (getState().status === 'ready') searchRef.current?.focus();
    } finally {
      setRetrying(false);
    }
  }

  // Everything the window key handler needs, read at key time.
  const latest = useRef({ text, results, selected, search, run, primaryAction, values, promptContext });
  useLayoutEffect(() => {
    latest.current = { text, results, selected, search, run, primaryAction, values, promptContext };
  });

  useEffect(() => {
    function move(delta: 1 | -1) {
      const { results: list, selected: current } = latest.current;
      if (list.length === 0) return;
      const index = current ? list.findIndex((p) => p.id === current.id) : -1;
      const next = index < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, index + delta));
      if (next !== index) actions.selectPrompt(list[next].id);
      else rootRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.scrollIntoView?.({ block: 'nearest' });
    }

    function cycleFocus(backwards: boolean) {
      const root = rootRef.current;
      if (!root) return;
      const stops = Array.from(root.querySelectorAll<HTMLElement>('[data-quick-tab]'))
        .filter((el) => !(el as HTMLButtonElement).disabled)
        .sort((a, b) => Number(a.dataset.quickTab) - Number(b.dataset.quickTab));
      if (stops.length === 0) return;
      const index = stops.indexOf(document.activeElement as HTMLElement);
      const next =
        index < 0 ? (backwards ? stops.length - 1 : 0) : (index + (backwards ? -1 : 1) + stops.length) % stops.length;
      stops[next].focus();
      if (stops[next] instanceof HTMLInputElement) (stops[next] as HTMLInputElement).select();
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (latest.current.promptContext !== actions.getPromptContext()) return;
      // IME: the key that commits a syllable (Enter, Esc, arrows…) belongs to the IME.
      if (event.isComposing || event.keyCode === 229) return;
      const { text: typed, selected: current, search: doSearch, run: doRun, primaryAction, values } = latest.current;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const inSelect = target instanceof HTMLSelectElement;
      const inField = !!target?.closest('[data-quick-field]');
      const inPreview = !!target?.closest('.pb-quick__preview-body');
      const ctrl = event.ctrlKey || event.metaKey;
      const plain = !ctrl && !event.altKey && !event.shiftKey;
      const letter = event.code.startsWith('Key') ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();

      const digit = altDigit(event);
      if (digit !== null) {
        event.preventDefault();
        const prompt = latest.current.results[digit - 1];
        if (!prompt) return;
        actions.selectPrompt(prompt.id);
        if (fieldSpecs(prompt).length === 0) {
          void doRun(primaryAction, prompt.id, false, actions.getPromptContext());
        } else {
          setFieldFocus((prev) => ({ promptId: prompt.id, tick: (prev?.tick ?? 0) + 1 }));
        }
        return;
      }

      switch (event.key) {
        case 'Escape':
          if (!plain || (inSelect && !inField)) return;
          event.preventDefault();
          if (inField) {
            rootRef.current?.querySelector<HTMLElement>('.pb-quick__list')?.focus();
          } else if (target === searchRef.current && (typed || getState().query)) {
            doSearch('');
            searchRef.current?.focus();
          } else {
            void actions.hideQuickWindow();
          }
          return;
        case 'ArrowDown':
        case 'ArrowUp':
          // Fields (a select, a textarea's lines) keep their own arrows.
          if (!plain || inField || inSelect || inPreview) return;
          event.preventDefault();
          move(event.key === 'ArrowDown' ? 1 : -1);
          return;
        case 'Enter': {
          if (event.altKey || event.shiftKey) return;
          // Plain Enter runs from search, the result list, or a single-line variable.
          if (!ctrl && target !== searchRef.current && !target?.matches('.pb-quick__list') &&
              !(inField && target instanceof HTMLInputElement)) return;
          event.preventDefault();
          if (!current) return;
          if (!ctrl && !inField && fieldSpecs(current).some(spec => isBlank(values[spec.name]))) {
            setFieldFocus(prev => ({ promptId: current.id, tick: (prev?.tick ?? 0) + 1 }));
          } else {
            void doRun(primaryAction, current.id, ctrl);
          }
          return;
        }
        case 'Tab':
          if (ctrl || event.altKey) return;
          event.preventDefault();
          cycleFocus(event.shiftKey);
          return;
        default:
          break;
      }

      if (ctrl && !event.altKey && !event.shiftKey) {
        if (letter === 'c') {
          if (hasTextSelection()) return; // copy the selected text as usual
          event.preventDefault();
          if (current) void doRun('copy', current.id);
        } else if (letter === 'l') {
          event.preventDefault();
          void actions.openLibraryWindow(current?.id ?? null);
        }
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actions]);

  const selectedIndex = selected ? results.indexOf(selected) : -1;
  const categoryName = selected ? (categories.find((c) => c.id === selected.categoryId)?.name ?? '') : '';
  const heading = t("결과 {0}{1}", results.length.toLocaleString(locale), query.trim() ? '' : ` · ${sortLabel(sort)}`);
  const recent = useMemo(() => recentLine(allPrompts), [allPrompts, locale]);

  return (
    <main ref={rootRef} className="pb-quick" aria-label={t("프롬프트박스 빠른 호출")}>
      <QuickSearchRow
        inputRef={searchRef}
        text={text}
        onComposeText={setText}
        onSearch={search}
        listboxId={listboxId}
        activeOptionId={selectedIndex >= 0 ? optionId(selectedIndex) : undefined}
        resultsOpen={status === 'ready' && !retrying && results.length > 0}
        categories={categories}
        view={view}
        onScopeChange={changeScope}
        pinned={pinned}
        onTogglePin={togglePin}
        onOpenLibrary={openLibrary}
        onClose={() => void actions.hideQuickWindow()}
      />

      {storeStatus && (storeStatus.mode !== 'normal' || storeStatus.message) && (
        <div className="pb-quick__store-status">
          <InfoBar severity="caution" title={t("라이브러리 파일을 확인해 주세요")} message={translateStoreMessage(storeStatus.message)} />
        </div>
      )}
      <div className="pb-quick__body">
        {status === 'loading' && !retrying && (
          <div className="pb-quick__state" role="status">
            <span className="pb-quick__spinner" aria-hidden="true" />{t("불러오는 중…")}</div>
        )}
        {(status === 'error' || retrying) && (
          <div className="pb-quick__state pb-quick__state--error" role={retrying ? 'status' : 'alert'} aria-busy={retrying}>
            <strong>{retrying ? t("다시 불러오는 중…") : t("라이브러리를 불러오지 못했어요")}</strong>
            {!retrying && error && <span>{error}</span>}
            <button type="button" className="pb-quick__button" data-quick-tab="100" disabled={retrying} onClick={() => void retryLoading()}>{t("다시 시도")}</button>
          </div>
        )}
        {status === 'ready' && !retrying && (
          <>
            <QuickResults
              listboxId={listboxId}
              optionId={optionId}
              results={results}
              selectedId={selected?.id ?? null}
              categories={categories}
              heading={heading}
              recent={recent}
              query={query}
              onSelect={(id) => actions.selectPrompt(id)}
              onActivate={(id) => void run(primaryAction, id)}
            />
            {selected ? (
              <QuickFillPane
                key={`${selected.id}:${promptContext}`}
                prompt={selected}
                categoryName={categoryName}
                values={values}
                restored={restored}
                autoPaste={primaryAction === 'paste'}
                targetTitle={targetTitle}
                busy={busy}
                focusRequest={fieldFocus}
                onPaste={() => void run(primaryAction, selected.id)}
                onCopy={(allowEmpty) => void run('copy', selected.id, allowEmpty)}
              />
            ) : (
              <div className="pb-quick__fill pb-quick__fill--empty">
                {query.trim() ? t("다른 검색어를 입력해 보세요") : (
                  <button type="button" className="pb-quick__button" data-quick-tab="100" onClick={openLibrary}>
                    {t("라이브러리 열기")} <span className="pb-quick__button-key">Ctrl+L</span>
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>

      <footer className="pb-quick__footer" data-tauri-drag-region>
        {toast ? (
          <span
            className={`pb-quick__toast pb-quick__toast--${toast.severity}`}
            role={toast.severity === 'critical' ? 'alert' : 'status'}
            tabIndex={toast.message ? 0 : undefined}
            data-quick-tab={toast.message ? '203' : undefined}
          >
            <strong>{toast.title}</strong>
            {toast.message && <span> · {toast.message}</span>}
            {toast.action && <button type="button" data-quick-tab="205" onClick={toast.action.onClick}>{toast.action.label}</button>}
            <button type="button" aria-label={t("알림 닫기")} data-quick-tab="206" onClick={actions.dismissToast}>×</button>
          </span>
        ) : (
          <>
            <span data-tauri-drag-region>{t("↑↓ 선택")}</span>
            <span data-tauri-drag-region>{t("Tab 다음 변수")}</span>
            <span data-tauri-drag-region>Alt+1~9 {t("결과")}</span>
            <span data-tauri-drag-region>Ctrl+L {t("라이브러리")}</span>
            <span className="pb-quick__footer-end" data-tauri-drag-region>
              Esc {text ? t("검색 지우기") : t("닫기")}
            </span>
          </>
        )}
      </footer>
    </main>
  );
}

export default QuickApp;
