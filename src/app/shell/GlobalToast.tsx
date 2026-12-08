import { useRef, type MouseEvent } from 'react';
import { Button, InfoBar } from '../../ui';
import { useActions, useAppState, type AppState } from '../store';
import { focusContentFallback } from './overlays';

const selectToast = (s: AppState) => s.toast;

/** Clicking the ✕ must not move focus (e.g. out of an open dialog, which would pull it back onto its first button). */
function keepFocusOnButtons(event: MouseEvent<HTMLDivElement>) {
  if (event.target instanceof Element && event.target.closest('button')) event.preventDefault();
}

/** Detail feedback shares this surface while the reading pane is hidden. */
export function GlobalToast({ showDetailFallback = false }: { showDetailFallback?: boolean }) {
  const toast = useAppState(selectToast);
  const actions = useActions();
  const barRef = useRef<HTMLDivElement>(null);

  function dismiss() {
    const hadFocus = barRef.current?.contains(document.activeElement) ?? false;
    actions.dismissToast();
    // Closed from the keyboard: land in the list instead of on <body>.
    if (hadFocus) focusContentFallback();
  }

  return (
    <div className="pb-global-toast">
      {toast && (toast.placement === 'global' || showDetailFallback) && (
        <div key={toast.id} ref={barRef} className="pb-global-toast__bar" onMouseDown={keepFocusOnButtons}>
          <InfoBar severity={toast.severity} title={toast.title} message={toast.message} onClose={dismiss}
            action={toast.action && <Button onClick={toast.action.onClick}>{toast.action.label}</Button>} />
        </div>
      )}
    </div>
  );
}
