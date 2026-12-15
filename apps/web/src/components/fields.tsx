import { useEffect, useId, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { FORM_KEY } from '../forms.js';
import type { FieldErrors } from '../forms.js';

interface FieldFrameProps {
  readonly label: string;
  readonly inputId: string;
  readonly hint?: string | undefined;
  readonly hintId: string;
  readonly error?: string | undefined;
  readonly errorId: string;
  readonly children: ReactNode;
}

function FieldFrame({ label, inputId, hint, hintId, error, errorId, children }: FieldFrameProps) {
  return (
    <div className="field">
      <label htmlFor={inputId}>{label}</label>
      {hint !== undefined && (
        <p className="hint" id={hintId}>
          {hint}
        </p>
      )}
      {children}
      {error !== undefined && (
        <p className="field-error" id={errorId} role="alert">
          <span className="error-prefix">Error: </span>
          {error}
        </p>
      )}
    </div>
  );
}

function describedBy(
  hint: string | undefined,
  hintId: string,
  error: string | undefined,
  errorId: string,
  extraId?: string,
): string | undefined {
  const ids = [
    hint !== undefined ? hintId : '',
    error !== undefined ? errorId : '',
    extraId ?? '',
  ].filter(Boolean);
  return ids.length > 0 ? ids.join(' ') : undefined;
}

interface TextFieldProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string | undefined;
  readonly hint?: string;
  readonly type?: 'text' | 'email' | 'password' | 'datetime-local' | 'date' | 'time' | 'number';
  readonly autoComplete?: string;
  readonly list?: string;
  /** The id of other text on the page that describes this field (a counter, say). */
  readonly describedById?: string;
  /** Names the control for the error summary, which moves focus to `[data-field-key]`. */
  readonly fieldKey?: string;
}

export function TextField({
  label,
  value,
  onChange,
  error,
  hint,
  type = 'text',
  autoComplete,
  list,
  describedById,
  fieldKey,
}: TextFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <FieldFrame
      label={label}
      inputId={id}
      hint={hint}
      hintId={hintId}
      error={error}
      errorId={errorId}
    >
      <input
        id={id}
        type={type}
        value={value}
        autoComplete={autoComplete}
        list={list}
        data-field-key={fieldKey}
        aria-invalid={error !== undefined ? true : undefined}
        aria-describedby={describedBy(hint, hintId, error, errorId, describedById)}
        onChange={(event) => onChange(event.target.value)}
      />
    </FieldFrame>
  );
}

interface TextAreaFieldProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error?: string | undefined;
  readonly hint?: string;
  readonly rows?: number;
  readonly describedById?: string;
  readonly fieldKey?: string;
}

export function TextAreaField({
  label,
  value,
  onChange,
  error,
  hint,
  rows = 3,
  describedById,
  fieldKey,
}: TextAreaFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <FieldFrame
      label={label}
      inputId={id}
      hint={hint}
      hintId={hintId}
      error={error}
      errorId={errorId}
    >
      <textarea
        id={id}
        rows={rows}
        data-field-key={fieldKey}
        value={value}
        aria-invalid={error !== undefined ? true : undefined}
        aria-describedby={describedBy(hint, hintId, error, errorId, describedById)}
        onChange={(event) => onChange(event.target.value)}
      />
    </FieldFrame>
  );
}

interface SelectFieldProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly error?: string | undefined;
  /** When set, the first option is this disabled prompt, chosen while `value` is empty. */
  readonly placeholder?: string;
  readonly hint?: string | undefined;
  readonly fieldKey?: string;
}

export function SelectField({
  label,
  value,
  onChange,
  options,
  error,
  placeholder,
  hint,
  fieldKey,
}: SelectFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <FieldFrame
      label={label}
      inputId={id}
      hint={hint}
      hintId={hintId}
      error={error}
      errorId={errorId}
    >
      <select
        id={id}
        data-field-key={fieldKey}
        value={value}
        aria-invalid={error !== undefined ? true : undefined}
        aria-describedby={describedBy(hint, hintId, error, errorId)}
        onChange={(event) => onChange(event.target.value)}
      >
        {placeholder !== undefined && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}

/** The message for a problem that belongs to the whole form rather than one field. */
export function FormError({ errors }: { readonly errors: FieldErrors }) {
  const message = errors[FORM_KEY];
  if (message === undefined) return null;
  return (
    <p className="form-error" role="alert">
      <span className="error-prefix">Error: </span>
      {message}
    </p>
  );
}

/** After a failed submit, moves keyboard focus to the first field with an error. */
export function useFocusFirstError(errors: FieldErrors): RefObject<HTMLFormElement | null> {
  const formRef = useRef<HTMLFormElement | null>(null);
  useEffect(() => {
    if (Object.keys(errors).length === 0) return;
    const invalid = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    invalid?.focus();
  }, [errors]);
  return formRef;
}
