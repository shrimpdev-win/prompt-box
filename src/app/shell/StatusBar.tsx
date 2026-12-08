import { t, useLocale, translateError, getLocale } from '../../lib/i18n';
import { formatShortcut } from '../../lib/format';
import { emptyVariables, syncVariableSpecs } from '../../lib/template';
import { charCount } from '../prompts/ReadingPaneView';
import { formatBulkSummary, type BulkSummary } from '../prompts/BulkGrid';
import {
  selectSelectedPrompt,
  selectVariableValues,
  selectVisiblePrompts,
  shallowEqual,
  useActions,
  useAppState,
  type AppState,
} from '../store';

const selectSummary = (s: AppState) => {
  const prompt = selectSelectedPrompt(s);
  const settings = s.library?.settings;
  let variables: { filled: number; total: number } | null = null;
  if (prompt) {
    const total = syncVariableSpecs(prompt.template, prompt.variables).length;
    const values = selectVariableValues(s, prompt);
    variables = total > 0 ? { filled: total - emptyVariables(prompt.template, values).length, total } : null;
  }
  return {
    count: selectVisiblePrompts(s).length,
    selectedTitle: prompt?.title ?? null,
    selectedId: prompt?.id ?? null,
    filled: variables?.filled ?? null,
    total: variables?.total ?? null,
    readOnly: s.storeStatus?.mode === 'readOnly',
    shortcut: settings?.globalShortcut ?? '',
    shortcutError: s.storeStatus?.shortcutError ?? null,
  };
};

/**
 * 24px status bar: N개 항목 · 선택 · 저장 상태 · 전역 호출 단축키 · 변수 n/m · N자.
 * Read-only text, announced politely (the counts change as you search).
 */
export function StatusBar({ bulkMode = false, bulkSummary }: { bulkMode?: boolean; bulkSummary?: BulkSummary }) {
  useLocale();
  const s = useAppState(selectSummary, shallowEqual);
  const actions = useActions();
  // The filled text's length; computed from the action (not stored), only for the selected prompt.
  const chars = !bulkMode && s.selectedId ? charCount(actions.getFilledText(s.selectedId)) : null;
  return (
    <footer className={s.shortcutError ? 'pb-statusbar pb-statusbar--shortcut-error' : 'pb-statusbar'} aria-label={t("상태 표시줄")}>
      <span className="pb-statusbar__item" role="status">
        {bulkMode && bulkSummary ? formatBulkSummary(bulkSummary) : t("{0}개 항목", s.count.toLocaleString(getLocale()))}</span>
      {bulkMode ? <span className="pb-statusbar__item">{t("대량 정리")}</span> : s.selectedTitle && <span className="pb-statusbar__item pb-statusbar__item--shrink">{t("선택:")}{' '}{s.selectedTitle}</span>}
      <span className="pb-statusbar__item">{s.readOnly ? t("읽기 전용 — 저장 안 됨") : t("자동 저장됨")}</span>
      <span className="pb-statusbar__spacer" />
      {!bulkMode && s.total !== null && (
        <span className="pb-statusbar__item">{t("변수")}{' '}{s.filled}/{s.total}
        </span>
      )}
      {chars !== null && <span className="pb-statusbar__item">{t("{0}자", chars.toLocaleString(getLocale()))}</span>}
      {s.shortcutError ? (
        <button type="button" className="pb-statusbar__item pb-statusbar__item--error"
          title={translateError(s.shortcutError)} onClick={() => actions.openDialog('settings')}>
          {t("빠른 호출")}{' '}{formatShortcut(s.shortcut)}{t(" (등록 안 됨)")}
        </button>
      ) : s.shortcut && (
        <span className="pb-statusbar__item" title={t("어디서든 빠른 호출 창을 여는 단축키")}>
          {t("빠른 호출")}{' '}{formatShortcut(s.shortcut)}</span>
      )}
    </footer>
  );
}
