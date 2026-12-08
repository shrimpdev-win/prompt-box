import { t, useLocale } from '../../lib/i18n';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { estimateTokens, formatCount, formatNumber, formatRelativeTime } from '../../lib/format';
import { emptyVariables, syncVariableSpecs, usesClipboard } from '../../lib/template';
import type { Prompt } from '../../lib/types';
import { Button, Checkbox, Icon, IconButton, InfoBar, SplitButton, TabList, tabPanelProps } from '../../ui';
import type { ToastSeverity } from '../store';
import { SHORTCUTS } from './commands';
import { TemplatePreview } from './TemplatePreview';
import { VariableForm, type ClipboardProblem } from './VariableForm';
import type { CatalogNavigation } from './CatalogGuide';
import { PromptOverview } from './PromptOverview';
import { MarkdownPreview } from './MarkdownPreview';
import './ReadingPane.css';

export type ReadingPaneTab = 'overview' | 'template' | 'fill' | 'result';

export const READING_PANE_TABS: { id: ReadingPaneTab; label: string }[] = [
  { id: 'overview', get label() { return t("안내"); } },
  { id: 'template', get label() { return t("템플릿"); } },
  { id: 'fill', get label() { return t("채우기"); } },
  { id: 'result', get label() { return t("완성본"); } },
];

export interface DetailNotice {
  severity: ToastSeverity;
  title: string;
  message?: string;
  action?: { label: string; onClick(): void };
}

export interface ReadingPaneViewProps {
  catalogNavigation?: CatalogNavigation;
  prompt: Prompt;
  categoryName: string;
  /** Current variable values (selectVariableValues). */
  values: Record<string, string>;
  /** What 채워서 복사 copies (getFilledText). */
  filledText: string;
  tab: ReadingPaneTab;
  resumeField?: string;
  onTabChange(tab: ReadingPaneTab): void;
  /** settings.hideAfterCopy */
  hideAfterCopy: boolean;
  onHideAfterCopyChange(value: boolean): void;
  /** Reference time for `11분 전`; defaults to now. */
  now?: number;
  /** The 'detail' toast (copy result), shown above the footer. */
  toast?: DetailNotice | null;
  readClipboard?: () => Promise<string>;
  onClipboardProblem?(problem: ClipboardProblem): void;
  onToggleFavorite(): void;
  onHistory?(): void;
  onEdit(): void;
  onFocusVariable(name: string): void;
  onChangeValue(name: string, value: string): void;
  onResetValues(): void;
  onCopy(): void;
  onCopyEmpty?(): void;
  onCopyRaw(): void;
  onDismissToast?(): void;
}

/** `24회 사용 · 11분 전`, or `아직 사용 안 함`. */
export function usageSummary(prompt: Prompt, now?: number): string {
  if (prompt.lastUsedAt !== null) {
    return `${formatCount(prompt.useCount)} · ${formatRelativeTime(prompt.lastUsedAt, now)}`;
  }
  return prompt.useCount > 0 ? formatCount(prompt.useCount) : t("아직 사용 안 함");
}

/** Length in characters (code points), like the status bar's `N자`. */
export function charCount(text: string): number {
  return Array.from(text).length;
}

function fillField(panel: HTMLElement, name?: string): HTMLElement | undefined {
  const fields = Array.from(panel.querySelectorAll<HTMLElement>('[data-variable-field]'));
  return fields.find((field) => field.dataset.variableField === name) ?? fields[0];
}

