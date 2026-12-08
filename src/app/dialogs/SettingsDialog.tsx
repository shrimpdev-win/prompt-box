import { t, useLocale, translateError } from '../../lib/i18n';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { getDataDir, getDiagnosticsInfo, isTauri, writeClipboard } from '../../lib/api';
import { formatShortcut } from '../../lib/format';
import { DEFAULT_SETTINGS, type DiagnosticsInfo, type Settings, type ThemePreference, type LanguagePreference } from '../../lib/types';
import { Button, Dialog, InfoBar, Select, TextBox, ToggleSwitch } from '../../ui';
import { saveSettings, useActions, useAppState, type AppState } from '../store';
import { errorMessage } from '../store/actions';
import { requestReplaceImport } from './ReplaceImportDialog';
import { recordShortcut } from './shortcutRecorder';
import { SampleLanguageSettings } from './SampleLanguageSettings';
import { StartInTraySetting } from './StartInTraySetting';
import { version as APP_VERSION } from '../../../package.json';
import appIcon from '../../../src-tauri/icons/app-icon.svg';

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', get label() { return t("시스템 설정 따르기"); } },
  { value: 'light', get label() { return t("밝게"); } },
  { value: 'dark', get label() { return t("어둡게"); } },
];

const selectSettings = (s: AppState): Settings => s.library?.settings ?? DEFAULT_SETTINGS;
/** Why the saved global shortcut is not registered ('' when it is, or when it is off). */
const selectShortcutError = (s: AppState): string => s.storeStatus?.shortcutError ?? '';

// ------------------------------------------------------- shortcut recording

interface ShortcutFieldProps {
  saved: string;
  pending: string | null;
  setPending(value: string | null): void;
  busy: boolean;
  setBusy(value: boolean): void;
  /** The backend's registration problem for `saved` (StoreStatus.shortcutError). */
  statusError: string;
}

/**
 * 전역 단축키: press a combination in the field → it is checked and shown →
 * 적용 (or Enter) saves it; Esc or 취소 drops it. Backspace stages "off".
 * Nothing is saved by a key press alone.
 */
