import { useEffect } from 'react';
import { onFocusSearch } from '../../lib/api';
import { getState, useActions } from '../store';
import { isInOverlay, isOverlayOpen, isTextField } from './overlays';
import { openHelpDialog, requestMoveMenu } from './shellEvents';

/**
 * Letter of a shortcut key. With the Korean IME in 한글 mode `event.key` is a
 * jamo (Ctrl+ㅏ), so fall back to the physical key code.
 */
function letterOf(event: KeyboardEvent): string {
  if (event.key.length === 1 && /[a-z]/i.test(event.key)) return event.key.toLowerCase();
  const match = /^Key([A-Z])$/.exec(event.code);
  return match ? match[1].toLowerCase() : '';
}

/**
 * App-wide shortcuts on one window keydown listener (none while a dialog, the
 * editor or a menu is open — they own the keyboard):
 * Ctrl+F / Ctrl+K search · Esc clears the search · Ctrl+N new prompt ·
 * Ctrl+E edit · Ctrl+D duplicate · Ctrl+B favourite · Ctrl+M move ·
 * Ctrl+Enter copy · Ctrl+Shift+C copy as is · Ctrl+, settings · F5 reload ·
 * F1 shortcuts; outside text fields also ↑/↓ (selection), F2 (edit) and Del.
 * The table and the nav tree handle their own keys first and stop them.
 * Also focuses the search box when Rust emits `promptbox://focus-search`.
 */
export function useShellKeyboard(blocked: () => boolean, bulkMode = false): void {
  const actions = useActions();

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const state = getState();
      if (state.status !== 'ready') return;
      if (state.dialog.kind !== null || state.editor.open || blocked() || isInOverlay(event.target)) return;

      const mod = event.ctrlKey || event.metaKey;
      const plain = !mod && !event.altKey && !event.shiftKey;
      const selectedId = bulkMode ? null : state.selectedPromptId;
      const inText = isTextField(event.target);

      if (event.key === 'Escape') {
        // From anywhere but another text field (the search box clears itself on Esc).
        if (plain && state.query !== '' && !inText && !isOverlayOpen()) {
          event.preventDefault();
          actions.setQuery('');
        }
        return;
      }
      if (plain && event.key === 'F5') {
        event.preventDefault(); // also: no WebView reload, which would drop unsaved values
        void actions.reloadLibrary();
        return;
      }
      if (plain && event.key === 'F1') {
        event.preventDefault();
        openHelpDialog('shortcuts');
        return;
      }

      if (mod && !event.altKey) {
        const letter = letterOf(event);
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          if (!event.repeat && selectedId) void actions.copyFilledPrompt(selectedId);
          return;
        }
        if (event.shiftKey) {
          if (letter === 'c' && !inText) {
            // In a text field Ctrl+Shift+C stays the field's (no conflict there: it copies nothing special).
            event.preventDefault();
            if (!event.repeat && selectedId) void actions.copyRawPrompt(selectedId);
          }
          return;
        }
        switch (letter) {
          case 'k':
          case 'f':
            event.preventDefault();
            actions.requestSearchFocus();
            return;
          case 'n':
            event.preventDefault();
            actions.openCreatePrompt(state.view.kind === 'category' ? state.view.categoryId : null);
            return;
          case 'e':
            event.preventDefault();
            if (selectedId) actions.openEditPrompt(selectedId);
            return;
          case 'd':
            event.preventDefault(); // the WebView's "bookmark" otherwise
            if (selectedId && !event.repeat) void actions.duplicatePrompt(selectedId);
            return;
          case 'b':
            event.preventDefault();
            if (selectedId && !event.repeat) void actions.toggleFavorite(selectedId);
            return;
          case 'm':
            event.preventDefault();
            if (selectedId) requestMoveMenu();
            return;
          default:
            if (event.key === ',' || event.code === 'Comma') {
              event.preventDefault();
              actions.openDialog('settings');
            }
            return;
        }
      }

      if (!plain || inText || bulkMode) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        actions.moveSelection(event.key === 'ArrowDown' ? 1 : -1);
      } else if (event.key === 'F2' && selectedId) {
        event.preventDefault();
        actions.openEditPrompt(selectedId);
      } else if (event.key === 'Delete' && selectedId) {
        event.preventDefault();
        actions.openDialog('prompt-delete', selectedId);
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actions, blocked, bulkMode]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    onFocusSearch(() => {
      // The global shortcut only brings the window back; an open dialog, editor or menu keeps the focus
      // (moving it would also let the dialog's focus trap pull it back onto a button).
      const state = getState();
      if (state.dialog.kind !== null || state.editor.open || blocked() || isOverlayOpen()) return;
      actions.requestSearchFocus();
    }).then(
      (stop) => {
        if (disposed) stop();
        else unlisten = stop;
      },
      () => {
        // No event bridge (e.g. outside Tauri): Ctrl+F still works.
      },
    );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [actions, blocked]);
}
