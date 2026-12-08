import { t, useLocale } from '../../lib/i18n';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { formatRelativeTime } from '../../lib/format';
import type { Category, Prompt, SortDirection, SortKey } from '../../lib/types';
import { ContextMenu, Icon, type MenuItem } from '../../ui';
import { categoryColor } from './commands';
import { useVirtualRows } from '../../ui/useVirtualRows';
import './PromptTable.css';

export interface PromptTableViewProps {
  prompts: readonly Prompt[];
  /** A new search reveals the active result even when its id and index stay unchanged. */
  searchQuery?: string;
  /** Sorted categories: names and colour bars. */
  categories: readonly Category[];
  selectedId: string | null;
  focusRowId?: string | null;
  onFocusHandled?(): void;
  sort: SortKey;
  sortDirection: SortDirection;
  sortFixed?: boolean;
  onSort(key: SortKey, direction?: SortDirection): void;
  onSelect(id: string): void;
  /** Enter / the 채워서 복사 default action. */
  onActivate(id: string): void;
  /** Double-click uses the prompt; Enter retains its copy shortcut. */
  onUse(prompt: Prompt): void;
  /** F2. */
  onEdit(id: string): void;
  /** Del. */
  onDelete(id: string): void;
  /** The right-click menu of a row. */
  menuItems(prompt: Prompt): MenuItem[];
  /** Shown instead of rows when there are none. */
  empty?: ReactNode;
  /** Reference time for `N분 전`; defaults to now. */
  now?: number;
}

interface Column {
  id: string;
  label: string;
  /** Visible header text. */
  text: string;
  sortKey: SortKey;
  align?: 'end';
}

const COLUMNS: Column[] = [
  { id: 'favorite', get label() { return t("즐겨찾기"); }, text: '★', sortKey: 'favorite' },
  { id: 'name', get label() { return t("이름"); }, get text() { return t("이름"); }, sortKey: 'name' },
  { id: 'category', get label() { return t("카테고리"); }, get text() { return t("카테고리"); }, sortKey: 'category' },
  { id: 'variables', get label() { return t("변수"); }, get text() { return t("변수"); }, sortKey: 'variables', align: 'end' },
  { id: 'uses', get label() { return t("사용"); }, get text() { return t("사용"); }, sortKey: 'popular', align: 'end' },
  { id: 'last', get label() { return t("최근 사용"); }, get text() { return t("최근 사용"); }, sortKey: 'recent', align: 'end' },
];

const ROW_HEIGHT = 28;

/**
 * The details table has six sortable headers and 28px rows with roving focus. The selected row is the
 * one Tab stop. Keys on a row: ↑/↓, Home/End, PgUp/PgDn move the selection,
 * Enter copies, F2 edits, Del deletes, the context-menu key or Shift+F10 opens
 * the row menu. Double-click uses a prompt, right-click selects and opens the menu.
 */
