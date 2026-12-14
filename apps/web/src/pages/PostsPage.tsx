import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import type { PostDto, VariantDto } from '@sp/contracts';
import { PLATFORM_RULES } from '@sp/contracts';
import { listPosts } from '../api/client.js';
import { ImageLoadFailure } from '../components/MediaPreview.js';
import { useWorkspace } from '../components/WorkspaceLayout.js';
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
      <h2>Posts</h2>
      {workspace.canManage && (
        <p>
          <Link to={`${base}/new`}>New post</Link>
        </p>
      )}
      {state.status === 'loading' && <p role="status">Loading posts.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' &&
        (state.data.length === 0 ? (
          <p>This workspace has no posts yet.</p>
        ) : (
          <ul className="item-list">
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
      <div>
        <p className="item-name">
          <Link to={`${base}/${encodeURIComponent(post.id)}`}>{title}</Link>
        </p>
        <p>Brand: {post.brandName}</p>
        {post.variants.length === 0 ? (
          <p>No accounts yet</p>
        ) : (
          <ul className="plain-list">
            {post.variants.map((variant) => (
              <li key={variant.id}>
                {describeVariant(variant, timeZone)}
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

function describeVariant(variant: VariantDto, timeZone: string): string {
  const parts = [
    `@${variant.handle} (${PLATFORM_RULES[variant.platform].label})`,
    VARIANT_STATUS_LABELS[variant.status],
  ];
  const instant = variant.publishedAt ?? variant.scheduledAt;
  if (instant !== null) parts.push(formatInZone(instant, timeZone));
  return parts.join(', ');
}
