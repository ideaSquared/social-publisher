import { useCallback, useState } from 'react';
import { ApiError } from './api/client.js';
import type { FieldError } from './api/client.js';

/** Messages keyed by field name. The key `_form` holds errors that belong to no single field. */
export type FieldErrors = Readonly<Record<string, string>>;

export const FORM_KEY = '_form';

interface IssueLike {
  readonly code: string;
  readonly path: ReadonlyArray<PropertyKey>;
  readonly message: string;
  readonly minimum?: unknown;
  readonly maximum?: unknown;
}

export type ParseResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: { readonly issues: readonly IssueLike[] } };

export interface Schema<T> {
  safeParse(input: unknown): ParseResult<T>;
}

export function describeIssue(issue: IssueLike, label: string): string {
  if (issue.code === 'too_small' && issue.minimum === 1) return `${label} is required.`;
  if (issue.code === 'too_big' && typeof issue.maximum === 'number') {
    return `${label} must be at most ${issue.maximum} characters.`;
  }
  if (issue.code === 'invalid_format') return `${label} is not valid.`;
  return issue.message;
}

/** Turns schema issues into one readable message per field (the first issue wins). */
export function errorsFromIssues(
  issues: readonly IssueLike[],
  labels: Readonly<Record<string, string>>,
): FieldErrors {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    const first = issue.path[0];
    const key = typeof first === 'string' ? first : FORM_KEY;
    if (errors[key] === undefined) {
      errors[key] = describeIssue(issue, labels[key] ?? 'This field');
    }
  }
  return errors;
}

/** Puts server field errors on the fields the form has; the rest go into the form-level message. */
function errorsFromServer(fields: readonly FieldError[], known: readonly string[]): FieldErrors {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const key = known.includes(field.path) ? field.path : FORM_KEY;
    const existing = errors[key];
    errors[key] = existing === undefined ? field.message : `${existing} ${field.message}`;
  }
  return errors;
}

export interface SubmitOptions<T> {
  /** Returns the validated, normalised request body or the field errors. */
  readonly validate: () => { data: T } | { errors: FieldErrors };
  readonly send: (data: T) => Promise<void>;
  /** Shown against a field when the server answers `conflict`. */
  readonly conflict?: { readonly field: string; readonly message: string };
  /** Turns a failed request into errors itself. Return nothing to use the default handling. */
  readonly onError?: (error: ApiError) => FieldErrors | undefined;
}

export interface FormState {
  readonly errors: FieldErrors;
  readonly pending: boolean;
  readonly submit: <T>(options: SubmitOptions<T>) => Promise<boolean>;
  readonly clearErrors: () => void;
}

/**
 * Shared submit handling: validate, disable while sending, and turn failures into field or form
 * errors. Nothing the user typed is touched here, so a failure never clears the form.
 */
export function useFormState(knownFields: readonly string[]): FormState {
  const [errors, setErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState(false);
  const knownKey = knownFields.join('|');

  const clearErrors = useCallback(() => setErrors({}), []);

  const submit = useCallback(
    async <T>(options: SubmitOptions<T>): Promise<boolean> => {
      setErrors({});
      const checked = options.validate();
      if ('errors' in checked) {
        setErrors(checked.errors);
        return false;
      }
      setPending(true);
      try {
        await options.send(checked.data);
        return true;
      } catch (error) {
        if (error instanceof ApiError) {
          const custom = options.onError?.(error);
          if (custom !== undefined) {
            setErrors(custom);
          } else if (error.code === 'validation_failed' && error.fields.length > 0) {
            setErrors(errorsFromServer(error.fields, knownKey.split('|')));
          } else if (error.code === 'conflict' && options.conflict !== undefined) {
            setErrors({ [options.conflict.field]: options.conflict.message });
          } else {
            setErrors({ [FORM_KEY]: error.message });
          }
        } else {
          setErrors({ [FORM_KEY]: 'Something went wrong. Try again.' });
        }
        return false;
      } finally {
        setPending(false);
      }
    },
    [knownKey],
  );

  return { errors, pending, submit, clearErrors };
}

/** Runs a schema over raw form values. */
export function validateWith<T>(
  schema: Schema<T>,
  raw: unknown,
  labels: Readonly<Record<string, string>>,
): { data: T } | { errors: FieldErrors } {
  const result = schema.safeParse(raw);
  if (result.success) return { data: result.data };
  return { errors: errorsFromIssues(result.error.issues, labels) };
}
