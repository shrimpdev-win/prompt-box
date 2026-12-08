// Renders the whole app against the localStorage browser backend (seeded from
// seed-data.json) and drives the library window: menu bar, command bar,
// nav tree, details table, reading pane, status bar, splitters and dialogs.
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
// @ts-expect-error -- the project has no @types/node; Vitest runs on Node (CSS imports are stubbed in tests)
import { readFileSync } from 'node:fs';
import type { Prompt } from './lib/types';
import { installTestLibraryLock } from './lib/mockBackend';

const shellCss: string = readFileSync('src/app/shell/shell.css', 'utf8');

type Store = typeof import('./app/store');
type AppComponent = typeof import('./App').default;

let App: AppComponent;
let store: Store;
const clipboard = { writeText: vi.fn(async (_text: string) => {}), readText: vi.fn(async () => '') };

/** Fresh store/api modules over an empty localStorage (= first run, seeded library). */
async function loadModules(): Promise<void> {
  vi.resetModules();
  await import('./lib/mockBackend');
  ({ default: App } = await import('./App'));
  store = await import('./app/store');
}

async function renderApp() {
  const utils = render(<App />);
  await waitFor(() => expect(store.getState().status).toBe('ready'));
  return utils;
}

const tree = () => screen.getByRole('tree', { name: '폴더' });
const grid = () => screen.getByRole('grid', { name: '프롬프트 목록' });
const bodyRows = () => within(grid()).getAllByRole('row').filter((row) => row.dataset.id);
const rowOf = (id: string) => bodyRows().find((row) => row.dataset.id === id)!;
const searchBox = () => screen.getByRole('searchbox', { name: '프롬프트 검색' }) as HTMLInputElement;
const toolbar = () => screen.getByRole('toolbar', { name: '명령' });
const menubar = () => screen.getByRole('menubar', { name: '메뉴' });
const pane = () => screen.getByRole('article');
const pressKey = (init: KeyboardEventInit, target: Element = document.body) => fireEvent.keyDown(target, init);
const visible = () => store.selectVisiblePrompts(store.getState());

/** Opens a menu-bar menu with the mouse and picks `item`. */
async function chooseFromMenuBar(menu: string, item: string | RegExp) {
  fireEvent.click(within(menubar()).getByRole('menuitem', { name: menu }));
  const popup = await screen.findByRole('menu', { name: menu });
  const entry = Array.from(popup.querySelectorAll<HTMLElement>('[role^="menuitem"]')).find((el) => (typeof item === 'string' ? el.textContent?.replace(/\s+$/, '').startsWith(item) : item.test(el.textContent ?? '')));
  expect(entry).toBeTruthy();
  fireEvent.click(entry!);
}

