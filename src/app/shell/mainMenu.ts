import { t, useLocale } from '../../lib/i18n';
// The title bar's menu bar: 파일 · 편집 · 보기 · 프롬프트 · 도움말. Every
// command here also has a button, a key or a context-menu entry; the menu is
// where they can all be found, with their shortcuts.
import { isTauri, toError, windowControls } from '../../lib/api';
import { openDock } from './dockWindow';
import type { SortKey, ThemePreference } from '../../lib/types';
import type { MenuBarMenu, MenuItem } from '../../ui';
import { requestReplaceImport } from '../dialogs';
import { SHORTCUTS, promptMenuItems } from '../prompts';
import {
  saveSettings,
  selectCategories,
  selectSelectedPrompt,
  shallowEqual,
  useActions,
  useAppState,
  type AppState,
  type View,
} from '../store';
import type { LayoutApi } from './layout';
import { openHelpDialog } from './shellEvents';
import { selectPromptSort } from '../store/selectors';

const VIEWS: { kind: View['kind']; label: string }[] = [
  { kind: 'all', get label() { return t("전체"); } },
  { kind: 'favorites', get label() { return t("즐겨찾기"); } },
  { kind: 'recent', get label() { return t("최근 사용"); } },
  { kind: 'withVariables', get label() { return t("변수 있음"); } },
];

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'recent', get label() { return t("최근 사용순"); } },
  { key: 'popular', get label() { return t("많이 쓴 순"); } },
  { key: 'name', get label() { return t("이름순"); } },
  { key: 'created', get label() { return t("만든 순"); } },
];

const THEMES: { value: ThemePreference; label: string }[] = [
  { value: 'system', get label() { return t("시스템 설정 따르기"); } },
  { value: 'light', get label() { return t("밝게"); } },
  { value: 'dark', get label() { return t("어둡게"); } },
];

const selectMenuState = (s: AppState) => ({
  ready: s.status === 'ready',
  viewKind: s.view.kind,
  categoryId: s.view.kind === 'category' ? s.view.categoryId : null,
  ...selectPromptSort(s),
  onlyWithVariables: s.onlyWithVariables,
  theme: s.library?.settings.theme ?? 'system',
  hasVariables: (selectSelectedPrompt(s)?.variables.length ?? 0) > 0,
  readOnly: s.storeStatus?.mode === 'readOnly',
});

