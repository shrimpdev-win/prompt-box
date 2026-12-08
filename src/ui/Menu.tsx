import { t, useLocale } from '../lib/i18n';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';
import { cx, themeOf, useLatestRef } from './utils';
import './Menu.css';

/** Spread these onto the trigger button. */
export interface MenuTriggerProps {
  ref: Ref<HTMLButtonElement>;
  onClick(): void;
  'aria-haspopup': 'menu';
  'aria-expanded': boolean;
}

export interface MenuActionItem {
  id: string;
  label: string;
  icon?: IconName;
  /** Runs after the menu has closed and focus is back where it was. Not called for submenu items. */
  onSelect?: () => void;
  /** Critical colour, e.g. 삭제. */
  danger?: boolean;
  disabled?: boolean;
  /** When defined the item is a menuitemcheckbox; true shows the check mark. */
  checked?: boolean;
  /** Shortcut text on the right, e.g. "Ctrl+E". */
  shortcut?: string;
  /** Items of a cascading submenu (`카테고리로 이동 ▸`): opens on →, Enter, Space, click or hover. */
  submenu?: readonly MenuItem[];
}

export interface MenuDividerItem {
  type: 'divider';
}

export type MenuItem = MenuActionItem | MenuDividerItem;

export interface MenuProps {
  trigger: (props: MenuTriggerProps) => ReactElement;
  items: readonly MenuItem[];
  /** Line up the menu's start (default) or end edge with the trigger's. */
  align?: 'start' | 'end';
}

type InitialFocus = 'first' | 'last' | 'none';

type Anchor =
  | { kind: 'below'; element: () => HTMLElement | null; align: 'start' | 'end' }
  | { kind: 'side'; element: () => HTMLElement | null }
  | { kind: 'point'; x: number; y: number };

interface Placement {
  top: number;
  left: number;
  maxHeight: number;
  above: boolean;
}

const GAP = 2;
const MARGIN = 4;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** Below the trigger (flips above), beside a submenu item (flips left), or at a point (flips up/left); clamped to the viewport. */
function computePlacement(anchor: Anchor, width: number, height: number): Placement | null {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const maxHeight = Math.max(0, vh - 2 * MARGIN);
  const h = Math.min(height, maxHeight);
  if (anchor.kind === 'point') {
    let left = anchor.x;
    let top = anchor.y;
    if (left + width > vw - MARGIN) left = anchor.x - width;
    const above = top + h > vh - MARGIN;
    if (above) top = anchor.y - h;
    return { top: clamp(top, MARGIN, vh - MARGIN - h), left: clamp(left, MARGIN, vw - MARGIN - width), maxHeight, above };
  }
  const element = anchor.element();
  if (!element?.isConnected) return null;
  const rect = element.getBoundingClientRect();
  if (anchor.kind === 'side') {
    // The submenu's first item lines up with its parent item (4px menu padding + 1px border).
    let left = rect.right + GAP;
    if (left + width > vw - MARGIN) left = rect.left - GAP - width;
    const top = rect.top - 5;
    return { top: clamp(top, MARGIN, vh - MARGIN - h), left: clamp(left, MARGIN, vw - MARGIN - width), maxHeight, above: false };
  }
  const spaceBelow = vh - rect.bottom - GAP - MARGIN;
  const spaceAbove = rect.top - GAP - MARGIN;
  let top: number;
  let above = false;
  if (h <= spaceBelow) top = rect.bottom + GAP;
  else if (h <= spaceAbove) {
    top = rect.top - GAP - h;
    above = true;
  } else top = vh - MARGIN - h; // fits on neither side: clamp, overlapping the trigger
  const left = anchor.align === 'end' ? rect.right - width : rect.left;
  return { top: clamp(top, MARGIN, vh - MARGIN - h), left: clamp(left, MARGIN, vw - MARGIN - width), maxHeight, above };
}

function samePlacement(a: Placement, b: Placement): boolean {
  return a.top === b.top && a.left === b.left && a.maxHeight === b.maxHeight && a.above === b.above;
}

export function isMenuDivider(item: MenuItem): item is MenuDividerItem {
  return 'type' in item && item.type === 'divider';
}

