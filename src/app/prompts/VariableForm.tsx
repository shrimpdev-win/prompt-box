import { t, useLocale } from '../../lib/i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { VariableSpec } from '../../lib/types';
import { Button, Select, TextArea, TextBox } from '../../ui';
import './VariableForm.css';

export interface ClipboardProblem {
  title: string;
  message?: string;
}

export interface VariableFormProps {
  /** Compact surfaces can use shorter controls without squeezing the field labels. */
  multilineRows?: number;
  specs: readonly VariableSpec[];
  /** Current value per variable name (missing = empty). */
  values: Record<string, string>;
  onChange(name: string, value: string): void;
  onFocusField?(name: string): void;
  /** Enables 붙여넣기 on multi-line fields; the clipboard text replaces the value. */
  readClipboard?: () => Promise<string>;
  /** Called when the clipboard is empty or cannot be read. */
  onClipboardProblem?(problem: ClipboardProblem): void;
}

/**
 * The 채우기 fields, with wrapping labels above the full-width controls: text → TextBox, select →
 * Select, multiline → monospace TextArea with 붙여넣기 under its label.
 */
export function VariableForm({
  multilineRows = 4,
  specs,
  values,
  onChange,
  onFocusField,
  readClipboard,
  onClipboardProblem,
}: VariableFormProps) {
  useLocale();
  const [pasting, setPasting] = useState<ReadonlySet<string>>(new Set());
  const pending = useRef(new Map<string, { value: string }>());
  const mounted = useRef(true);
  const latest = useRef({ specs, values, onChange, onClipboardProblem });

  function cancel(name: string) {
    if (!pending.current.delete(name)) return;
    if (mounted.current) setPasting(new Set(pending.current.keys()));
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current.clear();
    };
  }, []);

  useLayoutEffect(() => {
    latest.current = { specs, values, onChange, onClipboardProblem };
    for (const [name, request] of pending.current) {
      if ((values[name] ?? '') !== request.value || !specs.some((spec) => spec.name === name && spec.kind === 'multiline')) {
        cancel(name);
      }
    }
  }, [specs, values, onChange, onClipboardProblem]);

  async function paste(name: string, read: () => Promise<string>) {
    if (pending.current.has(name)) return;
    const request = { value: latest.current.values[name] ?? '' };
    pending.current.set(name, request);
    setPasting(new Set(pending.current.keys()));
    const current = () => mounted.current && pending.current.get(name) === request;
    try {
      const text = await read();
      if (!current()) return;
      if (text) latest.current.onChange(name, text);
      else latest.current.onClipboardProblem?.({ title: t("클립보드가 비어 있어요") });
    } catch (error) {
      if (current()) latest.current.onClipboardProblem?.({ title: t("붙여넣지 못했어요"), message: errorText(error) ?? t("클립보드를 읽을 수 없어요.") });
    } finally {
      if (current()) cancel(name);
    }
  }

  return (
    <div className="pb-variable-form">
      {specs.map((spec) => {
        const value = values[spec.name] ?? '';
        const change = (next: string) => {
          cancel(spec.name);
          onChange(spec.name, next);
        };
        const focusProps = {
          'data-variable-field': spec.name,
          onFocus: () => onFocusField?.(spec.name),
        };
        if (spec.kind === 'multiline') {
          return (
            <div key={spec.name} className="pb-variable-form__field pb-variable-form__field--wide">
              <TextArea
                {...focusProps}
                label={spec.name}
                labelPosition="top"
                value={value}
                onChange={change}
                placeholder={spec.description}
                rows={multilineRows}
                labelAction={
                  readClipboard && (
                    <Button
                      variant="subtle"
                      size="sm"
                      className="pb-variable-form__paste"
                      aria-label={t("{0} 클립보드에서 붙여넣기", spec.name)}
                      disabled={pasting.has(spec.name)}
                      onClick={() => void paste(spec.name, readClipboard)}
                    >{t("붙여넣기")}</Button>
                  )
                }
              />
            </div>
          );
        }
        if (spec.kind === 'select') {
          return (
            <div key={spec.name} className="pb-variable-form__field">
              <Select
                controlProps={focusProps}
                label={spec.name}
                labelPosition="top"
                value={value}
                options={selectOptions(spec, value)}
                onChange={change}
              />
            </div>
          );
        }
        return (
          <div key={spec.name} className="pb-variable-form__field">
            <TextBox
              {...focusProps}
              label={spec.name}
              labelPosition="top"
              value={value}
              onChange={change}
              placeholder={spec.description}
            />
          </div>
        );
      })}
    </div>
  );
}

/** Preserve the actual filled value and let the user clear or replace a stale choice. */
function selectOptions(spec: VariableSpec, value: string): { value: string; label: string }[] {
  const options = [{ value: '', label: spec.description || t("선택하세요") }];
  if (value && !spec.options.includes(value)) {
    options.push({ value, label: t("{0} (삭제된 선택지)", value) });
  }
  return options.concat(spec.options.filter(Boolean).map((option) => ({ value: option, label: option })));
}

function errorText(error: unknown): string | undefined {
  if (typeof error === 'string') return error || undefined;
  if (error instanceof Error) return error.message || undefined;
  return undefined;
}
