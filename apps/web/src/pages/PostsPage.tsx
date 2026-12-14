import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import type { PostDto, VariantDto } from '@sp/contracts';
import { formatAccountWithPlatform } from '@sp/contracts';
import { listPosts } from '../api/client.js';
import { ImageLoadFailure } from '../components/MediaPreview.js';
import { useWorkspace } from '../components/WorkspaceLayout.js';
import { StatusChip } from '../components/StatusChip.js';
import { VARIANT_STATUS_LABELS, formatInZone } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';

export const UNTITLED_POST = 'Untitled post';

/** The Posts tab: every post in the workspace, newest first. */
export function PostsPage() {
  const { workspace } = useWorkspace();
  const { state } = useResource(
    useCallback((signal: AbortSignal) => listPosts(workspace.id, signal), [workspace.id]),
  );
  useDocumentTitle(`Posts - ${workspace.name}`);
  const base = `/workspaces/${encodeURIComponent(workspace.id)}/posts`;

  return (
    <>
      <div className="section-head">
        <h2>Posts</h2>
        {workspace.canManage && (
          <Link className="button primary" to={`${base}/new`}>
            New post
          </Link>
        )}
      </div>
      {state.status === 'loading' && <p role="status">Loading posts.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' &&
        (state.data.length === 0 ? (
          <p className="empty">This workspace has no posts yet.</p>
        ) : (
          <ul className="post-list">
            {state.data.map((post) => (
              <PostItem key={post.id} post={post} base={base} timeZone={workspace.timezone} />
            ))}
          </ul>
        ))}
    </>
  );
}

function PostItem({
  post,
  base,
  timeZone,
}: {
  readonly post: PostDto;
  readonly base: string;
  readonly timeZone: string;
}) {
  const title = post.title === '' ? UNTITLED_POST : post.title;
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <li className="post-item">
      {post.media !== null &&
        (imageFailed ? (
          <ImageLoadFailure announce={false} />
        ) : (
          <img
            className="thumbnail"
            src={post.media.url}
            alt={`Image for ${title}`}
            width={post.media.width}
            height={post.media.height}
            onError={() => setImageFailed(true)}
          />
        ))}
      <div className="post-body">
        <p className="item-name">
          <Link to={`${base}/${encodeURIComponent(post.id)}`}>{title}</Link>
        </p>
        <p className="meta">Brand: {post.brandName}</p>
        {post.variants.length === 0 ? (
          <p className="meta">No accounts yet</p>
        ) : (
          <ul className="plain-list post-variants">
            {post.variants.map((variant) => (
              <li key={variant.id}>
                <span className="visually-hidden">{describeVariant(variant, timeZone)}</span>
                <span className="variant-line" aria-hidden="true">
                  <StatusChip status={variant.status} />
                  <span className="variant-account">
                    {formatAccountWithPlatform(variant.platform, variant.handle)}
                  </span>
                  <span className="variant-time">{variantTime(variant, timeZone)}</span>
                </span>
                {variant.status === 'failed' && variant.failureReason !== null && (
                  <span className="variant-note">{variant.failureReason}</span>
                )}
                {variant.status === 'scheduled' && variant.failureReason !== null && (
                  <span className="variant-note">Waiting to try again</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}

function variantTime(variant: VariantDto, timeZone: string): string {
  const instant = variant.publishedAt ?? variant.scheduledAt;
  return instant === null ? '' : formatInZone(instant, timeZone);
}

function describeVariant(variant: VariantDto, timeZone: string): string {
  const parts = [
    formatAccountWithPlatform(variant.platform, variant.handle),
    VARIANT_STATUS_LABELS[variant.status],
  ];
  const instant = variant.publishedAt ?? variant.scheduledAt;
  if (instant !== null) parts.push(formatInZone(instant, timeZone));
  return parts.join(', ');
}
