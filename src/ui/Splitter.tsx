import { t, useLocale } from '../lib/i18n';
import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { cx } from './utils';
import './Splitter.css';

export interface SplitterProps {
  /** Current width of the pane it sizes, in px. */
  value: number;
  min: number;
  max: number;
  /** Double-click (and Enter) go back to this. */
  defaultValue: number;
  onChange(value: number): void;
  /**
   * Which side of the splitter the sized pane is on: 'before' (left; dragging
   * right grows it) or 'after' (right; dragging left grows it).
   */
  pane: 'before' | 'after';
  /** Accessible name, e.g. '탐색 창 너비'. */
  label: string;
  /** Arrow-key step in px (Shift = 4×). Default 10. */
  step?: number;
  className?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.round(Math.min(Math.max(value, min), Math.max(min, max)));
}

/**
 * Vertical pane splitter: a 5px drag handle over a hairline. Drag with the
 * mouse (pointer capture), ←/→ from the keyboard, Home/End for min/max,
 * double-click or Enter resets. Exposed as a focusable `separator` with its
 * value, like a native splitter.
 */
export function Splitter({ value, min, max, defaultValue, onChange, pane, label, step = 10, className }: SplitterProps) {
  useLocale();
  const drag = useRef<{ x: number; start: number; pointer: number } | null>(null);
  const sign = pane === 'before' ? 1 : -1;
  const shown = clamp(value, min, max);

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    drag.current = { x: event.clientX, start: shown, pointer: event.pointerId };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId) return;
    const next = clamp(state.start + sign * (event.clientX - state.x), min, max);
    if (next !== shown) onChange(next);
  }

  function end(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current || drag.current.pointer !== event.pointerId) return;
    drag.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const amount = event.shiftKey ? step * 4 : step;
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = shown + sign * amount;
        break;
      case 'ArrowLeft':
        next = shown - sign * amount;
        break;
      case 'Home':
        next = min;
        break;
      case 'End':
        next = max;
        break;
      case 'Enter':
        next = defaultValue;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    onChange(clamp(next, min, max));
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={shown}
      aria-valuemin={min}
      aria-valuemax={Math.max(min, max)}
      tabIndex={0}
      title={t("{0} — 끌어서 조절, 두 번 클릭하면 기본 크기", label)}
      className={cx('pb-splitter', className)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onDoubleClick={() => onChange(clamp(defaultValue, min, max))}
      onKeyDown={handleKeyDown}
    />
  );
}