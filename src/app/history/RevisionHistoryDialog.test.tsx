import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { applyLanguage, t } from '../../lib/i18n';
import { DEFAULT_SETTINGS, type Library, type Prompt, type PromptRevision } from '../../lib/types';
import { makePrompt, spec, TEST_CATEGORIES } from '../prompts/testing';
import { useActions } from '../store';
import { commit } from '../store/core';
import { RevisionHistoryDialog } from './RevisionHistoryDialog';

const actions = useActions();
const prompt = makePrompt('current', { title: 'Today', template: 'one\ncurrent\nshared\nlast', variables: [spec('field')] });
function revision(id: string, overrides: Partial<PromptRevision> = {}): PromptRevision {
  return { ...prompt, id, promptId: prompt.id, savedAt: 1_600_000_000_000, ...overrides };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const library: Library = { version: 1, categories: TEST_CATEGORIES, prompts: [prompt], settings: { ...DEFAULT_SETTINGS, language: 'ko' } };
afterEach(() => { cleanup(); commit({ library: null }); applyLanguage('ko'); vi.restoreAllMocks(); });

it('explains when a first revision is saved and disables restore', async () => {
  vi.spyOn(actions, 'listPromptRevisions').mockResolvedValue([]);
  render(<RevisionHistoryDialog open prompt={prompt} onClose={vi.fn()} />);
  expect(await screen.findByText('아직 저장된 이전 기록이 없어요.')).toBeTruthy();
  expect(screen.getByText('프롬프트를 편집해 저장하면 최근 10개 버전이 자동으로 보관돼요.')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '이 버전으로 복원' }).disabled).toBe(true);
});

it('compares the selected version and restores once using the displayed prompt', async () => {
  const chosen = revision('older', { title: 'Previous', template: 'one\nold\nshared\nnew last',
    tags: ['archived'], variables: [spec('field', { defaultValue: 'before' })] });
  vi.spyOn(actions, 'listPromptRevisions').mockResolvedValue([revision('newer', { savedAt: chosen.savedAt + 86400000 }), chosen]);
  const pending = deferred<Prompt | null>();
  const restore = vi.spyOn(actions, 'restorePromptRevision').mockReturnValue(pending.promise);
  const close = vi.fn();
  render(<RevisionHistoryDialog open prompt={prompt} onClose={close} />);
  fireEvent.click(await screen.findByRole('button', { name: /제목.*태그.*템플릿.*변수/ }));
  const comparison = within(screen.getByRole('region', { name: '버전 비교' }));
  expect(comparison.getByText('Previous')).toBeTruthy();
  expect(comparison.getByText('#archived')).toBeTruthy();
  expect(comparison.getByText(/기본값 before/)).toBeTruthy();
  for (const text of ['- current', '+ old', 'shared', '- last', '+ new last']) expect(comparison.getByText(text)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '이 버전으로 복원' }));
  fireEvent.click(screen.getByRole('button', { name: '복원하는 중...' }));
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(restore).toHaveBeenCalledTimes(1);
  expect(restore.mock.calls[0]).toEqual([prompt.id, chosen.id, prompt, expect.any(Function)]);
  expect(restore.mock.calls[0][2]).toBe(prompt);
  expect(close).not.toHaveBeenCalled();
  await act(async () => { pending.resolve(prompt); });
  expect(close).toHaveBeenCalledTimes(1);
});

it('ignores late responses after close, reopening and a change of prompt', async () => {
  const first = deferred<PromptRevision[]>(), second = deferred<PromptRevision[]>();
  const list = vi.spyOn(actions, 'listPromptRevisions').mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise).mockResolvedValue([]);
  const close = vi.fn();
  const dialog = (open: boolean, item = prompt) => <RevisionHistoryDialog open={open} prompt={item} onClose={close} />;
  const { rerender } = render(dialog(true));
  expect(screen.getByRole('status').textContent).toBe('버전 기록을 불러오는 중...');
  rerender(dialog(false));
  expect(screen.queryByRole('dialog')).toBeNull();
  rerender(dialog(true));
  rerender(dialog(true, makePrompt('other')));
  await screen.findByText('아직 저장된 이전 기록이 없어요.');
  await act(async () => { first.resolve([revision('stale1')]); second.resolve([revision('stale2')]); });
  expect(screen.getByText('아직 저장된 이전 기록이 없어요.')).toBeTruthy();
  expect(list.mock.calls.map(([id]) => id)).toEqual([prompt.id, prompt.id, 'other']);
});

