import { t, useLocale } from '../../lib/i18n';
import { formatNumber } from '../../lib/format';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ALL_SYSTEM_VARIABLE_NAMES, getSystemVariables, isSystemVariable } from '../../lib/template';
import { Button, TextArea } from '../../ui';

/** What follows a suggestion: what a system variable becomes, or that the name is new. */
function completionNote(name: string, names: readonly string[], systems: ReturnType<typeof getSystemVariables>): string {
  const system = systems.find((v) => v.name === name || v.alias === name);
  if (system) return ` · ${system.description}`;
  if (isSystemVariable(name)) return t(" · 알 수 없는 시스템 변수");
  return names.includes(name) ? '' : t(" · 새 변수");
}

export function completionAt(text: string, cursor: number): { start: number; end: number; query: string } | null {
  const before = text.slice(0, cursor);
  const match = /(\\*)\{\{([^{}\r\n]*)$/.exec(before);
  if (!match || match[1].length % 2 === 1) return null;
  // Finish replacing an existing token without crossing another token or a line break.
  const tail = /^[^{}\r\n]*\}\}/.exec(text.slice(cursor))?.[0] ?? '';
  return { start: before.length - match[0].length + match[1].length, end: cursor + tail.length, query: match[2].trim() };
}

/** Native textarea retains IME and selection; the list only consumes completion keys. */
export function TemplateEditor({
  value,
  names,
  error,
  onChange,
  onBlur,
}: {
  value: string;
  names: string[];
  error?: string;
  onChange(value: string): void;
  onBlur(): void;
}) {
  const locale = useLocale();
  const ref = useRef<HTMLTextAreaElement>(null);
  const hasFocused = useRef(false);
  const id = useId();
  const [cursor, setCursor] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const composing = useRef(false);
  const pendingInsert = useRef<{ name: string; selectName: boolean } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const systems = getSystemVariables(locale);
  const match = open ? completionAt(value, cursor) : null;
  const options: string[] = [];
  if (match) {
    const query = match.query.toLocaleLowerCase(locale);
    const matches = (name: string) => name.toLocaleLowerCase(locale).includes(query);
    const systemNames = !query || query === '@'
      ? systems.map(system => system.name)
      : ALL_SYSTEM_VARIABLE_NAMES.filter(matches);
    const userNames = query.startsWith('@') ? [] : names.filter(name => !isSystemVariable(name) && matches(name));
    options.push(...userNames.slice(0, 8 - systemNames.length), ...systemNames);
    if (query && !query.startsWith('@') && !options.includes(match.query)) options.push(match.query);
  }

  const hasOptions = options.length > 0;
  useLayoutEffect(() => {
    if (hasOptions) listRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [hasOptions]);

  function accept(name: string) {
    const field = ref.current;
    if (!field || !match || field.selectionStart !== cursor || field.selectionEnd !== cursor) return;
    insert(name, match.start, match.end);
  }
  function insert(name: string, start?: number, end?: number, selectName = false) {
    const field = ref.current;
    if (!field) return;
    if (composing.current) {
      pendingInsert.current = { name, selectName };
      return;
    }
    const from = start ?? (hasFocused.current ? field.selectionStart : field.value.length);
    const to = end ?? (hasFocused.current ? field.selectionEnd : field.value.length);
    const token = `{{${name}}}`;
    field.focus();
    if (field.value.length - (to - from) + token.length > field.maxLength) return;
    field.setSelectionRange(from, to);
    if (!document.execCommand?.('insertText', false, token)) {
      field.setRangeText(token, from, to, 'end');
      onChange(field.value);
    }
    if (selectName) field.setSelectionRange(from + 2, from + 2 + name.length);
    setOpen(false);
    setCursor(field.selectionStart);
  }
  function finishPendingInsert() {
    if (composing.current || !pendingInsert.current) return;
    const { name, selectName } = pendingInsert.current;
    pendingInsert.current = null;
    insert(name, undefined, undefined, selectName);
  }
  const before = value.slice(0, cursor).split('\n');
  return (
    <>
    <div className="pb-template-editor">
      <TextArea
        ref={ref}
        label={t("프롬프트 본문(템플릿)")}
        aria-label={t("템플릿")}
        required
        value={value}
        rows={16}
        monospace
        maxLength={200000}
        error={error}
        placeholder={t("너는 {{언어}} 개발자야. 아래 코드를 리뷰해줘.")}
        hint={t("{{이름}}으로 변수를 만들어요. {{@클립보드}}·{{@오늘}}처럼 @로 시작하면 자동으로 채워져요. ↑↓ 선택 · Tab/Enter 삽입 · Esc 자동완성 닫기")
          .replace('{{@클립보드}}', `{{${systems[0].name}}}`).replace('{{@오늘}}', `{{${systems[1].name}}}`)}
        aria-autocomplete="list"
        aria-controls={options.length ? id : undefined}
        aria-activedescendant={options.length ? `${id}-${Math.min(active, options.length - 1)}` : undefined}
        onFocus={() => { hasFocused.current = true; }}
        onChange={(text) => {
          onChange(text);
          setCursor(ref.current?.selectionStart ?? text.length);
          setActive(0);
          setOpen(!composing.current);
        }}
        onSelect={(event) => {
          const { selectionStart, selectionEnd } = event.currentTarget;
          setCursor(selectionStart);
          if (selectionStart !== selectionEnd) setOpen(false);
        }}
        onBlur={() => {
          setOpen(false);
          onBlur();
        }}
        onCompositionStart={() => {
          composing.current = true;
          setOpen(false);
        }}
        onCompositionEnd={() => {
          composing.current = false;
          setCursor(ref.current?.selectionStart ?? 0);
          setOpen(!pendingInsert.current);
          // The final input event may follow compositionend and move the caret.
          if (pendingInsert.current) window.setTimeout(finishPendingInsert, 0);
        }}
        onKeyDown={(event) => {
          if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && pendingInsert.current && !composing.current) {
            finishPendingInsert();
            return;
          }
          if (
            event.nativeEvent.isComposing ||
            composing.current ||
            event.ctrlKey ||
            event.altKey ||
            event.metaKey ||
            event.shiftKey ||
            !options.length
          )
            return;
          if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
            event.preventDefault();
            event.stopPropagation();
          }
          if (event.key === 'ArrowDown') setActive((n) => (n + 1) % options.length);
          if (event.key === 'ArrowUp') setActive((n) => (n + options.length - 1) % options.length);
          if (event.key === 'Enter' || event.key === 'Tab') accept(options[Math.min(active, options.length - 1)]);
          if (event.key === 'Escape') setOpen(false);
        }}
      />
      {!!options.length && (
        <ul ref={listRef} id={id} role="listbox" aria-label={t("변수 자동완성")} className="pb-template-completions">
          {options.map((name, index) => (
            <li
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === Math.min(active, options.length - 1)}
              key={name}
              onMouseDown={(event) => {
                event.preventDefault();
                accept(name);
              }}
            >
              {`{{${name}}}`}
              {completionNote(name, names, systems)}
            </li>
          ))}
        </ul>
      )}
      <div className="pb-editor-status">
        {t("{0}행 {1}열 · {2}자",
          formatNumber(before.length),
          formatNumber(Array.from(before[before.length - 1] ?? '').length + 1),
          formatNumber(Array.from(value).length))}
      </div>
    </div>
    <div role="group" aria-label={t("시스템 변수 삽입")} className="pb-system-insert">
      <Button size="sm" onMouseDown={event => event.preventDefault()}
        onClick={() => insert(t("변수이름"), undefined, undefined, true)}>
        + {t("변수 넣기")}
      </Button>
      <span aria-hidden="true">{t("시스템 변수 삽입")}</span>
      {systems.map(system => (
        <Button key={system.name} size="sm" title={system.description}
          onMouseDown={event => event.preventDefault()} onClick={() => insert(system.name)}>
          {system.name}
        </Button>
      ))}
    </div>
    </>
  );
}
