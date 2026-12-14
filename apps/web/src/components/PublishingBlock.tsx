import { useEffect, useId, useRef, useState } from 'react';
import { PLATFORM_RULES, PUBLISHABLE_NOW_STATUSES } from '@sp/contracts';
import type { PublishNowRequest, VariantDto } from '@sp/contracts';
import { formatInZone } from '../format.js';
import { failureExplanation } from '../publishing.js';
import { ConfirmAction } from './ConfirmAction.js';
import { StatusChip } from './StatusChip.js';

/** What the last publish or cancel request for a variant came to. */
export interface PublishOutcome {
  readonly variantId: string;
  readonly kind: 'notice' | 'error';
  /** A notice has one message. An error has a message, or one reason per list item. */
  readonly messages: readonly string[];
  /** Introduces a list of reasons. */
  readonly lead?: string;
}

interface PublishingBlockProps {
  readonly variant: VariantDto;
  readonly timeZone: string;
  readonly canManage: boolean;
  /** The form has changes that are not saved. Publishing acts on the saved version only. */
  readonly dirty: boolean;
  /** A request for this variant is in flight. */
  readonly busy: boolean;
  readonly outcome: PublishOutcome | undefined;
  /** Resolves when the request has finished, whether or not it worked. */
  readonly onPublish: (body: PublishNowRequest) => Promise<void>;
  readonly onCancel: () => Promise<void>;
}

/** The saved status of a variant, why it failed if it did, and the controls to publish or cancel. */
export function PublishingBlock({
  variant,
  timeZone,
  canManage,
  dirty,
  busy,
  outcome,
  onPublish,
  onCancel,
}: PublishingBlockProps) {
  const headingId = useId();
  const canPublish = canManage && PUBLISHABLE_NOW_STATUSES.includes(variant.status);
  const canCancel = canManage && variant.status === 'scheduled';
  const failed = variant.status === 'failed';

  return (
    <div className="publishing" role="group" aria-labelledby={headingId}>
      <h4 id={headingId}>Publishing</h4>
      <dl className="details">
        <dt>Status</dt>
        <dd>
          <StatusChip status={variant.status} />
        </dd>
        {variant.scheduledAt !== null && (
          <>
            <dt>Scheduled for</dt>
            <dd>{formatInZone(variant.scheduledAt, timeZone)}</dd>
          </>
        )}
        {variant.publishedAt !== null && (
          <>
            <dt>Published at</dt>
            <dd>{formatInZone(variant.publishedAt, timeZone)}</dd>
          </>
        )}
      </dl>
      {variant.status === 'published' && variant.externalPostId !== null && (
        <p>Platform post ID: {variant.externalPostId}</p>
      )}
      {variant.status === 'published' && variant.externalUrl !== null && (
        <p>
          <a href={variant.externalUrl} target="_blank" rel="noreferrer">
            View the post on {PLATFORM_RULES[variant.platform].label}
          </a>
        </p>
      )}
      {variant.status === 'scheduled' && variant.failureReason !== null && (
        <p>Waiting to try again. Last error: {variant.failureReason}</p>
      )}
      {failed && (
        <div className="failure">
          <h5>Publishing failed</h5>
          {variant.failureReason !== null && <p>{variant.failureReason}</p>}
          {variant.failureKind !== null && (
            <FailureText summary={failureExplanation(variant.failureKind)} />
          )}
        </div>
      )}
      {outcome?.kind === 'error' && (
        <div className="field-error" role="alert">
          <p>
            <span className="error-prefix">Error: </span>
            {outcome.lead ?? outcome.messages[0]}
          </p>
          {outcome.lead !== undefined && (
            <ul>
              {outcome.messages.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {outcome?.kind === 'notice' && <p role="status">{outcome.messages[0]}</p>}
      {(canPublish || canCancel) &&
        (dirty ? (
          <p>Save your changes before publishing.</p>
        ) : (
          <div className="actions">
            {canPublish && <PublishControl variant={variant} busy={busy} onPublish={onPublish} />}
            {canCancel && (
              <button type="button" disabled={busy} onClick={() => void onCancel()}>
                Cancel scheduled post
              </button>
            )}
          </div>
        ))}
    </div>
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

  useEffect(() => {
    if (previous.current !== confirming) {
      if (confirming) cancel.current?.focus();
      else trigger.current?.focus();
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
      groupLabel={`Confirm publishing to @${variant.handle}`}
      question={`Publish to @${variant.handle} now? This cannot be undone from this app.`}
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
