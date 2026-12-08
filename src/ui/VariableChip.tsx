import { cx } from './utils';
import './VariableChip.css';

export interface VariableChipProps {
  /** The variable name, shown without braces. */
  name: string;
  /** No value yet: drawn hollow (dashed accent outline) instead of the accent tint. */
  empty?: boolean;
  /**
   * Lets a long name wrap onto more lines instead of running out of a narrow
   * box (e.g. the editor's 112px 변수 column). Inline chips in text stay on one line.
   */
  wrap?: boolean;
}

/** Inline accent-tint chip for a {{variable}} (#E6F0FA / #003E92 semibold, 4px radius). */
export function VariableChip({ name, empty = false, wrap = false }: VariableChipProps) {
  return (
    <span
      className={cx('pb-variable-chip', empty && 'pb-variable-chip--empty', wrap && 'pb-variable-chip--wrap')}
      data-empty={empty ? 'true' : undefined}
    >
      {name}
    </span>
  );
}