export function ReadingPaneView({
  catalogNavigation,
  prompt,
  categoryName,
  values,
  filledText,
  tab,
  resumeField,
  onTabChange,
  hideAfterCopy,
  onHideAfterCopyChange,
  now,
  toast,
  readClipboard,
  onClipboardProblem,
  onToggleFavorite,
  onHistory,
  onEdit,
  onFocusVariable,
  onChangeValue,
  onResetValues,
  onCopy,
  onCopyEmpty,
  onCopyRaw,
  onDismissToast,
}: ReadingPaneViewProps) {
  useLocale();
  const ids = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef<{ field?: string } | null>(null);
  const previousPanel = useRef<{ promptId: string; tab: ReadingPaneTab } | null>(null);
  const [markdown, setMarkdown] = useState(false);
  const prefix = `${ids}pane`;
  const specs = useMemo(() => syncVariableSpecs(prompt.template, prompt.variables), [prompt.template, prompt.variables]);
  const missing = useMemo(() => emptyVariables(prompt.template, values), [prompt.template, values]);
  const resultLength = tab === 'result' ? charCount(filledText) : 0;
  const canReset = specs.some(spec => Boolean(values[spec.name]));
  const meta = [categoryName, prompt.tags.map((tag) => `#${tag}`).join(' '), usageSummary(prompt, now)].filter(Boolean);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const changedPrompt = previousPanel.current?.promptId !== prompt.id;
    if (!changedPrompt && previousPanel.current?.tab === tab) return;
    previousPanel.current = { promptId: prompt.id, tab };
    body.scrollTop = 0;
    const openedFromPane = focusOnOpen.current;
    focusOnOpen.current = null;
    if (!openedFromPane) return;
    const field = openedFromPane?.field ?? resumeField;
    const target = tab === 'fill' ? fillField(body, field) : undefined;
    (target ?? body).focus({ preventScroll: field === undefined || !target });
  }, [prompt.id, tab, resumeField]);

  function openTab(nextTab: ReadingPaneTab, field?: string) {
    focusOnOpen.current = { field };
    onTabChange(nextTab);
  }

  return (
    <article className="pb-pane" aria-labelledby={`${ids}-title`}>
      <header className="pb-pane__header">
        <div className="pb-pane__title-row">
          {/* tabIndex -1: focus can be put here when the control that had it is gone. */}
          <h2 id={`${ids}-title`} className="pb-pane__title" title={prompt.title} tabIndex={-1}>
            {prompt.title}
          </h2>
          <IconButton
            icon="star"
            label={t("즐겨찾기")}
            tooltip={t("즐겨찾기 ({0})", SHORTCUTS.favorite)}
            size="sm"
            filled={prompt.favorite}
            tone={prompt.favorite ? 'star' : 'default'}
            pressed={prompt.favorite}
            onClick={onToggleFavorite}
          />
          {onHistory && <Button size="sm" variant="subtle" onClick={onHistory}>{t("기록")}</Button>}
          <Button size="sm" className="pb-pane__edit" title={t("편집 ({0})", SHORTCUTS.edit)} onClick={onEdit}>{t("편집")}</Button>
        </div>
        <div className="pb-pane__meta">{meta.join(' · ')}</div>
      </header>

      <TabList
        aria-label={t("보기")}
        idPrefix={prefix}
        tabs={specs.length ? READING_PANE_TABS : READING_PANE_TABS.filter(item => item.id !== 'fill')}
        value={tab}
        onChange={(id) => onTabChange(id as ReadingPaneTab)}
        className="pb-pane__tabs"
      />

      <div
        {...tabPanelProps(prefix, tab)}
        ref={bodyRef}
        className="pb-pane__body"
        onFocus={(event) => {
          if (tab === 'fill' && resumeField !== undefined && event.target === event.currentTarget &&
            !event.currentTarget.contains(event.relatedTarget)) {
            fillField(event.currentTarget, resumeField)?.focus();
          }
        }}
      >
        {tab === 'overview' && (
          <PromptOverview prompt={prompt} specs={specs} catalogNavigation={catalogNavigation} />
        )}
        {tab === 'fill' &&
          (specs.length > 0 ? (
            <>
              <details className="pb-pane__preview" open key={`preview-${prompt.id}`}>
                <summary>{t("프롬프트 미리보기")}</summary>
                <TemplatePreview template={prompt.template} values={values} compact />
              </details>
              <VariableForm
                key={prompt.id}
                specs={specs}
                values={values}
                onFocusField={onFocusVariable}
                onChange={onChangeValue}
                readClipboard={readClipboard}
                onClipboardProblem={onClipboardProblem}
              />
              <div className="pb-pane__form-actions">
                <span className="pb-pane__badge" role="status">{t("입력 {0}/{1}", specs.length - missing.length, specs.length)}</span>
                {missing.length > 0 && <Button variant="subtle" size="sm" onClick={() => {
                  if (bodyRef.current) fillField(bodyRef.current, missing[0])?.focus();
                }}>{t("빈 항목으로")}</Button>}
                <Button variant="subtle" size="sm" disabled={!canReset} onClick={onResetValues}>{t("입력 모두 지우기")}</Button>
              </div>
            </>
          ) : (
            <>
              <TemplatePreview template={prompt.template} />
              <p className="pb-pane__hint">{t("변수가 없는 프롬프트예요. 그대로 복사돼요.")}</p>
            </>
          ))}
        {tab === 'template' && <TemplatePreview template={prompt.template} />}
        {tab === 'result' && (
          <>
            {missing.length > 0 && (
              <p className="pb-pane__warning">
                <Icon name="warning" size={12} />
                <span>{t("채우지 않은 변수:")}</span>
                {missing.map(name => <Button key={name} size="sm" className="pb-pane__missing-chip"
                  onClick={() => openTab('fill', name)}>{name}</Button>)}
              </p>
            )}
            <Button size="sm" className="pb-pane__result-toggle" aria-pressed={markdown} onClick={() => setMarkdown(!markdown)}>
              {markdown ? t("원문 보기") : t("마크다운 보기")}
            </Button>
            {markdown ? <MarkdownPreview text={filledText} /> : <pre className="pb-pane__result pb-selectable">{filledText}</pre>}
            <p className="pb-pane__hint pb-pane__result-counts">
              <span>{t("{0}자", formatNumber(resultLength))}</span>
              <span>{t("약 {0} 토큰 (추정)", formatNumber(estimateTokens(filledText)))}</span>
              {usesClipboard(prompt.template) && <span className="pb-pane__badge">{t("미리보기 기준")}</span>}
            </p>
          </>
        )}
      </div>

      {toast && (
        <div className="pb-pane__toast">
          <InfoBar severity={toast.severity} title={toast.title} message={toast.message} onClose={onDismissToast}
            action={toast.action && <Button size="sm" onClick={toast.action.onClick}>{toast.action.label}</Button>} />
        </div>
      )}

      <footer className="pb-pane__footer">
        <SplitButton
          label={t("채워서 복사")}
          title={t("채워서 복사 ({0})", SHORTCUTS.copy)}
          aria-keyshortcuts="Control+Enter"
          onClick={onCopy}
          menuLabel={t("복사 옵션")}
          items={[
            { id: 'copy-raw', label: t("그대로 복사"), shortcut: SHORTCUTS.copyRaw, onSelect: onCopyRaw },
            ...(missing.length && onCopyEmpty ? [{ id: 'copy-empty', label: t("빈 값 그대로 복사"), onSelect: onCopyEmpty }] : []),
          ]}
        />
        <span className="pb-pane__shortcut" aria-hidden="true">
          {SHORTCUTS.copy}
        </span>
        <Checkbox
          className="pb-pane__hide"
          label={t("복사 후 창 숨기기")}
          title={t("복사하고 나면 라이브러리 창을 트레이로 숨겨요")}
          checked={hideAfterCopy}
          onChange={onHideAfterCopyChange}
        />
      </footer>
    </article>
  );
}

/** Shown when no prompt is selected. */
export function ReadingPaneEmpty() {
  useLocale();
  return (
    <div className="pb-pane pb-pane--empty">
      <p className="pb-pane__empty-text">{t("프롬프트를 선택하면 설명과 내용을 확인할 수 있어요.")}</p>
    </div>
  );
}