function newPrompt(overrides: Partial<Prompt>): Prompt {
  return {
    id: '',
    title: '새 프롬프트',
    description: '',
    usageNote: '',
    categoryId: '',
    tags: [],
    template: '본문',
    variables: [],
    favorite: false,
    useCount: 0,
    lastUsedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

beforeEach(async () => {
  installTestLibraryLock();
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  clipboard.writeText.mockClear();
  await loadModules();
}, 30_000); // The first isolated import transforms the full desktop UI on Windows.

afterEach(() => {
  cleanup();
  vi.doUnmock('./lib/api');
  vi.restoreAllMocks();
});

describe('frame', () => {
  it('renders title bar, command bar, nav tree, table, reading pane and status bar', async () => {
    await renderApp();
    const state = store.getState();
    const counts = store.selectCounts(state);

    expect(screen.getByText('프롬프트박스 — 전체')).toBeTruthy();
    expect(within(menubar()).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['파일', '편집', '보기', '프롬프트', '도움말']);
    // Caption buttons only exist inside Tauri.
    expect(screen.queryByRole('button', { name: '최소화' })).toBeNull();

    expect(within(tree()).getByRole('treeitem', { name: `전체 ${counts.all}개` }).getAttribute('aria-selected')).toBe('true');
    expect(within(tree()).getByRole('treeitem', { name: `즐겨찾기 ${counts.favorites}개` })).toBeTruthy();
    expect(within(tree()).getByRole('treeitem', { name: `변수 있음 ${counts.withVariables}개` })).toBeTruthy();
    for (const category of store.selectCategories(state)) {
      expect(within(tree()).getByRole('treeitem', { name: `${category.name} ${counts.byCategory[category.id] ?? 0}개` })).toBeTruthy();
    }

    const prompts = visible();
    expect(bodyRows()).toHaveLength(prompts.length);
    expect(within(grid()).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['★', '이름', '카테고리', '변수', '사용', '최근 사용']);
    expect(rowOf(prompts[0].id).getAttribute('aria-selected')).toBe('true');
    expect(within(pane()).getByRole('heading', { level: 2, name: prompts[0].title })).toBeTruthy();
    expect(within(pane()).getAllByRole('tab').map((t) => t.textContent)).toEqual(['안내', '템플릿', '채우기', '완성본']);

    expect(screen.getByText(`${prompts.length}개 항목`)).toBeTruthy();
    expect(screen.getByText(`선택: ${prompts[0].title}`)).toBeTruthy();
  });

  it('starts dialogs below the 32px title bar; menu bar and search are out of reach meanwhile', async () => {
    expect(shellCss).toMatch(/--pb-titlebar-height:\s*32px/);
    expect(shellCss).toMatch(/--pb-dialog-inset-top:\s*var\(--pb-titlebar-height\)/);

    await renderApp();
    expect(searchBox().disabled).toBe(false);
    act(() => store.useActions().openDialog('settings'));
    await screen.findByRole('dialog', { name: '설정' });
    expect(searchBox().disabled).toBe(true);
    expect((within(menubar()).getByRole('menuitem', { name: '파일' }) as HTMLButtonElement).disabled).toBe(true);
    const press = createEvent.mouseDown(searchBox().parentElement as HTMLElement);
    fireEvent(searchBox().parentElement as HTMLElement, press);
    expect(press.defaultPrevented).toBe(true);
    act(() => store.useActions().closeDialog());
    expect(searchBox().disabled).toBe(false);
  });
});

describe('nav tree', () => {
  it('switches views by click and with the arrow keys, and opens tags', async () => {
    await renderApp();
    const counts = store.selectCounts(store.getState());
    fireEvent.click(within(tree()).getByRole('treeitem', { name: `즐겨찾기 ${counts.favorites}개` }));
    expect(store.getState().view).toEqual({ kind: 'favorites', categoryId: null });
    expect(screen.getByText('프롬프트박스 — 즐겨찾기')).toBeTruthy();

    const favorites = within(tree()).getByRole('treeitem', { name: `즐겨찾기 ${counts.favorites}개` });
    fireEvent.keyDown(favorites, { key: 'ArrowDown' });
    expect(store.getState().view.kind).toBe('recent');
    expect(document.activeElement).toBe(within(tree()).getByRole('treeitem', { name: `최근 사용 ${counts.recent}개` }));

    const [tag] = store.selectTags(store.getState());
    fireEvent.click(within(tree()).getByRole('treeitem', { name: `#${tag.tag} ${tag.count}개` }));
    expect(store.getState().view.kind).toBe('tag');
    expect(bodyRows()).toHaveLength(tag.count);
  });

  it('collapses sections with ← and remembers it', async () => {
    await renderApp();
    const section = within(tree()).getByRole('treeitem', { name: /^카테고리(?:\s|$)/, expanded: true });
    expect(section.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(section, { key: 'ArrowLeft' });
    expect(section.getAttribute('aria-expanded')).toBe('false');
    const [first] = store.selectCategories(store.getState());
    expect(within(tree()).queryByRole('treeitem', { name: new RegExp(`^${first.name} `) })).toBeNull();
    expect(JSON.parse(localStorage.getItem('promptbox.layout.v1')!).categoriesOpen).toBe(false);
  });

  it('creates a category with + and renames / deletes one from its context menu and keys', async () => {
    await renderApp();
    fireEvent.click(within(tree()).getByRole('treeitem', { name: '카테고리 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '새 카테고리' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '이름' }), { target: { value: '테스트 모음' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const created = store.selectCategories(store.getState()).find((c) => c.name === '테스트 모음')!;
    expect(store.getState().view).toEqual({ kind: 'category', categoryId: created.id });

    const item = within(tree()).getByRole('treeitem', { name: '테스트 모음 0개' });
    fireEvent.contextMenu(item, { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole('menu');
    expect((within(menu).getByRole('menuitem', { name: '아래로 이동' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '이름 바꾸기…' }));
    expect(await screen.findByRole('dialog', { name: '카테고리 편집' })).toBeTruthy();
    act(() => store.useActions().closeDialog());

    item.focus();
    fireEvent.keyDown(item, { key: 'Delete' });
    expect(await screen.findByRole('dialog', { name: '카테고리 삭제' })).toBeTruthy();
  });
});

describe('table', () => {
  it('sorts from the column headers (aria-sort)', async () => {
    await renderApp();
    const header = (name: string) => within(grid()).getByRole('columnheader', { name: new RegExp(`^${name}`) });
    fireEvent.click(within(header('이름')).getByRole('button'));
    expect(store.getState().sort).toBe('name');
    expect(header('이름').getAttribute('aria-sort')).toBe('ascending');
    expect(header('사용').getAttribute('aria-sort')).toBe('none');
    fireEvent.click(within(header('사용')).getByRole('button'));
    expect(store.getState().sort).toBe('popular');
    expect(header('사용').getAttribute('aria-sort')).toBe('descending');
  });

  it('moves the selection with ↓ End Home on a row, Enter copies, F2 edits, Del asks to delete', async () => {
    await renderApp();
    const prompts = visible();
    const first = rowOf(prompts[0].id);
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(store.getState().selectedPromptId).toBe(prompts[1].id);
    expect(document.activeElement).toBe(rowOf(prompts[1].id));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(store.getState().selectedPromptId).toBe(prompts[prompts.length - 1].id);
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(store.getState().selectedPromptId).toBe(prompts[0].id);

    // Fill required variables before pressing Enter, otherwise the empty-variable gate blocks blank copying.
    for (const spec of prompts[0].variables) {
      act(() => store.useActions().setVariableValue(prompts[0].id, spec.name, '값'));
    }
    rowOf(prompts[0].id).focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledTimes(1));
    expect(clipboard.writeText.mock.calls[0][0]).toBe(store.useActions().getFilledText(prompts[0].id));

    fireEvent.keyDown(rowOf(prompts[0].id), { key: 'F2' });
    expect(store.getState().editor).toEqual({ open: true, mode: 'edit', promptId: prompts[0].id });
    act(() => store.useActions().closeEditor());

    fireEvent.keyDown(rowOf(prompts[0].id), { key: 'Delete' });
    expect(await screen.findByRole('dialog', { name: '프롬프트 삭제' })).toBeTruthy();
  });

  it('enters Fill on double-click and opens the row menu on right-click / Shift+F10, with 카테고리로 이동 ▸', async () => {
    await renderApp();
    const prompt = visible().find((p) => p.variables.length > 0) ?? visible()[1];
    const target = store.selectCategories(store.getState()).find((c) => c.id !== prompt.categoryId)!;
    fireEvent.doubleClick(rowOf(prompt.id));
    expect(store.getState().editor).toEqual({ open: false });
    expect(store.getState().selectedPromptId).toBe(prompt.id);
    expect(within(pane()).getByRole('tab', { name: '채우기' }).getAttribute('aria-selected')).toBe('true');

    fireEvent.contextMenu(rowOf(prompt.id), { clientX: 100, clientY: 100 });
    expect(store.getState().selectedPromptId).toBe(prompt.id);
    const menu = await screen.findByRole('menu', { name: '프롬프트 메뉴' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: '카테고리로 이동' }));
    const submenu = await screen.findByRole('menu', { name: '카테고리로 이동' });
    fireEvent.click(within(submenu).getByRole('menuitemcheckbox', { name: target.name }));
    await waitFor(() => expect(store.getState().library!.prompts.find((p) => p.id === prompt.id)!.categoryId).toBe(target.id));
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.keyDown(rowOf(prompt.id), { key: 'F10', shiftKey: true });
    expect(await screen.findByRole('menu', { name: '프롬프트 메뉴' })).toBeTruthy();
  });

  it('scrolls the selected row into view when the selection changes from elsewhere', async () => {
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    await renderApp();
    const last = visible()[visible().length - 1];
    scroll.mockClear();
    act(() => store.useActions().selectPrompt(last.id));
    expect(scroll).toHaveBeenCalled();
    expect(scroll.mock.contexts[scroll.mock.contexts.length - 1]).toBe(rowOf(last.id));
  });

  it('shows an empty state for a search without results; the commands are disabled', async () => {
    await renderApp();
    fireEvent.change(searchBox(), { target: { value: 'zzzz-없는-검색어' } });
    expect(screen.getByText('‘zzzz-없는-검색어’에 맞는 프롬프트가 없어요')).toBeTruthy();
    expect((within(toolbar()).getByRole('button', { name: '편집' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('article')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '검색 지우기' }));
    expect(store.getState().query).toBe('');
  });
});

describe('reading pane', () => {
  it('opens Fill first for prompts with variables, keeps the chosen tab, and keeps focus on search', async () => {
    await renderApp();
    const [first, second] = visible().filter(prompt => prompt.variables.some(v => v.kind !== 'select'));
    const actions = store.useActions();
    act(() => actions.selectPrompt(first.id));
    expect(within(pane()).getByRole('tab', { name: '채우기' }).getAttribute('aria-selected')).toBe('true');
    const field = within(pane()).getAllByRole('textbox')[0];
    fireEvent.change(field, { target: { value: '작성 중인 프로젝트 맥락' } });

    // Switching to Guide shows the description, usage note, raw template, and collapsed catalog guide.
    fireEvent.click(within(pane()).getByRole('tab', { name: '안내' }));
    expect(within(pane()).getByRole('tab', { name: '안내' }).getAttribute('aria-selected')).toBe('true');
    expect(within(pane()).getByText(first.description)).toBeTruthy();
    expect(within(pane()).getByText(first.usageNote)).toBeTruthy();
    expect(within(pane()).getByText('활용 가이드 보기')).toBeTruthy();

    fireEvent.click(within(pane()).getByRole('tab', { name: '채우기' }));
    // Updating the same prompt's metadata keeps Fill open.
    await act(() => actions.toggleFavorite(first.id));
    expect(within(pane()).getByRole('tab', { name: '채우기' }).getAttribute('aria-selected')).toBe('true');
    act(() => searchBox().focus());
    act(() => actions.selectPrompt(second.id));
    expect(within(pane()).getByRole('tab', { name: '채우기' }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(searchBox());

    act(() => actions.selectPrompt(first.id));
    expect(within(pane()).getByRole('tab', { name: '채우기' }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(searchBox());
    expect((within(pane()).getAllByRole('textbox')[0] as HTMLTextAreaElement).value).toBe('작성 중인 프로젝트 맥락');
  });

  it('opens Result directly for variable-free personal prompts and copies immediately', async () => {
    await renderApp();
    await act(() => store.useActions().savePrompt(newPrompt({
      title: '직접 쓴 지시', template: '문장을 검토하고 수정 이유를 설명하세요.',
      categoryId: store.getState().library!.categories[0].id,
    })));
    expect(within(pane()).getByRole('heading', { name: '직접 쓴 지시' })).toBeTruthy();
    expect(within(pane()).getByRole('tab', { name: '완성본' }).getAttribute('aria-selected')).toBe('true');
    expect(within(pane()).queryByRole('button', { name: '입력하고 사용하기' })).toBeNull();
    fireEvent.click(within(pane()).getByRole('button', { name: '채워서 복사' }));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('문장을 검토하고 수정 이유를 설명하세요.'));
  });

  it('does not show an outdated catalog guide after a bundled template is rewritten', async () => {
    await renderApp();
    const prompt = visible()[0];
    await act(() => store.useActions().savePrompt({ ...prompt, template: '직접 다시 쓴 내용 {{주제}}', variables: [] }));
    expect(within(pane()).getByRole('textbox', { name: '주제' })).toBeTruthy();
    fireEvent.click(within(pane()).getByRole('tab', { name: '안내' }));
    expect(within(pane()).getByRole('document').textContent).toContain('직접 다시 쓴 내용');
    expect(within(pane()).queryByText('활용 가이드 보기')).toBeNull();
  });

  it('copies with the split button, copies as is from ▾, and saves 복사 후 창 숨기기', async () => {
    await renderApp();
    const prompt = visible()[0];
    for (const spec of prompt.variables) {
      act(() => store.useActions().setVariableValue(prompt.id, spec.name, '입력값'));
    }
    fireEvent.click(within(pane()).getByRole('button', { name: '채워서 복사' }));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledTimes(1));

    fireEvent.click(within(pane()).getByRole('button', { name: '복사 옵션' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '그대로 복사' }));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledTimes(2));
    expect(clipboard.writeText.mock.calls[1][0]).toBe(prompt.template);

    const hide = within(pane()).getByRole('checkbox', { name: '복사 후 창 숨기기' }) as HTMLInputElement;
    expect(hide.checked).toBe(false);
    fireEvent.click(hide);
    await waitFor(() => expect(store.getState().library!.settings.hideAfterCopy).toBe(true));
    expect(hide.checked).toBe(true);
  });

  it('shows the template and the filled text in their tabs', async () => {
    await renderApp();
    const prompt = store.getState().library!.prompts.find((p) => p.variables.length > 0)!;
    act(() => store.useActions().selectPrompt(prompt.id));
    fireEvent.click(within(pane()).getByRole('tab', { name: '채우기' }));
    expect(within(pane()).getAllByRole('textbox').length + within(pane()).queryAllByRole('combobox').length).toBeGreaterThan(0);
    fireEvent.click(within(pane()).getByRole('tab', { name: '완성본' }));
    expect(within(pane()).getByRole('tab', { name: '완성본' }).getAttribute('aria-selected')).toBe('true');
    expect(pane().querySelector('.pb-pane__result')!.textContent).toBe(store.useActions().getFilledText(prompt.id));
  });
});

describe('keyboard', () => {
  it('focuses the search box with Ctrl+F and Ctrl+K', async () => {
    await renderApp();
    pressKey({ key: 'f', code: 'KeyF', ctrlKey: true });
    await waitFor(() => expect(document.activeElement).toBe(searchBox()));
    searchBox().blur();
    pressKey({ key: 'ㅏ', code: 'KeyK', ctrlKey: true });
    await waitFor(() => expect(document.activeElement).toBe(searchBox()));
  });

  it('moves the selection with ↑/↓ outside text fields', async () => {
    await renderApp();
    const prompts = visible();
    pressKey({ key: 'ArrowDown' });
    expect(store.getState().selectedPromptId).toBe(prompts[1].id);
    pressKey({ key: 'ArrowUp' });
    expect(store.getState().selectedPromptId).toBe(prompts[0].id);
    pressKey({ key: 'ArrowDown' }, searchBox());
    // ↓ in the search box hands the keyboard to the table instead.
    expect(document.activeElement).toBe(rowOf(prompts[0].id));
  });

  it('runs Ctrl+N, Ctrl+E, Ctrl+D, Ctrl+B, Ctrl+Shift+C, Ctrl+, and F1', async () => {
    await renderApp();
    const prompt = visible()[0];
    pressKey({ key: 'n', code: 'KeyN', ctrlKey: true });
    expect(store.getState().editor).toEqual({ open: true, mode: 'create', categoryId: null });
    act(() => store.useActions().closeEditor());
    pressKey({ key: 'e', code: 'KeyE', ctrlKey: true });
    expect(store.getState().editor).toEqual({ open: true, mode: 'edit', promptId: prompt.id });
    act(() => store.useActions().closeEditor());

    const favorite = prompt.favorite;
    pressKey({ key: 'b', code: 'KeyB', ctrlKey: true });
    await waitFor(() => expect(store.getState().library!.prompts.find((p) => p.id === prompt.id)!.favorite).toBe(!favorite));

    const before = store.getState().library!.prompts.length;
    pressKey({ key: 'd', code: 'KeyD', ctrlKey: true });
    await waitFor(() => expect(store.getState().library!.prompts.length).toBe(before + 1));

    pressKey({ key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalled());

    pressKey({ key: ',', code: 'Comma', ctrlKey: true });
    expect(await screen.findByRole('dialog', { name: '설정' })).toBeTruthy();
    act(() => store.useActions().closeDialog());

    pressKey({ key: 'F1' });
    expect(await screen.findByRole('dialog', { name: '키보드 단축키' })).toBeTruthy();
  });

  it('ignores shortcuts while a dialog is open', async () => {
    await renderApp();
    act(() => store.useActions().openDialog('settings'));
    const dialog = await screen.findByRole('dialog', { name: '설정' });
    pressKey({ key: 'n', code: 'KeyN', ctrlKey: true }, dialog);
    expect(store.getState().editor).toEqual({ open: false });
  });

  it('opens the menu bar with Alt and walks it with the arrow keys', async () => {
    await renderApp();
    pressKey({ key: 'Alt', code: 'AltLeft', altKey: true });
    fireEvent.keyUp(document.body, { key: 'Alt', code: 'AltLeft' });
    const file = within(menubar()).getByRole('menuitem', { name: '파일' });
    expect(document.activeElement).toBe(file);
    fireEvent.keyDown(file, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(within(menubar()).getByRole('menuitem', { name: '편집' }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(await screen.findByRole('menu', { name: '편집' })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('menu bar', () => {
  it('opens the settings from 파일 and changes the theme from 보기 › 테마', async () => {
    await renderApp();
    await chooseFromMenuBar('파일', '설정…');
    expect(await screen.findByRole('dialog', { name: '설정' })).toBeTruthy();
    act(() => store.useActions().closeDialog());

    fireEvent.click(within(menubar()).getByRole('menuitem', { name: '보기' }));
    const view = await screen.findByRole('menu', { name: '보기' });
    fireEvent.click(within(view).getByRole('menuitem', { name: '테마' }));
    const themes = await screen.findByRole('menu', { name: '테마' });
    fireEvent.click(within(themes).getByRole('menuitemcheckbox', { name: '어둡게' }));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  });

  it('hides the reading pane from 보기 and brings it back', async () => {
    await renderApp();
    await chooseFromMenuBar('보기', '읽기 창');
    expect(screen.queryByRole('article')).toBeNull();
    await chooseFromMenuBar('보기', '읽기 창');
    expect(screen.getByRole('article')).toBeTruthy();
  });

  it('asks before replacing the library (파일 › 가져오기 (전체 바꾸기))', async () => {
    await renderApp();
    await chooseFromMenuBar('파일', '가져오기 (전체 바꾸기)…');
    const confirm = await screen.findByRole('dialog', { name: '전체 바꾸기로 가져올까요?' });
    fireEvent.click(within(confirm).getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });
});

describe('command bar', () => {
  it('opens 이동 ▾ with Ctrl+M and moves the prompt', async () => {
    await renderApp();
    const prompt = visible()[0];
    const target = store.selectCategories(store.getState()).find((c) => c.id !== prompt.categoryId)!;
    pressKey({ key: 'm', code: 'KeyM', ctrlKey: true });
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: target.name }));
    await waitFor(() => expect(store.getState().library!.prompts.find((p) => p.id === prompt.id)!.categoryId).toBe(target.id));
  });
});

describe('splitters', () => {
  it('resize the panes from the keyboard, remember the width, and reset on double-click', async () => {
    await renderApp();
    const splitter = screen.getByRole('separator', { name: '탐색 창 너비' });
    expect(splitter.getAttribute('aria-valuenow')).toBe('200');
    fireEvent.keyDown(splitter, { key: 'Home' });
    expect(splitter.getAttribute('aria-valuenow')).toBe('144');
    expect(JSON.parse(localStorage.getItem('promptbox.layout.v1')!).navWidth).toBe(144);
    fireEvent.doubleClick(splitter);
    expect(splitter.getAttribute('aria-valuenow')).toBe('200');
  });

  it('falls back to the default layout when the saved one is damaged', async () => {
    localStorage.setItem('promptbox.layout.v1', '{ nope');
    await renderApp();
    expect(screen.getByRole('separator', { name: '읽기 창 너비' }).getAttribute('aria-valuenow')).toBe('440');
  });
});

describe('search box', () => {
  it('applies pure choseong immediately during IME composition while holding unfinished syllables (ㅋ → 코 → 콛 → 코드)', async () => {
    await renderApp();
    const box = searchBox();
    fireEvent.compositionStart(box);
    fireEvent.input(box, { target: { value: 'ㅋ' }, isComposing: true });
    expect(box.value).toBe('ㅋ');
    expect(store.getState().query).toBe('ㅋ');
    for (const value of ['코', '콛']) {
      fireEvent.input(box, { target: { value }, isComposing: true });
      expect(box.value).toBe(value);
      expect(store.getState().query).toBe('ㅋ');
    }
    fireEvent.input(box, { target: { value: '코' }, isComposing: true });
    fireEvent.compositionEnd(box, { data: '코' });
    expect(store.getState().query).toBe('코');
    fireEvent.compositionStart(box);
    fireEvent.input(box, { target: { value: '코드' }, isComposing: true });
    expect(store.getState().query).toBe('코');
    fireEvent.compositionEnd(box, { data: '드' });
    expect(store.getState().query).toBe('코드');

    // The store clears the query (a view change): the box follows.
    fireEvent.click(within(tree()).getByRole('treeitem', { name: /^즐겨찾기/ }));
    expect(searchBox().value).toBe('');
  });

  it('Esc clears the search from the box and from the table, not from another text field', async () => {
    await renderApp();
    const withField = store.getState().library!.prompts.find((p) => p.variables.some((v) => v.kind !== 'select'))!;
    const search = (text: string) => fireEvent.change(searchBox(), { target: { value: text } });

    search(withField.title);
    fireEvent.keyDown(searchBox(), { key: 'Escape' });
    expect(store.getState().query).toBe('');

    search(withField.title);
    act(() => store.useActions().selectPrompt(withField.id));
    fireEvent.click(within(pane()).getByRole('tab', { name: '채우기' }));
    const field = within(pane()).getAllByRole('textbox')[0];
    pressKey({ key: 'Escape' }, field);
    expect(store.getState().query).toBe(withField.title);
    pressKey({ key: 'Escape' }, rowOf(withField.id));
    expect(store.getState().query).toBe('');
  });
});

describe('global shortcut (promptbox://focus-search)', () => {
  it('focuses the search box, but leaves the focus in an open dialog', async () => {
    let focusSearch: (() => void) | null = null;
    vi.doMock('./lib/api', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./lib/api')>();
      return {
        ...actual,
        onFocusSearch: vi.fn(async (cb: () => void) => {
          focusSearch = cb;
          return () => {};
        }),
      };
    });
    await loadModules();
    await renderApp();
    await waitFor(() => expect(focusSearch).not.toBeNull());
    const emit = () => act(() => focusSearch?.());

    act(() => store.useActions().openDialog('prompt-delete', visible()[0].id));
    const dialog = await screen.findByRole('dialog', { name: '프롬프트 삭제' });
    const cancel = within(dialog).getByRole('button', { name: '취소' });
    expect(document.activeElement).toBe(cancel);
    emit();
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);

    emit();
    await waitFor(() => expect(document.activeElement).toBe(searchBox()));
  });
});

describe('focus and edits from elsewhere', () => {
  it('lands on the neighbour row after deleting the selected prompt from the table', async () => {
    await renderApp();
    const [first, second] = visible();
    rowOf(first.id).focus();
    fireEvent.keyDown(rowOf(first.id), { key: 'Delete' });
    const dialog = await screen.findByRole('dialog', { name: '프롬프트 삭제' });
    fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(store.getState().selectedPromptId).toBe(second.id);
    expect(document.activeElement).toBe(rowOf(second.id));
  });

  it('moves to the nav when the last prompt of a view is deleted', async () => {
    await renderApp();
    const actions = store.useActions();
    await act(() => actions.saveCategory({ id: 'cat-solo', name: '한 개짜리', icon: 'tag', order: 99 }));
    await act(() => actions.savePrompt(newPrompt({ title: '혼자 있는 프롬프트', categoryId: 'cat-solo' })));
    act(() => actions.setView({ kind: 'category', categoryId: 'cat-solo' }));
    const [only] = visible();
    rowOf(only.id).focus();
    fireEvent.keyDown(rowOf(only.id), { key: 'Delete' });
    const dialog = await screen.findByRole('dialog', { name: '프롬프트 삭제' });
    fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('이 카테고리에 아직 프롬프트가 없어요')).toBeTruthy();
    expect(document.activeElement).toBe(within(tree()).getByRole('treeitem', { name: '한 개짜리 0개' }));
  });

  it('preserves the editor and offers a separate copy when another window deleted its prompt', async () => {
    await renderApp();
    const prompt = visible()[0];
    act(() => store.useActions().openEditPrompt(prompt.id));
    expect(await screen.findByRole('dialog', { name: '프롬프트 편집' })).toBeTruthy();
    // The quick popup deleted it; the library reloads.
    const backend = (await import('./lib/mockBackend')).getMockBackend();
    await backend.deletePrompt(prompt.id);
    await act(() => store.useActions().reloadLibrary());
    expect(store.getState().editor.open).toBe(true);
    await waitFor(() => expect(screen.getByText('편집하던 원본이 삭제됐어요')).toBeTruthy());
    expect(screen.getByRole('button', { name: '사본으로 저장' })).toBeTruthy();
  });
});

describe('error and store status', () => {
  it('shows the load error and retries', async () => {
    vi.doMock('./lib/api', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./lib/api')>();
      let calls = 0;
      return {
        ...actual,
        loadLibrary: vi.fn(async () => {
          calls += 1;
          if (calls === 1) throw new Error('라이브러리 파일을 읽지 못했어요.');
          return actual.loadLibrary();
        }),
      };
    });
    await loadModules();
    render(<App />);
    expect(await screen.findByText('라이브러리 파일을 읽지 못했어요.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(store.getState().status).toBe('ready'));
    expect(await screen.findByRole('grid', { name: '프롬프트 목록' })).toBeTruthy();
  });

  it('offers to export the recovered library from the browser caution bar', async () => {
    localStorage.setItem('promptbox.library.v1', '{ broken');
    await loadModules();
    const exportLibrary = vi.spyOn((await import('./lib/mockBackend')).getMockBackend(), 'exportLibrary').mockResolvedValue(undefined);
    await renderApp();
    const message = '라이브러리 파일을 읽을 수 없어 기본 라이브러리로 시작했어요. 원래 파일은 따로 보관했어요.';
    const bar = screen.getByText(message).closest('[role="status"]') as HTMLElement;
    fireEvent.click(within(bar).getByRole('button', { name: '현재 라이브러리 내보내기' }));
    await waitFor(() => expect(exportLibrary).toHaveBeenCalledTimes(1));
    fireEvent.click(within(bar).getByRole('button', { name: '알림 닫기' }));
    expect(screen.queryByText(message)).toBeNull();
  });
});
