import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { Icon, type IconName } from './Icon';
import { cx } from './utils';
import './IconButton.css';

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  /** Used as aria-label and title (tooltip). */
  label: string;
  /** subtle (default, transparent) or standard (control fill + stroke). */
  variant?: 'subtle' | 'standard';
  /** md = 28×28 (default), sm = 22×22. */
  size?: 'md' | 'sm';
  /** Draws the icon filled (e.g. a starred favourite). */
  filled?: boolean;
  /** accent colours the icon with the accent colour, star with the favourite gold. */
  tone?: 'default' | 'accent' | 'star';
  /** Toggle state, exposed as aria-pressed. */
  pressed?: boolean;
  /** Tooltip text when it should say more than the name (e.g. with the shortcut). Default: label. */
  tooltip?: string;
}

/** Square icon-only button. `type` defaults to "button". */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    icon,
    label,
    variant = 'subtle',
    size = 'md',
    filled = false,
    tone = 'default',
    pressed,
    tooltip,
    className,
    type = 'button',
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={tooltip ?? label}
      aria-pressed={pressed}
      className={cx(
        'pb-icon-button',
        `pb-icon-button--${variant}`,
        size === 'sm' && 'pb-icon-button--sm',
        tone !== 'default' && `pb-icon-button--${tone}`,
        className,
      )}
      {...rest}
    >
      <Icon name={icon} size={size === 'sm' ? 12 : 14} filled={filled} />
    </button>
  );
});
