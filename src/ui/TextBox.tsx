import {
  forwardRef,
  useId,
  useMemo,
  useRef,
  type ChangeEvent,
  type InputHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { describedBy, FieldMessages } from './FieldMessages';
import { cx, isRenderable, mergeRefs } from './utils';
import './Field.css';
import './TextBox.css';

export interface TextBoxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'size'> {
  value: string;
  /** `event` is there for callers that need more than the value (e.g. `nativeEvent.isComposing` during IME input). */
  onChange(v: string, event: ChangeEvent<HTMLInputElement>): void;
  /** Visible label above the box (rendered as <label htmlFor>). */
  label?: string;
  /** Caption under the box. */
  hint?: string;
  /** Error text under the box; also sets aria-invalid. */
  error?: string;
  /** Content inside the box before the input (e.g. an icon). */
  leading?: ReactNode;
  /** Content inside the box after the input (e.g. a Kbd, an icon, a small IconButton). */
  trailing?: ReactNode;
  /** Monospace text (code). */
  monospace?: boolean;
  /** 'start' puts the label left of the box (dense forms); default 'top'. */
  labelPosition?: 'top' | 'start';
}

/**
 * WinUI TextBox: 1px bottom stroke that becomes a 2px accent underline on focus.
 * `className` and `style` go on the outer wrapper (for layout); every other
 * attribute goes on the <input>.
 */
export const TextBox = forwardRef<HTMLInputElement, TextBoxProps>(function TextBox(
  {
    value,
    onChange,
    label,
    hint,
    error,
    leading,
    trailing,
    monospace = false,
    labelPosition = 'top',
    className,
    style,
    id: idProp,
    type = 'text',
    disabled,
    'aria-describedby': ariaDescribedBy,
    ...rest
  },
  ref,
) {
  const autoId = useId();
  const id = idProp ?? `${autoId}input`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const inputRef = useRef<HTMLInputElement>(null);
  const setInputRef = useMemo(() => mergeRefs(ref, inputRef), [ref]);
  const hasLeading = isRenderable(leading);
  const hasTrailing = isRenderable(trailing);

  // Clicking the box padding or a decorative slot focuses the input, like WinUI.
  function handleMouseDown(event: MouseEvent<HTMLDivElement>) {
    const input = inputRef.current;
    if (disabled || !input || event.target === input) return;
    if ((event.target as Element).closest('button, a, input, select, textarea, [tabindex]')) return;
    event.preventDefault();
    input.focus();
  }

  return (
    <div className={cx('pb-field', labelPosition === 'start' && 'pb-field--inline', className)} style={style}>
      {label && (
        <label className={cx('pb-field__label', disabled && 'pb-field__label--disabled')} htmlFor={id}>
          {label}
        </label>
      )}
      <div
        className={cx(
          'pb-textbox',
          monospace && 'pb-textbox--mono',
          error && 'pb-textbox--invalid',
          disabled && 'pb-textbox--disabled',
          hasTrailing && 'pb-textbox--has-trailing',
        )}
        onMouseDown={handleMouseDown}
      >
        {hasLeading && <span className="pb-textbox__slot pb-textbox__leading">{leading}</span>}
        <input
          ref={setInputRef}
          id={id}
          type={type}
          className="pb-textbox__input"
          value={value}
          onChange={(event) => onChange(event.currentTarget.value, event)}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(ariaDescribedBy, errorId, hintId)}
          {...rest}
        />
        {hasTrailing && <span className="pb-textbox__slot pb-textbox__trailing">{trailing}</span>}
      </div>
      <FieldMessages hint={hint} hintId={hintId} error={error} errorId={errorId} />
    </div>
  );
});
