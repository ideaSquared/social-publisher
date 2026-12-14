import type { ReactNode, RefObject } from 'react';
import { FormError } from './fields.js';
import { FORM_KEY, useFormState } from '../forms.js';

interface ConfirmDeleteProps {
  /** Names the group for screen readers, for example "Confirm deleting Alpha". */
  readonly groupLabel: string;
  readonly question: string;
  /** Shown when the server answers `conflict`. The server's own message is shown when this is left out. */
  readonly conflictMessage?: string;
  /** Extra content between the question and the buttons, such as what will happen to each account. */
  readonly children?: ReactNode;
  readonly cancelRef?: RefObject<HTMLButtonElement | null>;
  readonly remove: () => Promise<void>;
  readonly onCancel: () => void;
  readonly onDeleted: () => void;
}

/** The second step of deleting something: a question with Confirm delete and Cancel. */
export function ConfirmDelete({
  groupLabel,
  question,
  conflictMessage,
  children,
  cancelRef,
  remove,
  onCancel,
  onDeleted,
}: ConfirmDeleteProps) {
  const form = useFormState([]);
  return (
    <div className="confirm" role="group" aria-label={groupLabel}>
      <p>{question}</p>
      {children}
      <FormError errors={form.errors} />
      <div className="actions">
        <button
          type="button"
          className="danger"
          disabled={form.pending}
          onClick={() => {
            void form
              .submit({
                validate: () => ({ data: undefined }),
                send: remove,
                onError: (error) =>
                  error.code === 'conflict' && conflictMessage !== undefined
                    ? { [FORM_KEY]: conflictMessage }
                    : undefined,
              })
              .then((deleted) => {
                if (deleted) onDeleted();
              });
          }}
        >
          Confirm delete
        </button>
        <button type="button" ref={cancelRef} disabled={form.pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
