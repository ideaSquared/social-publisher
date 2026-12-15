import { restoreFocus } from '../components/focus.js';
import { useEffect, useRef, useState } from 'react';
import { PLATFORM_RULES } from '@sp/contracts';
import type { VariantDto } from '@sp/contracts';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { ConfirmDelete } from '../components/ConfirmDelete.js';
import { deletePost } from '../api/client.js';
import {
  DELETE_CONFIRMATION_WORD,
  distinctAccountNames,
  needsTypedDeleteConfirmation,
  offersDeleteFromAccounts,
  planDeleteFromAccounts,
  planDeletePost,
  refusalClause,
} from '../publishing.js';

/** What the app can do about one published account, in one sentence. */
function removalSentence(variant: VariantDto, name: string): string {
  const label = PLATFORM_RULES[variant.platform].label;
  if (variant.removal === 'api') {
    return `${name}: the app deletes it on ${label}.${refusalClause(variant.platform, label)}`;
  }
  if (variant.removal === 'check_only') {
    return `${name}: you delete it on ${label} yourself, then the app checks that it is gone.`;
  }
  return `${name}: you delete it on ${label} yourself, then mark it as deleted here. The app cannot check ${label}.`;
}

/**
 * The three ways to delete, in one place at the bottom of the post page. Each says what it
 * removes and what it keeps. The confirmations are the ones each flow always had.
 */
export function DeleteSection({
  postId,
  variants,
  dirty,
  busy,
  onDeleteFromAccounts,
  onDeleted,
}: {
  readonly postId: string;
  readonly variants: readonly VariantDto[];
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly onDeleteFromAccounts: (variantIds: readonly string[]) => Promise<void>;
  readonly onDeleted: () => void;
}) {
  const published = variants.filter((variant) => variant.status === 'published');
  const names = distinctAccountNames(
    variants.map((variant) => ({
      accountId: variant.socialAccountId,
      platform: variant.platform,
      handle: variant.handle,
    })),
  );
  const offered = offersDeleteFromAccounts(variants);
  return (
    <section className="delete-section" aria-labelledby="delete-heading">
      <h2 id="delete-heading">Delete</h2>
      <p>
        {published.length > 0 || offered
          ? 'There are up to three ways to delete. Each one says what it removes and what it keeps.'
          : 'This post can be deleted as a whole. It says what it removes and what it keeps.'}
      </p>
      <ul className="delete-levels plain-list">
        {published.length > 0 && (
          <li>
            <h3>From one account</h3>
            <p>
              <strong>Removes:</strong> the post on one platform. <strong>Keeps:</strong> the post
              in this app, with that account shown as Deleted. Use the delete buttons on that
              account&apos;s row under Status.
            </p>
            <ul>
              {published.map((variant) => (
                <li key={variant.id}>
                  {removalSentence(
                    variant,
                    `${names.get(variant.socialAccountId) ?? variant.handle} (${PLATFORM_RULES[variant.platform].label})`,
                  )}
                </li>
              ))}
            </ul>
          </li>
        )}
        {offered && (
          <li>
            <h3>From chosen accounts</h3>
            <p>
              <strong>Removes:</strong> the post on the platforms of the accounts you choose.{' '}
              <strong>Keeps:</strong> the post in this app, and each of those accounts shows as
              Deleted.
            </p>
            <DeleteFromAccounts
              variants={variants}
              dirty={dirty}
              busy={busy}
              onRun={onDeleteFromAccounts}
            />
          </li>
        )}
        <li>
          <DeletePost postId={postId} variants={variants} onDeleted={onDeleted} />
        </li>
      </ul>
    </section>
  );
}

