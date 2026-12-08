import { t, useLocale } from '../lib/i18n';
import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { cx, isRenderable } from './utils';
import './InfoBar.css';

export type InfoBarSeverity = 'success' | 'informational' | 'caution' | 'critical';

export interface InfoBarProps {
  severity: InfoBarSeverity;
  /** Bold lead text, e.g. 복사했어요. */
  title: string;
  message?: ReactNode;
  /** Shown after the message, e.g. a small Button. */
  action?: ReactNode;
  /** Shows the close button (aria-label 알림 닫기). */
  onClose?: () => void;
}

const SEVERITY_ICON: Record<InfoBarSeverity, IconName> = {
  success: 'checkCircle',
  informational: 'info',
  caution: 'warning',
  critical: 'error',
};

/** Compact status message (toasts, the copy result, load problems). Critical bars use role="alert". */
export function InfoBar({ severity, title, message, action, onClose }: InfoBarProps) {
  useLocale();
  return (
    <div
      role={severity === 'critical' ? 'alert' : 'status'}
      className={cx('pb-infobar', `pb-infobar--${severity}`, onClose && 'pb-infobar--closable')}
    >
      <Icon name={SEVERITY_ICON[severity]} size={14} className="pb-infobar__icon" />
      <p className="pb-infobar__text">
        <strong className="pb-infobar__title">{title}</strong>
        {isRenderable(message) && (
          <>
            {' '}
            <span className="pb-infobar__message">{message}</span>
          </>
        )}
      </p>
      {isRenderable(action) && <div className="pb-infobar__action">{action}</div>}
      {onClose && (
        <button type="button" className="pb-infobar__close" aria-label={t("알림 닫기")} title={t("닫기")} onClick={onClose}>
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  );
}
