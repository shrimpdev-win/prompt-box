import { t, useLocale } from '../lib/i18n';
import { useId } from 'react';
import { cx } from './utils';
import './ToggleSwitch.css';

export interface ToggleSwitchProps {
  checked: boolean;
  onChange(v: boolean): void;
  /** Visible label (left), also the switch's accessible name. */
  label: string;
  /** Secondary line under the label (aria-describedby). */
  description?: string;
  id?: string;
  /** Additive to the contract: dims the row and ignores input. */
  disabled?: boolean;
}

/**
 * WinUI ToggleSwitch as a settings row: label + description on the left,
 * 켬/끔 and the 40×20 switch on the right. The switch is <button role="switch">.
 */
export function ToggleSwitch({ checked, onChange, label, description, id: idProp, disabled = false }: ToggleSwitchProps) {
  useLocale();
  const autoId = useId();
  const id = idProp ?? `${autoId}switch`;
  const labelId = `${id}-label`;
  const descriptionId = description ? `${id}-description` : undefined;

  function toggle() {
    if (!disabled) onChange(!checked);
  }

  return (
    <div className={cx('pb-toggle', disabled && 'pb-toggle--disabled')}>
      <div className="pb-toggle__text">
        <label id={labelId} htmlFor={id} className="pb-toggle__label">
          {label}
        </label>
        {description && (
          <span id={descriptionId} className="pb-toggle__description">
            {description}
          </span>
        )}
      </div>
      <div className="pb-toggle__control">
        <span className="pb-toggle__state" aria-hidden="true" onClick={toggle}>
          {checked ? t("켬") : t("끔")}
        </span>
        <button
          id={id}
          type="button"
          role="switch"
          aria-checked={checked}
          aria-labelledby={labelId}
          aria-describedby={descriptionId}
          disabled={disabled}
          className="pb-toggle__switch"
          onClick={toggle}
        >
          <span className="pb-toggle__knob" />
        </button>
      </div>
    </div>
  );
}
