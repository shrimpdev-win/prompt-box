import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, Prompt } from '../../lib/types';
import { makePrompt, spec } from '../prompts/testing';
import * as fake from './testing';

vi.mock('../store', async () => (await import('./testing')).storeMock);
vi.mock('../../lib/api', () => ({
  setQuickPinned: vi.fn(async () => {}),
  readClipboard: vi.fn(async () => 'async function load() {}'),
}));

const api = await import('../../lib/api');
const { QuickApp } = await import('./QuickApp');

const NOW = Date.now();
const categories: Category[] = [
  { id: 'cat-coding', name: '코딩', icon: 'code', order: 0 },
  { id: 'cat-marketing', name: '마케팅', icon: 'megaphone', order: 1 },
];
const review = makePrompt('review', {
  title: '코드 리뷰',
  template: '너는 시니어 {{언어}} 개발자야. {{중점}} 부분을 봐줘.\n코드: {{코드}}',
  variables: [
    spec('언어', { kind: 'select', options: ['TypeScript', 'Python'], defaultValue: 'TypeScript' }),
    spec('중점'),
    spec('코드', { kind: 'multiline' }),
  ],
  useCount: 24,
  lastUsedAt: NOW - 11 * 60_000,
});
const commit = makePrompt('commit', {
  title: '커밋 메시지 만들기',
  template: '커밋 메시지를 써줘',
  useCount: 31,
  lastUsedAt: NOW - 3 * 60 * 60_000,
});
const card = makePrompt('card', {
  title: '카드뉴스 문구',
  categoryId: 'cat-marketing',
  template: '{{주제}}로 카드뉴스 문구를 써줘',
  variables: [spec('주제')],
});
const prompts: Prompt[] = [card, commit, review];

let actions: fake.FakeActions;

function renderQuick(overrides: Parameters<typeof fake.makeState>[2] = {}) {
  fake.resetState(fake.makeState(prompts, categories, { selectedPromptId: 'review', ...overrides }));
  return render(<QuickApp />);
}

const searchBox = () => screen.getByRole('combobox', { name: '프롬프트 찾기' }) as HTMLInputElement;
const listbox = () => screen.getByRole('listbox', { name: '결과' });
const options = () => within(listbox()).getAllByRole('option');
const titles = () => options().map((o) => o.querySelector('.pb-quick__row-title')?.textContent);
const key = (init: KeyboardEventInit, target: Element = document.activeElement ?? document.body) =>
  fireEvent.keyDown(target, init);

beforeEach(() => {
  actions = fake.resetActions();
  vi.mocked(api.setQuickPinned).mockClear();
  vi.mocked(api.readClipboard).mockClear();
});

afterEach(() => {
  cleanup();
});

