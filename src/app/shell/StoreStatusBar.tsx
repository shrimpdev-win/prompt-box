import { t, useLocale, translateStoreMessage } from '../../lib/i18n';
import { isTauri } from '../../lib/api';
import { useRef, useState } from 'react';
import type { StoreMode, StoreStatus } from '../../lib/types';
import { Button, InfoBar } from '../../ui';
import { useActions, useAppState, type AppState } from '../store';
import { focusContentFallback } from './overlays';

const selectStoreStatus = (s: AppState) => s.storeStatus;

/** Shown when the backend sends no message (the contract's wording). */
const FALLBACK_MESSAGES: Record<Exclude<StoreMode, 'normal'>, string> = {
  get recovered() { return t("라이브러리 파일이 손상돼 직전 백업에서 복구했어요. 손상된 파일은 따로 보관했어요."); },
  get reset() { return t("라이브러리 파일을 읽을 수 없어 기본 라이브러리로 시작했어요. 원래 파일은 따로 보관했어요."); },
  get readOnly() { return t("라이브러리 파일을 열 수 없어 읽기 전용으로 실행 중이에요. 변경 사항은 저장되지 않아요."); },
};

/** Keeps recovery and backup notices visible until dismissed or the store status changes. */
export function StoreStatusBar() {
  useLocale();
  const status = useAppState(selectStoreStatus);
  const actions = useActions();
  const [dismissed, setDismissed] = useState<StoreStatus | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  if (!status || status === dismissed) return null;
  const message = translateStoreMessage(status.message)
    || (status.mode === 'normal' ? '' : FALLBACK_MESSAGES[status.mode]);
  if (!message) return null;

  function dismiss() {
    const hadFocus = barRef.current?.contains(document.activeElement) ?? false;
    setDismissed(status);
    if (hadFocus) focusContentFallback();
  }

  return (
    <div ref={barRef} className="pb-app__status" role="region" aria-label={t("라이브러리 상태")}>
      <InfoBar
        severity="caution"
        title={t("라이브러리 파일을 확인해 주세요")}
        message={<>{message}{status.mode === 'readOnly' && <> {t("폴더 권한을 확인한 뒤 앱을 다시 실행해 주세요.")}</>}</>}
        action={<div className="pb-status-actions">
          {(status.mode === 'readOnly' || status.mode === 'normal' || !isTauri()) &&
            <Button icon="export" onClick={() => void actions.exportLibrary()}>{t("현재 라이브러리 내보내기")}</Button>}
          {status.mode !== 'normal' && isTauri() &&
            <Button onClick={() => void actions.revealDataDir()}>{t("데이터 폴더 열기")}</Button>}
        </div>}
        onClose={dismiss}
      />
    </div>
  );
}
