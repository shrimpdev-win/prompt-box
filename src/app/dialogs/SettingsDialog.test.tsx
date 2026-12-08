// The settings dialog against the store and the localStorage browser backend:
// the global-shortcut recorder (record → check → 적용) and the instant settings.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreStatus } from '../../lib/types';
import { installTestLibraryLock } from '../../lib/mockBackend';

type Store = typeof import('../store');
type MockBackend = import('../../lib/mockBackend').MockBackend;
type SettingsDialogComponent = typeof import('./SettingsDialog').SettingsDialog;

let store: Store;
let backend: MockBackend;
let SettingsDialog: SettingsDialogComponent;

const DEFAULT = 'CommandOrControl+Shift+Space';
const REGISTER_ERROR = '단축키를 등록하지 못했어요. 다른 프로그램이 사용 중일 수 있어요: CommandOrControl+Shift+Space';
const SHOWN_REGISTER_ERROR = REGISTER_ERROR.replace(DEFAULT, 'Ctrl + Shift + Space');

/** Fresh store + backend (seeded library); `prepare` may stub backend calls before init. */
async function setup(prepare?: (backend: MockBackend) => void): Promise<void> {
  localStorage.clear();
  vi.resetModules();
  backend = (await import('../../lib/mockBackend')).getMockBackend();
  prepare?.(backend);
  store = await import('../store');
  ({ SettingsDialog } = await import('./SettingsDialog'));
  await store.useActions().init();
}

function renderDialog() {
  const onClose = vi.fn();
  render(<SettingsDialog onClose={onClose} />);
  return { onClose };
}

const field = () => screen.getByLabelText('전역 단축키') as HTMLInputElement;
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const saved = () => store.getState().library!.settings.globalShortcut;
const press = (init: KeyboardEventInit) => fireEvent.keyDown(field(), init);

