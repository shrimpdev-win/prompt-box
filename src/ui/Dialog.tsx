import { t, useLocale } from '../lib/i18n';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button';
import { cx, getTabbable, themeOf, useLatestRef } from './utils';
import './Dialog.css';

export interface DialogAction {
  label: string;
  onClick(): void;
  disabled?: boolean;
}

export interface DialogPrimaryAction extends DialogAction {
  /** Destructive: the button uses the critical colour and the close button gets the initial focus. */
  danger?: boolean;
}

export interface DialogProps {
  open: boolean;
  title: string;
  /** Close button, Esc. The dialog never closes itself: set `open` to false. */
  onClose(): void;
  children: ReactNode;
  /** Accent button (left-most in the footer). Clicking it does not close the dialog. */
  primary?: DialogPrimaryAction;
  secondary?: DialogAction;
  /** Close button text. Default '취소'. */
  closeLabel?: string;
  /** Width in px. Default 480. */
  width?: number;
  /** Editing workspace filling the client area below the title bar. */
  workspace?: boolean;
  /**
   * Where focus goes when the dialog closes and its opener is gone (e.g. the
   * opener belonged to the item the dialog deleted). Without it focus is left
   * where the browser puts it.
   */
  returnFocus?: () => HTMLElement | null | undefined;
}

/** Open dialogs, innermost last: only the top one handles keys and keeps focus. */
const openDialogs: object[] = [];

function canTakeFocus(element: HTMLElement): boolean {
  return element.isConnected && !element.matches(':disabled') && element.closest('[inert], [hidden]') === null;
}

