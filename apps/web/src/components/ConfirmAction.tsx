import type { ReactNode, RefObject } from 'react';

interface ConfirmActionProps {
  /** Names the group for screen readers, for example "Confirm publishing to @alpha". */
  readonly groupLabel: string;
  readonly question: string;
  readonly confirmLabel: string;
  /** Extra content between the question and the buttons, such as a required checkbox. */
  readonly children?: ReactNode;
  readonly confirmDisabled?: boolean;
  readonly pending?: boolean;
  /** Focus is moved here by the parent: Cancel is the safe choice. */
  readonly cancelRef?: RefObject<HTMLButtonElement | null>;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * The second step of something that cannot be undone: a question with a confirm button and Cancel.
 * It sends nothing itself, so the caller decides what the confirm button does.
 */
export function ConfirmAction({
  groupLabel,
  question,
  confirmLabel,
  children,
  confirmDisabled = false,
  pending = false,
  cancelRef,
  onConfirm,
  onCancel,
}: ConfirmActionProps) {
  return (
    <div className="confirm" role="group" aria-label={groupLabel}>
      <p>{question}</p>
      {children}
      <div className="actions">
        <button
          type="button"
          className="danger"
          disabled={pending || confirmDisabled}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
        <button type="button" ref={cancelRef} disabled={pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