export function PromptTableView({
  prompts,
  searchQuery,
  categories,
  selectedId,
  focusRowId,
  onFocusHandled,
  sort,
  sortDirection,
  sortFixed = false,
  onSort,
  onSelect,
  onActivate,
  onUse,
  onEdit,
  onDelete,
  menuItems,
  empty,
  now,
}: PromptTableViewProps) {
  useLocale();
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusedRowRef = useRef<HTMLElement | null>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const [menu, setMenu] = useState<{ x: number; y: number; promptId: string } | null>(null);
  const selectedIndex = prompts.findIndex((p) => p.id === selectedId);
  const focusIndex = selectedIndex >= 0 ? selectedIndex : 0;
  const virtual = useVirtualRows(bodyRef, prompts.length, ROW_HEIGHT, focusIndex);
  const categoryIndex = new Map(categories.map((category, index) => [category.id, index]));

  // Keep the selected row visible (also when it moved: 최근 사용순 puts a prompt that was just copied on top,
  // and the quick popup's "open in library" selects a prompt anywhere in the list). Focus follows the
  // selection only while the table has it, so a selection changed from elsewhere never steals focus.
  useLayoutEffect(() => {
    if (selectedId === null) {
      focusedRowRef.current = null;
      return;
    }
    const row = rows.current.get(selectedId);
    if (!row) return;
    if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
    const body = bodyRef.current;
    const previousRow = focusedRowRef.current;
    const focusLostOnRemoval = previousRow && !previousRow.isConnected && document.activeElement === document.body;
    if (body && (body.contains(document.activeElement) || focusLostOnRemoval) && document.activeElement !== row) {
      row.focus({ preventScroll: true });
    }
  }, [selectedId, selectedIndex, searchQuery]);

  // Run after the departing insights dialog releases its focus trap.
  useEffect(() => {
    if (!focusRowId) return;
    if (focusRowId === selectedId) rows.current.get(focusRowId)?.focus({ preventScroll: true });
    onFocusHandled?.();
  }, [focusRowId, selectedId, onFocusHandled]);

  function pageSize(): number {
    const height = bodyRef.current?.clientHeight ?? 0;
    return Math.max(1, Math.floor(height / ROW_HEIGHT) - 1);
  }

  function openMenuAt(prompt: Prompt, x: number, y: number) {
    setMenu({ x, y, promptId: prompt.id });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || prompts.length === 0) return;
    const row = (event.target as Element).closest<HTMLElement>('[role="row"][data-id]');
    if (!row) return;
    const index = prompts.findIndex((p) => p.id === row.dataset.id);
    const prompt = prompts[index];
    if (!prompt) return;
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey;
    const last = prompts.length - 1;
    let next: number | null = null;
    if (plain && !event.shiftKey) {
      switch (event.key) {
        case 'ArrowDown':
          next = Math.min(index + 1, last);
          break;
        case 'ArrowUp':
          next = Math.max(index - 1, 0);
          break;
        case 'Home':
          next = 0;
          break;
        case 'End':
          next = last;
          break;
        case 'PageDown':
          next = Math.min(index + pageSize(), last);
          break;
        case 'PageUp':
          next = Math.max(index - pageSize(), 0);
          break;
        case 'Enter':
          if (!event.repeat) onActivate(prompt.id);
          break;
        case 'F2':
          onEdit(prompt.id);
          break;
        case 'Delete':
          onDelete(prompt.id);
          break;
        case 'ContextMenu': {
          const rect = row.getBoundingClientRect();
          openMenuAt(prompt, rect.left + 24, rect.bottom);
          break;
        }
        default:
          return;
      }
    } else if (plain && event.shiftKey && event.key === 'F10') {
      const rect = row.getBoundingClientRect();
      openMenuAt(prompt, rect.left + 24, rect.bottom);
    } else {
      return;
    }
    // Handled here, so the window-level ↑/↓ must not move the selection a second time.
    event.preventDefault();
    event.stopPropagation();
    if (next !== null && next !== index) {
      onSelect(prompts[next].id);
      // Move the focus now, so the next key press already lands on the new row.
      rows.current.get(prompts[next].id)?.focus({ preventScroll: true });
    } else if (next !== null) {
      // Scrolling with the mouse can leave the focused boundary row outside the viewport.
      row.scrollIntoView?.({ block: 'nearest' });
    }
  }

  function handleContextMenu(event: MouseEvent<HTMLDivElement>, prompt: Prompt) {
    event.preventDefault();
    onSelect(prompt.id);
    event.currentTarget.focus({ preventScroll: true });
    // The keyboard's context-menu key also fires `contextmenu` (at 0,0 or the caret); the keydown above handled it.
    if (event.clientX === 0 && event.clientY === 0) return;
    openMenuAt(prompt, event.clientX, event.clientY);
  }

  const menuPrompt = menu ? prompts.find((p) => p.id === menu.promptId) ?? null : null;

  return (
    <div className="pb-table">
      <div role="grid" aria-label={t("프롬프트 목록")} aria-rowcount={prompts.length + 1} aria-colcount={COLUMNS.length} className="pb-table__grid">
        <div role="rowgroup" className="pb-table__head">
          <div role="row" aria-rowindex={1} className="pb-table__header-row">
            {COLUMNS.map((column) => {
              const sorted = column.sortKey === sort;
              const ascending = sortDirection === 'asc';
              const nextDirection = sorted ? (ascending ? 'desc' : 'asc') : undefined;
              return (
                <div
                  key={column.id}
                  role="columnheader"
                  aria-label={column.label}
                  aria-sort={sorted ? (ascending ? 'ascending' : 'descending') : 'none'}
                  className={`pb-table__header pb-table__cell--${column.id}${column.align ? ' pb-table__cell--end' : ''}${sorted ? ' pb-table__header--sorted' : ''}`}
                >
                  <button
                    type="button"
                    className="pb-table__sort"
                    aria-label={column.label}
                    disabled={sortFixed}
                    title={sortFixed ? t("최근 사용은 마지막으로 쓴 순서로 보여요") : t("{0}순으로 정렬", column.label)}
                    onClick={() => onSort(column.sortKey, nextDirection)}
                  >
                    {column.text}
                    {sorted && (
                      <Icon name={ascending ? 'chevronUp' : 'chevronDown'} size={10} className="pb-table__sort-icon" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
        <div role="rowgroup" ref={bodyRef} className="pb-table__body" onKeyDown={handleKeyDown}
          onFocusCapture={event => { focusedRowRef.current = event.target; }}
          onBlurCapture={event => {
            if (event.relatedTarget) {
              focusedRowRef.current = null;
              return;
            }
            // Removing a focused row may fire blur without a destination. Let the layout effect
            // restore its replacement before clearing the reference after an ordinary blur.
            const previous = event.target;
            queueMicrotask(() => {
              if (focusedRowRef.current === previous && document.activeElement !== previous) focusedRowRef.current = null;
            });
          }}>
          <div role="presentation" style={virtual.containerStyle}>
          {virtual.indices.map((index) => {
            const prompt = prompts[index];
            const selected = prompt.id === selectedId;
            const catIndex = categoryIndex.get(prompt.categoryId);
            const category = catIndex === undefined ? undefined : categories[catIndex];
            const variables = prompt.variables.length;
            return (
              <div
                key={prompt.id}
                ref={(element) => {
                  if (element) rows.current.set(prompt.id, element);
                  else rows.current.delete(prompt.id);
                }}
                role="row"
                aria-rowindex={index + 2}
                aria-selected={selected}
                aria-label={prompt.title}
                tabIndex={index === focusIndex ? 0 : -1}
                data-id={prompt.id}
                style={virtual.rowStyle(index)}
                className={selected ? 'pb-table__row pb-table__row--selected' : 'pb-table__row'}
                title={prompt.description || undefined}
                onClick={() => onSelect(prompt.id)}
                onDoubleClick={() => onUse(prompt)}
                onContextMenu={(event) => handleContextMenu(event, prompt)}
              >
                <span role="gridcell" className="pb-table__cell pb-table__cell--favorite">
                  {prompt.favorite && (
                    <>
                      <Icon name="star" filled size={12} />
                      <span className="pb-visually-hidden">{t("즐겨찾기")}</span>
                    </>
                  )}
                </span>
                <span role="gridcell" className="pb-table__cell pb-table__cell--name">
                  {prompt.title}
                </span>
                <span role="gridcell" className="pb-table__cell pb-table__cell--category">
                  {category && (
                    <>
                      <span className="pb-table__swatch" style={{ background: categoryColor(catIndex ?? 0) }} aria-hidden="true" />
                      <span className="pb-table__category-name">{category.name}</span>
                    </>
                  )}
                </span>
                <span role="gridcell" className="pb-table__cell pb-table__cell--variables pb-table__cell--end">
                  {variables > 0 ? variables : '–'}
                </span>
                <span role="gridcell" className="pb-table__cell pb-table__cell--uses pb-table__cell--end">
                  {prompt.useCount}
                </span>
                <span role="gridcell" className="pb-table__cell pb-table__cell--last pb-table__cell--end">
                  {prompt.lastUsedAt !== null ? formatRelativeTime(prompt.lastUsedAt, now) : '–'}
                </span>
              </div>
            );
          })}
          </div>
        </div>
      </div>
      {prompts.length === 0 && empty && (
        <div className="pb-table__empty" role="status">
          {empty}
        </div>
      )}
      <ContextMenu
        label={t("프롬프트 메뉴")}
        position={menu && menuPrompt ? { x: menu.x, y: menu.y } : null}
        items={menuPrompt ? menuItems(menuPrompt) : []}
        onClose={() => setMenu(null)}
      />
    </div>
  );
}