function DeleteFromAccounts({
  variants,
  dirty,
  busy,
  onRun,
}: {
  readonly variants: readonly VariantDto[];
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly onRun: (variantIds: readonly string[]) => Promise<void>;
}) {
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const button = useRef<HTMLButtonElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const rows = planDeleteFromAccounts(variants);

  useEffect(() => {
    if (previous.current !== choosing) {
      if (choosing) cancel.current?.focus();
      else restoreFocus(button.current);
      previous.current = choosing;
    }
  }, [choosing]);

  // Only the accounts still published can be chosen, whatever was ticked before a refresh.
  const ticked = rows.filter((row) => selected.has(row.variantId));
  const count = ticked.length;

  function open(): void {
    setSelected(new Set(rows.map((row) => row.variantId)));
    setChoosing(true);
  }

  function toggle(variantId: string, on: boolean): void {
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(variantId);
      else next.delete(variantId);
      return next;
    });
  }

  if (dirty) return <p>Save your changes before deleting.</p>;
  if (!choosing) {
    return (
      <button type="button" ref={button} disabled={busy} onClick={open}>
        Delete from accounts…
      </button>
    );
  }
  return (
    <ConfirmAction
      groupLabel="Confirm deleting from accounts"
      question="Choose the accounts to delete this post from. This cannot be undone. The post stays in this app."
      confirmLabel={`Delete from ${count} ${count === 1 ? 'account' : 'accounts'}`}
      confirmDisabled={count === 0}
      pending={busy}
      cancelRef={cancel}
      onConfirm={() =>
        void onRun(ticked.map((row) => row.variantId)).then(() => setChoosing(false))
      }
      onCancel={() => setChoosing(false)}
    >
      <fieldset className="accounts-picker">
        <legend>Accounts to delete from</legend>
        <div className="actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => setSelected(new Set(rows.map((row) => row.variantId)))}
          >
            Select all
          </button>
          <button type="button" disabled={busy} onClick={() => setSelected(new Set())}>
            Select none
          </button>
        </div>
        {rows.map((row) => (
          <label key={row.variantId} className="check">
            <input
              type="checkbox"
              checked={selected.has(row.variantId)}
              disabled={busy}
              onChange={(event) => toggle(row.variantId, event.target.checked)}
            />
            <span>
              {row.name}
              <br />
              <span className="meta">{row.text}</span>
              {row.url !== null && (
                <>
                  {' '}
                  <a href={row.url} target="_blank" rel="noreferrer">
                    Open the post
                  </a>
                </>
              )}
            </span>
          </label>
        ))}
      </fieldset>
    </ConfirmAction>
  );
}

function DeletePost({
  postId,
  variants,
  onDeleted,
}: {
  readonly postId: string;
  readonly variants: readonly VariantDto[];
  readonly onDeleted: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const plan = planDeletePost(variants);

  useEffect(() => {
    if (previous.current !== confirming) {
      if (confirming) cancelButton.current?.focus();
      else restoreFocus(deleteButton.current);
      previous.current = confirming;
    }
  }, [confirming]);

  const typed = needsTypedDeleteConfirmation(variants);
  return (
    <div className="danger-zone">
      <p className="danger-zone-label">Danger area</p>
      <h3>The whole post</h3>
      <p>
        <strong>Removes:</strong> every account it was published to, where the app can, and then the
        post itself, with its captions and schedule, from this app. <strong>Keeps:</strong> nothing.
        This cannot be undone.
      </p>
      {confirming ? (
        <ConfirmDelete
          groupLabel="Confirm deleting this post"
          question={
            typed
              ? 'Delete this whole post? This cannot be undone.'
              : 'Delete this post? This cannot be undone.'
          }
          confirmLabel={typed ? 'Delete post and everything on it' : 'Confirm delete'}
          requireWord={typed ? DELETE_CONFIRMATION_WORD : undefined}
          cancelRef={cancelButton}
          remove={() => deletePost(postId)}
          onCancel={() => setConfirming(false)}
          onDeleted={onDeleted}
        >
          {plan.lines.length > 0 && (
            <>
              <p>What will happen to each account:</p>
              <ul>
                {plan.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
          {typed && (
            <p>
              The post, its captions and its schedule will be removed from this app. This cannot be
              undone.
            </p>
          )}
        </ConfirmDelete>
      ) : (
        <button
          type="button"
          className="danger"
          ref={deleteButton}
          onClick={() => setConfirming(true)}
        >
          Delete post
        </button>
      )}
    </div>
  );
}