beforeEach(async () => {
  installTestLibraryLock();
  document.documentElement.removeAttribute('data-theme');
  await setup();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('global shortcut recorder', () => {
  it('keeps modified Escape inside the recorder and confirms dismissal of a staged disable', () => {
    const { onClose } = renderDialog();
    press({ key: 'Escape', code: 'Escape', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(button('닫기'), { key: 'Escape', code: 'Escape', ctrlKey: true, shiftKey: true });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(button('단축키 끄기'));
    fireEvent.click(button('닫기'));
    const warning = screen.getByText('저장하지 않은 단축키 변경이 있어요. 적용하지 않고 닫을까요?').closest('[role="dialog"]') as HTMLElement;
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(within(warning).getByRole('button', { name: '취소' }));
    expect(field().value).toBe('');
    fireEvent.click(button('닫기'));
    const confirm = screen.getByText('저장하지 않은 단축키 변경이 있어요. 적용하지 않고 닫을까요?').closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(confirm).getByRole('button', { name: '닫기' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(saved()).toBe(DEFAULT);
  });
  it('only stages a combination: nothing is saved until 적용', async () => {
    const updateSettings = vi.spyOn(backend, 'updateSettings');
    renderDialog();
    expect(field().value).toBe('Ctrl + Shift + Space');
    expect(button('적용').disabled).toBe(true);

    field().focus();
    press({ key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true });
    expect(field().value).toBe('Ctrl + Shift + K');
    expect(screen.getByText('적용을 누르거나 Enter를 누르면 바뀌어요. Esc를 누르면 취소돼요.')).toBeTruthy();
    expect(updateSettings).not.toHaveBeenCalled();
    expect(saved()).toBe(DEFAULT);

    fireEvent.click(button('적용'));
    await waitFor(() => expect(saved()).toBe('CommandOrControl+Shift+K'));
    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(field().value).toBe('Ctrl + Shift + K');
    expect(button('적용').disabled).toBe(true);
    expect(document.activeElement).toBe(field()); // not lost to <body> when 적용 turns disabled
  });

  it('refuses Ctrl+C, Alt+F4 and the other taken combinations', async () => {
    const updateSettings = vi.spyOn(backend, 'updateSettings');
    renderDialog();
    for (const init of [
      { key: 'c', code: 'KeyC', ctrlKey: true },
      { key: 'v', code: 'KeyV', ctrlKey: true },
      { key: 'Enter', code: 'Enter', ctrlKey: true },
      { key: 'k', code: 'KeyK', ctrlKey: true },
      { key: ',', code: 'Comma', ctrlKey: true },
      { key: 'Tab', code: 'Tab', ctrlKey: true },
      { key: 'F4', code: 'F4', altKey: true },
      { key: ' ', code: 'Space', altKey: true },
    ]) {
      press(init);
      expect(screen.getByText('다른 기능과 겹치는 조합이라 쓸 수 없어요.')).toBeTruthy();
      expect(button('적용').disabled).toBe(true);
      press({ key: 'Enter', code: 'Enter' }); // Enter applies only a usable combination
    }
    expect(field().value).toBe('Alt + Space'); // the refused combination is shown with the reason
    expect(updateSettings).not.toHaveBeenCalled();
    expect(saved()).toBe(DEFAULT);
  });

  it('needs two of Ctrl/Alt/Shift or the Win key; a single key never works', () => {
    renderDialog();
    const message = 'Ctrl, Alt, Shift 중 두 개 이상을 누르거나 Win 키를 포함해 주세요. F1~F24는 수정자 하나로도 쓸 수 있어요.';
    for (const init of [
      { key: 'j', code: 'KeyJ', ctrlKey: true },
      { key: 'J', code: 'KeyJ', shiftKey: true },
      { key: 'F8', code: 'F8' },
      { key: 'q', code: 'KeyQ' },
    ]) {
      press(init);
      expect(screen.getByText(message)).toBeTruthy();
      expect(button('적용').disabled).toBe(true);
    }
    press({ key: 'j', code: 'KeyJ', metaKey: true });
    expect(screen.queryByText(message)).toBeNull();
    expect(field().value).toBe('Win + J');
    expect(button('적용').disabled).toBe(false);
  });

  it('Enter applies; Esc drops the combination without closing the dialog, then closes it', async () => {
    const { onClose } = renderDialog();
    press({ key: 'p', code: 'KeyP', ctrlKey: true, altKey: true });
    press({ key: 'Enter', code: 'Enter' });
    await waitFor(() => {
      expect(saved()).toBe('CommandOrControl+Alt+P');
      expect(button('기본값으로').disabled).toBe(false);
    });

    press({ key: 'l', code: 'KeyL', ctrlKey: true, altKey: true });
    expect(field().value).toBe('Ctrl + Alt + L');
    press({ key: 'Escape', code: 'Escape' });
    expect(field().value).toBe('Ctrl + Alt + P');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '설정' })).toBeTruthy();

    press({ key: 'Escape', code: 'Escape' }); // nothing recorded: Esc closes the dialog as usual
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(saved()).toBe('CommandOrControl+Alt+P');
  });

  it('Backspace stages turning it off; 적용 saves an empty shortcut; 기본값으로 stages the default', async () => {
    renderDialog();
    press({ key: 'Backspace', code: 'Backspace' });
    expect(field().value).toBe('');
    expect(field().placeholder).toBe('사용 안 함');
    expect(screen.getByText('적용을 누르면 전역 단축키가 꺼져요. Esc를 누르면 취소돼요.')).toBeTruthy();
    expect(saved()).toBe(DEFAULT);
    fireEvent.click(button('적용'));
    await waitFor(() => expect(saved()).toBe(''));

    fireEvent.click(button('기본값으로'));
    expect(field().value).toBe('Ctrl + Shift + Space');
    expect(saved()).toBe('');
    expect(document.activeElement).toBe(field());
    fireEvent.click(button('적용'));
    await waitFor(() => expect(saved()).toBe(DEFAULT));
  });

  it('취소 drops a staged combination', () => {
    renderDialog();
    expect(button('취소').disabled).toBe(true);
    press({ key: 'p', code: 'KeyP', ctrlKey: true, altKey: true });
    fireEvent.click(button('취소'));
    expect(field().value).toBe('Ctrl + Shift + Space');
    expect(button('적용').disabled).toBe(true);
    expect(document.activeElement).toBe(field());
  });

  it('keeps the combination and shows why when the backend refuses it', async () => {
    const refusal = '단축키를 등록하지 못했어요. 다른 프로그램이 사용 중일 수 있어요: CommandOrControl+Alt+P';
    vi.spyOn(backend, 'updateSettings').mockRejectedValueOnce(new Error(refusal));
    renderDialog();
    press({ key: 'p', code: 'KeyP', ctrlKey: true, altKey: true });
    fireEvent.click(button('적용'));
    expect(await screen.findByText(refusal.replace('CommandOrControl+Alt+P', 'Ctrl + Alt + P'))).toBeTruthy();
    expect(field().value).toBe('Ctrl + Alt + P');
    expect(saved()).toBe(DEFAULT);
  });

  it('shows the registration error of the saved shortcut under the field (StoreStatus.shortcutError)', async () => {
    cleanup();
    const failing: StoreStatus = { mode: 'normal', message: '', preservedFiles: [], shortcutError: REGISTER_ERROR };
    await setup((b) => {
      vi.spyOn(b, 'getStoreStatus').mockResolvedValue(failing);
    });
    renderDialog();
    expect(screen.getByText(SHOWN_REGISTER_ERROR)).toBeTruthy();
    expect(field().getAttribute('aria-invalid')).toBe('true');

    // While another combination is being tried the message belongs to that one.
    press({ key: 'p', code: 'KeyP', ctrlKey: true, altKey: true });
    expect(screen.queryByText(SHOWN_REGISTER_ERROR)).toBeNull();
    press({ key: 'Escape', code: 'Escape' });
    expect(screen.getByText(SHOWN_REGISTER_ERROR)).toBeTruthy();

    // After a successful change the status is read again: registered now.
    vi.mocked(backend.getStoreStatus).mockResolvedValue({ ...failing, shortcutError: '' });
    press({ key: 'p', code: 'KeyP', ctrlKey: true, altKey: true });
    fireEvent.click(button('적용'));
    await waitFor(() => expect(saved()).toBe('CommandOrControl+Alt+P'));
    expect(screen.queryByText(SHOWN_REGISTER_ERROR)).toBeNull();
  });
});

it('copies a fresh redacted diagnostic summary and reports success', async () => {
  const api = await import('../../lib/api');
  const snapshot = await api.getDiagnosticsInfo();
  const date = new Date('2026-11-30T12:00:00Z');
  const unsafe = { ...snapshot, hasCrashLog: true, lastCrashAt: String(date.getTime()),
    shortcutError: 'private folder', path: 'private folder', template: 'private prompt' };
  const diagnostics = vi.spyOn(api, 'getDiagnosticsInfo').mockResolvedValue(unsafe);
  const write = vi.spyOn(api, 'writeClipboard').mockResolvedValue(undefined);
  renderDialog();
  await screen.findByText(`최근 크래시 기록: ${date.toLocaleString('ko')}`);
  fireEvent.click(button('진단 정보 복사'));
  await screen.findByText('진단 정보를 복사했어요');
  expect(diagnostics).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenCalledOnce();
  expect(JSON.parse(write.mock.calls[0][0])).toEqual({
    ...snapshot, hasCrashLog: true, lastCrashAt: date.toISOString(), shortcutError: 'registration_failed',
  });
});

it('announces diagnostic progress, clears retry feedback and cancels a pending copy on close', async () => {
  const api = await import('../../lib/api');
  const snapshot = { ...await api.getDiagnosticsInfo(), hasCrashLog: true, lastCrashAt: null };
  let resolveSnapshot!: (value: typeof snapshot) => void;
  const pending = () => new Promise<typeof snapshot>(resolve => { resolveSnapshot = resolve; });
  vi.spyOn(api, 'getDiagnosticsInfo').mockImplementationOnce(pending)
    .mockRejectedValueOnce(new Error('unavailable')).mockImplementationOnce(pending);
  const write = vi.spyOn(api, 'writeClipboard').mockResolvedValue(undefined);
  const dialog = render(<SettingsDialog onClose={() => {}} />);
  const region = screen.getByRole('region', { name: '진단' });
  const status = within(region).getByRole('status');
  expect(region.getAttribute('aria-busy')).toBe('true');
  expect(status.textContent).toContain('불러오는 중…');
  expect(button('진단 정보 복사').disabled).toBe(true);
  await act(async () => resolveSnapshot(snapshot));
  expect(region.getAttribute('aria-busy')).toBe('false');
  expect(within(region).getByText('크래시 기록은 있지만 발생 시각을 확인할 수 없어요.')).toBeTruthy();
  fireEvent.click(button('진단 정보 복사'));
  await within(region).findByText('진단 정보를 불러오지 못했어요');
  fireEvent.click(button('진단 정보 복사'));
  expect(region.getAttribute('aria-busy')).toBe('true');
  expect(status.textContent?.trim()).toBe('진단 정보를 복사하는 중…');
  expect(button('진단 정보 복사').disabled).toBe(true);
  dialog.unmount();
  await act(async () => resolveSnapshot(snapshot));
  expect(write).not.toHaveBeenCalled();
});

describe('instant settings', () => {
  it('changes language immediately and retains the saved language if the next save fails', async () => {
    renderDialog();
    fireEvent.change(screen.getByRole('combobox', { name: '언어' }), { target: { value: 'en' } });
    await screen.findByRole('dialog', { name: 'Settings' });
    expect(document.documentElement.lang).toBe('en');
    expect((await backend.loadLibrary()).settings.language).toBe('en');
    vi.spyOn(backend, 'updateSettings').mockRejectedValueOnce(new Error('Disk full'));
    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'ja' } });
    await screen.findByText('Disk full');
    expect(document.documentElement.lang).toBe('en');
    expect((screen.getByRole('combobox', { name: 'Language' }) as HTMLSelectElement).value).toBe('en');
    expect((await backend.loadLibrary()).settings.language).toBe('en');
  });
  it('syncs the sample language and switches original samples from the language-change hint', async () => {
    const { t } = await import('../../lib/i18n');
    const change = vi.spyOn(backend, 'changeSampleLanguage');
    renderDialog();
    fireEvent.change(screen.getByRole('combobox', { name: '기본 예제 언어' }), { target: { value: 'zh' } });
    fireEvent.change(screen.getByRole('combobox', { name: '언어' }), { target: { value: 'en' } });
    await screen.findByRole('dialog', { name: 'Settings' });
    const samples = screen.getByRole<HTMLSelectElement>('combobox', { name: t('기본 예제 언어') });
    await waitFor(() => expect(samples.value).toBe('en'));
    const apply = await screen.findByRole('button', { name: t('기본 예제 언어 변경') });
    expect(apply.closest('.pb-infobar')).toBeTruthy();
    fireEvent.click(apply);
    await waitFor(() => expect(change).toHaveBeenCalledWith('en'));
    await waitFor(() => expect(button(t('기본 예제 언어 변경')).disabled).toBe(true));
  });
  it('a quick double toggle of 트레이로 숨기기 ends where it started (latest intent wins)', async () => {
    const updateSettings = vi.spyOn(backend, 'updateSettings');
    renderDialog();
    const toggle = screen.getByRole('switch', { name: '닫기 버튼을 누르면 트레이로 숨기기' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false'); // shows the intent right away
    fireEvent.click(toggle); // before the first save has returned
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(2));
    expect(updateSettings.mock.calls.map(([settings]) => settings.closeToTray)).toEqual([false, true]);
    await waitFor(() => expect(store.getState().library!.settings.closeToTray).toBe(true));
    expect((await backend.loadLibrary()).settings.closeToTray).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('switching the theme re-themes the open dialog too (it follows <html data-theme>)', async () => {
    renderDialog();
    fireEvent.change(screen.getByRole('combobox', { name: '테마' }), { target: { value: 'dark' } });
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
    const layer = screen.getByRole('dialog', { name: '설정' }).closest('.pb-dialog-layer');
    expect(layer?.hasAttribute('data-theme')).toBe(false);
    expect(layer?.closest('[data-theme]')).toBe(document.documentElement);
  });
});

it('reports the data directory failure and locks data actions during export', async () => {
  const api = await import('../../lib/api');
  vi.spyOn(api, 'getDataDir').mockRejectedValueOnce(new Error('directory unavailable'));
  let finish!: () => void;
  const exporting = vi.spyOn(store.useActions(), 'exportLibrary').mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const { onClose } = renderDialog();
  await screen.findByText(/directory unavailable/);
  fireEvent.click(button('내보내기'));
  for (const name of ['내보내기', '가져오기 (합치기)', '가져오기 (전체 바꾸기)', '직전 자동 백업 복원', '버전 기록 비우기']) {
    expect(button(name).disabled).toBe(true);
  }
  fireEvent.click(button('닫기'));
  expect(onClose).not.toHaveBeenCalled();
  expect(exporting).toHaveBeenCalledOnce();
  await act(async () => { finish(); });
  expect(button('내보내기').disabled).toBe(false);
});

it.each([
  ['직전 자동 백업 복원', 'restoreAutoBackup'],
  ['버전 기록 비우기', 'clearAllRevisions'],
] as const)('confirms %s and waits for the operation before dismissing', async (label, method) => {
  let finish!: (ok: boolean) => void;
  const run = vi.spyOn(store.useActions(), method).mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve; }));
  renderDialog();
  fireEvent.click(button(label));
  const confirmation = screen.getByRole('dialog', { name: label });
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(within(confirmation).getByRole('button', { name: label }));
  fireEvent.click(within(confirmation).getByRole('button', { name: '취소' }));
  expect(run).toHaveBeenCalledOnce();
  expect(confirmation.isConnected).toBe(true);
  await act(async () => { finish(true); });
  expect(confirmation.isConnected).toBe(false);
});