it('can retry a failed load and keeps the comparison on restore failure', async () => {
  vi.spyOn(actions, 'listPromptRevisions').mockRejectedValueOnce(new Error('offline')).mockResolvedValue([revision('old')]);
  vi.spyOn(actions, 'restorePromptRevision').mockResolvedValue(null);
  const close = vi.fn();
  render(<RevisionHistoryDialog open prompt={prompt} onClose={close} />);
  expect((await screen.findByRole('alert')).textContent).toContain('버전 기록을 불러오지 못했어요');
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await screen.findByText('저장된 이전 버전 (1)');
  fireEvent.click(screen.getByRole('button', { name: '이 버전으로 복원' }));
  expect((await screen.findByRole('alert')).textContent).toBe('버전을 복원하지 못했어요');
  expect(close).not.toHaveBeenCalled();
});

it('refreshes the comparison on content changes and blocks restore until the new history arrives', async () => {
  const next = deferred<PromptRevision[]>();
  const newerPrompt = { ...prompt, title: 'External edit' };
  const list = vi.spyOn(actions, 'listPromptRevisions').mockResolvedValueOnce([revision('old')]).mockReturnValueOnce(next.promise);
  const restore = vi.spyOn(actions, 'restorePromptRevision').mockResolvedValue(newerPrompt);
  const onClose = vi.fn();
  const { rerender } = render(<RevisionHistoryDialog open prompt={prompt} onClose={onClose} />);
  await screen.findByText('저장된 이전 버전 (1)');
  rerender(<RevisionHistoryDialog open prompt={newerPrompt} onClose={onClose} />);
  const button = () => screen.getByRole<HTMLButtonElement>('button', { name: '이 버전으로 복원' });
  expect(button().disabled).toBe(true);
  expect(screen.queryByRole('region', { name: '버전 비교' })).toBeNull();
  await act(async () => { next.resolve([revision('new-history')]); });
  expect(list).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/다른 창에서 프롬프트가 수정돼/)).toBeTruthy();
  expect(within(screen.getByRole('region', { name: '버전 비교' })).getByText('External edit')).toBeTruthy();
  await act(async () => { fireEvent.click(button()); });
  expect(restore).toHaveBeenCalledWith(prompt.id, 'new-history', newerPrompt, expect.any(Function));
});

it('keeps the selection and original baseline when another window only records usage', async () => {
  commit({ library });
  const older = revision('older', { title: 'Earlier' });
  const list = vi.spyOn(actions, 'listPromptRevisions').mockResolvedValue([revision('newer'), older]);
  const restore = vi.spyOn(actions, 'restorePromptRevision').mockResolvedValue(prompt);
  const onClose = vi.fn();
  const { rerender } = render(<RevisionHistoryDialog open prompt={prompt} onClose={onClose} />);
  fireEvent.click(await screen.findByRole('button', { name: /제목/ }));
  const used = { ...prompt, useCount: 34, lastUsedAt: Date.now() };
  await act(async () => {
    commit({ library: { ...library, prompts: [used] } });
    rerender(<RevisionHistoryDialog open prompt={used} onClose={onClose} />);
  });
  expect(list).toHaveBeenCalledTimes(2);
  expect(screen.getByText('Earlier')).toBeTruthy();
  expect(screen.queryByText(/다른 창에서 프롬프트가 수정돼/)).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '이 버전으로 복원' })); });
  expect(restore.mock.calls[0][1]).toBe(older.id);
  expect(restore.mock.calls[0][2]).toBe(prompt);
});

