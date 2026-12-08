import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makePrompt, spec, TEST_CATEGORIES } from '../prompts/testing';
import * as fake from '../quick/testing';

vi.mock('../store', async () => {
  const fake = await import('../quick/testing');
  return {
    ...fake.storeMock,
    selectSelectedPrompt: (state: ReturnType<typeof fake.getState>) =>
      state.library?.prompts.find((prompt) => prompt.id === state.selectedPromptId) ?? null,
  };
});
vi.mock('../../lib/api', () => ({
  configureDock: vi.fn(async () => {}), hideDockWindow: vi.fn(async () => {}),
  isTauri: () => false, readClipboard: vi.fn(async () => ''), showLibraryWindow: vi.fn(async () => {}),
}));
const { DockApp } = await import('./DockApp');
const api = await import('../../lib/api');

beforeEach(() => {
  fake.resetActions();
  localStorage.clear();
  vi.mocked(api.hideDockWindow).mockClear();
  fake.resetState(fake.makeState([
    makePrompt('review', { title: '코드 리뷰' }),
    makePrompt('other', { title: '문장 다듬기' }),
  ], TEST_CATEGORIES, { selectedPromptId: 'review' }));
});
afterEach(cleanup);

describe('Dock search input', () => {
  it('updates initial-consonant searches during composition', () => {
    render(<DockApp />);
    const search = screen.getByRole('textbox', { name: '도킹 검색' });
    fireEvent.input(search, { target: { value: 'ㅋㄷㄹ' }, isComposing: true });
    expect(fake.getState().query).toBe('ㅋㄷㄹ');
    expect(screen.queryByRole('button', { name: '문장 다듬기' })).toBeNull();
  });

  it('keeps the selected prompt and results stable while Korean composition is in progress', () => {
    render(<DockApp />);
    const search = screen.getByRole('textbox', { name: '도킹 검색' }) as HTMLInputElement;
    fireEvent.compositionStart(search);
    fireEvent.input(search, { target: { value: '콛' }, isComposing: true });
    expect(search.value).toBe('콛');
    expect(fake.getState().query).toBe('');
    expect(fake.getState().selectedPromptId).toBe('review');
    expect(screen.getByRole('button', { name: '문장 다듬기' })).toBeTruthy();
    fireEvent.keyDown(search, { key: 'Escape', keyCode: 229 });
    expect(api.hideDockWindow).not.toHaveBeenCalled();
    fireEvent.compositionEnd(search, { target: { value: '코드' } });
    expect(fake.getState().query).toBe('코드');
    expect(screen.queryByRole('button', { name: '문장 다듬기' })).toBeNull();
    expect(screen.getByRole('heading', { name: '코드 리뷰' })).toBeTruthy();
  });

  it('reveals matching prompts even when their category was collapsed', () => {
    render(<DockApp />);
    const group = screen.getByRole('button', { name: /코딩/ });
    fireEvent.click(group);
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: '코드 리뷰' })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('2개');
    fireEvent.change(screen.getByRole('textbox', { name: '도킹 검색' }), { target: { value: '리뷰' } });
    expect(group.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: '코드 리뷰' })).toBeTruthy();
  });
});

it.each(['{{@클립보드}}', '{{ @clipboard }}'])('prevents dragging a clipboard preview for %s and leaves copy available', (template) => {
  fake.resetState(fake.makeState([makePrompt('clip', { template })], TEST_CATEGORIES, { selectedPromptId: 'clip' }));
  render(<DockApp />);
  const chip = screen.getByTitle('클립보드 변수는 복사를 이용하세요');
  expect(chip.draggable).toBe(false);
  expect(chip.getAttribute('aria-disabled')).toBe('true');
  const dataTransfer = { setData: vi.fn() };
  expect(fireEvent.dragStart(chip, { dataTransfer })).toBe(false);
  expect(dataTransfer.setData).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '복사' }));
  expect(fake.actions.copyFilledPrompt).toHaveBeenCalledWith('clip');
});

it('keeps ordinary text draggable and gives filtered groups their library color', () => {
  const category = TEST_CATEGORIES[1];
  fake.resetState(fake.makeState([makePrompt('plain', { categoryId: category.id, template: 'hello' })], TEST_CATEGORIES, { selectedPromptId: 'plain' }));
  render(<DockApp />);
  expect(screen.getByRole('button', { name: new RegExp(category.name) }).style.borderInlineStartColor).toBe('var(--pb-cat-1)');
  const chip = screen.getByText('끌어서 놓기');
  expect(chip.draggable).toBe(true);
  const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
  fireEvent.dragStart(chip, { dataTransfer });
  expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', fake.actions.getFilledText('plain'));
  expect(dataTransfer.effectAllowed).toBe('copy');
  expect(fake.actions.consumeDraggedPrompt).toHaveBeenCalledWith('plain');
  fireEvent.click(chip);
  expect(fake.actions.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '이 영역을 원하는 입력창으로 끌어 놓으세요.' }));
});