describe('QuickApp rendering', () => {
  it('starts the store once and focuses the search box', () => {
    renderQuick();
    expect(actions.init).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(searchBox());
  });

  it('lists the results as a listbox with Alt badges and meta lines', () => {
    renderQuick();
    expect(titles()).toEqual(['코드 리뷰', '커밋 메시지 만들기', '카드뉴스 문구']);
    const first = options()[0];
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(first.querySelector('.pb-quick__row-meta')?.textContent).toBe('코딩 · 24회 · 11분 전');
    expect(options()[2].querySelector('.pb-quick__row-meta')?.textContent).toBe('마케팅 · 0회');
    expect(options().map((o) => o.querySelector('kbd')?.textContent)).toEqual(['Alt+1', 'Alt+2', 'Alt+3']);
    expect(options().map(option => option.title)).toEqual(['Alt+1 · 선택 후 입력', 'Alt+2 · 바로 실행', 'Alt+3 · 선택 후 입력']);
    expect(options()[0].querySelector('kbd')?.title).toBe(options()[0].title);
    expect(searchBox().getAttribute('aria-activedescendant')).toBe(first.id);
    expect(listbox().getAttribute('aria-activedescendant')).toBe(first.id);
    expect(screen.getByText('결과 3 · 최근 사용순')).toBeTruthy();
    expect(screen.getByText('최근: 코드 리뷰 · 커밋 메시지 만들기')).toBeTruthy();
  });

  it('shows label-left fields by variable kind', () => {
    renderQuick();
    expect(screen.getByRole('heading', { name: '코드 리뷰' })).toBeTruthy();
    expect(screen.getByLabelText('언어')).toBeInstanceOf(HTMLSelectElement);
    expect(screen.getByLabelText('중점')).toBeInstanceOf(HTMLInputElement);
    const code = screen.getByLabelText('코드') as HTMLTextAreaElement;
    expect(code).toBeInstanceOf(HTMLTextAreaElement);
    expect(code.rows).toBe(3);
    expect(code.placeholder).toBe('여러 줄 · Ctrl+Enter로 붙여넣기');
    expect(screen.getByRole('button', { name: '코드에 클립보드 붙여넣기' })).toBeTruthy();
  });

  it('previews the completed text and lets missing indicators focus their fields', () => {
    renderQuick({ variableValues: { review: { 중점: '비동기 에러 처리' } } });
    const preview = screen.getByRole('document', { name: '완성본 미리보기' });
    const marks = Array.from(preview.querySelectorAll('mark'));
    expect(marks.map((m) => m.textContent)).toEqual(['TypeScript', '비동기 에러 처리']);
    expect(screen.getByText('빈 변수 1')).toBeTruthy();
    const filled = '너는 시니어 TypeScript 개발자야. 비동기 에러 처리 부분을 봐줘.\n코드: ';
    expect(preview.textContent).toBe(filled);
    expect(screen.getByText(`${Array.from(filled).length}자`)).toBeTruthy();
    expect(screen.getByText('지난 값 불러옴')).toBeTruthy();
    expect((screen.getByLabelText('코드') as HTMLElement).dataset.empty).toBe('true');
    expect((screen.getByLabelText('중점') as HTMLElement).dataset.empty).toBeUndefined();
    const missing = screen.getByRole('button', { name: '비어 있는 변수: 코드' });
    fireEvent.click(missing);
    expect(document.activeElement).toBe(screen.getByLabelText('코드'));
    fireEvent.change(document.activeElement!, { target: { value: 'return true;' } });
    expect(screen.queryByRole('button', { name: '비어 있는 변수: 코드' })).toBeNull();
    expect(preview.textContent).toBe(`${filled}return true;`);
  });

  it('writes field edits to the store and updates the preview', () => {
    renderQuick();
    fireEvent.change(screen.getByLabelText('중점'), { target: { value: '성능' } });
    expect(actions.setVariableValue).toHaveBeenCalledWith('review', '중점', '성능');
    fireEvent.change(screen.getByLabelText('언어'), { target: { value: 'Python' } });
    expect(actions.setVariableValue).toHaveBeenLastCalledWith('review', '언어', 'Python');
    const marks = screen.getByRole('document', { name: '완성본 미리보기' }).querySelectorAll('mark');
    expect(marks[0].textContent).toBe('Python');
    expect(marks[1].textContent).toBe('성능');
  });

  it('fills a multi-line variable from the clipboard', async () => {
    renderQuick();
    fireEvent.click(screen.getByRole('button', { name: '코드에 클립보드 붙여넣기' }));
    await waitFor(() => expect(actions.setVariableValue).toHaveBeenCalledWith('review', '코드', 'async function load() {}'));
    expect(api.readClipboard).toHaveBeenCalledTimes(1);
  });

  it.each(['success', 'empty', 'failure'] as const)('ignores a late clipboard %s after switching to an identical variable in another prompt', async (outcome) => {
    let resolve!: (text: string) => void;
    let reject!: (error: Error) => void;
    vi.mocked(api.readClipboard).mockImplementationOnce(() => new Promise<string>((yes, no) => { resolve = yes; reject = no; }));
    renderQuick({ library: fake.makeState([review, { ...review, id: 'second-review', title: '다음 리뷰' }], categories).library });
    fireEvent.click(screen.getByRole('button', { name: '코드에 클립보드 붙여넣기' }));
    fireEvent.click(within(listbox()).getByText('다음 리뷰'));
    expect((screen.getByRole('button', { name: '코드에 클립보드 붙여넣기' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { if (outcome === 'failure') reject(new Error('old request')); else resolve(outcome === 'empty' ? '' : '늦은 값'); });
    expect(actions.setVariableValue).not.toHaveBeenCalled();
    expect(actions.showToast).not.toHaveBeenCalled();
    expect((screen.getByLabelText('코드') as HTMLTextAreaElement).value).toBe('');
  });

  it('does not overwrite a value edited while a clipboard read is pending', async () => {
    let resolve!: (text: string) => void;
    vi.mocked(api.readClipboard).mockImplementationOnce(() => new Promise<string>((yes) => { resolve = yes; }));
    renderQuick();
    fireEvent.click(screen.getByRole('button', { name: '코드에 클립보드 붙여넣기' }));
    fireEvent.change(screen.getByLabelText('코드'), { target: { value: '직접 입력' } });
    await act(async () => resolve('오래된 클립보드'));
    expect((screen.getByLabelText('코드') as HTMLTextAreaElement).value).toBe('직접 입력');
    expect(actions.setVariableValue).toHaveBeenCalledTimes(1);
  });

  it.each(['new invocation', 'selection round trip'] as const)('invalidates a pending clipboard read across a %s before React renders', async kind => {
    let resolve!: (value: string) => void;
    vi.mocked(api.readClipboard).mockImplementationOnce(() => new Promise<string>(yes => { resolve = yes; }));
    renderQuick();
    fireEvent.click(screen.getByRole('button', { name: '코드에 클립보드 붙여넣기' }));
    await act(async () => {
      if (kind === 'new invocation') fake.setState({ searchFocusTick: 1 });
      else {
        actions.selectPrompt('commit');
        actions.selectPrompt('review');
      }
      resolve('stale');
    });
    expect(actions.setVariableValue).not.toHaveBeenCalled();
    expect(actions.showToast).not.toHaveBeenCalled();
    const button = screen.getByRole('button', { name: '코드에 클립보드 붙여넣기' });
    expect(button.getAttribute('aria-disabled')).toBe('false');
  });

  it('shows the paste target, or that only copying happens when auto-paste is off', () => {
    const { unmount } = renderQuick();
    expect(screen.getByText('붙여넣을 곳: AI 채팅 — 웹 브라우저')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^붙여넣기/ })).toBeTruthy();
    unmount();
    const state = fake.makeState(prompts, categories, { selectedPromptId: 'review' });
    state.library!.settings.autoPaste = false;
    fake.resetState(state);
    render(<QuickApp />);
    const multiline = screen.getByLabelText('코드') as HTMLTextAreaElement;
    expect(multiline.placeholder).toBe('Ctrl+Enter로 복사');
    act(() => multiline.focus());
    expect(screen.getByRole('button', { name: /복사하고 닫기.*Ctrl\+Enter/ })).toBeTruthy();
  });

  it('has compact loading and error states', () => {
    const { unmount } = renderQuick({ status: 'loading', library: null });
    expect(screen.getByRole('status').textContent).toContain('불러오는 중');
    unmount();
    renderQuick({ status: 'error', library: null, error: '파일을 읽지 못했어요' });
    expect(screen.getByRole('alert').textContent).toContain('파일을 읽지 못했어요');
  });

  it('offers a keyboard-accessible retry, disables duplicate requests, and recovers after repeated load failures', async () => {
    renderQuick({ status: 'error', library: null, error: '파일을 읽지 못했어요' });
    const ready = fake.makeState(prompts, categories, { selectedPromptId: 'review' });
    let complete!: (succeed: boolean) => void;
    actions.init.mockImplementation(async () => {
      fake.setState({ status: 'loading', error: null });
      const succeed = await new Promise<boolean>((resolve) => { complete = resolve; });
      fake.setState(succeed
        ? { status: 'ready', library: ready.library, error: null }
        : { status: 'error', error: '파일이 아직 잠겨 있어요' });
    });

    const retry = screen.getByRole('button', { name: '다시 시도' }) as HTMLButtonElement;
    key({ key: 'Tab' }, searchBox());
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(retry.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('다시 불러오는 중');
    fireEvent.click(retry);
    expect(actions.init).toHaveBeenCalledTimes(2); // initial load and one retry

    await act(async () => { complete(false); });
    expect(screen.getByRole('alert').textContent).toContain('파일이 아직 잠겨 있어요');
    expect(retry.disabled).toBe(false);
    fireEvent.click(retry);
    expect(actions.init).toHaveBeenCalledTimes(3);
    await act(async () => { complete(true); });
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(titles()).toEqual(['코드 리뷰', '커밋 메시지 만들기', '카드뉴스 문구']);
    expect(document.activeElement).toBe(searchBox());
  });

  it('shows a store toast in the footer', () => {
    renderQuick();
    const onClick = vi.fn();
    act(() => fake.setState({ toast: { id: 1, severity: 'critical', title: '복사하지 못했어요', placement: 'global', action: { label: '다시 시도', onClick } } }));
    expect(screen.getByRole('alert').textContent).toContain('복사하지 못했어요');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(onClick).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '알림 닫기' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('exposes the store warning without replacing search results', () => {
    renderQuick({ storeStatus: { mode: 'readOnly', message: '읽기 전용', shortcutError: '', preservedFiles: [] } });
    expect(screen.getByText('라이브러리 파일을 확인해 주세요')).toBeTruthy();
    expect(screen.getByText('읽기 전용')).toBeTruthy();
    expect(options()).toHaveLength(3);
  });
});

describe('QuickApp search', () => {
  it('updates initial-consonant searches during composition', () => {
    renderQuick();
    fireEvent.input(searchBox(), { target: { value: 'ㅋㄷㄹ' }, isComposing: true });
    expect(titles()).toEqual(['코드 리뷰']);
  });

  it('filters by 초성 and puts the selection on the first match', () => {
    renderQuick({ selectedPromptId: 'commit' });
    fireEvent.change(searchBox(), { target: { value: 'ㅋㄷㄹ' } });
    expect(actions.setQuery).toHaveBeenLastCalledWith('ㅋㄷㄹ');
    expect(titles()).toEqual(['코드 리뷰']);
    expect(fake.getState().selectedPromptId).toBe('review');
    expect(screen.getByText('결과 1')).toBeTruthy();
  });

  it('does not filter while the IME is composing', () => {
    renderQuick();
    const box = searchBox();
    fireEvent.compositionStart(box);
    fireEvent.input(box, { target: { value: '콛' }, isComposing: true });
    expect(box.value).toBe('콛');
    expect(actions.setQuery).not.toHaveBeenCalled();
    expect(options()).toHaveLength(3);
    fireEvent.input(box, { target: { value: '코드' }, isComposing: true });
    fireEvent.compositionEnd(box, { data: '드' });
    expect(actions.setQuery).toHaveBeenLastCalledWith('코드');
    expect(titles()).toEqual(['코드 리뷰']);
  });

  it('narrows search results to the scope category and keeps the typed text', () => {
    renderQuick();
    fireEvent.change(searchBox(), { target: { value: '써줘' } });
    expect(titles()).toEqual(['커밋 메시지 만들기', '카드뉴스 문구']);
    fireEvent.change(screen.getByRole('combobox', { name: '범위' }), { target: { value: 'cat-marketing' } });
    expect(actions.setView).toHaveBeenCalledWith({ kind: 'category', categoryId: 'cat-marketing' });
    expect(searchBox().value).toBe('써줘');
    expect(titles()).toEqual(['카드뉴스 문구']);
    fireEvent.change(screen.getByRole('combobox', { name: '범위' }), { target: { value: '' } });
    expect(actions.setView).toHaveBeenLastCalledWith({ kind: 'all', categoryId: null });
  });

  it('focuses the search box again when the store asks', () => {
    renderQuick();
    screen.getByLabelText('중점').focus();
    act(() => fake.setState({ searchFocusTick: 1 }));
    expect(document.activeElement).toBe(searchBox());
  });
});

describe('QuickApp key map', () => {
  it('copies directly without a paste target and offers an explicit close button', () => {
    renderQuick({ selectedPromptId: 'commit', pasteTargetTitle: '' });
    expect(screen.getByText('붙여넣을 곳: 없음 · 클립보드에 복사')).toBeTruthy();
    expect(screen.getByRole('button', { name: /복사하고 닫기/ })).toBeTruthy();
    key({ key: 'Enter' }, searchBox());
    expect(actions.copyFilledPrompt).toHaveBeenCalledWith('commit', 'quick');
    expect(actions.pasteFilledPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(actions.hideQuickWindow).toHaveBeenCalledOnce();
  });

  it('explicitly copies with missing values from the secondary action', () => {
    renderQuick();
    fireEvent.click(screen.getByRole('button', { name: '빈 값 그대로 복사' }));
    expect(actions.copyFilledPrompt).toHaveBeenCalledWith('review', 'quick', { allowEmpty: true });
  });

  it('↑/↓ move the selection while typing, without wrapping', () => {
    renderQuick();
    key({ key: 'ArrowDown' }, searchBox());
    expect(fake.getState().selectedPromptId).toBe('commit');
    key({ key: 'ArrowDown' }, searchBox());
    key({ key: 'ArrowDown' }, searchBox());
    expect(fake.getState().selectedPromptId).toBe('card');
    key({ key: 'ArrowUp' }, searchBox());
    expect(fake.getState().selectedPromptId).toBe('commit');
  });

  it('leaves ↑/↓ to the fields', () => {
    renderQuick();
    key({ key: 'ArrowDown' }, screen.getByLabelText('코드'));
    key({ key: 'ArrowDown' }, screen.getByLabelText('언어'));
    expect(actions.selectPrompt).not.toHaveBeenCalled();
  });

  it('Enter skips composition and focuses the first missing field from search or results', () => {
    renderQuick();
    key({ key: 'Enter', isComposing: true }, searchBox());
    key({ key: 'Enter', keyCode: 229 }, searchBox());
    expect(actions.pasteFilledPrompt).not.toHaveBeenCalled();
    key({ key: 'Enter' }, searchBox());
    expect(document.activeElement).toBe(screen.getByLabelText('중점'));
    fireEvent.change(document.activeElement!, { target: { value: 'test' } });
    key({ key: 'Enter' }, listbox());
    expect(document.activeElement).toBe(screen.getByLabelText('코드'));
    expect(actions.pasteFilledPrompt).not.toHaveBeenCalled();
    key({ key: 'Enter', ctrlKey: true }, document.activeElement!);
    expect(actions.pasteFilledPrompt).toHaveBeenCalledWith('review', { allowEmpty: true });
  });

  it('Enter in a text field pastes; in a textarea it is a new line and Ctrl+Enter pastes', async () => {
    renderQuick();
    const hint = screen.getByRole('button', { name: /^붙여넣기/ }).querySelector('.pb-quick__button-key');
    expect(hint?.textContent).toBe('Enter');
    act(() => screen.getByLabelText('코드').focus());
    expect(hint?.textContent).toBe('Ctrl+Enter');
    key({ key: 'Enter' }, screen.getByLabelText('코드'));
    expect(actions.pasteFilledPrompt).not.toHaveBeenCalled();
    key({ key: 'Enter', ctrlKey: true }, screen.getByLabelText('코드'));
    expect(actions.pasteFilledPrompt).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: /^붙여넣기/ }).hasAttribute('disabled')).toBe(false));
    act(() => screen.getByLabelText('중점').focus());
    expect(hint?.textContent).toBe('Enter');
    key({ key: 'Enter' }, screen.getByLabelText('중점'));
    expect(actions.pasteFilledPrompt).toHaveBeenCalledTimes(2);
  });

  it('ignores a second paste while one is running', () => {
    renderQuick({ selectedPromptId: 'commit' });
    let finish: (ok: boolean) => void = () => {};
    actions.pasteFilledPrompt.mockImplementation(() => new Promise<boolean>((resolve) => (finish = resolve)));
    key({ key: 'Enter' }, searchBox());
    key({ key: 'Enter' }, searchBox());
    expect(actions.pasteFilledPrompt).toHaveBeenCalledTimes(1);
    act(() => finish(true));
  });

  it('the 붙여넣기 / 복사만 buttons run the same actions', async () => {
    renderQuick({ variableValues: { review: { 코드: 'code', 중점: 'focus' } } });
    fireEvent.click(screen.getByRole('button', { name: /^붙여넣기/ }));
    expect(actions.pasteFilledPrompt).toHaveBeenCalledWith('review');
    await waitFor(() => expect(screen.getByRole('button', { name: /^복사만/ }).hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^복사만/ }));
    await waitFor(() => expect(actions.copyFilledPrompt).toHaveBeenCalledWith('review', 'quick'));
    expect(actions.hideQuickWindow).not.toHaveBeenCalled();
  });

  it('Ctrl+C without a text selection copies and hides; with one it is a normal copy', async () => {
    renderQuick();
    const focus = screen.getByLabelText('중점') as HTMLInputElement;
    fireEvent.change(focus, { target: { value: '성능' } });
    focus.focus();
    focus.setSelectionRange(0, 2);
    key({ key: 'c', code: 'KeyC', ctrlKey: true }, focus);
    expect(actions.copyFilledPrompt).not.toHaveBeenCalled();

    focus.setSelectionRange(2, 2);
    key({ key: 'ㅊ', code: 'KeyC', ctrlKey: true }, focus);
    await waitFor(() => expect(actions.copyFilledPrompt).toHaveBeenCalledWith('review', 'quick'));
    expect(actions.hideQuickWindow).not.toHaveBeenCalled();
    expect(actions.pasteFilledPrompt).not.toHaveBeenCalled();
  });

  it('does not hide when copying failed', async () => {
    renderQuick();
    actions.copyFilledPrompt.mockResolvedValue(false);
    key({ key: 'c', code: 'KeyC', ctrlKey: true }, searchBox());
    await waitFor(() => expect(actions.copyFilledPrompt).toHaveBeenCalled());
    await act(async () => {});
    expect(actions.hideQuickWindow).not.toHaveBeenCalled();
  });

  it('Alt+N pastes a prompt without variables right away', () => {
    renderQuick();
    key({ key: '2', code: 'Digit2', altKey: true }, searchBox());
    expect(fake.getState().selectedPromptId).toBe('commit');
    expect(actions.pasteFilledPrompt).toHaveBeenCalledWith('commit');
  });

  it('Alt+N on a prompt with variables selects it and focuses its first field', () => {
    renderQuick();
    key({ key: '3', code: 'Digit3', altKey: true }, searchBox());
    expect(fake.getState().selectedPromptId).toBe('card');
    expect(actions.pasteFilledPrompt).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByLabelText('주제'));
    key({ key: '9', code: 'Digit9', altKey: true }, searchBox()); // no 9th row: nothing
    expect(fake.getState().selectedPromptId).toBe('card');
  });

  it('keeps the selected title, full category metadata and restored values available together', () => {
    const name = '한'.repeat(40);
    fake.resetState(fake.makeState([review], [{ ...categories[0], name }], {
      selectedPromptId: review.id, variableValues: { [review.id]: { 코드: 'saved' } },
    }));
    render(<QuickApp />);
    expect(screen.getByRole('heading', { name: review.title }).title).toBe(review.title);
    expect(screen.getByTitle(name + ' · 변수 3').textContent).toBe(name + ' · 변수 3');
    expect(screen.getByText('지난 값 불러옴')).toBeTruthy();
  });

  it('only Ctrl+L opens the selected prompt in the library', () => {
    renderQuick();
    expect(screen.getByText('Ctrl+L 라이브러리')).toBeTruthy();
    expect(screen.getByRole('button', { name: '라이브러리 열기' }).title).toBe('라이브러리 열기 (Ctrl+L)');
    key({ key: 'e', code: 'KeyE', ctrlKey: true }, searchBox());
    expect(actions.openLibraryWindow).not.toHaveBeenCalled();
    key({ key: 'ArrowDown' }, searchBox());
    key({ key: 'l', code: 'KeyL', ctrlKey: true }, searchBox());
    expect(actions.openLibraryWindow).toHaveBeenLastCalledWith('commit');
    fireEvent.click(screen.getByRole('button', { name: '라이브러리 열기' }));
    expect(actions.openLibraryWindow).toHaveBeenCalledTimes(2);
  });

  it('shows Ctrl+L on the empty-state library action', () => {
    fake.resetState(fake.makeState([], categories));
    render(<QuickApp />);
    const open = screen.getByRole('button', { name: /라이브러리 열기.*Ctrl\+L/ });
    expect(screen.getByText('Ctrl+L 라이브러리')).toBeTruthy();
    fireEvent.click(open);
    key({ key: 'e', code: 'KeyE', ctrlKey: true }, searchBox());
    key({ key: 'l', code: 'KeyL', ctrlKey: true }, searchBox());
    expect(actions.openLibraryWindow.mock.calls).toEqual([[null], [null]]);
  });

  it('Esc clears the search first, then hides the popup', () => {
    renderQuick();
    fireEvent.change(searchBox(), { target: { value: 'ㅋㄷ' } });
    key({ key: 'Escape' }, searchBox());
    expect(searchBox().value).toBe('');
    expect(fake.getState().query).toBe('');
    expect(actions.hideQuickWindow).not.toHaveBeenCalled();
    key({ key: 'Escape' }, searchBox());
    expect(actions.hideQuickWindow).toHaveBeenCalledTimes(1);
  });

  it('Esc while composing belongs to the IME', () => {
    renderQuick();
    key({ key: 'Escape', isComposing: true }, searchBox());
    expect(actions.hideQuickWindow).not.toHaveBeenCalled();
  });

  it('Escape leaves a variable field before closing and preserves native scope dropdown handling', () => {
    renderQuick();
    fireEvent.change(searchBox(), { target: { value: '코드' } });
    const scope = screen.getByRole('combobox', { name: '범위' });
    expect(key({ key: 'Escape' }, scope)).toBe(true);
    act(() => screen.getByLabelText('언어').focus());
    key({ key: 'Escape' });
    expect(document.activeElement).toBe(listbox());
    expect(fake.getState().query).toBe('코드');
    expect(actions.hideQuickWindow).not.toHaveBeenCalled();
    key({ key: 'Escape' });
    expect(actions.hideQuickWindow).toHaveBeenCalledTimes(1);
  });

  it('Tab / Shift+Tab walk search → fields → actions → toolbar, wrapping', () => {
    renderQuick();
    const order = [
      searchBox(),
      screen.getByLabelText('언어'),
      screen.getByLabelText('중점'),
      screen.getByLabelText('코드'),
      screen.getByRole('button', { name: '코드에 클립보드 붙여넣기' }),
      screen.getByRole('button', { name: /^붙여넣기/ }),
      screen.getByRole('button', { name: '빈 값 그대로 복사' }),
      screen.getByRole('button', { name: '비어 있는 변수: 중점' }),
      screen.getByRole('button', { name: '비어 있는 변수: 코드' }),
      screen.getByRole('document', { name: '완성본 미리보기' }),
      screen.getByRole('combobox', { name: '범위' }),
      screen.getByRole('button', { name: '창 고정' }),
      screen.getByRole('button', { name: '라이브러리 열기' }),
      screen.getByRole('button', { name: '닫기' }),
    ];
    for (let i = 1; i < order.length; i += 1) {
      key({ key: 'Tab' });
      expect(document.activeElement).toBe(order[i]);
    }
    key({ key: 'Tab' });
    expect(document.activeElement).toBe(order[0]);
    key({ key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(order[order.length - 1]);
  });

  it('the pin button toggles setQuickPinned', async () => {
    renderQuick();
    const pin = screen.getByRole('button', { name: '창 고정' });
    expect(pin.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pin);
    expect(api.setQuickPinned).toHaveBeenLastCalledWith(true);
    expect(pin.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(pin);
    expect(api.setQuickPinned).toHaveBeenLastCalledWith(false);
    expect(pin.getAttribute('aria-pressed')).toBe('false');
  });

  it('clicking a row selects it, double-clicking pastes it', () => {
    renderQuick();
    fireEvent.click(within(listbox()).getByText('카드뉴스 문구'));
    expect(fake.getState().selectedPromptId).toBe('card');
    fireEvent.doubleClick(within(listbox()).getByText('커밋 메시지 만들기'));
    expect(actions.pasteFilledPrompt).toHaveBeenCalledWith('commit');
  });
});
