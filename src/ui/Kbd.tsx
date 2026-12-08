import type { ReactNode } from 'react';
import './Kbd.css';

export interface KbdProps {
  children: ReactNode;
}

/** Keyboard shortcut badge, e.g. <Kbd>Ctrl K</Kbd> in the title-bar search. */
export function Kbd({ children }: KbdProps) {
  return <kbd className="pb-kbd">{children}</kbd>;
}
