import { useRef, type KeyboardEvent } from 'react';
import { cx } from './utils';
import './Tabs.css';

export interface TabItem {
  id: string;
  label: string;
}

export interface TabListProps {
  tabs: readonly TabItem[];
  /** Id of the selected tab. */
  value: string;
  onChange(id: string): void;
  'aria-label': string;
  /** Prefix for the tab / panel ids (pair panels with `tabPanelProps(idPrefix, id)`). */
  idPrefix: string;
  className?: string;
}

export function tabId(idPrefix: string, id: string): string {
  return `${idPrefix}-tab-${id}`;
}

export function tabPanelId(idPrefix: string, id: string): string {
  return `${idPrefix}-panel-${id}`;
}

/** Spread onto the panel element of tab `id`. */
export function tabPanelProps(idPrefix: string, id: string) {
  return { role: 'tabpanel', id: tabPanelId(idPrefix, id), 'aria-labelledby': tabId(idPrefix, id), tabIndex: 0 } as const;
}

/**
 * Flat underline tabs (32px, 2px accent underline on the selected one). One
 * Tab stop; ←/→/Home/End select and focus the neighbouring tab (automatic
 * activation: the panels are cheap).
 */
export function TabList({ tabs, value, onChange, 'aria-label': ariaLabel, idPrefix, className }: TabListProps) {
  const refs = useRef(new Map<string, HTMLButtonElement>());

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex((tab) => tab.id === value);
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % tabs.length;
        break;
      case 'ArrowLeft':
        next = (index - 1 + tabs.length) % tabs.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    const tab = tabs[next];
    if (!tab) return;
    onChange(tab.id);
    refs.current.get(tab.id)?.focus();
  }

  return (
    <div role="tablist" aria-label={ariaLabel} className={cx('pb-tabs', className)} onKeyDown={handleKeyDown}>
      {tabs.map((tab) => {
        const selected = tab.id === value;
        return (
          <button
            key={tab.id}
            ref={(element) => {
              if (element) refs.current.set(tab.id, element);
              else refs.current.delete(tab.id);
            }}
            type="button"
            role="tab"
            id={tabId(idPrefix, tab.id)}
            aria-controls={tabPanelId(idPrefix, tab.id)}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className="pb-tabs__tab"
            onClick={() => onChange(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}