/** True when `node` is in a layer (menu, nested dialog) opened after `layer`. */
function inLaterLayer(layer: Element, node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  const other = element?.closest('[data-pb-layer]');
  return Boolean(other && other !== layer && layer.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/**
 * WinUI ContentDialog: portal, smoke backdrop, focus trap, Esc → onClose, focus
 * restored to the opener (else `returnFocus()`), body scroll locked. Initial
 * focus: an element with `data-autofocus`, else the first focusable element of
 * the content, else the primary button, else the close button (always the
 * close button for danger). Focus that wanders off (another window, a click
 * outside, a programmatic focus) comes back to the element of the dialog that
 * had it last — never simply to the first button, which in a danger dialog is
 * the destructive one.
 */
export function Dialog(props: DialogProps) {
  useLocale();
  if (!props.open || typeof document === 'undefined') return null;
  return <DialogSurface {...props} />;
}

function DialogSurface({
  title,
  onClose,
  children,
  primary,
  secondary,
  closeLabel = t("취소"),
  width = 480,
  workspace = false,
  returnFocus,
}: DialogProps) {
  useLocale();
  const titleId = useId();
  const layerRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  /** The element of this dialog that had focus last. */
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useLatestRef(onClose);
  const dangerRef = useLatestRef(Boolean(primary?.danger));
  const returnFocusRef = useLatestRef(returnFocus);
  // Read while rendering the opening frame, before anything inside the dialog takes focus.
  const [opener] = useState(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body ? active : null;
  });
  // Only a nested themed subtree is copied; the page theme (<html data-theme>) applies live.
  const [theme] = useState(() => themeOf(opener));

  /** The element that gets focus when the dialog opens. */
  const initialTargetRef = useLatestRef((): HTMLElement | null => {
    const dialog = dialogRef.current;
    if (!dialog) return null;
    const preferred = dialog.querySelector<HTMLElement>('[data-autofocus]');
    if (preferred) return preferred;
    if (dangerRef.current) return closeRef.current;
    const firstInContent = contentRef.current ? getTabbable(contentRef.current)[0] : undefined;
    const primaryButton = primaryRef.current && !primaryRef.current.disabled ? primaryRef.current : null;
    return firstInContent ?? primaryButton ?? closeRef.current;
  });

  /** Brings focus back into the dialog: where it was last, else the initial target, else the close button. */
  const refocusRef = useLatestRef(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const last = lastFocusedRef.current;
    const candidates = [last && dialog.contains(last) ? last : null, initialTargetRef.current(), closeRef.current, dialog];
    for (const candidate of candidates) {
      if (!candidate || !canTakeFocus(candidate)) continue;
      candidate.focus();
      if (document.activeElement === candidate) return;
    }
  });

  // Initial focus, and focus back to the opener (or returnFocus()) on close.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.contains(document.activeElement)) (initialTargetRef.current() ?? dialog).focus();
    const active = document.activeElement;
    if (active instanceof HTMLElement && dialog.contains(active)) lastFocusedRef.current = active;
    return () => {
      const current = document.activeElement;
      // Focus already went somewhere on purpose (e.g. into the next dialog): leave it there.
      if (current && current !== document.body && !dialog.contains(current)) return;
      if (opener && canTakeFocus(opener)) {
        opener.focus({ preventScroll: true });
        if (document.activeElement === opener) return;
      }
      const fallback = returnFocusRef.current?.();
      if (fallback && canTakeFocus(fallback)) fallback.focus({ preventScroll: true });
    };
  }, [opener, initialTargetRef, returnFocusRef]);

  // Lock page scrolling while open.
  useEffect(() => {
    const { style } = document.body;
    const previous = style.overflow;
    style.overflow = 'hidden';
    return () => {
      style.overflow = previous;
    };
  }, []);

  // Esc, Tab wrap-around, and focus that wanders outside.
  useEffect(() => {
    const token = {};
    openDialogs.push(token);
    const isTop = () => openDialogs[openDialogs.length - 1] === token;

    function onKeyDown(event: KeyboardEvent) {
      if (!isTop() || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        if (event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const active = document.activeElement;
      if (!(active instanceof Node) || !dialog.contains(active)) {
        // Focus is outside (e.g. on <body> after the focused button went away): come back first.
        event.preventDefault();
        refocusRef.current();
        return;
      }
      const tabbable = getTabbable(dialog);
      if (tabbable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = tabbable[0];
      const last = tabbable[tabbable.length - 1];
      if (event.shiftKey) {
        if (active === first || active === dialog) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    function onFocusIn(event: FocusEvent) {
      const layer = layerRef.current;
      const dialog = dialogRef.current;
      const target = event.target;
      if (!isTop() || !layer || !dialog || !(target instanceof Element)) return;
      if (layer.contains(target)) {
        if (target instanceof HTMLElement && dialog.contains(target)) lastFocusedRef.current = target;
        return;
      }
      // Menus (and dialogs) opened from inside this one live in later layers.
      if (inLaterLayer(layer, target)) return;
      refocusRef.current();
    }

    // A press outside the dialog (title bar, caption buttons, a toast's ✕) must not take focus away from it.
    function onMouseDown(event: MouseEvent) {
      const layer = layerRef.current;
      const target = event.target;
      if (!isTop() || !layer || !(target instanceof Node) || layer.contains(target) || inLaterLayer(layer, target)) return;
      event.preventDefault();
    }

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('mousedown', onMouseDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('mousedown', onMouseDown, true);
      const index = openDialogs.indexOf(token);
      if (index >= 0) openDialogs.splice(index, 1);
    };
  }, [onCloseRef, refocusRef]);

  return createPortal(
    <div ref={layerRef} className={cx('pb-dialog-layer', workspace && 'pb-dialog-layer--workspace')} data-theme={theme} data-pb-layer="">
      {/* No light dismiss (WinUI); mousedown is cancelled so focus stays in the dialog. */}
      <div className="pb-dialog-smoke" aria-hidden="true" onMouseDown={(event) => event.preventDefault()} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="pb-dialog"
        style={{ width }}
      >
        <div className="pb-dialog__header">
          <h2 id={titleId} className="pb-dialog__title">
            {title}
          </h2>
          <Button
            className="pb-dialog__close"
            variant="subtle"
            icon="close"
            aria-label={`${title} — ${t("닫기")}`}
            onClick={() => onClose()}
          >
            {t("닫기")}
          </Button>
        </div>
        <div className="pb-dialog__body">
          <div ref={contentRef} className="pb-dialog__content">
            {children}
          </div>
        </div>
        <div className="pb-dialog__footer">
          {primary && (
            <Button
              ref={primaryRef}
              variant="accent"
              className={cx(primary.danger && 'pb-button--danger')}
              disabled={primary.disabled}
              onClick={() => primary.onClick()}
            >
              {primary.label}
            </Button>
          )}
          {secondary && (
            <Button disabled={secondary.disabled} onClick={() => secondary.onClick()}>
              {secondary.label}
            </Button>
          )}
          <Button ref={closeRef} onClick={() => onClose()}>
            {closeLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
