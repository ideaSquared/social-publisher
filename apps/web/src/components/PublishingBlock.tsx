import { restoreFocus } from './focus.js';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  PLATFORM_RULES,
  PUBLISHABLE_NOW_STATUSES,
  formatAccountName,
  formatPlatformAccount,
} from '@sp/contracts';
import type { PublishNowRequest, VariantDto } from '@sp/contracts';
import { formatWhen, handledOutsideLabel } from '../format.js';
import { failureExplanation } from '../publishing.js';
import { ConfirmAction } from './ConfirmAction.js';
import { StatusChip } from './StatusChip.js';

interface PublishingBlockProps {
  readonly variant: VariantDto;
  readonly timeZone: string;
  readonly canManage: boolean;
  /** The form has changes that are not saved. Publishing acts on the saved version only. */
  readonly dirty: boolean;
  /** The post is waiting for approval, or was rejected: nothing can be published or scheduled. */
  readonly held?: boolean;
  /** A request for this variant is in flight. */
  readonly busy: boolean;
  /** Resolves when the request has finished, whether or not it worked. */
  readonly onPublish: (body: PublishNowRequest) => Promise<void>;
  readonly onCancel: () => Promise<void>;
  /** Puts a post marked as posted by hand back on the ready to post list. */
  readonly onUndoPosted: () => Promise<void>;
  /** Asks the platform whether a published post is still there. */
  readonly onCheck: () => Promise<void>;
  /** Deletes a published post on its platform. */
  readonly onDeleteFromPlatform: () => Promise<void>;
  /** Records that the owner deleted a published post on its platform. */
  readonly onMarkDeleted: () => Promise<void>;
}

/**
 * One account's row in the post's status area: its status, time, why it failed if it did, the
 * link to the published post, and the controls to publish, cancel, check and delete. What
 * happened after a control was used is told by the page's result banner, not here.
 */