it('keeps the previous dock preferences after the native configuration fails', async () => {
  render(<DockApp />);
  const pin = screen.getByRole('button', { name: '항상 위' }) as HTMLButtonElement;
  await waitFor(() => expect(pin.disabled).toBe(false));
  const stored = localStorage.getItem('promptbox.dock.v1');
  vi.mocked(api.configureDock).mockRejectedValueOnce({ message: '접근 오류' });
  fireEvent.click(pin);
  await waitFor(() => expect(pin.disabled).toBe(false));
  expect(pin.getAttribute('aria-pressed')).toBe('true');
  expect(localStorage.getItem('promptbox.dock.v1')).toBe(stored);
  expect(fake.actions.showToast).toHaveBeenCalledWith(expect.objectContaining({ message: '접근 오류' }));
  fireEvent.click(pin);
  await waitFor(() => expect(pin.getAttribute('aria-pressed')).toBe('false'));
  expect(JSON.parse(localStorage.getItem('promptbox.dock.v1')!)).toEqual({ left: false, pinned: false });
  expect(fake.storeMock.saveSettings).toHaveBeenCalledWith({ dockPinned: false });
});

it('persists only the changed edge when the dock moves', async () => {
  render(<DockApp />);
  const move = screen.getByRole('button', { name: '왼쪽 고정' }) as HTMLButtonElement;
  await waitFor(() => expect(move.disabled).toBe(false));
  fireEvent.click(move);
  await waitFor(() => expect(fake.storeMock.saveSettings).toHaveBeenCalledWith({ dockLeft: true }));
});

it('leaves a variable field on the first Escape and hides on the second', () => {
  fake.resetState(fake.makeState([makePrompt('var', { template: '{{x}}', variables: [spec('x')] })], TEST_CATEGORIES));
  render(<DockApp />);
  const field = screen.getByRole('textbox', { name: 'x' });
  act(() => field.focus());
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(document.activeElement).toBe(screen.getByRole('tabpanel'));
  expect(api.hideDockWindow).not.toHaveBeenCalled();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(api.hideDockWindow).toHaveBeenCalledOnce();
});

it('opens the library from the store warning and dismisses the current message', () => {
  fake.setState({ storeStatus: { mode: 'readOnly', message: '읽기 전용', shortcutError: '', preservedFiles: [] } });
  const open = vi.spyOn(window, 'open').mockImplementation(() => null);
  try {
    render(<DockApp />);
    fireEvent.click(screen.getByRole('button', { name: '라이브러리에서 확인' }));
    expect(open).toHaveBeenCalledWith('/', 'promptbox-library');
    fireEvent.click(screen.getByRole('button', { name: '알림 닫기' }));
    expect(screen.queryByText('읽기 전용')).toBeNull();
  } finally {
    open.mockRestore();
  }
});

it.each(['success', 'empty', 'failure'] as const)('ignores a pending clipboard %s after switching prompts with identical fields and values', async (outcome) => {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  vi.mocked(api.readClipboard).mockImplementationOnce(() => new Promise<string>((yes, no) => { resolve = yes; reject = no; }));
  fake.resetState(fake.makeState(['first', 'second'].map((id) => makePrompt(id, {
    template: '{{코드}}', variables: [spec('코드', { kind: 'multiline', defaultValue: '같은 값' })],
  })), TEST_CATEGORIES, { selectedPromptId: 'first' }));
  render(<DockApp />);
  fireEvent.click(screen.getByRole('button', { name: '코드 클립보드에서 붙여넣기' }));
  fireEvent.click(screen.getByRole('button', { name: '프롬프트 second' }));
  expect((screen.getByRole('button', { name: '코드 클립보드에서 붙여넣기' }) as HTMLButtonElement).disabled).toBe(false);
  await act(async () => { if (outcome === 'failure') reject(new Error('old request')); else resolve(outcome === 'empty' ? '' : '늦은 값'); });
  expect(fake.actions.setVariableValue).not.toHaveBeenCalled();
  expect(fake.actions.showToast).not.toHaveBeenCalled();
  expect((screen.getByRole('textbox', { name: '코드' }) as HTMLTextAreaElement).value).toBe('같은 값');
});
