import { t, useLocale } from '../../lib/i18n';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Button, InfoBar, ProgressRing, Splitter } from '../../ui';
import { useReplaceImportRequested } from '../dialogs';
import { PromptTable, ReadingPane } from '../prompts';
import { BulkGrid, type BulkGridDraft, type BulkSummary } from '../prompts/BulkGrid';
import { RevisionHistoryDialog } from '../history/RevisionHistoryDialog';
import { UsageInsightsDialog } from '../insights/UsageInsightsDialog';
import { getState, selectVariableValues, useActions, useAppState, type AppState } from '../store';
import { CommandBar } from './CommandBar';
import { GlobalToast } from './GlobalToast';
import { DeleteUndoBar } from './DeleteUndoBar';
import { FirstUseShortcutGuide, HelpDialogs } from './HelpDialogs';
import { DEFAULT_LAYOUT, NAV_WIDTH, PANE_WIDTH, fitLayout, useLayout } from './layout';
import { NavTree } from './NavTree';
import { getHelpDialog, openHelpDialog, useHelpDialog } from './shellEvents';
import { StatusBar } from './StatusBar';
import { StoreStatusBar } from './StoreStatusBar';
import { TitleBar } from './TitleBar';
import { useShellKeyboard } from './useShellKeyboard';
import './shell.css';

const selectStatus = (s: AppState) => s.status;
const selectPrompts = (s: AppState) => s.library?.prompts;
const selectError = (s: AppState) => s.error;
/** A dialog or the editor is open (their smoke starts below the title bar, so the bar stays visible). */
const selectModalOpen = (s: AppState) => s.dialog.kind !== null || s.editor.open;

const helpOpen = () => getHelpDialog() !== null;
const historyOpen = () => true;

function LoadingState() {
  useLocale();
  return (
    <div className="pb-app__state">
      <ProgressRing size={24} label={t("프롬프트를 불러오는 중")} />
    </div>
  );
}

function ErrorState() {
  useLocale();
  const error = useAppState(selectError);
  const actions = useActions();
  return (
    <div className="pb-app__state">
      <div className="pb-app__error">
        <InfoBar
          severity="critical"
          title={t("프롬프트를 불러오지 못했어요")}
          message={error ?? undefined}
          action={<Button onClick={() => void actions.init()}>{t("다시 시도")}</Button>}
        />
      </div>
    </div>
  );
}

/** Width of an element, kept current (null until measured or without ResizeObserver). */
function useWidth(ref: RefObject<HTMLElement | null>, active: boolean): number | null {
  useLocale();
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!active || !element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, active]);
  return width;
}

/**
 * The library window: 32px title bar with the menu bar, 40px command bar,
 * the body (nav tree | details table | reading pane, with draggable
 * splitters whose widths are remembered), and a 24px status bar.
 */