export function PublishingBlock({
  variant,
  timeZone,
  canManage,
  dirty,
  held = false,
  busy,
  onPublish,
  onCancel,
  onUndoPosted,
  onCheck,
  onDeleteFromPlatform,
  onMarkDeleted,
}: PublishingBlockProps) {
  const headingId = useId();
  const byHand = variant.publishMode === 'manual';
  const canPublish =
    canManage && !held && !byHand && PUBLISHABLE_NOW_STATUSES.includes(variant.status);
  const canCancel =
    canManage && (variant.status === 'scheduled' || variant.status === 'ready_to_post');
  const canUndo = canManage && byHand && variant.status === 'published';
  const published = variant.status === 'published';
  const canCheck = canManage && published && variant.removal !== 'by_hand';
  const canDelete = canManage && published && variant.removal === 'api';
  // Instagram is tried by the app, but Meta may refuse: Mark as deleted stays as the fallback.
  const canMarkDeleted =
    canManage && published && (variant.removal !== 'api' || variant.platform === 'instagram');
  const label = PLATFORM_RULES[variant.platform].label;
  const failed = variant.status === 'failed';
  const outside = variant.handledOutside && published;

  return (
    <li className="status-row">
      <div className="publishing" role="group" aria-labelledby={headingId}>
        <div className="status-row-head">
          <h3 id={headingId}>{formatPlatformAccount(variant.platform, variant.handle)}</h3>
          <StatusChip
            status={variant.status}
            {...(outside ? { label: handledOutsideLabel(variant.publishedAt) } : {})}
          />
          <span className="meta">
            {outside ? 'Handled outside the app' : byHand ? 'Posted by hand' : 'The app posts'}
          </span>
        </div>
        <dl className="details">
          {held && variant.plannedAt !== null && (
            <>
              <dt>Planned for</dt>
              <dd>{formatWhen(variant.plannedAt, timeZone)}</dd>
            </>
          )}
          {variant.scheduledAt !== null && (
            <>
              <dt>Scheduled for</dt>
              <dd>{formatWhen(variant.scheduledAt, timeZone)}</dd>
            </>
          )}
          {variant.publishedAt !== null && (
            <>
              <dt>
                {outside
                  ? handledOutsideLabel(variant.publishedAt) === 'Scheduled outside the app'
                    ? 'Scheduled outside the app for'
                    : 'Posted by hand at'
                  : byHand
                    ? 'Posted by hand at'
                    : 'Published at'}
              </dt>
              <dd>{formatWhen(variant.publishedAt, timeZone)}</dd>
            </>
          )}
          {variant.deletedAt !== null && (
            <>
              <dt>Deleted at</dt>
              <dd>{formatWhen(variant.deletedAt, timeZone)}</dd>
            </>
          )}
        </dl>
        {(variant.status === 'publishing' ||
          variant.status === 'published' ||
          variant.status === 'deleted') && (
          <dl className="details">
            <dt>Caption</dt>
            <dd className="caption-text">
              {variant.caption === '' ? 'No caption.' : variant.caption}
            </dd>
          </dl>
        )}
        {held && variant.status === 'draft' && (
          <p>
            This post needs approval, so nothing is scheduled. Approve it on the{' '}
            <Link to="/needs-approval">Needs approval</Link> page.
          </p>
        )}
        {variant.status === 'deleted' && (
          <p>
            This post was deleted from {label}. It stays here as a record. To post to this account
            again, remove it from this post, save, then add it again.
          </p>
        )}
        {outside && (
          <p>
            This account was already handled on {label} itself, so the app will not post it and it
            does not need approval. If that is wrong, use Undo: the account goes back to this post
            as a draft, and the post needs approval before the app posts anything.
          </p>
        )}
        {variant.status === 'published' && variant.externalPostId !== null && (
          <p>Platform post ID: {variant.externalPostId}</p>
        )}
        {variant.status === 'published' && variant.publishNote !== null && (
          <p role="note">{variant.publishNote}</p>
        )}
        {variant.status === 'published' && variant.externalUrl !== null && (
          <p>
            <a href={variant.externalUrl} target="_blank" rel="noreferrer">
              View the post on {label}
            </a>
          </p>
        )}
        {variant.status === 'ready_to_post' && (
          <p>
            This is due. Post it on {label} by hand, then mark it as posted on the{' '}
            <Link to="/ready-to-post">Ready to post</Link> page.
          </p>
        )}
        {variant.status === 'scheduled' && byHand && (
          <p>
            At the scheduled time this becomes ready to post. The app does not post it to {label}{' '}
            for you.
          </p>
        )}
        {variant.status === 'scheduled' && variant.failureReason !== null && (
          <p>Waiting to try again. Last error: {variant.failureReason}</p>
        )}
        {failed && (
          <div className="failure">
            <h4>Publishing failed</h4>
            {variant.failureReason !== null && <p>{variant.failureReason}</p>}
            {variant.failureKind !== null && (
              <FailureText summary={failureExplanation(variant.failureKind)} />
            )}
          </div>
        )}
        {(canPublish || canCancel || canUndo || canCheck || canDelete || canMarkDeleted) &&
          (dirty ? (
            <p>Save your changes before publishing.</p>
          ) : (
            <div className="actions">
              {canPublish && <PublishControl variant={variant} busy={busy} onPublish={onPublish} />}
              {canCancel && (
                <button type="button" disabled={busy} onClick={() => void onCancel()}>
                  {variant.status === 'ready_to_post'
                    ? 'Cancel this post'
                    : 'Cancel scheduled post'}
                </button>
              )}
              {canUndo && (
                <button type="button" disabled={busy} onClick={() => void onUndoPosted()}>
                  {outside ? 'Undo: let the app handle this account' : 'Mark as not posted'}
                </button>
              )}
              {canCheck && (
                <button type="button" disabled={busy} onClick={() => void onCheck()}>
                  Check if still on {label}
                </button>
              )}
              {canDelete && (
                <DeleteControl variant={variant} busy={busy} onConfirm={onDeleteFromPlatform} />
              )}
              {canMarkDeleted && (
                <MarkDeletedControl variant={variant} busy={busy} onConfirm={onMarkDeleted} />
              )}
            </div>
          ))}
      </div>
    </li>
  );
}

/** Moves focus into a confirmation when it opens, and back to its button when it closes. */
function useConfirmFocus(confirming: boolean) {
  const trigger = useRef<HTMLButtonElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  useEffect(() => {
    if (previous.current !== confirming) {
      if (confirming) cancel.current?.focus();
      else restoreFocus(trigger.current);
      previous.current = confirming;
    }
  }, [confirming]);
  return { trigger, cancel };
}