const KEY_NAMES: Record<string, string> = {
  ctrl: 'Control',
  control: 'Control',
  cmd: 'Meta',
  command: 'Meta',
  win: 'Meta',
  meta: 'Meta',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  esc: 'Escape',
  del: 'Delete',
};

/** "Ctrl+E" → "Control+E" for aria-keyshortcuts. */
export function ariaShortcut(shortcut: string | undefined): string | undefined {
  if (!shortcut) return undefined;
  const keys = shortcut
    .split('+')
    .map((key) => key.trim())
    .filter(Boolean)
    .map((key) => KEY_NAMES[key.toLowerCase()] ?? (key.length === 1 ? key.toUpperCase() : key));
  return keys.length > 0 ? keys.join('+') : undefined;
}

// ------------------------------------------------------------------- popup

interface MenuPopupProps {
  items: readonly MenuItem[];
  anchor: Anchor;
  initialFocus: InitialFocus;
  /** Accessible name; default: the source element's aria-label or text. */
  label?: string;
  /** The element the menu belongs to (trigger, menubar item, row): its nested data-theme is copied. */
  source?: () => HTMLElement | null;
  /** Shared by a menu and its submenus, so focus moving between them is not "leaving the menu". */
  chain: string;
  /** Only the root popup listens for light dismiss. */
  root: boolean;
  /** Elements outside the popups that a press on does not dismiss (the trigger, the menu bar). */
  ignore?: () => HTMLElement | null;
  /** Closes the whole chain. */
  onDismiss(restoreFocus: boolean): void;
  /** Where focus goes when a press outside closed the menu and nothing took the focus. */
  focusWhenLost?: () => HTMLElement | null;
  onSelectItem(item: MenuActionItem): void;
  /** Menu bar: ← / → past the menu's edge move to the neighbouring menu. */
  onHorizontal?(direction: 1 | -1): void;
  /** Submenus: ← or Esc closes just this level. */
  onCloseSubmenu?(): void;
}

function enabledItems(menu: HTMLElement): HTMLButtonElement[] {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>(':scope > .pb-menu__item:not(:disabled)'));
}

/** useId() made safe for an attribute selector. */
function useChainId(): string {
  useLocale();
  return 'm' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
}

function inChain(node: Node | null, chain: string): boolean {
  const element = node instanceof Element ? node : node?.parentElement;
  return Boolean(element?.closest(`[data-pb-menu-chain="${chain}"]`));
}

