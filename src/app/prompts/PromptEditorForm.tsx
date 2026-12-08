import { t, useLocale } from '../../lib/i18n';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Category, VariableKind, VariableSpec } from '../../lib/types';
import { Button, Select, Tag, TextBox, VariableChip } from '../../ui';
import { fillTemplate, previewSystemValues } from '../../lib/template';
import { TemplateEditor } from './TemplateEditor';
import {
  TEXT_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  VARIABLE_KIND_OPTIONS,
  commitTagInput,
  finalizeSpec,
  renameVariable,
  optionsTextOf,
  removeTag,
  setTagInput,
  setTemplate,
  setVariableOptionsText,
  updateVariable,
  type DraftErrors,
  type PromptDraft,
} from './editorModel';
import './PromptEditorForm.css';

export type DraftUpdate = (update: (draft: PromptDraft) => PromptDraft) => void;

export interface PromptEditorFormProps {
  draft: PromptDraft;
  /** Receives an updater (a `setState` setter fits). */
  onChange: DraftUpdate;
  categories: readonly Category[];
  errors: DraftErrors;
  submitted?: boolean;
  onRenamePending?(pending: boolean): void;
  /** Ctrl+Enter anywhere in the form. */
  onSubmit?(): void;
}

function toKind(value: string): VariableKind {
  return VARIABLE_KIND_OPTIONS.find((option) => option.value === value)?.value ?? 'text';
}

