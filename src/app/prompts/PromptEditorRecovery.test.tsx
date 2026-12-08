import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyDraft, setTemplate, setVariableOptionsText, updateVariable } from './editorModel';
import { readEditorRecovery, readEditorRecoverySnapshot, writeEditorRecovery } from './editorRecovery';
import { PromptEditorDialog } from './PromptEditorDialog';
import { TEST_CATEGORIES, makePrompt } from './testing';
import * as api from '../../lib/api';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function editor(overrides: Partial<React.ComponentProps<typeof PromptEditorDialog>> = {}) {
  return <PromptEditorDialog open prompt={null} categories={TEST_CATEGORIES} onSave={vi.fn()} onClose={vi.fn()} {...overrides} />;
}

describe('editor draft recovery', () => {
  it('discards only in-memory edits when the initial read failed', () => {
    const other = { ...emptyDraft('c'), title: '다른 초안' };
    writeEditorRecovery(other);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => { throw new Error('temporary'); });
    const onClose = vi.fn();
    render(editor({ onClose }));
    type('제목', '저장할 수 없는 작성 중 제목');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    const confirm = screen.getByRole('dialog', { name: '저장하지 않고 닫을까요?' });
    fireEvent.click(within(confirm).getByRole('button', { name: '닫기' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft: other });
  });

  it('offers the remaining draft after discarding one of two independent snapshots', () => {
    writeEditorRecovery({ ...emptyDraft('c'), title: 'first' }, true, null);
    writeEditorRecovery({ ...emptyDraft('c'), title: 'second' }, true, null);
    render(editor());
    const firstOffer = screen.getByText(/새 프롬프트로 복원할 수 있어요/).textContent;
    fireEvent.click(screen.getByRole('button', { name: '초안 버리기' }));
    expect(screen.getByText(/새 프롬프트로 복원할 수 있어요/).textContent).not.toBe(firstOffer);
    fireEvent.click(screen.getByRole('button', { name: '초안 버리기' }));
    expect(readEditorRecovery()).toEqual({ kind: 'empty' });
  });

  it('restores and saves one independent draft while keeping the other available', async () => {
    const first = { ...emptyDraft('cat-coding'), title: 'first', template: 'A' };
    const second = { ...first, title: 'second', template: 'B' };
    writeEditorRecovery(first, true, null);
    writeEditorRecovery(second, true, null);
    const view = render(editor({ onSave: vi.fn().mockResolvedValue(makePrompt('saved')) }));
    fireEvent.click(screen.getByRole('button', { name: '새 프롬프트로 복원' }));
    const title = screen.getByLabelText<HTMLInputElement>('제목').value;
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(readEditorRecovery()).toEqual({ kind: 'ready', draft: title === 'first' ? second : first }));
    view.unmount();
    render(editor());
    expect(screen.getByText('이전에 작성하던 초안이 있어요')).toBeTruthy();
  });

  it('retries only a failed native subscription and receives requests in the same session', async () => {
    let request!: () => void;
    const close = vi.spyOn(api, 'onCloseRequested').mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async cb => { request = cb; return () => {}; });
    const quit = vi.spyOn(api, 'onQuitRequested').mockResolvedValue(() => {});
    render(editor());
    await screen.findByText('창 닫기 요청을 다시 연결하고 있어요.');
    await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
    expect(quit).toHaveBeenCalledOnce();
    expect(screen.queryByText('창 닫기 요청을 다시 연결하고 있어요.')).toBeNull();
    type('제목', '편집 중');
    act(() => request());
    expect(screen.getByRole('dialog', { name: '저장하지 않고 창을 닫을까요?' })).toBeTruthy();
  });

  it('keeps editor controls available while native close requests remain disconnected', async () => {
    const close = vi.spyOn(api, 'onCloseRequested').mockRejectedValue(new Error('offline'));
    const prompt = makePrompt('open');
    const onSave = vi.fn().mockResolvedValue(prompt);
    const onClose = vi.fn();
    render(editor({ prompt, onSave, onClose }));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
    expect(screen.getByText('편집기에서 저장하거나 취소를 눌러 닫을 수 있어요.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
  it('restores a deleted category to the preferred available category and saves', async () => {
    writeEditorRecovery({ ...emptyDraft('deleted'), title: '복구', template: '내용' });
    const onSave = vi.fn().mockResolvedValue(makePrompt('new'));
    render(editor({ onSave, defaultCategoryIds: ['deleted-too', 'cat-translate'] }));
    fireEvent.click(screen.getByRole('button', { name: '새 프롬프트로 복원' }));
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: '카테고리' }).value).toBe('cat-translate');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ categoryId: 'cat-translate' }), undefined));
  });

  it.each(['window', 'quit'] as const)('defers a %s request until a successful save completes', async target => {
    let request!: () => void;
    vi.spyOn(api, target === 'window' ? 'onCloseRequested' : 'onQuitRequested')
      .mockImplementation(async cb => { request = cb; return () => {}; });
    const finish = vi.spyOn(api, target === 'window' ? 'hideMainWindow' : 'quitApp').mockResolvedValue(undefined);
    const original = makePrompt('original');
    let resolve!: (result: typeof original) => void;
    const onSave = () => new Promise<typeof original>(done => { resolve = done; });
    render(editor({ prompt: original, onSave }));
    type('제목', '저장할 수정');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    act(() => request());
    expect(finish).not.toHaveBeenCalled();
    await act(async () => resolve(original));
    await waitFor(() => expect(finish).toHaveBeenCalledOnce());
  });

  it('allows cancelling a deferred tray close after a failed save, then hides only on confirmation', async () => {
    let request!: () => void;
    vi.spyOn(api, 'onCloseRequested').mockImplementation(async cb => { request = cb; return () => {}; });
    const hide = vi.spyOn(api, 'hideMainWindow').mockResolvedValue(undefined);
    let resolve!: (result: null) => void;
    const onSave = () => new Promise<null>(done => { resolve = done; });
    const onClose = vi.fn();
    render(editor({ prompt: makePrompt('original'), onSave, onClose }));
    type('제목', '작성한 제목');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    act(() => request());
    await act(async () => resolve(null));
    const confirmation = () => screen.getByRole('dialog', { name: '저장하지 않고 창을 닫을까요?' });
    fireEvent.click(within(confirmation()).getByRole('button', { name: '계속 편집' }));
    expect(hide).not.toHaveBeenCalled();
    expect(screen.getByLabelText<HTMLInputElement>('제목').value).toBe('작성한 제목');
    act(() => request());
    fireEvent.click(within(confirmation()).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(hide).toHaveBeenCalledOnce());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the submitted draft fixed during a delayed save and preserves it when saving fails', async () => {
    let resolve!: (result: null) => void;
    const onSave = vi.fn(() => new Promise<null>((done) => { resolve = done; }));
    const onClose = vi.fn();
    render(editor({ prompt: makePrompt('original'), onSave, onClose }));
    type('제목', '저장할 내용');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    // Disabled controls are protected at the event boundary too (late blur,
    // autofill or queued callbacks must not mutate the submitted snapshot).
    type('제목', '저장 도중 늦게 전달된 입력');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(onSave).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByLabelText('제목') as HTMLInputElement).value).toBe('저장할 내용');
    await act(async () => { resolve(null); });
    expect(screen.getByText('저장 실패')).toBeTruthy();
    expect(screen.getByLabelText('제목').closest('fieldset')?.disabled).toBe(false);
    fireEvent(window, new Event('pagehide'));
    expect(readEditorRecovery()).toMatchObject({ kind: 'ready', draft: { title: '저장할 내용' } });
  });

  it('a late save from an unmounted editor preserves the next session recovery', async () => {
    let resolve!: (result: ReturnType<typeof makePrompt>) => void;
    const original = makePrompt('original');
    const onSave = vi.fn(() => new Promise<ReturnType<typeof makePrompt>>((done) => { resolve = done; }));
    const first = render(editor({ prompt: original, onSave }));
    type('제목', '이전 세션 내용');
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    first.unmount();
    const newer = { ...emptyDraft('cat-coding'), title: '다음 세션 내용', template: '보존할 본문' };
    writeEditorRecovery(newer);
    await act(async () => { resolve(original); });
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft: newer });
  });
  it('flushes the newest raw input on unload and offers an explicit choice next time', () => {
    const first = render(editor());
    type('제목', '  작성 중인 제목  ');
    type('태그', '미완성 태그');
    type('템플릿', '아직 작성 중');
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    fireEvent(window, beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);
    expect(readEditorRecovery()).toMatchObject({ kind: 'ready', draft: { title: '  작성 중인 제목  ', tagInput: '미완성 태그' } });
    first.unmount();

    const existing = makePrompt('original', { title: '원본 제목' });
    render(editor({ prompt: existing }));
    expect(screen.getByText('이전에 작성하던 초안이 있어요')).toBeTruthy();
    expect((screen.getByLabelText('제목') as HTMLInputElement).value).toBe('원본 제목');
    expect(screen.getByLabelText('제목').closest('fieldset')?.disabled).toBe(true);
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(readEditorRecovery()).toMatchObject({ kind: 'ready', draft: { title: '  작성 중인 제목  ' } });
  });

  it('closing an unresolved recovery offer keeps it for the next editing session', () => {
    const draft = { ...emptyDraft('cat-coding'), title: '이전 초안' };
    writeEditorRecovery(draft);
    const onClose = vi.fn();
    const view = render(editor({ onClose }));
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(onClose).toHaveBeenCalledOnce();
    view.unmount();
    render(editor());
    expect(screen.getByText('이전에 작성하던 초안이 있어요')).toBeTruthy();
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft });
  });

  it('starts a new draft only after explicitly discarding the previous recovery', () => {
    writeEditorRecovery({ ...emptyDraft('cat-coding'), title: '이전 초안' });
    render(editor());
    fireEvent.click(screen.getByRole('button', { name: '초안 버리기' }));
    expect(readEditorRecovery()).toEqual({ kind: 'empty' });
    expect(document.activeElement).toBe(screen.getByLabelText('제목'));
    type('제목', '새 초안');
    fireEvent(window, new Event('pagehide'));
    expect(readEditorRecovery()).toMatchObject({ kind: 'ready', draft: { title: '새 초안' } });
  });

  it('batches successive keystrokes and persists the latest draft', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(editor());
    type('제목', '입');
    type('제목', '입력');
    type('제목', '입력 중');
    expect(setItem).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText(/이 기기에 복구본 보관됨/)).toBeTruthy());
    expect(setItem).toHaveBeenCalledOnce();
    expect(readEditorRecovery()).toMatchObject({ kind: 'ready', draft: { title: '입력 중' } });
  });

  it('clears the dirty guard after returning exactly to the original without deleting the recovery record', () => {
    const original = makePrompt('original');
    const onClose = vi.fn();
    const view = render(editor({ prompt: original, onClose }));
    type('제목', '잠깐 수정');
    fireEvent(window, new Event('pagehide'));
    type('제목', original.title);
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    fireEvent(window, beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(false);
    expect(screen.getByText(/변경 사항 없음/)).toBeTruthy();
    expect(readEditorRecovery()).toEqual({ kind: 'empty' });
    expect(readEditorRecoverySnapshot().record).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(onClose).toHaveBeenCalledOnce();
    view.unmount();
    render(editor());
    expect(screen.queryByText('이전에 작성하던 초안이 있어요')).toBeNull();
  });

  it('restores variable settings and saves a new copy without replacing the current original', async () => {
    let draft = setTemplate({ ...emptyDraft('cat-coding'), title: '복구할 제목', tagInput: '태그' }, '{{톤}} 본문');
    draft = updateVariable(draft, '톤', { kind: 'select', defaultValue: '친근하게' });
    draft = setVariableOptionsText(draft, '톤', '친근하게, 정중하게, ');
    writeEditorRecovery(draft);
    const original = makePrompt('original', { title: '최신 원본', template: '최신 원본 본문' });
    const onSave = vi.fn().mockResolvedValue(original);
    render(editor({ prompt: original, onSave, createId: () => 'recovered-copy' }));
    fireEvent.click(screen.getByRole('button', { name: '새 프롬프트로 복원' }));
    expect((screen.getByLabelText('톤 선택지') as HTMLInputElement).value).toBe('친근하게, 정중하게, ');
    expect((screen.getByLabelText('태그') as HTMLInputElement).value).toBe('태그');
    expect(readEditorRecoverySnapshot().record).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(readEditorRecovery()).toEqual({ kind: 'empty' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'recovered-copy', title: '복구할 제목', template: '{{톤}} 본문' }), undefined);
    expect(original.title).toBe('최신 원본');
  });

  it.each([null, false, undefined, new Error('저장 오류')])('keeps the recovery record after save failure: %s', async (result) => {
    const draft = { ...emptyDraft('cat-coding'), title: '보존할 제목', template: '보존할 내용' };
    writeEditorRecovery(draft);
    const onSave = result instanceof Error ? vi.fn().mockRejectedValue(result) : vi.fn().mockResolvedValue(result);
    render(editor({ onSave }));
    fireEvent.click(screen.getByRole('button', { name: '새 프롬프트로 복원' }));
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(screen.getByText('저장 실패')).toBeTruthy());
    expect(readEditorRecovery()).toEqual({ kind: 'ready', draft });
    const beforeUnload = new Event('beforeunload', { cancelable: true });
    fireEvent(window, beforeUnload);
    expect(beforeUnload.defaultPrevented).toBe(true);
  });

  it('discards only on explicit confirmation and never resurrects the pending write', async () => {
    const onClose = vi.fn();
    const view = render(editor({ onClose }));
    type('제목', '버릴 내용');
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    fireEvent.click(screen.getByRole('button', { name: '계속 편집' }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    const confirmation = screen.getByRole('dialog', { name: '저장하지 않고 닫을까요?' });
    fireEvent.click(within(confirmation).getByRole('button', { name: '닫기' }));
    expect(onClose).toHaveBeenCalledOnce();
    view.unmount();
    expect(readEditorRecovery()).toEqual({ kind: 'empty' });
  });

  it('reports blocked local storage and retains the dirty close protection', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    render(editor());
    type('제목', '복구본 기록 실패');
    fireEvent(window, new Event('pagehide'));
    expect(screen.getByText('초안 복구본 보관 문제')).toBeTruthy();
    expect(screen.queryByText(/이 기기에 복구본 보관됨/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.getByRole('dialog', { name: '저장하지 않고 닫을까요?' })).toBeTruthy();
  });

  it('keeps the editor open if an explicit discard could not remove the recovery record', () => {
    const onClose = vi.fn();
    render(editor({ onClose }));
    type('제목', '계속 보존');
    fireEvent(window, new Event('pagehide'));
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    const confirmation = screen.getByRole('dialog', { name: '저장하지 않고 닫을까요?' });
    fireEvent.click(within(confirmation).getByRole('button', { name: '닫기' }));
    expect(within(confirmation).getByText('초안을 버리지 못했어요')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(readEditorRecovery()).toMatchObject({ kind: 'ready', draft: { title: '계속 보존' } });
  });

  it('reports failed recovery cleanup to the shell after saving, and cancels pending writes', async () => {
    const original = makePrompt('original');
    const onRecoveryProblem = vi.fn();
    const view = render(editor({ prompt: original, onSave: vi.fn().mockResolvedValue(original), onRecoveryProblem }));
    type('제목', '저장할 제목');
    fireEvent(window, new Event('pagehide'));
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(onRecoveryProblem).toHaveBeenCalledWith(expect.stringContaining('프롬프트는 저장했지만')));
    view.unmount();
    expect(setItem).not.toHaveBeenCalled();
  });
});
