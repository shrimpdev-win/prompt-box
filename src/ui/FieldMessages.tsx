// Internal: the hint / error lines under a field.
import { Icon } from './Icon';

export interface FieldMessagesProps {
  hint?: string;
  hintId?: string;
  error?: string;
  errorId?: string;
}

export function FieldMessages({ hint, hintId, error, errorId }: FieldMessagesProps) {
  if (!hint && !error) return null;
  return (
    <div className="pb-field__messages">
      {error && (
        <div id={errorId} className="pb-field__error">
          <Icon name="error" size={12} />
          <span>{error}</span>
        </div>
      )}
      {hint && (
        <div id={hintId} className="pb-field__hint">
          {hint}
        </div>
      )}
    </div>
  );
}

/** Joins aria-describedby ids, dropping empty ones. */
export function describedBy(...ids: Array<string | undefined>): string | undefined {
  const joined = ids.filter(Boolean).join(' ');
  return joined || undefined;
}
