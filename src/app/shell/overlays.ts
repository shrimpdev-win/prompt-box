// Where keyboard input and focus requests belong while dialogs and menus are open.

/** Inside an open dialog or menu (or on the menu bar), keys belong to that overlay. */
const OVERLAY_SELECTOR = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="menubar"]';

/** Open modal dialogs and menus (both are portaled into <body> while open). */
const OPEN_OVERLAY_SELECTOR = '[aria-modal="true"], [role="menu"]';

const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'reset', 'submit']);

export function isInOverlay(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(OVERLAY_SELECTOR) !== null;
}

/** A modal dialog (store-driven or not, e.g. 전체 바꾸기 confirm) or a menu is open anywhere. */
export function isOverlayOpen(): boolean {
  return typeof document !== 'undefined' && document.querySelector(OPEN_OVERLAY_SELECTOR) !== null;
}

/** Text fields (and controls that use the arrow keys themselves) keep ↑/↓, Del, F2 and Esc. */
export function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
  return (
    target.closest(
      '[role="slider"], [role="spinbutton"], [role="combobox"], [role="textbox"], [role="separator"], [role="tablist"], [role="tree"]',
    ) !== null
  );
}

/**
 * Keyboard focus for when the element that had it is gone (e.g. the toast it
 * was in closed): the table's current row, else the current nav item.
 */
export function focusContentFallback(): void {
  const target =
    document.querySelector<HTMLElement>('.pb-table__row[tabindex="0"]') ??
    document.querySelector<HTMLElement>('.pb-nav [role="treeitem"][tabindex="0"]');
  target?.focus({ preventScroll: true });
}