/** Deletes the post on a platform the app can delete on. */
function DeleteControl({
  variant,
  busy,
  onConfirm,
}: {
  readonly variant: VariantDto;
  readonly busy: boolean;
  readonly onConfirm: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const { trigger, cancel } = useConfirmFocus(confirming);
  const label = PLATFORM_RULES[variant.platform].label;
  const name = formatAccountName(variant.platform, variant.handle);
  if (!confirming) {
    return (
      <button type="button" ref={trigger} disabled={busy} onClick={() => setConfirming(true)}>
        Delete from {label}
      </button>
    );
  }
  return (
    <ConfirmAction
      groupLabel={`Confirm deleting from ${label} for ${name}`}
      question={`Delete this post from ${name} on ${label}? This cannot be undone.`}
      confirmLabel="Confirm delete"
      pending={busy}
      cancelRef={cancel}
      onConfirm={() => void onConfirm().then(() => setConfirming(false))}
      onCancel={() => setConfirming(false)}
    />
  );
}

/** Records a deletion the owner made on the platform, where the app cannot make it for them. */
function MarkDeletedControl({
  variant,
  busy,
  onConfirm,
}: {
  readonly variant: VariantDto;
  readonly busy: boolean;
  readonly onConfirm: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const { trigger, cancel } = useConfirmFocus(confirming);
  const label = PLATFORM_RULES[variant.platform].label;
  const name = formatAccountName(variant.platform, variant.handle);
  if (!confirming) {
    return (
      <button type="button" ref={trigger} disabled={busy} onClick={() => setConfirming(true)}>
        Mark as deleted
      </button>
    );
  }
  return (
    <ConfirmAction
      groupLabel={`Confirm marking as deleted for ${name}`}
      question={`${variant.removal === 'api' ? `If ${label} refused to let this app delete the post.` : `This app cannot delete posts on ${label}.`} Delete this post from ${name} on ${label} yourself, then confirm here that it is deleted.`}
      confirmLabel="Confirm mark as deleted"
      pending={busy}
      cancelRef={cancel}
      onConfirm={() => void onConfirm().then(() => setConfirming(false))}
      onCancel={() => setConfirming(false)}
    >
      {variant.removal !== 'by_hand' && (
        <p>The app will check with {label} that the post is gone.</p>
      )}
      {variant.externalUrl !== null && (
        <p>
          <a href={variant.externalUrl} target="_blank" rel="noreferrer">
            Open the post on {label}
          </a>
        </p>
      )}
    </ConfirmAction>
  );
}

function FailureText({
  summary,
}: {
  readonly summary: { readonly summary: string; readonly nextStep: string };
}) {
  return (
    <>
      <p>{summary.summary}</p>
      <p>{summary.nextStep}</p>
    </>
  );
}

function PublishControl({
  variant,
  busy,
  onPublish,
}: {
  readonly variant: VariantDto;
  readonly busy: boolean;
  readonly onPublish: (body: PublishNowRequest) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [checked, setChecked] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const checkId = useId();
  const uncertain = variant.failureKind === 'uncertain';
  const name = formatAccountName(variant.platform, variant.handle);

  useEffect(() => {
    if (previous.current !== confirming) {
      if (confirming) cancel.current?.focus();
      else restoreFocus(trigger.current);
      previous.current = confirming;
    }
  }, [confirming]);

  if (!confirming) {
    return (
      <button type="button" ref={trigger} disabled={busy} onClick={() => setConfirming(true)}>
        {variant.status === 'failed' ? 'Try again' : 'Publish now'}
      </button>
    );
  }
  return (
    <ConfirmAction
      groupLabel={`Confirm publishing to ${name}`}
      question={`Publish to ${name} now? This cannot be undone from this app.`}
      confirmLabel="Confirm publish"
      confirmDisabled={uncertain && !checked}
      pending={busy}
      cancelRef={cancel}
      onConfirm={() => {
        const body: PublishNowRequest = uncertain ? { confirmNotPublished: true } : {};
        void onPublish(body).then(() => {
          setConfirming(false);
          setChecked(false);
        });
      }}
      onCancel={() => {
        setConfirming(false);
        setChecked(false);
      }}
    >
      {uncertain && (
        <label className="check" htmlFor={checkId}>
          <input
            id={checkId}
            type="checkbox"
            required
            checked={checked}
            onChange={(event) => setChecked(event.target.checked)}
          />
          <span>I have checked the account and this post is not there</span>
        </label>
      )}
    </ConfirmAction>
  );
}
