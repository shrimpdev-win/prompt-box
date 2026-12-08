import { t, useLocale } from '../../lib/i18n';
import { useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { Category } from '../../lib/types';
import { ContextMenu, Icon, type IconName, type MenuItem } from '../../ui';
import { categoryColor } from '../prompts';
import { tagKey } from '../store/selectors';
import {
  selectCategories,
  selectCounts,
  selectTags,
  useActions,
  useAppState,
  type AppActions,
  type AppState,
  type View,
} from '../store';

const selectView = (s: AppState) => s.view;
/** Tags shown before `모두 보기`. */
const TAG_PREVIEW = 12;

function countLabel(count: number) {
  return count === 1 ? t("1개") : `${count}${t("개")}`;
}

type NavNode =
  | { key: string; kind: 'view'; view: View; label: string; icon: IconName; count: number }
  | { key: string; kind: 'section'; section: 'categories' | 'tags'; label: string; open: boolean }
  | { key: string; kind: 'category'; category: Category; index: number; total: number; count: number }
  | { key: string; kind: 'tag'; tag: string; count: number }
  | { key: string; kind: 'action'; action: 'create-category' | 'toggle-tags' };

function isCurrent(node: NavNode, view: View): boolean {
  switch (node.kind) {
    case 'view':
      return view.kind === node.view.kind;
    case 'category':
      return view.kind === 'category' && view.categoryId === node.category.id;
    case 'tag':
      return view.kind === 'tag' && tagKey(view.tag ?? '') === tagKey(node.tag);
    default:
      return false;
  }
}

function viewOf(node: NavNode): View | null {
  switch (node.kind) {
    case 'view':
      return node.view;
    case 'category':
      return { kind: 'category', categoryId: node.category.id };
    case 'tag':
      return { kind: 'tag', categoryId: null, tag: node.tag };
    default:
      return null;
  }
}

function categoryMenu(category: Category, index: number, total: number, actions: AppActions): MenuItem[] {
  return [
    { id: 'rename', label: t("이름 바꾸기…"), shortcut: 'F2', onSelect: () => actions.openDialog('category-edit', category.id) },
    { id: 'up', label: t("위로 이동"), disabled: index === 0, onSelect: () => void actions.moveCategory(category.id, -1) },
    { id: 'down', label: t("아래로 이동"), disabled: index === total - 1, onSelect: () => void actions.moveCategory(category.id, 1) },
    { type: 'divider' },
    { id: 'new-prompt', label: t("이 카테고리에 새 프롬프트"), onSelect: () => actions.openCreatePrompt(category.id) },
    { type: 'divider' },
    { id: 'delete', label: t("삭제…"), shortcut: 'Del', danger: true, onSelect: () => actions.openDialog('category-delete', category.id) },
  ];
}

export interface NavTreeProps {
  categoriesOpen: boolean;
  tagsOpen: boolean;
  onToggleSection(section: 'categories' | 'tags', open: boolean): void;
}

/**
 * The nav tree (role="tree"): 전체 · 즐겨찾기 · 최근 사용 · 변수 있음 with
 * counts, then the collapsible 카테고리 (with +, right-click 이름 바꾸기 /
 * 위로 / 아래로 / 삭제) and 태그 sections. One Tab stop; ↑/↓/Home/End move and
 * open the view (like Explorer's folder pane), → / ← expand, collapse and
 * walk in and out of a section, Enter/Space toggle a section, F2 renames and
 * Del deletes a category, Shift+F10 / the context-menu key open its menu.
 */
export function NavTree({ categoriesOpen, tagsOpen, onToggleSection }: NavTreeProps) {
  useLocale();
  const view = useAppState(selectView);
  const counts = useAppState(selectCounts);
  const categories = useAppState(selectCategories);
  const tags = useAppState(selectTags);
  const actions = useActions();
  const branchId = useId();
  const refs = useRef(new Map<string, HTMLElement>());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[]; label: string } | null>(null);
  const [showAllTags, setShowAllTags] = useState(false);

  const top: NavNode[] = [
    { key: 'all', kind: 'view', view: { kind: 'all', categoryId: null }, label: t("전체"), icon: 'grid', count: counts.all },
    { key: 'favorites', kind: 'view', view: { kind: 'favorites', categoryId: null }, label: t("즐겨찾기"), icon: 'star', count: counts.favorites },
    { key: 'recent', kind: 'view', view: { kind: 'recent', categoryId: null }, label: t("최근 사용"), icon: 'clock', count: counts.recent },
    {
      key: 'withVariables',
      kind: 'view',
      view: { kind: 'withVariables', categoryId: null },
      label: t("변수 있음"),
      icon: 'braces',
      count: counts.withVariables,
    },
  ];
  const categorySection: NavNode = { key: 'section-categories', kind: 'section', section: 'categories', label: t("카테고리"), open: categoriesOpen };
  const categoryNodes: NavNode[] = categories.map((category, index) => ({
    key: `category:${category.id}`,
    kind: 'category',
    category,
    index,
    total: categories.length,
    count: counts.byCategory[category.id] ?? 0,
  }));
  const tagSection: NavNode = { key: 'section-tags', kind: 'section', section: 'tags', label: t("태그"), open: tagsOpen };
  // Long tag lists push the pane into a scroll; show the most used ones (and the open one) until asked for all.
  const shownTags =
    showAllTags || tags.length <= TAG_PREVIEW
      ? tags
      : tags.filter((t, i) => i < TAG_PREVIEW || (view.kind === 'tag' && tagKey(t.tag) === tagKey(view.tag ?? '')));
  const tagNodes: NavNode[] = shownTags.map(({ tag, count }) => ({ key: `tag:${tagKey(tag)}`, kind: 'tag', tag, count }));
  const createCategory: NavNode = { key: 'create-category', kind: 'action', action: 'create-category' };
  const toggleTags: NavNode = { key: 'toggle-tags', kind: 'action', action: 'toggle-tags' };

  /** Every node the keyboard can reach, in order (children of a closed section are skipped). */
  const visible: NavNode[] = [
    ...top,
    categorySection,
    createCategory,
    ...(categoriesOpen ? categoryNodes : []),
    tagSection,
    ...(tagsOpen ? tagNodes : []),
    ...(tagsOpen && tags.length > TAG_PREVIEW ? [toggleTags] : []),
  ];
  const current = visible.find((node) => isCurrent(node, view));
  const tabKey = (focusKey && visible.some((node) => node.key === focusKey) ? focusKey : null) ?? current?.key ?? 'all';

  function runAction(node: Extract<NavNode, { kind: 'action' }>) {
    if (node.action === 'create-category') actions.openDialog('category-create');
    else setShowAllTags((all) => !all);
  }

  function focusNode(node: NavNode, activate: boolean, explicit = false) {
    setFocusKey(node.key);
    refs.current.get(node.key)?.focus({ preventScroll: false });
    if (activate) {
      const target = viewOf(node);
      if (target && (explicit || !isCurrent(node, view))) actions.setView(target);
    }
  }

  function openMenu(node: NavNode, x: number, y: number) {
    if (node.kind === 'category') {
      setMenu({ x, y, items: categoryMenu(node.category, node.index, node.total, actions), label: t("{0} 메뉴", node.category.name) });
    } else if (node.kind === 'section' && node.section === 'categories') {
      setMenu({
        x,
        y,
        label: t("카테고리 메뉴"),
        items: [{ id: 'new-category', label: t("새 카테고리…"), onSelect: () => actions.openDialog('category-create') }],
      });
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const key = (event.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]')?.dataset.key;
    const index = visible.findIndex((node) => node.key === key);
    const node = visible[index];
    if (!node) return;
    const parentOf = (n: NavNode): NavNode | undefined =>
      n.kind === 'category' ? categorySection : n.kind === 'tag' ? tagSection : undefined;
    if (event.shiftKey) {
      if (event.key !== 'F10') return;
      const rect = (event.target as HTMLElement).getBoundingClientRect();
      openMenu(node, rect.left + 16, rect.bottom);
    } else {
      switch (event.key) {
        case 'ArrowDown':
          if (index < visible.length - 1) focusNode(visible[index + 1], true);
          break;
        case 'ArrowUp':
          if (index > 0) focusNode(visible[index - 1], true);
          break;
        case 'Home':
          focusNode(visible[0], true);
          break;
        case 'End':
          focusNode(visible[visible.length - 1], true);
          break;
        case 'ArrowRight':
          if (node.kind === 'section') {
            if (!node.open) onToggleSection(node.section, true);
            else {
              const firstChild = visible.find((child) => parentOf(child) === node);
              if (firstChild) focusNode(firstChild, true);
            }
          }
          break;
        case 'ArrowLeft': {
          if (node.kind === 'section') {
            if (node.open) onToggleSection(node.section, false);
            break;
          }
          const parent = parentOf(node);
          if (parent) focusNode(parent, false);
          break;
        }
        case 'Enter':
        case ' ':
          if (node.kind === 'section') onToggleSection(node.section, !node.open);
          else if (node.kind === 'action') runAction(node);
          else focusNode(node, true, true);
          break;
        case 'F2':
          if (node.kind !== 'category') return;
          actions.openDialog('category-edit', node.category.id);
          break;
        case 'Delete':
          if (node.kind !== 'category') return;
          actions.openDialog('category-delete', node.category.id);
          break;
        case 'ContextMenu': {
          const rect = (event.target as HTMLElement).getBoundingClientRect();
          openMenu(node, rect.left + 16, rect.bottom);
          break;
        }
        default:
          return;
      }
    }
    // Handled: the window-level ↑/↓ (table selection) must not run as well.
    event.preventDefault();
    event.stopPropagation();
  }

  function itemProps(node: NavNode, level: number, extra?: { label?: string; selected?: boolean }) {
    return {
      ref: (element: HTMLElement | null) => {
        if (element) refs.current.set(node.key, element);
        else refs.current.delete(node.key);
      },
      role: 'treeitem',
      'aria-level': level,
      'aria-selected': extra?.selected ?? isCurrent(node, view),
      'aria-label': extra?.label,
      'data-key': node.key,
      tabIndex: node.key === tabKey ? 0 : -1,
      onFocus: () => setFocusKey(node.key),
      onContextMenu: (event: MouseEvent<HTMLElement>) => {
        event.preventDefault();
        if (event.clientX === 0 && event.clientY === 0) return; // keyboard: handled on keydown
        openMenu(node, event.clientX, event.clientY);
      },
    } as const;
  }

  function sectionHeader(node: Extract<NavNode, { kind: 'section' }>, trailing?: ReactNode) {
    return (
      <div className="pb-nav__section-row" role="none">
        <div
          {...itemProps(node, 1, { selected: false })}
          aria-expanded={node.open}
          aria-owns={node.open ? `${branchId}-${node.section}` : undefined}
          className="pb-nav__section"
          onClick={() => onToggleSection(node.section, !node.open)}
        >
          <Icon name={node.open ? 'chevronDown' : 'chevronRight'} size={10} />
          <span>{node.label}</span>
        </div>
        {trailing}
      </div>
    );
  }

  return (
    <nav className="pb-nav" aria-label={t("폴더")}>
      <div role="tree" aria-label={t("폴더")} className="pb-nav__tree" onKeyDown={handleKeyDown}>
        {top.map((node) =>
          node.kind === 'view' ? (
            <div
              key={node.key}
              {...itemProps(node, 1)}
              className="pb-nav__item"
              onClick={() => focusNode(node, true, true)}
            >
              <Icon name={node.icon} size={14} className="pb-nav__icon" />
              <span className="pb-nav__label">{node.label}</span>{' '}
              <span className="pb-nav__count">
                {countLabel(node.count)}</span>
            </div>
          ) : null,
        )}

        <div className="pb-nav__divider" role="none" />
        {sectionHeader(
          categorySection as Extract<NavNode, { kind: 'section' }>,
          <button
            {...itemProps(createCategory, 1, { label: t("카테고리 추가") })}
            type="button"
            className="pb-nav__add"
            aria-label={t("카테고리 추가")}
            title={t("새 카테고리")}
            onClick={() => actions.openDialog('category-create')}
          >
            <Icon name="plus" size={12} />
          </button>,
        )}
        {categoriesOpen && (
          <div id={`${branchId}-categories`} role="group" className="pb-nav__group">
            {categoryNodes.map((node) =>
              node.kind === 'category' ? (
                <div
                  key={node.key}
                  {...itemProps(node, 2)}
                  className="pb-nav__item pb-nav__item--category"
                  onClick={() => focusNode(node, true, true)}
                >
                  <span className="pb-nav__bar" style={{ background: categoryColor(node.index) }} aria-hidden="true" />
                  <Icon name={node.category.icon} size={14} className="pb-nav__icon" />
                  <span className="pb-nav__label">{node.category.name}</span>{' '}
                  <span className="pb-nav__count">
                    {countLabel(node.count)}</span>
                </div>
              ) : null,
            )}
          </div>
        )}

        <div className="pb-nav__divider" role="none" />
        {sectionHeader(tagSection as Extract<NavNode, { kind: 'section' }>)}
        {tagsOpen && (
          <div id={`${branchId}-tags`} role="group" className="pb-nav__group pb-nav__group--tags">
            {tagNodes.length === 0 && <span className="pb-nav__empty">{t("태그 없음")}</span>}
            {tagNodes.map((node) =>
              node.kind === 'tag' ? (
                <span
                  key={node.key}
                  {...itemProps(node, 2, { label: `#${node.tag} ${countLabel(node.count)}` })}
                  className="pb-nav__tag"
                  title={`#${node.tag} · ${countLabel(node.count)}`}
                  onClick={() => focusNode(node, true, true)}
                >
                  #{node.tag}
                </span>
              ) : null,
            )}
            {tags.length > TAG_PREVIEW && (
              <button {...itemProps(toggleTags, 2)} type="button" className="pb-nav__more" onClick={() => setShowAllTags((all) => !all)}>
                {showAllTags ? t("접기") : t("모두 보기 ({0})", tags.length)}
              </button>
            )}
          </div>
        )}
      </div>
      <ContextMenu
        label={menu?.label}
        position={menu ? { x: menu.x, y: menu.y } : null}
        items={menu?.items ?? []}
        onClose={() => setMenu(null)}
      />
    </nav>
  );
}
