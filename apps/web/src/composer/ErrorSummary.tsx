import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

export interface SummaryItem {
  /** Where focus goes: the `data-field-key` of a control in the form. */
  readonly target: string | undefined;
  readonly label: string;
  readonly message: string;
}

/**
 * Every problem with the form, at the top of it, each a link that moves focus to its field.
 * It takes focus when problems appear, so the person is told without hunting for them. Problems
 * that belong to no field are text only.
 */
export function ErrorSummary({
  items,
  formRef,
  errors,
}: {
  readonly items: readonly SummaryItem[];
  readonly formRef: RefObject<HTMLFormElement | null>;
  /** A new object with each refused save, so the summary takes focus again for the same problems. */
  readonly errors: object;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const has = items.length > 0;
  useEffect(() => {
    if (has) box.current?.focus();
  }, [has, errors]);
  if (!has) return null;
  return (
    <div ref={box} tabIndex={-1} className="form-error error-summary">
      <p className="error-summary-title">
        <span className="error-prefix">Error: </span>
        {items.length === 1
          ? '1 problem stops this post being saved.'
          : `${items.length} problems stop this post being saved.`}
      </p>
      <ul>
        {items.map((item) => (
          <li key={`${item.target ?? 'form'}-${item.message}`}>
            {item.target === undefined ? (
              <span role="alert">{item.message}</span>
            ) : (
              <a
                href={`#${item.target}`}
                onClick={(event) => {
                  event.preventDefault();
                  const escaped = item.target ?? '';
                  formRef.current
                    ?.querySelector<HTMLElement>(`[data-field-key="${escaped}"]`)
                    ?.focus();
                }}
              >
                {item.label}: {item.message}
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
