import { t, useLocale } from '../../lib/i18n';
import { useRef } from 'react';
import { Button, InfoBar } from '../../ui';
import { useActions, useAppState } from '../store';
import { focusContentFallback } from './overlays';

/** Session-only undo remains reachable even after later copy/save notifications. */
export function DeleteUndoBar() {
  useLocale();
  const deleted = useAppState((state) => state.deletedPrompts);
  const busy = useAppState((state) => state.deletionBusy);
  const actions = useActions();
  const ref = useRef<HTMLDivElement>(null);
  if (!deleted) return null;

  async function restore() {
    const button = document.activeElement;
    const hadFocus = ref.current?.contains(button) ?? false;
    if (await actions.undoDelete()) {
      if (hadFocus && (document.activeElement === button || document.activeElement === document.body)) focusContentFallback();
    }
  }

  return (
    <div ref={ref} className="pb-app__status" role="region" aria-label={t("삭제 되돌리기")}>
      <InfoBar
        severity="informational"
        title={t("프롬프트 {0}개를 삭제했어요", deleted.prompts.length)}
        message={t("다음 삭제 또는 앱 종료 전까지 되돌릴 수 있어요.")}
        action={<Button disabled={busy} onClick={() => void restore()}>{busy ? t("처리 중…") : t("삭제 되돌리기")}</Button>}
        onClose={() => {
          const hadFocus = ref.current?.contains(document.activeElement);
          actions.dismissDeletedPrompts();
          if (hadFocus) focusContentFallback();
        }}
      />
    </div>
  );
}
