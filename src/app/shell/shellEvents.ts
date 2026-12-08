// Shell-local UI requests that are not store state: Ctrl+M asks the command
// bar to open its 이동 ▾ menu, and the 도움말 dialogs (F1, 정보) are open or not.
import { useSyncExternalStore } from 'react';

type Listener = () => void;

const moveMenuListeners = new Set<Listener>();

/** Ctrl+M / 프롬프트 › 카테고리로 이동: opens the command bar's 이동 menu. */
export function requestMoveMenu(): void {
  moveMenuListeners.forEach((listener) => listener());
}

export function onMoveMenuRequest(listener: Listener): () => void {
  moveMenuListeners.add(listener);
  return () => {
    moveMenuListeners.delete(listener);
  };
}

export type HelpDialogKind = 'shortcuts' | 'about' | 'start-guide' | 'insights' | null;
export type HelpDialog = HelpDialogKind;

let helpDialog: HelpDialog = null;
const helpListeners = new Set<Listener>();

export function openHelpDialog(kind: HelpDialog): void {
  if (helpDialog === kind) return;
  helpDialog = kind;
  helpListeners.forEach((listener) => listener());
}

export function getHelpDialog(): HelpDialog {
  return helpDialog;
}

function subscribeHelp(listener: Listener): () => void {
  helpListeners.add(listener);
  return () => {
    helpListeners.delete(listener);
  };
}

export function useHelpDialog(): HelpDialog {
  return useSyncExternalStore(subscribeHelp, getHelpDialog, getHelpDialog);
}