function ShortcutField({ saved, statusError, pending, setPending, busy, setBusy }: ShortcutFieldProps) {
  useLocale();
  const inputRef = useRef<HTMLInputElement>(null);
  /** Why the combination just pressed can't be used. */
  const [problem, setProblem] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const recording = pending !== null || problem !== null || saveError !== null;
  const canApply = pending !== null && problem === null && !busy;
  const shown = pending ?? saved;

  function focusField() {
    inputRef.current?.focus({ preventScroll: true });
  }

  function cancel() {
    setPending(null);
    setProblem(null);
    setSaveError(null);
  }

  function stage(accelerator: string) {
    setProblem(null);
    setSaveError(null);
    setPending(accelerator === saved ? null : accelerator);
  }

  async function apply() {
    if (pending === null || problem !== null || busy) return;
    const accelerator = pending;
    // 적용 is disabled while saving and afterwards: keep the focus in the field instead of losing it.
    focusField();
    setBusy(true);
    setSaveError(null);
    const result = await saveSettings({ globalShortcut: accelerator }, { toast: false });
    setBusy(false);
    if (result.ok) setPending(null);
    else setSaveError(result.error); // e.g. another program owns the keys; the old shortcut stays
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      // Esc drops the recorded combination; with nothing recorded it closes the dialog as usual.
      if (!recording || busy) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    // Tab / Shift+Tab move the focus as usual (Ctrl+Tab is recorded, and refused).
    if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) return;
    event.preventDefault();
    if (busy) return;
    if (event.key === 'Enter' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      void apply();
      return;
    }
    const recorded = recordShortcut(event);
    switch (recorded.kind) {
      case 'wait':
        return;
      case 'disable':
        stage('');
        return;
      case 'combo':
        stage(recorded.accelerator);
        return;
      case 'rejected':
        // Shown with the reason; 적용 stays off.
        setPending(recorded.accelerator);
        setProblem(recorded.message);
        setSaveError(null);
    }
  }

  let hint: string;
  if (problem) hint = t("다른 조합을 누르거나 Esc를 눌러 취소하세요.");
  else if (pending === '') hint = t("적용을 누르면 전역 단축키가 꺼져요. Esc를 누르면 취소돼요.");
  else if (pending !== null) hint = t("적용을 누르거나 Enter를 누르면 바뀌어요. Esc를 누르면 취소돼요.");
  else if (saved) hint = t("입력란을 선택하고 새 키 조합을 누른 뒤 적용을 누르세요. 끄려면 Backspace를 누르세요.");
  else hint = t("꺼져 있어요 · 입력란을 선택하고 쓰고 싶은 키 조합을 누른 뒤 적용을 누르세요.");
  // The registration problem belongs to the saved shortcut: shown while nothing else is being tried.
  const error = problem ?? saveError ?? (pending === null && statusError ? statusError : null);
  const translatedError = error ? translateError(error) : undefined;

  return (
    <div className="pb-settings__shortcut">
      <TextBox
        ref={inputRef}
        label={t("전역 단축키")}
        value={formatShortcut(shown)}
        onChange={() => {}}
        onKeyDown={handleKeyDown}
        readOnly
        monospace
        placeholder={t("사용 안 함")}
        hint={hint}
        error={shown ? translatedError?.replace(shown, formatShortcut(shown)) : translatedError}
        data-pending={pending !== null ? 'true' : undefined}
        aria-busy={busy || undefined}
      />
      <div className="pb-settings__shortcut-actions">
        <Button variant="accent" disabled={!canApply} onClick={() => void apply()}>{t("적용")}</Button>
        <Button disabled={busy || shown === ''} onClick={() => { stage(''); focusField(); }}>
          {t("단축키 끄기")}
        </Button>
        <Button
          disabled={!recording || busy}
          onClick={() => {
            cancel();
            focusField();
          }}
        >{t("취소")}</Button>
        <Button
          disabled={busy || shown === DEFAULT_SETTINGS.globalShortcut}
          onClick={() => {
            stage(DEFAULT_SETTINGS.globalShortcut);
            focusField();
          }}
        >{t("기본값으로")}</Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------- dialog

/** The settings saved as soon as they change. */
type InstantSettings = Pick<Settings, 'theme' | 'language' | 'closeToTray' | 'hideAfterCopy' | 'autoPaste'>;

function crashTime(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(/^\d+$/.test(value) ? Number(value) : value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function DiagnosticsSection() {
  const locale = useLocale();
  const [info, setInfo] = useState<DiagnosticsInfo | null>(null);
  const [feedback, setFeedback] = useState<'load-error' | 'copy-error' | 'copied' | null>(null);
  const [activity, setActivity] = useState<'loading' | 'copying' | 'idle'>('loading');
  const lifetime = useRef<AbortSignal | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    lifetime.current = signal;
    getDiagnosticsInfo().then(
      snapshot => { if (!signal.aborted) setInfo(snapshot); },
      () => { if (!signal.aborted) setFeedback('load-error'); },
    ).finally(() => { if (!signal.aborted) setActivity('idle'); });
    return () => controller.abort();
  }, []);

  async function copy() {
    const signal = lifetime.current;
    if (!signal || signal.aborted || activity !== 'idle') return;
    setActivity('copying');
    setFeedback(null);
    try {
      const snapshot = await getDiagnosticsInfo();
      if (signal.aborted) return;
      setInfo(snapshot);
      const summary: DiagnosticsInfo = {
        version: snapshot.version, platform: snapshot.platform, storeMode: snapshot.storeMode,
        promptCount: snapshot.promptCount, categoryCount: snapshot.categoryCount,
        shortcutConfigured: snapshot.shortcutConfigured, shortcutError: snapshot.shortcutError ? 'registration_failed' : '',
        hasCrashLog: snapshot.hasCrashLog, crashLogSizeBytes: snapshot.crashLogSizeBytes,
        lastCrashAt: crashTime(snapshot.lastCrashAt)?.toISOString() ?? null,
      };
      try {
        await writeClipboard(JSON.stringify(summary, null, 2));
        if (!signal.aborted) setFeedback('copied');
      } catch {
        if (!signal.aborted) setFeedback('copy-error');
      }
    } catch {
      if (!signal.aborted) setFeedback('load-error');
    } finally {
      if (!signal.aborted) setActivity('idle');
    }
  }

  const lastCrash = info && crashTime(info.lastCrashAt);
  return (
    <section className="pb-settings__section" aria-labelledby="pb-settings-diagnostics" aria-busy={activity !== 'idle'}>
      <h3 id="pb-settings-diagnostics" className="pb-settings__heading">{t("진단")}</h3>
      <p className="pb-settings__text">{t("프롬프트 본문과 개인 경로를 제외한 상태 정보만 복사해요.")}</p>
      {info && <p className="pb-settings__caption">{!info.hasCrashLog ? t("크래시 기록 없음")
        : lastCrash ? t("최근 크래시 기록: {0}", lastCrash.toLocaleString(locale))
        : t("크래시 기록은 있지만 발생 시각을 확인할 수 없어요.")}</p>}
      <Button onClick={() => void copy()} disabled={activity !== 'idle'}>{t("진단 정보 복사")}</Button>
      <div role="status">{activity === 'loading' && t("불러오는 중…")}
        {activity === 'copying' && t("진단 정보를 복사하는 중…")}
        {feedback === 'copied' && t("진단 정보를 복사했어요")}
        {feedback === 'load-error' && t("진단 정보를 불러오지 못했어요")}
        {feedback === 'copy-error' && t("클립보드에 복사하지 못했어요.")}</div>
    </section>
  );
}

/** 설정: theme, global shortcut, window behaviour (tray, hide after copy, auto paste), data (backup/restore) and about. */
export function SettingsDialog({ onClose }: { onClose(): void }) {
  useLocale();
  const settings = useAppState(selectSettings);
  const shortcutError = useAppState(selectShortcutError);
  const readOnly = useAppState(s => s.storeStatus?.mode === 'readOnly');
  const actions = useActions();
  const [error, setError] = useState<string | null>(null);
  const [dataDir, setDataDir] = useState('');
  const [dataDirError, setDataDirError] = useState('');
  const [pendingShortcut, setPendingShortcut] = useState<string | null>(null);
  const [savingShortcut, setSavingShortcut] = useState(false);
  const [languageChanged, setLanguageChanged] = useState(false);
  const [busyData, setBusyData] = useState(false);
  const [confirmation, setConfirmation] = useState<'discardShortcut' | 'restore' | 'clear' | null>(null);
  // The value last chosen per control until the save carrying it is done: a second click on the switch
  // before the first save returns toggles from what is shown, not from the stored value (which lags).
  const [wanted, setWanted] = useState<Partial<InstantSettings>>({});
  const changes = useRef<Partial<Record<keyof InstantSettings, number>>>({});
  const shown: Settings = { ...settings, ...wanted };
  const settingsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dialog = settingsRef.current?.closest<HTMLElement>('[role="dialog"]');
    function keepModifiedEscape(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape' && (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)) {
        event.preventDefault();
      }
    }
    dialog?.addEventListener('keydown', keepModifiedEscape);
    return () => dialog?.removeEventListener('keydown', keepModifiedEscape);
  }, []);

  useEffect(() => {
    let active = true;
    getDataDir().then(
      (dir) => {
        if (active) setDataDir(dir);
      },
      reason => { if (active) setDataDirError(errorMessage(reason)); },
    );
    return () => {
      active = false;
    };
  }, []);

  function change<K extends keyof InstantSettings>(key: K, value: InstantSettings[K]) {
    setError(null);
    const serial = (changes.current[key] ?? 0) + 1;
    changes.current[key] = serial;
    setWanted((current) => ({ ...current, [key]: value }));
    // Saves are queued in order, each on top of the previous one, so the last choice is what ends up saved.
    void saveSettings({ [key]: value } as Partial<Settings>, { toast: false }).then((result) => {
      if (changes.current[key] !== serial) return; // a newer choice for this control is on its way
      setWanted((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      if (!result.ok) setError(result.error);
      else if (key === 'language') setLanguageChanged(true);
    });
  }

  async function runData(operation: () => Promise<unknown>) {
    if (busyData) return;
    setBusyData(true);
    try { await operation(); } finally { setBusyData(false); }
  }

  function requestClose() {
    if (busyData || savingShortcut) return;
    if (pendingShortcut !== null) setConfirmation('discardShortcut');
    else onClose();
  }

  const confirmationTitle = confirmation === 'restore' ? t("직전 자동 백업 복원")
    : confirmation === 'clear' ? t("버전 기록 비우기") : t("전역 단축키");
  return (
    <><Dialog open title={t("설정")} onClose={requestClose} closeLabel={t("닫기")} width={520}>
      <div className="pb-settings" ref={settingsRef}>
        {error && (
          <InfoBar severity="critical" title={t("설정을 저장하지 못했어요")} message={error} onClose={() => setError(null)} />
        )}

        <section className="pb-settings__section" aria-labelledby="pb-settings-look">
          <h3 id="pb-settings-look" className="pb-settings__heading">{t("모양")}</h3>
          <Select
            label={t("언어")}
            value={shown.language}
            options={[
              { value: 'system', label: t("시스템 언어") },
              { value: 'en', label: 'English' },
              { value: 'ko', label: '한국어' },
              { value: 'zh', label: '中文（简体）' },
              { value: 'ja', label: '日本語' },
            ]}
            onChange={(value) => change('language', value as LanguagePreference)}
          />
          <p className="pb-settings__text">{t("언어 변경은 모든 창에 바로 적용됩니다. 지원하지 않는 시스템 언어는 영어로 표시합니다.")}</p>
          <SampleLanguageSettings languageChanged={languageChanged} />
          <Select
            label={t("테마")}
            value={shown.theme}
            options={THEME_OPTIONS}
            onChange={(value) => change('theme', value as ThemePreference)}
          />
        </section>

        <section className="pb-settings__section" aria-labelledby="pb-settings-launch">
          <h3 id="pb-settings-launch" className="pb-settings__heading">{t("빠르게 열기")}</h3>
          <p className="pb-settings__text">{t("어느 앱에서든 이 단축키를 누르면 프롬프트박스가 열리고 바로 검색할 수 있어요.")}</p>
          <ShortcutField saved={settings.globalShortcut} statusError={shortcutError}
            pending={pendingShortcut} setPending={setPendingShortcut} busy={savingShortcut} setBusy={setSavingShortcut} />
          <StartInTraySetting />
          <ToggleSwitch
            label={t("닫기 버튼을 누르면 트레이로 숨기기")}
            description={t("끄면 닫기 버튼을 눌렀을 때 앱이 완전히 종료돼요.")}
            checked={shown.closeToTray}
            onChange={(value) => change('closeToTray', value)}
          />
        </section>

        <section className="pb-settings__section" aria-labelledby="pb-settings-copy">
          <h3 id="pb-settings-copy" className="pb-settings__heading">{t("복사와 붙여넣기")}</h3>
          <ToggleSwitch
            label={t("복사 후 창 숨기기")}
            description={t("라이브러리 창에서 복사하면 창을 트레이로 숨겨요. 읽기 창에서도 바꿀 수 있어요.")}
            checked={shown.hideAfterCopy}
            onChange={(value) => change('hideAfterCopy', value)}
          />
          <ToggleSwitch
            label={t("빠른 호출에서 Enter로 바로 붙여넣기")}
            description={t("끄면 Enter는 복사만 하고, 붙여넣기는 직접 해요.")}
            checked={shown.autoPaste}
            onChange={(value) => change('autoPaste', value)}
          />
        </section>

        <section className="pb-settings__section" aria-labelledby="pb-settings-data">
          <h3 id="pb-settings-data" className="pb-settings__heading">{t("데이터")}</h3>
          <p className="pb-settings__text">{t("프롬프트와 카테고리를 JSON 파일로 백업하거나 다른 PC의 백업을 가져올 수 있어요.")}</p>
          <div className="pb-settings__buttons" aria-busy={busyData}>
            <Button icon="export" disabled={busyData} onClick={() => void runData(actions.exportLibrary)}>{t("내보내기")}</Button>
            <Button icon="import" disabled={busyData || readOnly} onClick={() => void runData(() => actions.importLibrary('merge'))}>{t("가져오기 (합치기)")}</Button>
            <Button icon="import" disabled={busyData || readOnly} onClick={requestReplaceImport}>{t("가져오기 (전체 바꾸기)")}</Button>
            <Button disabled={busyData || readOnly} onClick={() => setConfirmation('restore')}>{t("직전 자동 백업 복원")}</Button>
            <Button disabled={busyData || readOnly} onClick={() => setConfirmation('clear')}>{t("버전 기록 비우기")}</Button>
            {isTauri() && <Button icon="folder" onClick={() => void actions.revealDataDir()}>{t("데이터 폴더 열기")}</Button>}
          </div>
          {dataDir && <p className="pb-settings__caption">{t("저장 위치:")}{' '}{dataDir}</p>}
          {dataDirError && <InfoBar severity="caution" title={t("데이터 폴더를 찾을 수 없어요: {0}", translateError(dataDirError))} />}
        </section>

        <DiagnosticsSection />
        <p className="pb-settings__about"><img src={appIcon} alt="" width={32} height={32} /> PromptBox {APP_VERSION}</p>
        <p className="pb-settings__text">{t("자주 쓰는 프롬프트를 저장해 두고 변수를 채워 바로 붙여넣는 데스크톱 앱이에요.")}</p>
      </div>
    </Dialog>
    {confirmation && <Dialog open title={confirmationTitle} onClose={() => { if (!busyData) setConfirmation(null); }}
      primary={{ label: confirmation === 'discardShortcut' ? t("닫기") : confirmationTitle, danger: true, disabled: busyData,
        onClick: () => {
          if (confirmation === 'discardShortcut') { onClose(); return; }
          void runData(confirmation === 'restore' ? actions.restoreAutoBackup : actions.clearAllRevisions)
            .finally(() => setConfirmation(null));
        } }}>
      <p className="pb-dialog-text">{confirmation === 'discardShortcut' ? t("저장하지 않은 단축키 변경이 있어요. 적용하지 않고 닫을까요?")
        : confirmation === 'restore' ? t("현재 라이브러리를 직전 자동 백업으로 바꿀까요?")
        : t("모든 프롬프트의 버전 기록을 영구적으로 지울까요?")}</p>
    </Dialog>}</>
  );
}