function MenuPopup(props: MenuPopupProps) {
  useLocale();
  const { items, initialFocus, chain, root, onDismiss, onSelectItem, onHorizontal, onCloseSubmenu } = props;
  const menuRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const itemRefs = useRef(new Map<number, HTMLButtonElement>());
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [submenu, setSubmenu] = useState<{ index: number; focus: InitialFocus } | null>(null);
  const [theme] = useState(() => themeOf(props.source?.()));
  const [label] = useState(() => {
    if (props.label) return props.label;
    const element = props.source?.();
    return element ? element.getAttribute('aria-label') || element.textContent?.trim() || undefined : undefined;
  });
  const hasCheck = items.some((item) => !isMenuDivider(item) && item.checked !== undefined);
  const hasIcon = items.some((item) => !isMenuDivider(item) && item.icon !== undefined);
  const latest = useLatestRef(props);

  // Measure and place; an anchor element that is gone closes the menu.
  const placeRef = useLatestRef(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const next = computePlacement(latest.current.anchor, menu.offsetWidth, menu.scrollHeight);
    if (!next) {
      latest.current.onDismiss(false);
      return;
    }
    setPlacement((current) => (current && samePlacement(current, next) ? current : next));
  });

  // Place before the first paint (the first render is hidden), and again when the items change.
  useLayoutEffect(() => {
    placeRef.current();
  }, [items, placeRef]);

  // Initial focus once visible: first/last enabled item, or the menu itself (a submenu opened by hover keeps it on its parent item).
  useEffect(() => {
    const menu = menuRef.current;
    if (!placement || focused.current || !menu) return;
    focused.current = true;
    if (initialFocus === 'none') {
      if (root) menu.focus({ preventScroll: true });
      return;
    }
    const enabled = enabledItems(menu);
    const target = initialFocus === 'last' ? enabled[enabled.length - 1] : enabled[0];
    (target ?? menu).focus({ preventScroll: true });
  }, [placement, initialFocus, root]);

  // Light dismiss (root only): a press outside the chain, scrolling that moves the anchor, window blur.
  useEffect(() => {
    if (!root) return;
    const anchorElement = () => {
      const a = latest.current.anchor;
      return a.kind === 'point' ? null : a.element();
    };
    function onPointerDown(event: Event) {
      const target = event.target;
      if (!(target instanceof Node) || inChain(target, chain)) return;
      if (latest.current.ignore?.()?.contains(target)) return;
      latest.current.onDismiss(false);
      // Back to where the menu came from, unless the press focused something else.
      window.setTimeout(() => {
        const active = document.activeElement;
        if (!active || active === document.body) latest.current.focusWhenLost?.()?.focus({ preventScroll: true });
      }, 0);
    }
    function onScroll(event: Event) {
      const target = event.target;
      if (target instanceof Node && inChain(target, chain)) return;
      const element = anchorElement();
      // Scroll containers that do not hold the anchor do not move the menu.
      if (element && target instanceof Node && !target.contains(element)) return;
      latest.current.onDismiss(true);
    }
    function onResize() {
      placeRef.current();
    }
    function onBlur() {
      latest.current.onDismiss(true);
    }
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('blur', onBlur);
    };
  }, [root, chain, latest, placeRef]);

  function activate(item: MenuActionItem, index: number) {
    if (item.disabled) return;
    if (item.submenu) {
      setSubmenu({ index, focus: 'first' });
      return;
    }
    onSelectItem(item);
  }

  function itemIndexOf(element: Element | null): number {
    if (!(element instanceof HTMLElement) || element.parentElement !== menuRef.current) return -1;
    const index = Number(element.dataset.index);
    return Number.isInteger(index) ? index : -1;
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const menu = menuRef.current;
    // Keys from a submenu (a React child, but another DOM subtree) are its own business.
    if (!menu || !menu.contains(event.target as Node) || event.nativeEvent.isComposing) return;
    const enabled = enabledItems(menu);
    const position = enabled.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (i: number) => {
      if (enabled.length === 0) return;
      setSubmenu(null);
      enabled[(i + enabled.length) % enabled.length].focus();
    };
    const index = itemIndexOf(document.activeElement);
    const item = index >= 0 ? items[index] : undefined;
    const action = item && !isMenuDivider(item) ? item : null;
    switch (event.key) {
      case 'ArrowDown':
        focusAt(position + 1);
        break;
      case 'ArrowUp':
        focusAt(position < 0 ? -1 : position - 1);
        break;
      case 'Home':
      case 'PageUp':
        focusAt(0);
        break;
      case 'End':
      case 'PageDown':
        focusAt(-1);
        break;
      case 'ArrowRight':
        if (action?.submenu && !action.disabled) setSubmenu({ index, focus: 'first' });
        else if (onHorizontal) onHorizontal(1);
        break;
      case 'ArrowLeft':
        if (onCloseSubmenu) onCloseSubmenu();
        else if (onHorizontal) onHorizontal(-1);
        break;
      case 'Escape':
        if (onCloseSubmenu) onCloseSubmenu();
        else onDismiss(true);
        break;
      case 'Tab':
        onDismiss(true);
        break;
      case 'Enter':
      case ' ':
        if (action) activate(action, index);
        break;
      default:
        return;
    }
    // Handled here: keep the key away from dialogs, the menu bar and app shortcuts.
    event.preventDefault();
    event.stopPropagation();
  }

  function handleBlur(event: ReactFocusEvent<HTMLDivElement>) {
    if (!root) return;
    const next = event.relatedTarget;
    // No next target (click on nothing, window blur) is handled by the listeners above.
    if (!(next instanceof Node)) return;
    if (inChain(next, chain) || latest.current.ignore?.()?.contains(next)) return;
    onDismiss(false);
  }

  const style: CSSProperties = placement
    ? { top: placement.top, left: placement.left, maxHeight: placement.maxHeight }
    : { top: 0, left: 0, visibility: 'hidden' };
  const open = submenu ? items[submenu.index] : undefined;
  const openItem = open && !isMenuDivider(open) && open.submenu ? open : null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      className={cx('pb-menu', placement?.above && 'pb-menu--above', !root && 'pb-menu--sub')}
      style={style}
      data-theme={theme}
      data-pb-layer=""
      data-pb-menu-chain={chain}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item, index) =>
        isMenuDivider(item) ? (
          <div key={`divider-${index}`} role="separator" className="pb-menu__divider" />
        ) : (
          <button
            key={item.id}
            ref={(element) => {
              if (element) itemRefs.current.set(index, element);
              else itemRefs.current.delete(index);
            }}
            type="button"
            role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={item.checked}
            aria-keyshortcuts={ariaShortcut(item.shortcut)}
            aria-haspopup={item.submenu ? 'menu' : undefined}
            aria-expanded={item.submenu ? submenu?.index === index : undefined}
            tabIndex={-1}
            disabled={item.disabled}
            data-index={index}
            className={cx(
              'pb-menu__item',
              item.danger && 'pb-menu__item--danger',
              item.submenu && submenu?.index === index && 'pb-menu__item--open',
            )}
            onClick={() => activate(item, index)}
            onMouseEnter={(event) => {
              if (item.disabled) return;
              event.currentTarget.focus({ preventScroll: true });
              setSubmenu(item.submenu ? { index, focus: 'none' } : null);
            }}
          >
            {hasCheck && (
              <span className="pb-menu__check" aria-hidden="true">
                {item.checked && <Icon name="check" size={12} />}
              </span>
            )}
            {hasIcon && (
              <span className="pb-menu__icon" aria-hidden="true">
                {item.icon && <Icon name={item.icon} size={14} />}
              </span>
            )}
            <span className="pb-menu__label">{item.label}</span>
            {item.shortcut && (
              <span className="pb-menu__shortcut" aria-hidden="true">
                {item.shortcut}
              </span>
            )}
            {item.submenu && <Icon name="chevronRight" size={10} className="pb-menu__chevron" />}
          </button>
        ),
      )}
      {openItem && submenu && (
        <MenuPopup
          key={`${submenu.index}:${submenu.focus}`}
          items={openItem.submenu ?? []}
          anchor={{ kind: 'side', element: () => itemRefs.current.get(submenu.index) ?? null }}
          initialFocus={submenu.focus}
          label={openItem.label}
          source={props.source}
          chain={chain}
          root={false}
          onDismiss={onDismiss}
          onSelectItem={onSelectItem}
          onCloseSubmenu={() => {
            const index = submenu.index;
            setSubmenu(null);
            itemRefs.current.get(index)?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>,
    document.body,
  );
}

// -------------------------------------------------------------- menu button

/**
 * Drop-down menu on a button. Opens below the trigger (flips above / clamps to
 * the viewport), in a portal. Keys: ↑/↓ (wrap), Home/End, Enter/Space selects,
 * → / ← open and close submenus, Esc and Tab close; ↓/↑ on the trigger open it.
 * Outside press, scrolling the trigger and window blur close it; a resize re-places it.
 * Focus returns to the trigger, and `onSelect` runs after that, so a dialog opened
 * from it restores focus to the trigger too.
 */
export function Menu({ trigger, items, align = 'start' }: MenuProps) {
  useLocale();
  const [openWith, setOpenWith] = useState<InitialFocus | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const chain = useChainId();

  const close = useCallback((restoreFocus: boolean) => {
    setOpenWith(null);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const toggle = useCallback(() => {
    setOpenWith((current) => (current ? null : 'first'));
  }, []);

  // ↓ / ↑ on the trigger open the menu (APG menu button). A listener on the trigger itself, not global.
  useEffect(() => {
    const element = triggerRef.current;
    if (!element) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      setOpenWith(event.key === 'ArrowUp' ? 'last' : 'first');
    }
    element.addEventListener('keydown', onKeyDown);
    return () => element.removeEventListener('keydown', onKeyDown);
  });

  return (
    <>
      {trigger({ ref: triggerRef, onClick: toggle, 'aria-haspopup': 'menu', 'aria-expanded': openWith !== null })}
      {openWith && typeof document !== 'undefined' && (
        <MenuPopup
          items={items}
          anchor={{ kind: 'below', element: () => triggerRef.current, align }}
          initialFocus={openWith}
          source={() => triggerRef.current}
          chain={chain}
          root
          ignore={() => triggerRef.current}
          focusWhenLost={() => triggerRef.current}
          onDismiss={close}
          onSelectItem={(item) => {
            close(true);
            item.onSelect?.();
          }}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------- context menu

export interface ContextMenuProps {
  items: readonly MenuItem[];
  /** Viewport point to open at (clientX/clientY of the right-click, or under the focused row for Shift+F10). null = closed. */
  position: { x: number; y: number } | null;
  onClose(): void;
  /** Accessible name of the menu. */
  label?: string;
}

/**
 * Right-click menu, controlled by `position`. Opens with the first item
 * focused; on close focus goes back to the element that had it when the menu
 * opened (e.g. the table row), and `onSelect` runs after that.
 */
export function ContextMenu({ items, position, onClose, label }: ContextMenuProps) {
  useLocale();
  const chain = useChainId();
  if (!position || typeof document === 'undefined') return null;
  return (
    <ContextMenuSurface
      key={`${position.x},${position.y}`}
      chain={chain}
      items={items}
      position={position}
      onClose={onClose}
      label={label}
    />
  );
}

function ContextMenuSurface({
  chain,
  items,
  position,
  onClose,
  label,
}: ContextMenuProps & { chain: string; position: { x: number; y: number } }) {
  useLocale();
  // Read while rendering the opening frame, before the menu takes focus.
  const [opener] = useState(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body ? active : null;
  });
  const restore = () => {
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  return (
    <MenuPopup
      items={items}
      anchor={{ kind: 'point', x: position.x, y: position.y }}
      initialFocus="first"
      label={label}
      source={() => opener}
      chain={chain}
      root
      focusWhenLost={() => (opener?.isConnected ? opener : null)}
      onDismiss={(restoreFocus) => {
        onClose();
        if (restoreFocus) restore();
      }}
      onSelectItem={(item) => {
        onClose();
        restore();
        item.onSelect?.();
      }}
    />
  );
}

// ----------------------------------------------------------------- menu bar

export interface MenuBarMenu {
  id: string;
  label: string;
  items: readonly MenuItem[];
  /** Alt+<letter> opens this menu directly (physical key, so it works in 한글 mode too), e.g. 'F'. */
  accessKey?: string;
}

export interface MenuBarProps {
  menus: readonly MenuBarMenu[];
  'aria-label'?: string;
  /** While a modal dialog is open: Alt / F10 / Alt+letter do nothing and any open menu closes. */
  disabled?: boolean;
  className?: string;
}

/**
 * Classic window menu bar (파일 · 편집 · 보기 …). Mouse: click opens, hovering
 * another title while one is open switches. Keyboard: Alt (pressed and
 * released alone) or F10 focuses the bar, Alt+letter opens a menu, ←/→ move
 * between titles (and between open menus), ↓/Enter/Space open, Esc closes the
 * menu and then leaves the bar; focus goes back to where it was before.
 */
export function MenuBar({ menus, 'aria-label': ariaLabel = t("메뉴"), disabled = false, className }: MenuBarProps) {
  useLocale();
  const barRef = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  const chain = useChainId();
  const [open, setOpen] = useState<{ index: number; focus: InitialFocus } | null>(null);
  /** Where focus was before the bar was entered from the keyboard or a menu was opened. */
  const returnTo = useRef<HTMLElement | null>(null);
  const latest = useLatestRef({ menus, disabled, open });

  const rememberFocus = useCallback(() => {
    const current = document.activeElement;
    if (current instanceof HTMLElement && current !== document.body && !barRef.current?.contains(current) && !inChain(current, chain)) {
      returnTo.current = current;
    }
  }, [chain]);

  const leave = useCallback(() => {
    setOpen(null);
    const target = returnTo.current;
    returnTo.current = null;
    if (target?.isConnected) target.focus({ preventScroll: true });
    else if (barRef.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  }, []);

  const focusTitle = useCallback((index: number) => {
    buttons.current.get(index)?.focus({ preventScroll: true });
  }, []);

  // Alt alone / F10 toggle the bar; Alt+letter opens a menu. Window-level, so it works from anywhere.
  useEffect(() => {
    let altAlone = false;
    function onKeyDown(event: KeyboardEvent) {
      if (latest.current.disabled) {
        altAlone = false;
        return;
      }
      if (event.key === 'Alt') {
        altAlone = !event.repeat && !event.ctrlKey && !event.shiftKey && !event.metaKey;
        return;
      }
      altAlone = false;
      if (event.defaultPrevented || event.isComposing) return;
      const inBar = barRef.current?.contains(document.activeElement) ?? false;
      if (event.key === 'F10' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        if (inBar || latest.current.open) leave();
        else {
          rememberFocus();
          focusTitle(0);
        }
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey) {
        const letter = /^Key([A-Z])$/.exec(event.code)?.[1];
        const index = letter ? latest.current.menus.findIndex((m) => m.accessKey?.toUpperCase() === letter) : -1;
        if (index < 0) return;
        event.preventDefault();
        if (!inBar && !latest.current.open) rememberFocus();
        setOpen({ index, focus: 'first' });
      }
    }
    function onKeyUp(event: KeyboardEvent) {
      if (event.key !== 'Alt' || !altAlone) return;
      altAlone = false;
      if (latest.current.disabled) return;
      event.preventDefault();
      const inBar = barRef.current?.contains(document.activeElement) ?? false;
      if (inBar || latest.current.open) leave();
      else {
        rememberFocus();
        focusTitle(0);
      }
    }
    function onPointerDown() {
      altAlone = false;
    }
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [latest, leave, rememberFocus, focusTitle]);

  // A dialog opening closes any open menu.
  useEffect(() => {
    if (disabled) setOpen(null);
  }, [disabled]);

  const count = menus.length;

  function openMenu(index: number, focus: InitialFocus) {
    setOpen({ index, focus });
  }

  function handleTitleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    switch (event.key) {
      case 'ArrowRight':
        focusTitle((index + 1) % count);
        break;
      case 'ArrowLeft':
        focusTitle((index - 1 + count) % count);
        break;
      case 'Home':
        focusTitle(0);
        break;
      case 'End':
        focusTitle(count - 1);
        break;
      case 'ArrowDown':
      case 'Enter':
      case ' ':
        openMenu(index, 'first');
        break;
      case 'ArrowUp':
        openMenu(index, 'last');
        break;
      case 'Escape':
      case 'Tab':
        leave();
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  const current = open ? menus[open.index] : undefined;

  return (
    <div ref={barRef} role="menubar" aria-label={ariaLabel} className={cx('pb-menubar', className)}>
      {menus.map((menu, index) => (
        <button
          key={menu.id}
          ref={(element) => {
            if (element) buttons.current.set(index, element);
            else buttons.current.delete(index);
          }}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={open?.index === index}
          aria-keyshortcuts={menu.accessKey ? `Alt+${menu.accessKey.toUpperCase()}` : undefined}
          // Not a Tab stop: the bar is reached with Alt or F10, like a native menu bar.
          tabIndex={-1}
          // A dialog is open: the bar is visible but out of reach, like a native window's under a modal.
          disabled={disabled}
          className={cx('pb-menubar__item', open?.index === index && 'pb-menubar__item--open')}
          onMouseDown={(event) => {
            if (!open) rememberFocus();
            // The title must not take focus from the mouse (the menu takes it).
            event.preventDefault();
          }}
          onClick={() => {
            if (open?.index === index) setOpen(null);
            else openMenu(index, 'none');
          }}
          onMouseEnter={() => {
            if (open && open.index !== index) openMenu(index, 'none');
          }}
          onKeyDown={(event) => handleTitleKeyDown(event, index)}
        >
          {menu.label}
        </button>
      ))}
      {open && current && typeof document !== 'undefined' && (
        <MenuPopup
          key={`${open.index}:${open.focus}`}
          items={current.items}
          anchor={{ kind: 'below', element: () => buttons.current.get(open.index) ?? null, align: 'start' }}
          initialFocus={open.focus}
          label={current.label}
          source={() => barRef.current}
          chain={chain}
          root
          ignore={() => barRef.current}
          onDismiss={(restoreFocus) => {
            const index = open.index;
            setOpen(null);
            // Esc keeps the keyboard in the bar (a second Esc leaves it); a press elsewhere leaves it alone.
            if (restoreFocus) focusTitle(index);
            else returnTo.current = null;
          }}
          onSelectItem={(item) => {
            leave();
            item.onSelect?.();
          }}
          onHorizontal={(direction) => openMenu((open.index + direction + count) % count, 'first')}
        />
      )}
    </div>
  );
}