/** Fields of the prompt editor (controlled; validation comes in through `errors`). */
export function PromptEditorForm({ draft, onChange, categories, errors, submitted = false, onRenamePending, onSubmit }: PromptEditorFormProps) {
  useLocale();
  const [preview, setPreview] = useState(false);
  const ids = useId();
  const [renameFor, setRenameFor] = useState<string | null>(null);
  const renamePending = draft.variables.some(variable => variable.name === renameFor);
  useLayoutEffect(() => {
    onRenamePending?.(renamePending);
    if (!renamePending) setRenameFor(null);
  }, [onRenamePending, renamePending]);
  // Required-field messages wait until the field was used, so a fresh form is not all red.
  const [touched, setTouched] = useState({ title: false, template: false });
  const touch = (field: 'title' | 'template') =>
    setTouched((current) => (current[field] ? current : { ...current, [field]: true }));

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.key === 'Enter' || event.code === 'KeyS' || event.key.toLowerCase() === 's') || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) onSubmit?.();
  }

  function handleTagKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.nativeEvent.isComposing) return;
    // Enter in the tag box turns the text into a tag and never submits the dialog.
    event.preventDefault();
    event.stopPropagation();
    onChange(commitTagInput);
  }

  const categoryOptions = categories.map((category) => ({ value: category.id, label: category.name }));
  const hasCategory = categoryOptions.some(({ value }) => value === draft.categoryId);
  if (!hasCategory) categoryOptions.unshift({ value: '', label: t("카테고리를 고르세요.") });
  const categoryControl = {
    'data-invalid': errors.categoryId ? 'true' : undefined,
    'aria-invalid': !!errors.categoryId,
    'aria-describedby': errors.categoryId ? `${ids}-category-error` : undefined,
  };
  const hasExtra = !!(draft.description || draft.tags.length || draft.tagInput || draft.usageNote ||
    errors.description || errors.tags || errors.usageNote);
  const extraRef = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    if (hasExtra && extraRef.current) extraRef.current.open = true;
  }, [hasExtra]);
  // "Required" waits until the field was used; a limit problem (the field has text) shows right away.
  const titleError = submitted || touched.title || draft.title.trim() ? errors.title : undefined;
  const templateError = submitted || touched.template || draft.template.trim() ? errors.template : undefined;

  return (
    <div className="pb-prompt-editor" onKeyDown={handleKeyDown}>
      <TextBox
        label={t("제목")}
        value={draft.title}
        placeholder={t("예: 코드 리뷰")}
        required
        data-autofocus
        maxLength={TITLE_MAX_LENGTH * 2}
        error={titleError}
        onChange={(title) => {
          touch('title');
          onChange((d) => ({ ...d, title }));
        }}
        onBlur={() => touch('title')}
      />
      <div className="pb-prompt-editor__category">
        <Select
          label={t("카테고리")}
          value={hasCategory ? draft.categoryId : ''}
          controlProps={categoryControl}
          options={categoryOptions}
          onChange={(categoryId) => onChange((d) => ({ ...d, categoryId }))}
        />
        {errors.categoryId && (
          <p id={`${ids}-category-error`} className="pb-prompt-editor__error" role="alert">
            {errors.categoryId}
          </p>
        )}
      </div>
      <div className="pb-prompt-editor__template">
        <div className="pb-prompt-editor__workspace" data-preview={preview}>
          <div className="pb-prompt-editor__source">
            <Button
              className="pb-prompt-editor__preview-toggle"
              variant="subtle"
              size="sm"
              aria-expanded={preview}
              aria-controls={`${ids}-preview`}
              onClick={() => setPreview((p) => !p)}
            >{t("채운 결과 미리보기")}</Button>
            <TemplateEditor
              value={draft.template}
              names={draft.variables.map((v) => v.name)}
              error={templateError}
              onChange={(template) => {
                touch('template');
                onChange((d) => setTemplate(d, template));
              }}
              onBlur={() => touch('template')}
            />
          </div>
          <section hidden={!preview} id={`${ids}-preview`} aria-label={t("채운 결과 미리보기")} className="pb-editor-preview">
            {preview && <>
              <p>{t("변수 기본값과 시스템 변수로 채운 결과예요.")}</p>
              <pre tabIndex={0}>{fillTemplate(draft.template, Object.fromEntries(draft.variables.map((v) => [v.name, finalizeSpec(v).defaultValue])), previewSystemValues())}</pre>
            </>}
          </section>
        </div>
        {draft.variables.length > 0 && (
          <div className="pb-prompt-editor__detected" aria-label={t("감지된 변수")}>
            <span className="pb-prompt-editor__detected-label">{t("감지된 변수")}</span>
            {draft.variables.map((spec) => (
              <VariableChip key={spec.name} name={spec.name} wrap />
            ))}
          </div>
        )}
      </div>

      <details ref={extraRef} className="pb-prompt-editor__extra">
        <summary>{t("추가 설정")}</summary>
        <div className="pb-prompt-editor__extra-fields">
          <TextBox
            label={t("한 줄 설명")}
            value={draft.description}
            placeholder={t("안내 탭과 읽기 창에서 보여요")}
            maxLength={TEXT_MAX_LENGTH * 2}
            error={errors.description}
            onChange={(description) => onChange((d) => ({ ...d, description }))}
          />
          <div className="pb-prompt-editor__tags">
            <TextBox
              label={t("태그")}
              value={draft.tagInput}
              placeholder={t("쉼표(,)로 구분해 입력")}
              maxLength={TEXT_MAX_LENGTH * 2}
              error={errors.tags}
              onChange={(text) => onChange((d) => setTagInput(d, text))}
              onKeyDown={handleTagKeyDown}
              onBlur={() => onChange(commitTagInput)}
            />
            {draft.tags.length > 0 && (
              <ul className="pb-prompt-editor__tag-list" aria-label={t("태그 목록")}>
                {draft.tags.map((tag) => (
                  <li key={tag} className="pb-prompt-editor__tag-item">
                    <Tag onRemove={() => onChange((d) => removeTag(d, tag))}>{tag}</Tag>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <TextBox
            label={t("언제 쓰나요")}
            value={draft.usageNote}
            placeholder={t("예: PR 올리기 전 셀프 리뷰, 처음 보는 코드를 파악할 때")}
            maxLength={TEXT_MAX_LENGTH * 2}
            error={errors.usageNote}
            onChange={(usageNote) => onChange((d) => ({ ...d, usageNote }))}
          />
        </div>
      </details>

      {draft.variables.length > 0 && (
        <section className="pb-prompt-editor__variables" aria-labelledby={`${ids}-variables`}>
          <h3 id={`${ids}-variables`} className="pb-prompt-editor__section-title">{t("변수 설정")}</h3>
          <table className="pb-variable-table">
            <colgroup>
              <col className="pb-variable-table__col-name" />
              <col className="pb-variable-table__col-kind" />
              <col />
              <col />
              <col />
              <col className="pb-variable-table__col-remember" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">{t("변수")}</th>
                <th scope="col">{t("형식")}</th>
                <th scope="col">{t("선택지")}</th>
                <th scope="col">{t("기본값")}</th>
                <th scope="col">{t("입력 힌트")}</th>
                <th scope="col">{t("마지막 입력 기억")}</th>
              </tr>
            </thead>
            <tbody>
              {draft.variables.map((spec) => (
                <VariableSettingsRow
                  key={spec.name}
                  spec={spec}
                  draft={draft}
                  renameFor={renameFor}
                  setRenameFor={setRenameFor}
                  optionsText={optionsTextOf(draft, spec)}
                  optionsError={errors.options[spec.name]}
                  defaultError={errors.defaults[spec.name]}
                  hintError={errors.hints[spec.name]}
                  onChange={onChange}
                />
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

interface VariableSettingsRowProps {
  spec: VariableSpec;
  draft: PromptDraft;
  renameFor: string | null;
  setRenameFor(name: string | null): void;
  optionsText: string;
  optionsError?: string;
  defaultError?: string;
  hintError?: string;
  onChange: DraftUpdate;
}

function VariableSettingsRow({ spec, draft, renameFor, setRenameFor, optionsText, optionsError, defaultError, hintError, onChange }: VariableSettingsRowProps) {
  useLocale();
  const { name } = spec;
  const isSelect = spec.kind === 'select';
  const [newName, setNewName] = useState(name);
  const [renameError, setRenameError] = useState('');
  function applyRename() {
    if (newName.trim() !== name && renameVariable(draft, name, newName) === draft) {
      setRenameError(t("다른 변수와 겹치지 않는 유효한 이름을 입력하세요."));
      return;
    }
    onChange((current) => renameVariable(current, name, newName));
    setRenameFor(null);
  }
  return (
    <tr>
      <th scope="row" className="pb-variable-table__name">
        {/* Long names such as `대상 독자의 수준` wrap inside the 112px column instead of running under 형식. */}
        <VariableChip name={name} wrap />
        {renameFor !== name ? (
          <Button size="sm" variant="subtle" disabled={renameFor !== null}
            onClick={() => { setRenameFor(name); setNewName(name); setRenameError(''); }}>
            {t("이름 바꾸기")}
          </Button>
        ) : (
          <>
            <TextBox aria-label={t("새 변수 이름")} value={newName} data-pending-rename autoFocus
              hint={t("이름 변경을 적용하거나 취소한 뒤 저장하세요.")}
              onFocus={event => event.currentTarget.select()} error={renameError}
              onChange={value => { setNewName(value); setRenameError(''); }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Enter' || event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.key === 'Enter') applyRename();
                  else setRenameFor(null);
                }
              }} />
            <Button size="sm" onClick={applyRename}>{t("적용")}</Button>
            <Button size="sm" variant="subtle" onClick={() => setRenameFor(null)}>{t("취소")}</Button>
          </>
        )}
      </th>
      <td>
        <Select
          aria-label={t("{0} 형식", name)}
          value={spec.kind}
          options={VARIABLE_KIND_OPTIONS}
          onChange={(kind) => onChange((d) => updateVariable(d, name, { kind: toKind(kind) }))}
        />
      </td>
      <td>
        {isSelect ? (
          <TextBox
            aria-label={t("{0} 선택지", name)}
            value={optionsText}
            placeholder={t("쉼표(,)로 구분")}
            error={optionsError}
            onChange={(text) => onChange((d) => setVariableOptionsText(d, name, text))}
          />
        ) : (
          <span className="pb-variable-table__none" aria-hidden="true">
            —
          </span>
        )}
      </td>
      <td>
        {isSelect ? (
          <Select
            aria-label={t("{0} 기본값", name)}
            value={spec.options.includes(spec.defaultValue) ? spec.defaultValue : ''}
            options={[
              { value: '', label: t("없음") },
              ...spec.options.map((option) => ({ value: option, label: option })),
            ]}
            onChange={(defaultValue) => onChange((d) => updateVariable(d, name, { defaultValue }))}
          />
        ) : (
          <TextBox
            aria-label={t("{0} 기본값", name)}
            value={spec.defaultValue}
            maxLength={TEXT_MAX_LENGTH * 2}
            error={defaultError}
            onChange={(defaultValue) => onChange((d) => updateVariable(d, name, { defaultValue }))}
          />
        )}
      </td>
      <td>
        <TextBox
          aria-label={t("{0} 입력 힌트", name)}
          value={spec.description}
          placeholder={t("입력란 안내 문구")}
          maxLength={TEXT_MAX_LENGTH * 2}
          error={hintError}
          onChange={(description) => onChange((d) => updateVariable(d, name, { description }))}
        />
      </td>
      <td className="pb-variable-table__remember">
        <input
          type="checkbox"
          className="pb-checkbox__input"
          aria-label={t("{0} 마지막 입력 기억", name)}
          checked={spec.rememberLastInput !== false}
          onChange={(event) => {
            const checked = event.currentTarget.checked;
            onChange((d) => updateVariable(d, name, { rememberLastInput: checked ? undefined : false }));
          }}
        />
      </td>
    </tr>
  );
}
