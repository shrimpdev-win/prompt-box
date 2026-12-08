import { t, useLocale } from '../../lib/i18n';
import { useEffect, useRef, useState } from 'react';
import { toError } from '../../lib/api';
import { Button, Menu, Toolbar, ToolbarSeparator, ariaShortcut } from '../../ui';
import { SHORTCUTS, moveMenuItems } from '../prompts';
import { selectCategories, selectSelectedPrompt, useActions, useAppState, type AppState } from '../store';
import { SearchBox } from './SearchBox';
import { onMoveMenuRequest } from './shellEvents';
import { dockVisible, toggleDock } from './dockWindow';

const selectCurrentCategoryId = (s: AppState) => (s.view.kind === 'category' ? s.view.categoryId : null);

/** Tooltip text: what the command does, then its shortcut. */
function tip(label: string, shortcut: string): string {
  return `${label} (${shortcut})`;
}

/**
 * 40px command bar: `새 프롬프트` (accent), then icon + label commands for the
 * selected prompt — 복사 · 편집 · 복제 · 이동 ▾ · 즐겨찾기 · 삭제, disabled
 * without a selection, tooltips with their shortcuts — and the search box.
 */
export function CommandBar({
  searchBlocked,
  grid = false,
  onToggleGrid,
}: {
  searchBlocked: boolean;
  grid?: boolean;
  onToggleGrid?(): void;
}) {
  useLocale();
  const prompt = useAppState(selectSelectedPrompt);
  const categories = useAppState(selectCategories);
  const categoryId = useAppState(selectCurrentCategoryId);
  const actions = useActions();
  const moveRef = useRef<HTMLButtonElement | null>(null);
  const none = prompt === null;
  const id = prompt?.id ?? '';
  const [dockOpen, setDockOpen] = useState(false);
  const changingDock = useRef(false);
  useEffect(() => {
    let mounted = true;
    const refresh = () => { void dockVisible().then(visible => {
      if (mounted && !changingDock.current) setDockOpen(visible);
    }, () => {}); };
    refresh();
    window.addEventListener('focus', refresh);
    return () => { mounted = false; window.removeEventListener('focus', refresh); };
  }, []);

  async function changeDock() {
    if (changingDock.current) return;
    changingDock.current = true;
    try {
      setDockOpen(await toggleDock());
    } catch (error) {
      actions.showToast({ severity: 'critical', title: t("도킹 창을 열지 못했어요"), message: toError(error).message });
    } finally {
      changingDock.current = false;
    }
  }

  // Ctrl+M opens the 이동 menu (from the keyboard: the first category is focused).
  useEffect(
    () =>
      onMoveMenuRequest(() => {
        const button = moveRef.current;
        if (button && !button.disabled && button.getAttribute('aria-expanded') !== 'true') {
          button.focus({ preventScroll: true });
          button.click();
        }
      }),
    [],
  );

  return (
    <Toolbar aria-label={t("명령")} className="pb-commandbar">
      <Button
        variant="accent"
        icon="plus"
        className="pb-commandbar__new"
        title={tip(t("새 프롬프트"), SHORTCUTS.newPrompt)}
        aria-keyshortcuts={ariaShortcut(SHORTCUTS.newPrompt)}
        onClick={() => actions.openCreatePrompt(categoryId)}
      >{t("새 프롬프트")}</Button>
      {!grid && (
        <>
          <ToolbarSeparator />
          <Button
            variant="subtle"
            icon="copy"
            disabled={none}
            title={tip(t("채워서 복사"), SHORTCUTS.copy)}
            aria-keyshortcuts={ariaShortcut(SHORTCUTS.copy)}
            onClick={() => void actions.copyFilledPrompt(id)}
          >{t("복사")}</Button>
          <Button
            variant="subtle"
            icon="edit"
            disabled={none}
            title={tip(t("편집"), SHORTCUTS.edit)}
            aria-keyshortcuts="F2"
            onClick={() => actions.openEditPrompt(id)}
          >{t("편집")}</Button>
          <Button
            variant="subtle"
            icon="duplicate"
            disabled={none}
            title={tip(t("복제"), SHORTCUTS.duplicate)}
            aria-keyshortcuts={ariaShortcut(SHORTCUTS.duplicate)}
            onClick={() => void actions.duplicatePrompt(id)}
          >{t("복제")}</Button>
          <Menu
            items={moveMenuItems(prompt, categories, actions)}
            trigger={(p) => (
              <Button
                ref={(element) => {
                  moveRef.current = element;
                  if (typeof p.ref === 'function') p.ref(element);
                  else if (p.ref) (p.ref as { current: HTMLButtonElement | null }).current = element;
                }}
                onClick={p.onClick}
                aria-haspopup={p['aria-haspopup']}
                aria-expanded={p['aria-expanded']}
                variant="subtle"
                icon="move"
                iconEnd="chevronDown"
                disabled={none || categories.length < 2}
                title={tip(t("카테고리로 이동"), SHORTCUTS.move)}
                aria-keyshortcuts={ariaShortcut(SHORTCUTS.move)}
              >{t("이동")}</Button>
            )}
          />
          <Button
            variant="subtle"
            icon="star"
            disabled={none}
            aria-pressed={prompt?.favorite ?? false}
            title={tip(prompt?.favorite ? t("즐겨찾기에서 빼기") : t("즐겨찾기에 추가"), SHORTCUTS.favorite)}
            aria-keyshortcuts={ariaShortcut(SHORTCUTS.favorite)}
            className="pb-commandbar__favorite"
            onClick={() => void actions.toggleFavorite(id)}
          >{t("즐겨찾기")}</Button>
          <Button
            variant="subtle"
            icon="trash"
            disabled={none}
            title={tip(t("삭제"), SHORTCUTS.delete)}
            aria-keyshortcuts="Delete"
            onClick={() => actions.openDialog('prompt-delete', id)}
          >{t("삭제")}</Button>
        </>
      )}
      <span className="pb-commandbar__spacer" />
      {onToggleGrid && (
        <Button variant="subtle" icon={grid ? 'list' : 'grid'} aria-pressed={grid}
          title={grid ? t("목록 보기") : t("대량 정리")} onClick={onToggleGrid}>
          {grid ? t("목록 보기") : t("대량 정리")}
        </Button>
      )}
      <Button variant="subtle" icon="restore" aria-pressed={dockOpen} title={t("도킹 패널")}
        onClick={() => void changeDock()}>{t("도킹 패널")}</Button>
      <SearchBox blocked={searchBlocked} />
    </Toolbar>
  );
}
