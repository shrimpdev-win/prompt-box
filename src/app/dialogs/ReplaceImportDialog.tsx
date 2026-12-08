import { t, useLocale } from '../../lib/i18n';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { formatNumber } from '../../lib/format';
import { Dialog } from '../../ui';
import { useActions, useAppState } from '../store';

// "가져오기 (전체 바꾸기)" throws the current library away, so it asks first.
// The request is shell-local UI state (it is not a store DialogKind), so it can
// also stack on top of the settings dialog.

let requested = false;
const listeners = new Set<() => void>();

function setRequested(value: boolean): void {
  if (requested === value) return;
  requested = value;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Asks for confirmation, then runs importLibrary('replace'). */
export function requestReplaceImport(): void {
  setRequested(true);
}

/** True while the confirmation is open (it is not in the store's `dialog` state). */
export function useReplaceImportRequested(): boolean {
  useLocale();
  return useSyncExternalStore(subscribe, () => requested, () => false);
}

export function ReplaceImportDialog() {
  return useReplaceImportRequested() ? <ReplaceConfirm /> : null;
}

function ReplaceConfirm() {
  useLocale();
  const actions = useActions();
  const library = useAppState(s => s.library);
  const favorites = useMemo(() => library?.prompts.filter(prompt => prompt.favorite).length ?? 0, [library?.prompts]);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    if (busy) return;
    setBusy(true);
    try {
      await actions.importLibrary('replace');
      setRequested(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      title={t("전체 바꾸기로 가져올까요?")}
      onClose={() => { if (!busy) setRequested(false); }}
      primary={{ label: t("파일 선택"), danger: true, disabled: busy, onClick: confirm }}
      secondary={{ label: t("먼저 백업 내보내기"), disabled: busy, onClick: async () => {
        setBusy(true);
        try { await actions.exportLibrary(); } finally { setBusy(false); }
      } }}
    >
      <p className="pb-dialog-text">{t("지금 있는 프롬프트와 카테고리가 모두 가져온 파일의 내용으로 바뀌어요. 필요하면 먼저 내보내기로 백업해 두세요.")}</p>
      <p className="pb-dialog-text"><strong>{t("현재 라이브러리: 프롬프트 {0}개, 카테고리 {1}개, 즐겨찾기 {2}개",
        formatNumber(library?.prompts.length ?? 0), formatNumber(library?.categories.length ?? 0), formatNumber(favorites))}</strong></p>
      <p className="pb-dialog-text">{t("교체 전에 현재 라이브러리는 자동 백업으로 보관되며, 이전 버전 기록은 새 라이브러리에 맞게 초기화돼요.")}</p>
    </Dialog>
  );
}
