import { Window as TauriWindow } from '@tauri-apps/api/window';
import { hideDockWindow, isTauri, showDockWindow } from '../../lib/api';
import { t } from '../../lib/i18n';

let browserDock: Window | null = null;

export async function dockVisible() {
  if (!isTauri()) return browserDock !== null && !browserDock.closed;
  const dock = await TauriWindow.getByLabel('dock');
  return dock ? dock.isVisible() : false;
}

export async function openDock() {
  if (isTauri()) return showDockWindow();
  if (browserDock && !browserDock.closed) {
    browserDock.focus();
    return;
  }
  browserDock = window.open('?window=dock', 'promptbox-dock', 'width=360,height=800');
  if (!browserDock) throw new Error(t("도킹 창을 열지 못했어요"));
}

export async function toggleDock() {
  if (await dockVisible()) {
    if (isTauri()) await hideDockWindow();
    else browserDock?.close();
    return false;
  }
  await openDock();
  return true;
}
