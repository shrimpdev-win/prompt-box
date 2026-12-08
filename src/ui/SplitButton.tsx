import type { ButtonHTMLAttributes } from 'react';
import { Icon, type IconName } from './Icon';
import { Menu, type MenuItem } from './Menu';
import { cx } from './utils';
import './SplitButton.css';

export interface SplitButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'children'> {
  /** Text of the main button. */
  label: string;
  onClick(): void;
  /** Items behind the ▾ part. */
  items: readonly MenuItem[];
  /** Accessible name of the ▾ part, e.g. '복사 옵션'. */
  menuLabel: string;
  icon?: IconName;
  /** accent (default) or standard. */
  variant?: 'accent' | 'standard';
}

/**
 * Split button: the main action plus a ▾ that opens a menu of alternatives
 * (`채워서 복사 ▾` → 그대로 복사). Both halves are real buttons; the ▾ is a menu button.
 */
export function SplitButton({
  label,
  onClick,
  items,
  menuLabel,
  icon,
  variant = 'accent',
  disabled,
  className,
  ...rest
}: SplitButtonProps) {
  return (
    <span className={cx('pb-split-button', `pb-split-button--${variant}`, className)}>
      <button type="button" className="pb-split-button__main" disabled={disabled} onClick={onClick} {...rest}>
        {icon && <Icon name={icon} size={14} />}
        <span>{label}</span>
      </button>
      <Menu
        align="end"
        items={items}
        trigger={(props) => (
          <button
            ref={props.ref}
            type="button"
            className="pb-split-button__more"
            aria-label={menuLabel}
            title={menuLabel}
            aria-haspopup={props['aria-haspopup']}
            aria-expanded={props['aria-expanded']}
            disabled={disabled}
            onClick={props.onClick}
          >
            <Icon name="chevronDown" size={10} />
          </button>
        )}
      />
    </span>
  );
}