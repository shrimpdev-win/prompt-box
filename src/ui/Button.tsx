import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { Icon, type IconName } from './Icon';
import { cx, isRenderable } from './utils';
import './Button.css';

export type ButtonVariant = 'standard' | 'accent' | 'subtle';
export type ButtonSize = 'md' | 'sm';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** standard = white control with a hairline stroke, accent = filled accent, subtle = transparent. Default standard. */
  variant?: ButtonVariant;
  /** md = 28px (default), sm = 22px. A subtle sm button is the accent-text link style (붙여넣기). */
  size?: ButtonSize;
  /** Leading icon. */
  icon?: IconName;
  /** Trailing icon (chevrons are drawn at 12px). */
  iconEnd?: IconName;
}

const SMALL_TRAILING: ReadonlySet<IconName> = new Set<IconName>(['chevronDown', 'chevronRight', 'chevronUp']);

/** Push button. `type` defaults to "button". */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'standard', size = 'md', icon, iconEnd, className, type = 'button', children, ...rest },
  ref,
) {
  const iconSize = size === 'sm' ? 12 : 14;
  return (
    <button
      ref={ref}
      type={type}
      className={cx('pb-button', `pb-button--${variant}`, size === 'sm' && 'pb-button--sm', className)}
      {...rest}
    >
      {icon && <Icon name={icon} size={iconSize} className="pb-button__icon" />}
      {isRenderable(children) && <span className="pb-button__label">{children}</span>}
      {iconEnd && (
        <Icon name={iconEnd} size={SMALL_TRAILING.has(iconEnd) ? 12 : iconSize} className="pb-button__icon-end" />
      )}
    </button>
  );
});
