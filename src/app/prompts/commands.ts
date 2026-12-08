import { t } from '../../lib/i18n';
// Prompt commands shared by the command bar, the menu bar and the table's
// right-click menu, so all three say the same thing with the same shortcuts.
import type { Category, Prompt } from '../../lib/types';
import type { MenuItem } from '../../ui';
import type { AppActions } from '../store';

/** Shortcut texts shown in menus and tooltips (the keys themselves live in the shell keyboard hook and the table). */
export const SHORTCUTS = {
  newPrompt: 'Ctrl+N',
  copy: 'Ctrl+Enter',
  copyRaw: 'Ctrl+Shift+C',
  edit: 'F2',
  duplicate: 'Ctrl+D',
  move: 'Ctrl+M',
  favorite: 'Ctrl+B',
  delete: 'Del',
  search: 'Ctrl+F',
  settings: 'Ctrl+,',
  reload: 'F5',
  help: 'F1',
} as const;

/** `카테고리로 이동` choices: every category, the current one checked and disabled. */
export function moveMenuItems(prompt: Prompt | null, categories: readonly Category[], actions: AppActions): MenuItem[] {
  return categories.map((category) => ({
    id: `move-${category.id}`,
    label: category.name,
    checked: prompt !== null && prompt.categoryId === category.id,
    disabled: prompt === null || prompt.categoryId === category.id,
    onSelect: () => {
      if (prompt) void actions.movePrompt(prompt.id, category.id);
    },
  }));
}

/** The right-click menu of a prompt (also the 프롬프트 menu's body). */
export function promptMenuItems(prompt: Prompt | null, categories: readonly Category[], actions: AppActions): MenuItem[] {
  const none = prompt === null;
  const id = prompt?.id ?? '';
  return [
    { id: 'copy', label: t("채워서 복사"), shortcut: SHORTCUTS.copy, disabled: none, onSelect: () => void actions.copyFilledPrompt(id) },
    { id: 'copy-raw', label: t("그대로 복사"), shortcut: SHORTCUTS.copyRaw, disabled: none, onSelect: () => void actions.copyRawPrompt(id) },
    { type: 'divider' },
    { id: 'edit', label: t("편집"), shortcut: SHORTCUTS.edit, disabled: none, onSelect: () => actions.openEditPrompt(id) },
    { id: 'duplicate', label: t("복제"), shortcut: SHORTCUTS.duplicate, disabled: none, onSelect: () => void actions.duplicatePrompt(id) },
    {
      id: 'move',
      label: t("카테고리로 이동"),
      disabled: none || categories.length < 2,
      submenu: moveMenuItems(prompt, categories, actions),
    },
    {
      id: 'favorite',
      label: prompt?.favorite ? t("즐겨찾기에서 빼기") : t("즐겨찾기에 추가"),
      shortcut: SHORTCUTS.favorite,
      disabled: none,
      onSelect: () => void actions.toggleFavorite(id),
    },
    { type: 'divider' },
    {
      id: 'delete',
      label: t("삭제"),
      shortcut: SHORTCUTS.delete,
      danger: true,
      disabled: none,
      onSelect: () => actions.openDialog('prompt-delete', id),
    },
  ];
}

/** CSS colour of a category's bar, by its position in the category list (8 colours, then repeating). */
export function categoryColor(index: number): string {
  return `var(--pb-cat-${((index % 8) + 8) % 8})`;
}
