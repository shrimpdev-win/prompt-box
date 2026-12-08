import { useEffect, useMemo, useState } from 'react';
import { readClipboard } from '../../lib/api';
import {
  saveSettings,
  selectCategory,
  selectSelectedPrompt,
  selectVariableValues,
  useActions,
  useAppState,
  type AppState,
} from '../store';
import { ReadingPaneEmpty, ReadingPaneView, type ReadingPaneTab } from './ReadingPaneView';

const NO_VALUES: Record<string, string> = {};

// The pane can unmount when hidden or while the bulk grid is open. Keep this for the library window's lifetime.
const fillProgress = new Map<string, { field: string; edited: boolean }>();

const selectStatus = (s: AppState) => s.status;
const selectLibrary = (s: AppState) => s.library;
const selectCategoryName = (s: AppState) => {
  const prompt = selectSelectedPrompt(s);
  return prompt ? (selectCategory(s, prompt.categoryId)?.name ?? '') : '';
};
const selectValues = (s: AppState) => {
  const prompt = selectSelectedPrompt(s);
  return prompt ? selectVariableValues(s, prompt) : NO_VALUES;
};
const selectDetailToast = (s: AppState) => (s.toast !== null && s.toast.placement === 'detail' ? s.toast : null);
const selectHideAfterCopy = (s: AppState) => s.library?.settings.hideAfterCopy ?? false;

/** Re-renders once a minute so `N분 전` stays current. */
function useMinuteTick() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
}

/** The reading pane of the selected prompt (store-connected). */
export function ReadingPane({ startFillId = null, onHistory }: { startFillId?: string | null; onHistory?(id: string): void } = {}) {
  const status = useAppState(selectStatus);
  const library = useAppState(selectLibrary);
  const titlesById = useMemo(() => new Map(library?.prompts.map(p => [p.id, p.title])), [library?.prompts]);
  const prompt = useAppState(selectSelectedPrompt);
  const categoryName = useAppState(selectCategoryName);
  const values = useAppState(selectValues);
  const toast = useAppState(selectDetailToast);
  const savedHide = useAppState(selectHideAfterCopy);
  const actions = useActions();
  const promptId = prompt?.id ?? null;
  const progress = promptId === null ? undefined : fillProgress.get(promptId);
  const [preferredTab, setPreferredTab] = useState<ReadingPaneTab>('fill');
  if (startFillId !== null && startFillId === promptId && preferredTab !== 'fill') setPreferredTab('fill');
  const tab = preferredTab === 'fill' && Object.keys(values).length === 0 ? 'result' : preferredTab;
  // The checkbox shows the last click right away; the saved value lags until the save returns.
  const [wantedHide, setWantedHide] = useState<boolean | null>(null);
  useMinuteTick();

  if (status !== 'ready') return null;
  if (!prompt) return <ReadingPaneEmpty />;

  const id = prompt.id;
  function changeHide(value: boolean) {
    setWantedHide(value);
    void saveSettings({ hideAfterCopy: value }).then(() => setWantedHide((current) => (current === value ? null : current)));
  }

  // Not keyed by id: the pane (and the button that has focus, e.g. ★) stays mounted when the selection
  // moves after an action; only the per-prompt form state inside it is keyed.
  return (
    <ReadingPaneView
      catalogNavigation={{ titlesById, onNavigate: (targetId) => {
        const target = library?.prompts.find(p => p.id === targetId);
        if (!target) return;
        actions.setView({ kind: 'all', categoryId: target.categoryId });
        actions.setOnlyWithVariables(false);
        actions.selectPrompt(targetId);
      } }}
      prompt={prompt}
      categoryName={categoryName}
      values={values}
      filledText={actions.getFilledText(id)}
      tab={tab}
      resumeField={progress?.edited ? progress.field : undefined}
      onTabChange={setPreferredTab}
      hideAfterCopy={wantedHide ?? savedHide}
      onHideAfterCopyChange={changeHide}
      toast={toast}
      readClipboard={readClipboard}
      onClipboardProblem={(problem) => actions.showToast({ severity: 'caution', title: problem.title, message: problem.message })}
      onToggleFavorite={() => void actions.toggleFavorite(id)}
      onHistory={onHistory && (() => onHistory(id))}
      onEdit={() => actions.openEditPrompt(id)}
      onFocusVariable={(name) => {
        fillProgress.set(id, { field: name, edited: fillProgress.get(id)?.edited ?? false });
      }}
      onChangeValue={(name, value) => {
        if (value !== values[name]) fillProgress.set(id, { field: fillProgress.get(id)?.field ?? name, edited: true });
        actions.setVariableValue(id, name, value);
      }}
      onResetValues={() => {
        fillProgress.delete(id);
        actions.resetVariableValues(id);
      }}
      onCopy={() => void actions.copyFilledPrompt(id)}
      onCopyEmpty={() => void actions.copyFilledPrompt(id, undefined, { allowEmpty: true })}
      onCopyRaw={() => void actions.copyRawPrompt(id)}
      onDismissToast={() => actions.dismissToast()}
    />
  );
}
