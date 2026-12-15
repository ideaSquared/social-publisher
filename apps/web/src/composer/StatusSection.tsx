import { restoreFocus } from '../components/focus.js';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { isHeldForApproval } from '@sp/contracts';
import type { PostDto, PublishNowRequest, VariantDto } from '@sp/contracts';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { PublishingBlock } from '../components/PublishingBlock.js';
import { summarisePost } from './summary.js';

/**
 * The top of an existing post's page: one sentence for the whole post, the time zone once, and
 * one row for each account with its own status and controls.
 */
export function StatusSection({
  post,
  timeZone,
  canManage,
  dirty,
  busy,
  checking,
  onPublish,
  onCancel,
  onCancelAll,
  onUndoPosted,
  onCheck,
  onDeleteFromPlatform,
  onMarkDeleted,
}: {
  readonly post: PostDto;
  readonly timeZone: string;
  readonly canManage: boolean;
  readonly dirty: boolean;
  readonly busy: boolean;
  /** The status line while the app waits for a result, or undefined. */
  readonly checking: string | undefined;
  readonly onPublish: (variant: VariantDto, body: PublishNowRequest) => Promise<void>;
  readonly onCancel: (variant: VariantDto) => Promise<void>;
  readonly onCancelAll: (variants: readonly VariantDto[]) => Promise<void>;
  readonly onUndoPosted: (variant: VariantDto) => Promise<void>;
  readonly onCheck: (variant: VariantDto) => Promise<void>;
  readonly onDeleteFromPlatform: (variant: VariantDto) => Promise<void>;
  readonly onMarkDeleted: (variant: VariantDto) => Promise<void>;
}) {
  const held = isHeldForApproval(post.approvalState);
  const scheduled = post.variants.filter((variant) => variant.status === 'scheduled');
  return (
    <section className="status-section" aria-labelledby="status-heading">
      <h2 id="status-heading">Status</h2>
      <p className="status-summary">
        {summarisePost(post, timeZone)}
        {held && (
          <>
            {' '}
            <Link to="/needs-approval">Needs approval</Link>
          </>
        )}
      </p>
      {post.kind === 'trend' && (
        <p>
          This is a trend post. The app does not schedule or publish it. Post it by hand from{' '}
          <Link to="/trends">Trends</Link>: download it, add the sound in the app, upload it, then
          mark each account as posted.
        </p>
      )}
      <p className="meta">All times are {timeZone} time.</p>
      <p className="meta" aria-live="polite">
        {checking ?? ''}
      </p>
      {canManage && scheduled.length >= 2 && (
        <CancelAll
          count={scheduled.length}
          dirty={dirty}
          busy={busy}
          onConfirm={() => onCancelAll(scheduled)}
        />
      )}
      {post.variants.length === 0 ? (
        <p>This post has no accounts yet.</p>
      ) : (
        <ul className="status-rows plain-list">
          {post.variants.map((variant) => (
            <PublishingBlock
              key={variant.id}
              variant={variant}
              timeZone={timeZone}
              canManage={canManage}
              dirty={dirty}
              held={held}
              busy={busy}
              onPublish={(body) => onPublish(variant, body)}
              onCancel={() => onCancel(variant)}
              onUndoPosted={() => onUndoPosted(variant)}
              onCheck={() => onCheck(variant)}
              onDeleteFromPlatform={() => onDeleteFromPlatform(variant)}
              onMarkDeleted={() => onMarkDeleted(variant)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function CancelAll({
  count,
  dirty,
  busy,
  onConfirm,
}: {
  readonly count: number;
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly onConfirm: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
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
  if (dirty) return <p>Save your changes before cancelling.</p>;
  if (!confirming) {
    return (
      <p>
        <button type="button" ref={trigger} disabled={busy} onClick={() => setConfirming(true)}>
          Cancel all scheduled
        </button>
      </p>
    );
  }
  return (
    <ConfirmAction
      groupLabel="Confirm cancelling all scheduled posts"
      question={`Cancel the scheduled posts for all ${count} accounts, one after another? Nothing is deleted. Each account can be scheduled again.`}
      confirmLabel={`Cancel ${count} scheduled posts`}
      pending={busy}
      cancelRef={cancel}
      onConfirm={() => void onConfirm().then(() => setConfirming(false))}
      onCancel={() => setConfirming(false)}
    />
  );
}
