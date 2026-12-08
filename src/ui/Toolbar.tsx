import type { HTMLAttributes, KeyboardEvent, ReactNode } from 'react';
import { cx, isTextEntry } from './utils';
import './Toolbar.css';

export interface ToolbarProps extends Omit<HTMLAttributes<HTMLDivElement>, 'role'> {
  'aria-label': string;
  children: ReactNode;
}

/**
 * role="toolbar" row. Buttons stay normal Tab stops; ←/→ (and Home/End) also
 * move between the enabled buttons, skipping text fields, which keep their
 * arrow keys.
 */
export function Toolbar({ className, children, onKeyDown, ...rest }: ToolbarProps) {
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    if (isTextEntry(event.target)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0 || buttons.length === 0) return;
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % buttons.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else next = buttons.length - 1;
    event.preventDefault();
    buttons[next].focus();
  }
  return (
    <div role="toolbar" className={cx('pb-toolbar', className)} onKeyDown={handleKeyDown} {...rest}>
      {children}
    </div>
  );
}

/** Thin vertical divider between toolbar groups. */
export function ToolbarSeparator() {
  return <span role="separator" aria-orientation="vertical" className="pb-toolbar__separator" />;
}