/** The menu bar's menus, rebuilt from the current state. */
export function useMainMenu({ layout, update, reset }: LayoutApi, bulkMode = false): MenuBarMenu[] {
  useLocale();
  const state = useAppState(selectMenuState, shallowEqual);
  const selected = useAppState(selectSelectedPrompt);
  const prompt = !state.ready || bulkMode ? null : selected;
  const categories = useAppState(selectCategories);
  const actions = useActions();
  const ready = state.ready;
  const id = prompt?.id ?? '';
  const none = prompt === null;

  const file: MenuItem[] = [
    { id: 'new-category', label: t("새 카테고리…"), disabled: !ready, onSelect: () => actions.openDialog('category-create') },
    { type: 'divider' },
    { id: 'import-merge', label: t("가져오기 (합치기)…"), disabled: !ready, onSelect: () => void actions.importLibrary('merge') },
    { id: 'import-replace', label: t("가져오기 (전체 바꾸기)…"), disabled: !ready, onSelect: () => requestReplaceImport() },
    { id: 'export', label: t("내보내기…"), disabled: !ready, onSelect: () => void actions.exportLibrary() },
    ...(isTauri() ? [{ id: 'data-dir', label: t("데이터 폴더 열기"), onSelect: () => void actions.revealDataDir() }] : []),
    { type: 'divider' },
    { id: 'settings', label: t("설정…"), shortcut: SHORTCUTS.settings, disabled: !ready, onSelect: () => actions.openDialog('settings') },
    { type: 'divider' },
    ...(isTauri()
      ? ([
          { id: 'close-window', label: t("창 닫기"), shortcut: 'Alt+F4', onSelect: () => void windowControls.close().catch(() => {}) },
          { id: 'quit', label: t("끝내기"), onSelect: () => void actions.quitApp() },
        ] satisfies MenuItem[])
      : ([{ id: 'quit', label: t("끝내기"), onSelect: () => void actions.quitApp() }] satisfies MenuItem[])),
  ];

  const edit: MenuItem[] = [
    { id: 'copy', label: t("채워서 복사"), shortcut: SHORTCUTS.copy, disabled: none, onSelect: () => void actions.copyFilledPrompt(id) },
    { id: 'copy-raw', label: t("그대로 복사"), shortcut: SHORTCUTS.copyRaw, disabled: none, onSelect: () => void actions.copyRawPrompt(id) },
    {
      id: 'reset-values',
      label: t("변수 값 초기화"),
      disabled: none || !state.hasVariables,
      onSelect: () => actions.resetVariableValues(id),
    },
    { type: 'divider' },
    { id: 'find', label: t("찾기"), shortcut: SHORTCUTS.search, disabled: !ready, onSelect: () => actions.requestSearchFocus() },
  ];

  const view: MenuItem[] = [
    { id: 'insights', label: t("사용 현황"), disabled: !ready, onSelect: () => openHelpDialog('insights') },
    { id: 'dock', label: t("도킹 패널"), onSelect: () => void openDock().catch((e) => actions.showToast({ severity: 'critical', title: t("도킹 창을 열지 못했어요"), message: toError(e).message })) },
    ...VIEWS.map(
      (v): MenuItem => ({
        id: `view-${v.kind}`,
        label: v.label,
        checked: state.viewKind === v.kind,
        disabled: !ready,
        onSelect: () => actions.setView({ kind: v.kind, categoryId: null }),
      }),
    ),
    { type: 'divider' },
    {
      id: 'sort',
      label: t("정렬"),
      disabled: !ready || state.fixed,
      submenu: SORTS.map((s) => ({
        id: `sort-${s.key}`,
        label: s.label,
        checked: state.sort === s.key,
        onSelect: () => actions.setSort(s.key),
      })),
    },
    {
      id: 'only-variables',
      label: t("변수 있는 것만"),
      checked: state.onlyWithVariables,
      disabled: !ready,
      onSelect: () => actions.setOnlyWithVariables(!state.onlyWithVariables),
    },
    { type: 'divider' },
    { id: 'show-nav', label: t("탐색 창"), checked: layout.showNav, onSelect: () => update({ showNav: !layout.showNav }) },
    { id: 'show-pane', label: t("읽기 창"), checked: layout.showPane, onSelect: () => update({ showPane: !layout.showPane }) },
    { id: 'reset-layout', label: t("레이아웃 초기화"), onSelect: reset },
    { type: 'divider' },
    { id: 'reload', label: t("새로 고침"), shortcut: SHORTCUTS.reload, disabled: !ready, onSelect: () => void actions.reloadLibrary() },
    {
      id: 'theme',
      label: t("테마"),
      disabled: !ready || state.readOnly,
      submenu: THEMES.map((t) => ({
        id: `theme-${t.value}`,
        label: t.label,
        checked: state.theme === t.value,
        onSelect: () => void saveSettings({ theme: t.value }),
      })),
    },
  ];

  // The 프롬프트 menu is the row menu plus 새 프롬프트 (Ctrl+M opens the same move choices from the command bar).
  const promptItems: MenuItem[] = [
    {
      id: 'new-prompt',
      label: t("새 프롬프트"),
      shortcut: SHORTCUTS.newPrompt,
      disabled: !ready,
      onSelect: () => actions.openCreatePrompt(state.categoryId),
    },
    { type: 'divider' },
    ...promptMenuItems(prompt, categories, actions).map((item) =>
      'id' in item && item.id === 'move' ? { ...item, shortcut: SHORTCUTS.move } : item,
    ),
  ];

  const help: MenuItem[] = [
    { id: 'start-guide', label: t("시작 안내"), onSelect: () => openHelpDialog('start-guide') },
    { id: 'shortcuts', label: t("키보드 단축키"), shortcut: SHORTCUTS.help, onSelect: () => openHelpDialog('shortcuts') },
    { id: 'about', label: t("프롬프트박스 정보"), onSelect: () => openHelpDialog('about') },
  ];

  return [
    { id: 'file', label: t("파일"), accessKey: 'F', items: file },
    { id: 'edit', label: t("편집"), accessKey: 'E', items: edit },
    { id: 'view', label: t("보기"), accessKey: 'V', items: view },
    { id: 'prompt', label: t("프롬프트"), accessKey: 'P', items: promptItems },
    { id: 'help', label: t("도움말"), accessKey: 'H', items: help },
  ];
}
