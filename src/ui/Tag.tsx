import { t, useLocale } from '../lib/i18n';
import type { ReactNode } from 'react';
import { Icon } from './Icon';
import { cx } from './utils';
import './Tag.css';

export interface TagProps {
  children: ReactNode;
  /** Shows a small remove button (aria-label "<text> 태그 제거"). */
  onRemove?: () => void;
}

/** 22px grey badge (mockup tags). */
export function Tag({ children, onRemove }: TagProps) {
  useLocale();
  const text = typeof children === 'string' || typeof children === 'number' ? String(children) : '';
  return (
    <span className={cx('pb-tag', onRemove && 'pb-tag--removable')}>
      <span className="pb-tag__label">{children}</span>
      {onRemove && (
        <button
          type="button"
          className="pb-tag__remove"
          aria-label={text ? t("{0} 태그 제거", text) : t("태그 제거")}
          title={t("제거")}
          onClick={onRemove}
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </span>
  );
}
