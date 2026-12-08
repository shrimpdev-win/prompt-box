// Internal helpers for the UI kit (not exported from index.ts).
import { useLayoutEffect, useRef, type ReactNode, type Ref, type RefObject } from 'react';

/** Joins truthy class names. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  let out = '';
  for (const part of parts) {
    if (part) out = out ? `${out} ${part}` : part;
  }
  return out;
}

export function setRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as RefObject<T | null>).current = value;
}

/** One callback ref that feeds several refs (memoise it with useMemo). */
export function mergeRefs<T>(...refs: Array<Ref<T> | undefined>): (value: T | null) => void {
  return (value) => {
    for (const ref of refs) setRef(ref, value);
  };
}

/** A ref that always holds the latest value, for listeners registered once. */
export function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/** True when React would render something visible for `node`. */
export function isRenderable(node: ReactNode): boolean {
  return node !== null && node !== undefined && node !== false && node !== true && node !== '';
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'audio[controls]',
  'video[controls]',
  'summary',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]',
].join(',');

/** Elements inside `root` that are reachable with Tab, in DOM order. */
export function getTabbable(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.tabIndex >= 0 && !el.closest('[hidden], [inert], [aria-hidden="true"]'),
  );
}

/**
 * The theme of a nested `data-theme` subtree an element is in (e.g. a gallery
 * panel), so portaled layers can copy it. The page theme on `<html>` is not
 * returned: portals in `<body>` inherit it anyway and, unlike a copy, follow it
 * when it changes while they are open (switching the theme in Settings).
 */
export function themeOf(el: Element | null | undefined): string | undefined {
  const themed = el?.closest('[data-theme]');
  if (!themed || themed === themed.ownerDocument.documentElement) return undefined;
  return themed.getAttribute('data-theme') ?? undefined;
}

const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'reset', 'submit', 'range']);

/** Text inputs, text areas, selects and editable content: they keep the arrow keys (and Esc, Enter…) for themselves. */
export function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
  return false;
}