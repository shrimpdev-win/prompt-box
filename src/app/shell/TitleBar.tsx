import { t, useLocale } from '../../lib/i18n';
import { useEffect, useState, type MouseEvent } from 'react';
import appIcon from '../../../src-tauri/icons/app-icon.svg';
import { isTauri, windowControls } from '../../lib/api';
import { Icon, MenuBar } from '../../ui';
import { selectViewTitle, useAppState, type AppState } from '../store';
import type { LayoutApi } from './layout';
import { useMainMenu } from './mainMenu';

const selectTitle = (s: AppState) => (s.status === 'ready' ? selectViewTitle(s) : '');

/** A mouse press that must not move the focus (caption buttons never take it, like native ones). */
function keepFocus(event: MouseEvent) {
  event.preventDefault();
}

function CaptionButtons() {
  useLocale();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    windowControls.isMaximized().then(
      (value) => {
        if (!disposed) setMaximized(value);
      },
      () => {},
    );
    windowControls
      .onResized((value) => {
        if (!disposed) setMaximized(value);
      })
      .then(
        (stop) => {
          if (disposed) stop();
          else unlisten = stop;
        },
        () => {},
      );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const ignore = () => {};
  return (
    <div className="pb-caption-buttons">
      <button
        type="button"
        className="pb-caption-button"
        tabIndex={-1}
        aria-label={t("최소화")}
        title={t("최소화")}
        onMouseDown={keepFocus}
        onClick={() => void windowControls.minimize().catch(ignore)}
      >
        <Icon name="minimize" size={12} />
      </button>
      <button
        type="button"
        className="pb-caption-button"
        tabIndex={-1}
        aria-label={maximized ? t("이전 크기로 복원") : t("최대화")}
        title={maximized ? t("이전 크기로 복원") : t("최대화")}
        onMouseDown={keepFocus}
        onClick={() => void windowControls.toggleMaximize().catch(ignore)}
      >
        <Icon name={maximized ? 'restore' : 'maximize'} size={12} />
      </button>
      <button
        type="button"
        className="pb-caption-button pb-caption-button--close"
        tabIndex={-1}
        aria-label={t("닫기")}
        title={t("닫기")}
        onMouseDown={keepFocus}
        onClick={() => void windowControls.close().catch(ignore)}
      >
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}

export interface TitleBarProps {
  bulkMode?: boolean;
  /** A dialog or the editor is open: the menu bar is out of reach (the window can still be moved and closed). */
  modalOpen: boolean;
  layout: LayoutApi;
}

/**
 * 32px custom title bar: app mark, the menu bar (파일 · 편집 · 보기 · 프롬프트 ·
 * 도움말), a title centred in the remaining space, and 46×32 caption buttons (Tauri only).
 * Everything that is not a control is a drag region. Dialogs start below it
 * (--pb-dialog-inset-top in shell.css), so the window stays movable.
 */
export function TitleBar({ modalOpen, layout, bulkMode = false }: TitleBarProps) {
  useLocale();
  const title = useAppState(selectTitle);
  const windowTitle = title ? t("프롬프트박스 — {0}", title) : t("프롬프트박스");
  const menus = useMainMenu(layout, bulkMode);
  return (
    <header className="pb-titlebar" data-tauri-drag-region>
      <h1 className="pb-visually-hidden">{t("프롬프트박스")}</h1>
      <img className="pb-titlebar__mark" src={appIcon} width={16} height={16} alt="" aria-hidden="true" />
      <MenuBar menus={menus} aria-label={t("메뉴")} disabled={modalOpen} className="pb-titlebar__menubar" />
      <div className="pb-titlebar__title" title={windowTitle} data-tauri-drag-region>
        {windowTitle}
      </div>
      <div className="pb-titlebar__end" data-tauri-drag-region>
        {isTauri() && <CaptionButtons />}
      </div>
    </header>
  );
}
