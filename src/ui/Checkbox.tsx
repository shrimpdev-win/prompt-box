import { useId } from 'react';
import { cx } from './utils';
import './Checkbox.css';

export interface CheckboxProps {
  checked: boolean;
  onChange(checked: boolean): void;
  /** Visible label (right of the box); also the accessible name. */
  label: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  /** Tooltip. */
  title?: string;
}

/** Native checkbox (13px, accent fill) with its label — the reading pane's `복사 후 창 숨기기`. */
export function Checkbox({ checked, onChange, label, disabled = false, id: idProp, className, title }: CheckboxProps) {
  const autoId = useId();
  const id = idProp ?? `${autoId}checkbox`;
  return (
    <span className={cx('pb-checkbox', disabled && 'pb-checkbox--disabled', className)} title={title}>
      <input
        id={id}
        type="checkbox"
        className="pb-checkbox__input"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <label htmlFor={id} className="pb-checkbox__label">
        {label}
      </label>
    </span>
  );
}