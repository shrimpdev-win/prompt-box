import { t, useLocale } from '../../lib/i18n';
import { useEffect, useRef, type MouseEvent } from 'react';
import type { Category, Prompt } from '../../lib/types';
import { ALT_PICK_LIMIT, categoryColor, cx, fieldSpecs, rowMeta } from './quickModel';
import { useVirtualRows } from '../../ui/useVirtualRows';

export interface QuickResultsProps {
  listboxId: string;
  optionId(index: number): string;
  results: readonly Prompt[];
  selectedId: string | null;
  categories: readonly Category[];
  /** `결과 4 · 최근 사용순` */
  heading: string;
  /** `최근: …` footer line ('' = none). */
  recent: string;
  /** Text searched for ('' = browsing), for the empty state. */
  query: string;
  onSelect(id: string): void;
  onActivate(id: string): void;
}

/** A row press must not take the focus away from the search box. */
function keepFocus(event: MouseEvent) {
  event.preventDefault();
}

/** Left results column: 40px rows with a category colour bar, name, meta line and an `Alt+N` badge. */
export function QuickResults({
  listboxId,
  optionId,
  results,
  selectedId,
  categories,
  heading,
  recent,
  query,
  onSelect,
  onActivate,
}: QuickResultsProps) {
  useLocale();
  const listRef = useRef<HTMLDivElement>(null);
  const selectedIndex = results.findIndex((p) => p.id === selectedId);
  const virtual = useVirtualRows(listRef, results.length, 40, selectedIndex);
  const now = Date.now();

  useEffect(() => {
    if (selectedIndex < 0) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`);
    if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, query, results.length]);

  const names = new Map(categories.map((c) => [c.id, c.name]));

  return (
    <div className="pb-quick__results">
      <div className="pb-quick__results-heading" role="status">
        {heading}
      </div>
      <div
        ref={listRef}
        id={listboxId}
        className="pb-quick__list"
        role={results.length ? 'listbox' : undefined}
        aria-label={results.length ? t("결과") : undefined}
        aria-activedescendant={selectedIndex >= 0 ? optionId(selectedIndex) : undefined}
        tabIndex={results.length ? -1 : undefined}
        onMouseDown={keepFocus}
      >
        <div role="presentation" style={virtual.containerStyle}>
        {virtual.indices.map((index) => {
          const prompt = results[index];
          const selected = index === selectedIndex;
          const shortcut = index < ALT_PICK_LIMIT ? `Alt+${index + 1}` : undefined;
          const hint = shortcut && `${shortcut} · ${fieldSpecs(prompt).length ? t("선택 후 입력") : t("바로 실행")}`;
          return (
            <div
              key={prompt.id}
              id={optionId(index)}
              data-index={index}
              role="option"
              title={hint}
              aria-keyshortcuts={shortcut}
              aria-selected={selected}
              aria-posinset={index + 1}
              aria-setsize={results.length}
              style={virtual.rowStyle(index)}
              className={cx('pb-quick__row', selected && 'pb-quick__row--selected')}
              onClick={() => onSelect(prompt.id)}
              onDoubleClick={() => onActivate(prompt.id)}
            >
              <span
                className="pb-quick__row-bar"
                style={{ background: categoryColor(categories, prompt.categoryId) }}
                aria-hidden="true"
              />
              <span className="pb-quick__row-text">
                <span className="pb-quick__row-title">{prompt.title}</span>
                <span className="pb-quick__row-meta">{rowMeta(prompt, names.get(prompt.categoryId) ?? '', now)}</span>
              </span>
              {shortcut && (
                <kbd className="pb-quick__row-key" title={hint}>
                  {shortcut}
                </kbd>
              )}
            </div>
          );
        })}
        </div>
        {results.length === 0 && (
          <div className="pb-quick__results-empty" role="presentation">
            {query.trim() ? t("‘{0}’에 맞는 프롬프트가 없어요", query.trim()) : t("프롬프트가 없어요")}
          </div>
        )}
      </div>
      {recent && (
        <div className="pb-quick__results-recent" title={recent}>
          {recent}
        </div>
      )}
    </div>
  );
}
