import { t, useLocale } from '../../lib/i18n';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { readClipboard } from '../../lib/api';
import { formatNumber } from '../../lib/format';
import type { Prompt, VariableSpec } from '../../lib/types';
import { useActions } from '../store';
import { ClipboardGlyph } from './icons';
import { charCount, cx, fieldSpecs, isBlank, previewParts, selectChoices } from './quickModel';

export interface QuickFillPaneProps {
  prompt: Prompt;
  categoryName: string;
  values: Record<string, string>;
  /** Values come from an earlier use (stored), not only defaults. */
  restored: boolean;
  autoPaste: boolean;
  targetTitle: string;
  busy: boolean;
  /** Bumped (with this prompt's id) to move the focus to the first field. */
  focusRequest: { promptId: string; tick: number } | null;
  onPaste(): void;
  onCopy(allowEmpty?: boolean): void;
}

/** Right pane: header, stacked variable fields, live 완성본 preview, paste/copy actions. */
export function QuickFillPane({
  prompt,
  categoryName,
  values,
  restored,
  autoPaste,
  targetTitle,
  busy,
  focusRequest,
  onPaste,
  onCopy,
}: QuickFillPaneProps) {
  useLocale();
  const specs = fieldSpecs(prompt);
  const fieldIdPrefix = useId();
  const fieldsRef = useRef<HTMLDivElement>(null);
  const [multilineFocused, setMultilineFocused] = useState(false);
  const fields = specs.map((spec, index) => ({ spec, id: `${fieldIdPrefix}-${index}`, value: values[spec.name] ?? '' }));
  const missingFields = fields.filter(({ value }) => isBlank(value));
  const parts = previewParts(prompt.template, values);
  const text = parts.map((part) => part.text).join('');

  useEffect(() => {
    if (!focusRequest || focusRequest.promptId !== prompt.id) return;
    const field = fieldsRef.current?.querySelector<HTMLElement>('[data-quick-field][data-empty="true"]')
      ?? fieldsRef.current?.querySelector<HTMLElement>('[data-quick-field]');
    field?.focus();
  }, [focusRequest, prompt.id]);

  const meta = [categoryName, specs.length ? t("변수 {0}", specs.length) : t("변수 없음")].filter(Boolean).join(' · ');

  return (
    <div className="pb-quick__fill">
      <div className="pb-quick__fill-content">
        <div className="pb-quick__fill-header">
          <h1 className="pb-quick__fill-title" title={prompt.title}>{prompt.title}</h1>
          <div className="pb-quick__fill-details">
            <span className="pb-quick__muted pb-quick__fill-meta" title={meta}>{meta}</span>
            {restored && <span className="pb-quick__muted pb-quick__fill-restored">{t("지난 값 불러옴")}</span>}
          </div>
        </div>

        {specs.length > 0 && (
          <div ref={fieldsRef} className="pb-quick__fields" role="group" aria-label={t("변수")}
            onFocus={event => setMultilineFocused(event.target instanceof HTMLTextAreaElement)}
            onBlur={() => setMultilineFocused(false)}>
            {fields.map(({ spec, id, value }, index) => (
              <QuickField
                key={`${prompt.id}\u0000${spec.name}`}
                id={id}
                promptId={prompt.id}
                spec={spec}
                value={value}
                autoPaste={autoPaste}
                tabOrder={10 + index}
              />
            ))}
          </div>
        )}

        <div className="pb-quick__preview">
          <div className="pb-quick__preview-header">
            <span>{t("완성본 미리보기")}</span>
            {missingFields.length > 0 && <span className="pb-quick__preview-missing">{t("빈 변수")}{' '}{missingFields.length}</span>}
            <span className="pb-quick__preview-count">{t("{0}자", formatNumber(charCount(text)))}</span>
          </div>
          {missingFields.length > 0 && (
            <div className="pb-quick__missing-fields" role="group" aria-label={t("빈 변수")}>
              {missingFields.map(({ spec, id }) => (
                <button
                  key={id}
                  type="button"
                  className="pb-quick__missing-field"
                  aria-label={t("비어 있는 변수: {0}", spec.name)}
                  aria-controls={id}
                  data-quick-tab="149"
                  onClick={() => document.getElementById(id)?.focus()}
                >
                  {spec.name}
                </button>
              ))}
            </div>
          )}
          <div className="pb-quick__preview-body" aria-label={t("완성본 미리보기")} role="document" tabIndex={0} data-quick-tab="150">
            {parts.map((part, index) => part.kind === 'text' ? (
              <Fragment key={index}>{part.text}</Fragment>
            ) : (
              <mark key={index} className="pb-quick__mark" data-variable={part.name}>{part.text}</mark>
            ))}
          </div>
        </div>
      </div>
      <div className="pb-quick__actions">
        <button
          type="button"
          className="pb-quick__button pb-quick__button--accent"
          onClick={() => {
            if (missingFields.length) document.getElementById(missingFields[0].id)?.focus();
            else onPaste();
          }}
          disabled={busy}
          data-quick-tab="100"
        >
          {autoPaste ? t("붙여넣기") : t("복사하고 닫기")}
          <span className="pb-quick__button-key">{multilineFocused ? 'Ctrl+Enter' : 'Enter'}</span>
        </button>
        <button type="button" className="pb-quick__button" onClick={() => onCopy(missingFields.length > 0)} disabled={busy} data-quick-tab="101">
          {missingFields.length ? t("빈 값 그대로 복사") : t("복사만")}
          {!missingFields.length && <span className="pb-quick__button-key">Ctrl+C</span>}
        </button>
        <span className="pb-quick__target" title={targetTitle}>
          {!targetTitle ? t("붙여넣을 곳: 없음 · 클립보드에 복사") : autoPaste ? t("붙여넣을 곳: {0}", targetTitle) : t("자동 붙여넣기 꺼짐 · 클립보드에만 복사해요")}
        </span>
      </div>
    </div>
  );
}

