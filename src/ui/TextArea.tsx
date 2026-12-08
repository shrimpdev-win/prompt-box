import { forwardRef, useId, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { describedBy, FieldMessages } from './FieldMessages';
import { cx, isRenderable } from './utils';
import './Field.css';
import './TextArea.css';

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> {
  value: string;
  onChange(v: string): void;
  label?: string;
  hint?: string;
  /** Error text under the box; also sets aria-invalid. */
  error?: string;
  /** Monospace text (code fields). */
  monospace?: boolean;
  /** 'start' puts the label (and its action) left of the box; default 'top'. */
  labelPosition?: 'top' | 'start';
  /** Right side of the label row, e.g. a subtle sm Button. */
  labelAction?: ReactNode;
}

/**
 * Multi-line WinUI TextBox. `className` and `style` go on the outer wrapper;
 * every other attribute (rows, placeholder, …) goes on the <textarea>.
 */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  {
    value,
    onChange,
    label,
    hint,
    error,
    monospace = false,
    labelAction,
    labelPosition = 'top',
    className,
    style,
    id: idProp,
    disabled,
    'aria-describedby': ariaDescribedBy,
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const id = idProp ?? `${autoId}textarea`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const hasAction = isRenderable(labelAction);
  const labelElement = label ? (
    <label className={cx('pb-field__label', disabled && 'pb-field__label--disabled')} htmlFor={id}>
      {label}
    </label>
  ) : null;

  return (
    <div className={cx('pb-field', labelPosition === 'start' && 'pb-field--inline', className)} style={style}>
      {hasAction ? (
        <div className="pb-field__label-row">
          {labelElement}
          <div className="pb-field__label-action">{labelAction}</div>
        </div>
      ) : (
        labelElement
      )}
      <textarea
        ref={ref}
        id={id}
        className={cx('pb-textarea', monospace && 'pb-textarea--mono', error && 'pb-textarea--invalid')}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(ariaDescribedBy, errorId, hintId)}
        {...rest}
      />
      <FieldMessages hint={hint} hintId={hintId} error={error} errorId={errorId} />
    </div>
  );
});