it('rechecks revisions when the same prompt and identical library contents are republished', async () => {
  commit({ library });
  const refresh = deferred<PromptRevision[]>();
  const list = vi.spyOn(actions, 'listPromptRevisions').mockResolvedValueOnce([revision('gone')]).mockReturnValueOnce(refresh.promise);
  render(<RevisionHistoryDialog open prompt={prompt} onClose={vi.fn()} />);
  await screen.findByText('저장된 이전 버전 (1)');
  act(() => commit({ library: { ...library } }));
  const restore = screen.getByRole<HTMLButtonElement>('button', { name: '이 버전으로 복원' });
  expect(restore.disabled).toBe(true);
  await act(async () => { refresh.resolve([]); });
  expect(list).toHaveBeenCalledTimes(2);
  expect(screen.getByText('아직 저장된 이전 기록이 없어요.')).toBeTruthy();
  expect(screen.queryByRole('region', { name: '버전 비교' })).toBeNull();
  expect(restore.disabled).toBe(true);
});

it.each(['missing', 'rejected'])('refreshes history after a %s restore and discards vanished versions', async outcome => {
  const list = vi.spyOn(actions, 'listPromptRevisions').mockResolvedValueOnce([revision('gone')]).mockResolvedValueOnce([]);
  const restore = vi.spyOn(actions, 'restorePromptRevision');
  if (outcome === 'missing') restore.mockResolvedValueOnce(null);
  else restore.mockRejectedValueOnce(new Error('offline'));
  render(<RevisionHistoryDialog open prompt={prompt} onClose={vi.fn()} />);
  await screen.findByText('저장된 이전 버전 (1)');
  const button = screen.getByRole<HTMLButtonElement>('button', { name: '이 버전으로 복원' });
  fireEvent.click(button);
  await screen.findByText('아직 저장된 이전 기록이 없어요.');
  expect(list).toHaveBeenCalledTimes(2);
  expect(button.disabled).toBe(true);
});

it('observes browser history reset by another tab even if the library bytes are identical', async () => {
  const list = vi.spyOn(actions, 'listPromptRevisions').mockResolvedValueOnce([revision('gone')]).mockResolvedValueOnce([]);
  render(<RevisionHistoryDialog open prompt={prompt} onClose={vi.fn()} />);
  await screen.findByText('저장된 이전 버전 (1)');
  act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'promptbox.revisions.v1' })));
  expect(await screen.findByText('아직 저장된 이전 기록이 없어요.')).toBeTruthy();
  expect(list).toHaveBeenCalledTimes(2);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '이 버전으로 복원' }).disabled).toBe(true);
});

it.each(['ko', 'en', 'zh', 'ja'] as const)('reloads after a localized %s conflict when content returns to the baseline', async locale => {
  applyLanguage(locale);
  const list = vi.spyOn(actions, 'listPromptRevisions').mockResolvedValueOnce([revision('one')]).mockResolvedValueOnce([revision('two')]);
  actions.showToast({ severity: 'critical', title: '대기 중인 저장 오류' });
  const restore = vi.spyOn(actions, 'restorePromptRevision').mockImplementationOnce(async (_id, _revision, _expected, onFailure) => {
    onFailure?.(t('다른 창에서 프롬프트가 수정되어 복원하지 못했어요. 최신 내용을 확인한 뒤 다시 시도해 주세요.'));
    return null;
  }).mockResolvedValueOnce(prompt);
  render(<RevisionHistoryDialog open prompt={prompt} onClose={vi.fn()} />);
  await screen.findByText(t('저장된 이전 버전 ({0})', 1));
  fireEvent.click(screen.getByRole('button', { name: t('이 버전으로 복원') }));
  expect(await screen.findByText(t('다른 창에서 프롬프트가 수정돼 최신 기록을 다시 불러왔어요. 변경 내용을 확인한 뒤 복원해 주세요.'))).toBeTruthy();
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('이 버전으로 복원') })); });
  expect(restore.mock.calls[1]).toEqual([prompt.id, 'two', prompt, expect.any(Function)]);
});

