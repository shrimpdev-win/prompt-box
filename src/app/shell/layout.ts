// Pane sizes and nav sections of the library window, remembered in
// localStorage (per machine, not part of the library file).
import { useCallback, useEffect, useState } from 'react';

export const LAYOUT_STORAGE_KEY = 'promptbox.layout.v1';

export interface Layout {
  /** Nav tree width (px). */
  navWidth: number;
  /** Reading pane width (px). */
  paneWidth: number;
  showNav: boolean;
  showPane: boolean;
  /** Collapsible nav sections. */
  categoriesOpen: boolean;
  tagsOpen: boolean;
}

export const DEFAULT_LAYOUT: Layout = {
  navWidth: 200,
  paneWidth: 440,
  showNav: true,
  showPane: true,
  categoriesOpen: true,
  tagsOpen: true,
};

export const NAV_WIDTH = { min: 144, max: 360 } as const;
export const PANE_WIDTH = { min: 296, max: 760 } as const;
/** The table never gets narrower than this; the panes give way first. */
export const TABLE_MIN_WIDTH = 312;

function clamp(value: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(value, min), max));
}

function number(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Reads the saved layout; anything missing, damaged or unreadable (private mode, quota) falls back to the default. */
export function readLayout(): Layout {
  let raw: unknown = null;
  try {
    const text = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    raw = text ? JSON.parse(text) : null;
  } catch {
    raw = null;
  }
  const saved = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    navWidth: number(saved.navWidth, DEFAULT_LAYOUT.navWidth, NAV_WIDTH.min, NAV_WIDTH.max),
    paneWidth: number(saved.paneWidth, DEFAULT_LAYOUT.paneWidth, PANE_WIDTH.min, PANE_WIDTH.max),
    showNav: flag(saved.showNav, DEFAULT_LAYOUT.showNav),
    showPane: flag(saved.showPane, DEFAULT_LAYOUT.showPane),
    categoriesOpen: flag(saved.categoriesOpen, DEFAULT_LAYOUT.categoriesOpen),
    tagsOpen: flag(saved.tagsOpen, DEFAULT_LAYOUT.tagsOpen),
  };
}

function writeLayout(layout: Layout): void {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Storage unavailable: the layout just isn't remembered.
  }
}

/**
 * Pane widths so the table keeps at least TABLE_MIN_WIDTH in a window of
 * `bodyWidth` px: the reading pane gives way first, then the nav. The saved
 * widths are kept, so making the window wider again restores them.
 */
export function fitLayout(layout: Layout, bodyWidth: number | null): { nav: number; pane: number } {
  const nav = layout.navWidth;
  const pane = layout.paneWidth;
  if (bodyWidth === null || bodyWidth <= 0) return { nav, pane };
  const navShown = layout.showNav ? nav : 0;
  // Each visible splitter occupies one CSS pixel after its negative margins.
  const available = bodyWidth - Number(layout.showPane) - Number(layout.showNav);
  const paneRoom = available - navShown - TABLE_MIN_WIDTH;
  const fittedPane = layout.showPane ? clamp(Math.min(pane, paneRoom), PANE_WIDTH.min, pane) : pane;
  const paneShown = layout.showPane ? fittedPane : 0;
  const navRoom = available - paneShown - TABLE_MIN_WIDTH;
  const fittedNav = layout.showNav ? clamp(Math.min(nav, navRoom), NAV_WIDTH.min, nav) : nav;
  return { nav: fittedNav, pane: fittedPane };
}

export interface LayoutApi {
  layout: Layout;
  update(patch: Partial<Layout>): void;
  reset(): void;
}

/** The layout state, saved on every change. */
export function useLayout(): LayoutApi {
  const [layout, setLayout] = useState<Layout>(readLayout);
  useEffect(() => {
    writeLayout(layout);
  }, [layout]);
  const update = useCallback((patch: Partial<Layout>) => setLayout((current) => ({ ...current, ...patch })), []);
  const reset = useCallback(() => setLayout(DEFAULT_LAYOUT), []);
  return { layout, update, reset };
}
