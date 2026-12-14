import { useId, useState } from 'react';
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
  /**
   * A word the person must type, exactly (case-sensitive), before the delete button works. Used
   * for what cannot be undone and is wider than one thing. Leave out for the plain question.
   */
  readonly requireWord?: string | undefined;
  /** Says how to type the word. The default is for a word in capital letters. */
  readonly wordHint?: string;
  /** The delete button's label. Defaults to "Confirm delete". */
  readonly confirmLabel?: string;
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
  requireWord,
  wordHint = 'Type it in capital letters, exactly as shown.',
  confirmLabel = 'Confirm delete',
  cancelRef,
  remove,
  onCancel,
  onDeleted,
}: ConfirmDeleteProps) {
  const form = useFormState([]);
  const [typed, setTyped] = useState('');
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const wordMatches = requireWord === undefined || typed === requireWord;
  return (
    <div className="confirm" role="group" aria-label={groupLabel}>
      <p>{question}</p>
      {children}
      {requireWord !== undefined && (
        <div className="field">
          <label htmlFor={inputId}>{`Type ${requireWord} to confirm`}</label>
          <p id={hintId} className="hint">
            {wordHint}
          </p>
          <input
            id={inputId}
            type="text"
            value={typed}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-describedby={hintId}
            disabled={form.pending}
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
      )}
      <FormError errors={form.errors} />
      <div className="actions">
        <button
          type="button"
          className="danger"
          disabled={form.pending || !wordMatches}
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
          {confirmLabel}
        </button>
        <button type="button" ref={cancelRef} disabled={form.pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