it('labels invalid dates and describes the actual result of restoring a removed category', async () => {
  vi.spyOn(actions, 'listPromptRevisions').mockResolvedValue([
    revision('outside', { savedAt: 1e20, categoryId: 'removed' }), revision('invalid', { savedAt: NaN }),
  ]);
  render(<RevisionHistoryDialog open prompt={prompt} onClose={vi.fn()} />);
  expect(await screen.findAllByText('시각 확인 불가')).toHaveLength(2);
  const region = screen.getByRole('region', { name: '버전 비교' });
  expect(region.tabIndex).toBe(0);
  expect(within(region).getByText('삭제된 카테고리 (removed) — 복원 시 현재 카테고리(' + prompt.categoryId + ')가 유지돼요.')).toBeTruthy();
  expect(region.querySelector('ins')).toBeNull();
});

it('keeps two context lines on both sides of separate changes and can show the full template again', async () => {
  const lines = Array.from({ length: 20 }, (_, i) => 'line-' + i);
  const older = [...lines];
  older[6] = 'first change';
  older[16] = 'second change';
  vi.spyOn(actions, 'listPromptRevisions').mockResolvedValue([revision('old', { template: older.join('\n') })]);
  render(<RevisionHistoryDialog open prompt={{ ...prompt, template: lines.join('\n') }} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: '변경된 줄만 보기' }));
  const diff = screen.getByRole('region', { name: '버전 비교' }).querySelector('pre')!;
  for (const i of [4, 5, 6, 7, 8, 14, 15, 16, 17, 18]) expect(diff.textContent).toContain('line-' + i);
  for (const i of [0, 3, 9, 13, 19]) expect(diff.textContent).not.toContain('line-' + i);
  expect(diff.textContent).toContain('+ second change');
  fireEvent.click(screen.getByRole('button', { name: '전체 줄 보기' }));
  expect(diff.textContent).toContain('line-19');
});

it('anchors the common middle of a thousand-line template with changes at both ends', async () => {
  const shared = Array.from({ length: 998 }, (_, i) => 'unchanged-row-' + (i + 1));
  const template = ['new first', ...shared, 'new last'].join('\n');
  const previous = ['old first', ...shared, 'old last'].join('\n');
  vi.spyOn(actions, 'listPromptRevisions').mockResolvedValue([revision('long', { template: previous })]);
  render(<RevisionHistoryDialog open prompt={{ ...prompt, template }} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: '변경된 줄만 보기' }));
  const diff = screen.getByRole('region', { name: '버전 비교' }).querySelector('pre')!;
  const chunks = Array.from(diff.querySelectorAll('span'), span => span.textContent);
  expect(chunks).toEqual(['- new first', '+ old first', '  unchanged-row-1\n  unchanged-row-2\n…\n  unchanged-row-997\n  unchanged-row-998',
    '- new last', '+ old last']);
  fireEvent.click(screen.getByRole('button', { name: '전체 줄 보기' }));
  expect(diff.querySelector('[data-mark=" "]')?.textContent).toContain('  unchanged-row-500\n');
});

it('keeps both documents in order when long inputs contain crossing anchors and repeated lines', async () => {
  const lines = Array.from({ length: 1000 }, (_, i) => 'original-' + i);
  const a = ['current first', ...lines, 'repeat', 'a', 'repeat', 'current last'];
  const b = ['previous first', lines[800], ...lines.slice(0, 800), ...lines.slice(801), 'repeat', 'b', 'repeat', 'previous last'];
  vi.spyOn(actions, 'listPromptRevisions').mockResolvedValue([revision('moved', { template: b.join('\n') })]);
  render(<RevisionHistoryDialog open prompt={{ ...prompt, template: a.join('\n') }} onClose={vi.fn()} />);
  const region = await screen.findByRole('region', { name: '버전 비교' });
  const chunks = Array.from(region.querySelectorAll('pre span'));
  const reconstruct = (skip: string) => chunks.filter(node => node.getAttribute('data-mark') !== skip)
    .flatMap(node => node.textContent!.split('\n').map(line => line.slice(2)));
  expect(reconstruct('+')).toEqual(a);
  expect(reconstruct('-')).toEqual(b);
  const common = chunks.filter(node => node.getAttribute('data-mark') === ' ').flatMap(node => node.textContent!.split('\n'));
  expect(common).toContain('  original-799');
  expect(common).not.toContain('  original-800');
  expect(common.filter(line => line === '  repeat')).toHaveLength(2);
});
