import { useId, type SelectHTMLAttributes } from 'react';
import { Icon } from './Icon';
import { cx } from './utils';
import './Field.css';
import './Select.css';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  value: string;
  onChange(v: string): void;
  options: readonly SelectOption[];
  /** Visible label above the box (rendered as <label htmlFor>). */
  label?: string;
  id?: string;
  disabled?: boolean;
  /** Goes on the outer wrapper. */
  className?: string;
  'aria-label'?: string;
  /** Focus handling and data attributes for the native control. */
  controlProps?: Pick<SelectHTMLAttributes<HTMLSelectElement>, 'onFocus'> &
    Record<`data-${string}`, string | undefined>;
  /** 'start' puts the label left of the box; default 'top'. */
  labelPosition?: 'top' | 'start';
}

/** Native <select> styled as a dense drop-down (white fill, darker bottom edge, chevron). */
export function Select({
  value,
  onChange,
  options,
  label,
  id: idProp,
  disabled = false,
  className,
  'aria-label': ariaLabel,
  controlProps,
  labelPosition = 'top',
}: SelectProps) {
  const autoId = useId();
  const id = idProp ?? `${autoId}select`;
  return (
    <div className={cx('pb-field', labelPosition === 'start' && 'pb-field--inline', className)}>
      {label && (
        <label className={cx('pb-field__label', disabled && 'pb-field__label--disabled')} htmlFor={id}>
          {label}
        </label>
      )}
      <div className={cx('pb-select', disabled && 'pb-select--disabled')}>
        <select
          {...controlProps}
          id={id}
          className="pb-select__control"
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          disabled={disabled}
          aria-label={ariaLabel}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" size={10} className="pb-select__chevron" />
      </div>
    </div>
  );
}