interface QuickFieldProps {
  id: string;
  promptId: string;
  spec: VariableSpec;
  value: string;
  autoPaste: boolean;
  tabOrder: number;
}

/** One field with a wrapping label above its control and a clipboard action for multiline text. */
function QuickField({ id, promptId, spec, value, autoPaste, tabOrder }: QuickFieldProps) {
  useLocale();
  const actions = useActions();
  const [reading, setReading] = useState(false);
  const pending = useRef<{ value: string } | null>(null);
  const mounted = useRef(true);
  const empty = isBlank(value);
  function cancelRead() {
    pending.current = null;
    if (mounted.current) setReading(false);
  }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; pending.current = null; };
  }, []);
  useLayoutEffect(() => {
    if (pending.current && (pending.current.value !== value || spec.kind !== 'multiline')) cancelRead();
  }, [value, spec.kind]);
  const change = (next: string) => {
    cancelRead();
    actions.setVariableValue(promptId, spec.name, next);
  };
  const common = {
    id,
    'data-quick-field': '',
    'data-quick-tab': String(tabOrder),
    'data-empty': empty ? 'true' : undefined,
    'aria-invalid': empty ? true : undefined,
    'aria-describedby': empty ? `${id}-empty` : undefined,
  } as const;

  async function pasteClipboard() {
    if (pending.current) return;
    const request = { value };
    const context = actions.getPromptContext();
    pending.current = request;
    setReading(true);
    const focusBeforeRead = document.activeElement;
    const current = () => mounted.current && pending.current === request && actions.getPromptContext() === context;
    try {
      const text = await readClipboard();
      if (!current()) return;
      if (text) actions.setVariableValue(promptId, spec.name, text);
      else actions.showToast({ severity: 'caution', title: t("클립보드가 비어 있어요"), placement: 'global' });
    } catch (error) {
      if (current()) actions.showToast({
        severity: 'critical',
        title: t("붙여넣지 못했어요"),
        message: error instanceof Error && error.message ? error.message : t("클립보드를 읽을 수 없어요."),
        placement: 'global',
      });
    } finally {
      if (current()) {
        cancelRead();
        if (document.activeElement === focusBeforeRead) document.getElementById(id)?.focus();
      }
    }
  }

  let control: ReactNode;
  if (spec.kind === 'select') {
    control = (
      <select {...common} className="pb-quick__input pb-quick__select" value={value} onChange={(e) => change(e.currentTarget.value)}>
        {selectChoices(spec, value).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  } else if (spec.kind === 'multiline') {
    control = (
      <span className="pb-quick__multiline">
        <textarea
          {...common}
          className="pb-quick__input pb-quick__textarea"
          rows={3}
          value={value}
          placeholder={spec.description || (autoPaste ? t("여러 줄 · Ctrl+Enter로 붙여넣기") : t("Ctrl+Enter로 복사"))}
          spellCheck={false}
          onChange={(e) => change(e.currentTarget.value)}
        />
        <button
          type="button"
          className="pb-quick__clip"
          data-quick-field=""
          data-quick-tab={tabOrder + 0.5}
          aria-label={t("{0}에 클립보드 붙여넣기", spec.name)}
          title={t("클립보드 내용으로 채우기")}
          aria-disabled={reading}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void pasteClipboard()}
        >
          <ClipboardGlyph />{t("붙여넣기")}</button>
      </span>
    );
  } else {
    control = (
      <input
        {...common}
        type="text"
        className="pb-quick__input"
        value={value}
        placeholder={spec.description}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => change(e.currentTarget.value)}
      />
    );
  }

  return (
    <div className={cx('pb-quick__field', spec.kind === 'multiline' && 'pb-quick__field--multiline')}>
      <label htmlFor={id} className="pb-quick__label" title={spec.name}>
        {spec.name}
      </label>
      {control}
      {empty && (
        <span id={`${id}-empty`} className="pb-quick__sr-only">{t("비어 있어요")}</span>
      )}
    </div>
  );
}