export function AppShell() {
  useLocale();
  const [grid, setGrid] = useState(false);
  const [focusRowId, setFocusRowId] = useState<string | null>(null);
  const [gridSession, setGridSession] = useState(0);
  const [bulkSummary, setBulkSummary] = useState<BulkSummary>({ total: 0, filtered: 0, selected: 0 });
  const bulkDraft = useRef<BulkGridDraft | null>(null);
  const actions = useActions();
  const prompts = useAppState(selectPrompts);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const selectedId = useAppState(s => s.selectedPromptId);
  const historyPrompt = historyId && selectedId === historyId ? prompts?.find(p => p.id === historyId) : undefined;
  if (historyId && !historyPrompt) setHistoryId(null);
  const example = useMemo(() => prompts?.find(p => p.variables.length > 0 && p.id === 'pb3-summary-01')
    ?? prompts?.find(p => p.variables.length > 0), [prompts]);
  const [startFillId, setStartFillId] = useState<string | null>(null);
  const status = useAppState(selectStatus);
  const storeModal = useAppState(selectModalOpen);
  const replaceImport = useReplaceImportRequested();
  const help = useHelpDialog();
  const modalOpen = storeModal || replaceImport || help !== null || Boolean(historyPrompt);
  const layoutApi = useLayout();
  const { layout, update } = layoutApi;
  const bodyRef = useRef<HTMLDivElement>(null);
  const ready = status === 'ready';
  const bodyWidth = useWidth(bodyRef, ready);
  const fitted = fitLayout(grid ? { ...layout, showPane: false } : layout, bodyWidth);
  useShellKeyboard(historyPrompt ? historyOpen : helpOpen, grid);

  function clearLibraryFilters() {
    actions.setView({ kind: 'all', categoryId: null });
    actions.setOnlyWithVariables(false);
  }

  function showRankedPrompt(id: string) {
    clearLibraryFilters();
    setGrid(false);
    if (!layout.showPane) update({ showPane: true });
    actions.selectPrompt(id);
    setFocusRowId(id);
  }

  function showUnused() {
    clearLibraryFilters();
    bulkDraft.current = { category: '', tags: '', star: 'all', used: 'never', selected: new Set(),
      target: '', tagEdit: bulkDraft.current?.tagEdit ?? '' };
    setGridSession(session => session + 1);
    setGrid(true);
  }

  function startFill(id: string) {
    setGrid(false);
    if (!layout.showPane) update({ showPane: true });
    actions.selectPrompt(id);
    setStartFillId(id);
  }

  function startExample() {
    if (!ready || !example) return;
    openHelpDialog(null);
    clearLibraryFilters();
    const values = selectVariableValues(getState(), example);
    const samples = [
      t("월요일 회의에서 새 안내문을 금요일에 공개하기로 했습니다. 지민은 수요일까지 초안을 작성하고, 유나는 목요일에 검토합니다."),
      t("회의에 참석하지 못한 팀원에게 공유합니다."),
      t("결정 사항과 담당자별 할 일을 짧은 목록으로 정리합니다."),
    ];
    example.variables.forEach((field, index) => {
      if (values[field.name]?.trim()) return;
      const value = field.kind === 'select' ? field.options.find(option => option.trim()) : samples[Math.min(index, samples.length - 1)];
      if (value) actions.setSessionVariableValue(example.id, field.name, value);
    });
    startFill(example.id);
  }
  useEffect(() => {
    if (startFillId === null) return;
    bodyRef.current?.querySelector<HTMLElement>('.pb-app__pane [data-variable-field]')?.focus();
    setStartFillId(null);
  }, [startFillId]);
  const exampleAction = ready && example ? startExample : undefined;

  return (
    <div className="pb-app">
      <TitleBar modalOpen={modalOpen} layout={layoutApi} bulkMode={grid} />
      {ready && <section aria-label={t("명령 모음")}><CommandBar searchBlocked={modalOpen} grid={grid} onToggleGrid={() => setGrid((value) => !value)} /></section>}
      {status === 'loading' && <LoadingState />}
      {status === 'error' && <ErrorState />}
      {ready && (
        <>
          <StoreStatusBar />
          <FirstUseShortcutGuide onStartExample={exampleAction} />
          <DeleteUndoBar />
          <main
            ref={bodyRef}
            className="pb-app__body"
            style={{ '--pb-nav-width': `${fitted.nav}px`, '--pb-pane-width': `${fitted.pane}px` } as CSSProperties}
          >
            {layout.showNav && (
              <>
                <div className="pb-app__nav">
                  <NavTree
                    categoriesOpen={layout.categoriesOpen}
                    tagsOpen={layout.tagsOpen}
                    onToggleSection={(section, open) => update(section === 'categories' ? { categoriesOpen: open } : { tagsOpen: open })}
                  />
                </div>
                <Splitter
                  label={t("탐색 창 너비")}
                  value={fitted.nav}
                  min={NAV_WIDTH.min}
                  max={NAV_WIDTH.max}
                  defaultValue={DEFAULT_LAYOUT.navWidth}
                  pane="before"
                  onChange={(navWidth) => update({ navWidth })}
                />
              </>
            )}
            <div className="pb-app__table">
              {grid ? <BulkGrid key={gridSession} retained={bulkDraft} onSummaryChange={setBulkSummary} />
                : <PromptTable focusRowId={focusRowId} onFocusHandled={() => setFocusRowId(null)} onStartFill={startFill} />}
              <GlobalToast showDetailFallback={!layout.showPane || grid} />
            </div>
            {layout.showPane && !grid && (
              <>
                <Splitter
                  label={t("읽기 창 너비")}
                  value={fitted.pane}
                  min={PANE_WIDTH.min}
                  max={PANE_WIDTH.max}
                  defaultValue={DEFAULT_LAYOUT.paneWidth}
                  pane="after"
                  onChange={(paneWidth) => update({ paneWidth })}
                />
                <aside className="pb-app__pane" aria-label={t("읽기 창")}>
                  <ReadingPane startFillId={startFillId} onHistory={setHistoryId} />
                </aside>
              </>
            )}
          </main>
          <StatusBar bulkMode={grid} bulkSummary={bulkSummary} />
        </>
      )}
      <HelpDialogs onStartExample={exampleAction} />
      {ready && help === 'insights' && <UsageInsightsDialog onClose={() => openHelpDialog(null)}
        onSelectPrompt={showRankedPrompt} onCleanUnused={showUnused}
        onSelectCategory={categoryId => {
          actions.setOnlyWithVariables(false);
          actions.setView({ kind: 'category', categoryId });
          setGrid(false);
        }} />}
      {ready && historyPrompt && <RevisionHistoryDialog open prompt={historyPrompt} onClose={() => setHistoryId(null)} />}
    </div>
  );
}
