import { t, useLocale } from '../../lib/i18n';
import { Dialog } from '../../ui';
import './PromptActionDialogs.css';

export interface DeletePromptDialogProps {
  open: boolean;
  title: string;
  busy?: boolean;
  onConfirm(): void;
  onClose(): void;
  /** Focus target on close when the button that opened the dialog went away with the prompt (Dialog `returnFocus`). */
  returnFocus?: () => HTMLElement | null;
}

/** `‘제목’ 프롬프트를 삭제할까요?` confirm. */
export function DeletePromptDialog({ open, title, busy = false, onConfirm, onClose, returnFocus }: DeletePromptDialogProps) {
  useLocale();
  return (
    <Dialog
      open={open}
      title={t("프롬프트 삭제")}
      onClose={onClose}
      primary={{ label: t("삭제"), onClick: onConfirm, danger: true, disabled: busy }}
      closeLabel={t("취소")}
      returnFocus={returnFocus}
    >
      <p className="pb-delete-prompt__message">{t("‘{0}’ 프롬프트를 삭제할까요? 다음 삭제 또는 앱 종료 전까지 되돌릴 수 있어요.", title)}</p>
    </Dialog>
  );
}
