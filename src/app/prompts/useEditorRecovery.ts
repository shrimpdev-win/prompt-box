import { t, useLocale } from '../../lib/i18n';
import { useEffect, useRef, useState } from 'react';
import type { PromptDraft } from './editorModel';
import { clearEditorRecovery, readEditorRecoverySnapshot, recoveryChanged, writeEditorRecovery } from './editorRecovery';

/** Debounce disk writes while typing; flush when leaving or unmounting. */
export function useEditorRecovery() {
  useLocale();
  const [initial] = useState(readEditorRecoverySnapshot);
  const [recovery, setRecovery] = useState(initial.recovery);
  const expected = useRef(initial.record);
  const [status, setStatus] = useState<'idle' | 'pending' | 'stored' | 'failed'>('idle');
  const [error, setError] = useState(recovery.kind === 'unavailable'
    ? t("이 기기의 복구본을 읽을 수 없어요. 앱을 닫기 전에 작성한 내용을 저장해 주세요.") : '');
  const pending = useRef<{ draft: PromptDraft; changed: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);

  function flush() {
    clearTimeout(timer.current);
    const snapshot = pending.current;
    if (!snapshot) return;
    if (expected.current === undefined) return;
    const result = writeEditorRecovery(snapshot.draft, snapshot.changed, expected.current);
    if (result.ok) {
      pending.current = null;
      expected.current = result.record;
    }
    if (mounted.current) {
      setError(result.ok ? '' : result.error);
      setStatus(result.ok ? 'stored' : 'failed');
    }
  }

  useEffect(() => {
    mounted.current = true;
    const visibility = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      mounted.current = false;
      flush();
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  function remember(draft: PromptDraft, changed = true) {
    // An unreadable previous record must not be silently replaced.
    if (recovery.kind === 'unavailable') return;
    pending.current = { draft, changed };
    clearTimeout(timer.current);
    setStatus('pending');
    timer.current = setTimeout(flush, 300);
  }

  function clear({ saved = false }: { saved?: boolean } = {}) {
    // The library already contains this draft. Never recreate a recovery
    // record from a queued write if cleanup fails after a successful save.
    if (saved) {
      clearTimeout(timer.current);
      pending.current = null;
    }
    // An initially unreadable store never received this session's edits.
    // Discarding those edits (or saving them to the library) needs no storage mutation.
    let failure = expected.current === undefined ? null : clearEditorRecovery(expected.current);
    if (failure === recoveryChanged() && !saved) {
      if (recovery.kind === 'ready' || recovery.kind === 'invalid') {
        // The user chose the old offer, not a replacement that arrived since.
        // Present the current record and require a fresh explicit choice.
        const latest = readEditorRecoverySnapshot();
        expected.current = latest.record;
        if (mounted.current) setRecovery(latest.recovery);
        failure = t("복구본이 다른 편집 세션에서 변경됐어요. 새로 표시된 내용을 확인한 뒤 다시 선택해 주세요.");
      } else {
        // Discarding this editor must remain possible without deleting a
        // different editor's record. Cancel only this session's pending work.
        failure = null;
      }
    }
    if (failure) {
      if (mounted.current) setError(failure);
      return false;
    }
    clearTimeout(timer.current);
    pending.current = null;
    const resolvingOffer = recovery.kind === 'ready' || recovery.kind === 'invalid';
    const next = resolvingOffer ? readEditorRecoverySnapshot() : null;
    expected.current = next ? next.record : null;
    if (mounted.current) {
      setRecovery(next ? next.recovery : { kind: 'empty' });
      setError('');
      setStatus('idle');
    }
    return true;
  }

  return { recovery, setRecovery, status, error, remember, clear };
}
