import { t, useLocale } from '../../lib/i18n';
import { Fragment, useMemo } from 'react';
import { emptyVariables, segmentTemplate } from '../../lib/template';
import { VariableChip } from '../../ui';
import './TemplatePreview.css';

export interface TemplatePreviewProps {
  template: string;
  /** Current values; chips of variables whose value is empty get the `empty` look. Omit for plain chips. */
  values?: Record<string, string>;
  /** Short scrolling box (the 채우기 tab's collapsible preview below the fields). */
  compact?: boolean;
}

/** The template as read-only text with line breaks kept and each `{{variable}}` drawn as a chip. */
export function TemplatePreview({ template, values, compact = false }: TemplatePreviewProps) {
  useLocale();
  const segments = useMemo(() => segmentTemplate(template), [template]);
  const empty = useMemo(
    () => (values ? new Set(emptyVariables(template, values)) : null),
    [template, values],
  );
  return (
    <div role="document" aria-label={t("템플릿 미리보기")} tabIndex={0} className={compact ? 'pb-template-preview pb-template-preview--compact pb-selectable' : 'pb-template-preview pb-selectable'}>
      {segments.map((segment, index) => {
        if (segment.kind === 'text') return <Fragment key={index}>{segment.text}</Fragment>;
        // A system variable (`{{@오늘}}`) is filled by the app, so it is never an empty field.
        const isEmpty = segment.kind === 'var' && empty !== null && empty.has(segment.name);
        return (
          <span
            key={index}
            className="pb-template-preview__variable"
            data-variable={segment.name}
            data-empty={isEmpty ? 'true' : undefined}
          >
            <VariableChip name={segment.name} empty={isEmpty} />
          </span>
        );
      })}
    </div>
  );
}
