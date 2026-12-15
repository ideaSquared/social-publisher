import { useCallback, useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { ApprovalState, PostListFilter, PostListItemDto, VariantDto } from '@sp/contracts';
import {
  APPROVAL_STATES,
  APPROVAL_STATE_LABELS,
  POST_FORMAT_LABELS,
  POST_LIST_FILTERS,
  formatAccountWithPlatform,
} from '@sp/contracts';
import { listAllPosts } from '../api/client.js';
import { ApprovalChip } from '../components/ApprovalChip.js';
import { ImageLoadFailure } from '../components/MediaPreview.js';
import { StatusChip } from '../components/StatusChip.js';
import { VentureNote } from '../components/VentureNote.js';
import { UNTITLED_POST, VARIANT_STATUS_LABELS, formatInZone } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useVenture } from '../venture.js';

const NO_CAMPAIGN = 'none';

/** The words for the "Show" choices. Part 3 adds more filters beside these. */
export const POST_FILTER_LABELS: Readonly<Record<PostListFilter, string>> = {
  failed: 'Failed',
  unknown_result: 'Unknown result',
  draft: 'Draft',
  scheduled: 'Scheduled',
  ready_to_post: 'Ready to post',
  publishing: 'Publishing',
  published: 'Published',
  cancelled: 'Cancelled',
  deleted: 'Deleted',
};

const NOTHING_FOUND: Readonly<Record<PostListFilter, string>> = {
  failed: 'No failed posts',
  unknown_result: 'No posts with an unknown result',
  draft: 'No draft posts',
  scheduled: 'No scheduled posts',
  ready_to_post: 'No posts that are ready to post',
  publishing: 'No posts being published',
  published: 'No published posts',
  cancelled: 'No cancelled posts',
  deleted: 'No deleted posts',
};

function isPostListFilter(value: string | null): value is PostListFilter {
  return value !== null && (POST_LIST_FILTERS as readonly string[]).includes(value);
}

/** Keeps the posts that match the campaign and approval filters from the address. */
export function filterPosts(
  posts: readonly PostListItemDto[],
  campaign: string,
  approval: ApprovalState | '',
): PostListItemDto[] {
  return posts.filter(
    (post) =>
      (campaign === '' ||
        (campaign === NO_CAMPAIGN ? post.campaignId === null : post.campaignId === campaign)) &&
      (approval === '' || post.approvalState === approval),
  );
}

/** Every post of every venture, or of the chosen venture, newest first. */
export function PostsPage() {
  useDocumentTitle('Posts');
  const { venture } = useVenture();
  const [searchParams, setSearchParams] = useSearchParams();
  const showId = useId();
  const rawFilter = searchParams.get('filter');
  const filter = isPostListFilter(rawFilter) ? rawFilter : undefined;

  const setFilter = (value: string): void => {
    const next = new URLSearchParams(searchParams);
    if (value === '') next.delete('filter');
    else next.set('filter', value);
    setSearchParams(next);
  };

  return (
    <>
      <h1>Posts</h1>
      <VentureNote />
      <div className="list-filters" role="group" aria-label="Filter posts">
        <div className="calendar-filter">
          <label htmlFor={showId}>Show</label>
          <select
            id={showId}
            value={filter ?? ''}
            onChange={(event) => setFilter(event.target.value)}
          >
            <option value="">All posts</option>
            {POST_LIST_FILTERS.map((value) => (
              <option key={value} value={value}>
                {POST_FILTER_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <PostResults
        key={`${venture?.id ?? ''}|${filter ?? ''}`}
        workspaceId={venture?.id}
        ventureName={venture?.name}
        filter={filter}
        onShowAll={() => setFilter('')}
      />
    </>
  );
}

function PostResults({
  workspaceId,
  ventureName,
  filter,
  onShowAll,
}: {
  readonly workspaceId: string | undefined;
  readonly ventureName: string | undefined;
  readonly filter: PostListFilter | undefined;
  readonly onShowAll: () => void;
}) {
  const { state } = useResource(
    useCallback(
      (signal: AbortSignal) =>
        listAllPosts(
          {
            ...(workspaceId === undefined ? {} : { workspaceId }),
            ...(filter === undefined ? {} : { filter }),
          },
          signal,
        ),
      [workspaceId, filter],
    ),
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const campaignId = useId();
  const approvalId = useId();

  if (state.status === 'loading') return <p role="status">Loading posts.</p>;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        {state.error.message}
      </p>
    );
  }
  const posts = state.data;
  if (posts.length === 0) {
    const where = ventureName === undefined ? 'any venture' : ventureName;
    return (
      <div className="empty">
        <p>
          {filter === undefined
            ? ventureName === undefined
              ? 'There are no posts yet.'
              : `${ventureName} has no posts yet.`
            : `${NOTHING_FOUND[filter]} in ${where}.`}
        </p>
        {filter !== undefined && (
          <button type="button" onClick={onShowAll}>
            Show all posts
          </button>
        )}
      </div>
    );
  }

  const campaigns = new Map<string, string>();
  for (const post of posts) {
    if (post.campaignId !== null && post.campaignName !== null) {
      campaigns.set(post.campaignId, post.campaignName);
    }
  }
  const rawCampaign = searchParams.get('campaign') ?? '';
  const campaignFilter =
    rawCampaign === NO_CAMPAIGN || campaigns.has(rawCampaign) ? rawCampaign : '';
  const rawApproval = searchParams.get('approval') ?? '';
  const approvalFilter = APPROVAL_STATES.find((value) => value === rawApproval) ?? '';
  const change = (name: string, value: string): void => {
    const next = new URLSearchParams(searchParams);
    if (value === '') next.delete(name);
    else next.set(name, value);
    setSearchParams(next);
  };
  const shown = filterPosts(posts, campaignFilter, approvalFilter);

  return (
    <>
      <div className="list-filters" role="group" aria-label="Filter these posts">
        <div className="calendar-filter">
          <label htmlFor={campaignId}>Campaign</label>
          <select
            id={campaignId}
            value={campaignFilter}
            onChange={(event) => change('campaign', event.target.value)}
          >
            <option value="">All campaigns</option>
            <option value={NO_CAMPAIGN}>Not in a campaign</option>
            {[...campaigns].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div className="calendar-filter">
          <label htmlFor={approvalId}>Approval</label>
          <select
            id={approvalId}
            value={approvalFilter}
            onChange={(event) => change('approval', event.target.value)}
          >
            <option value="">Any</option>
            {APPROVAL_STATES.map((approval) => (
              <option key={approval} value={approval}>
                {APPROVAL_STATE_LABELS[approval]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="empty">No posts match these filters.</p>
      ) : (
        <ul className="post-list">
          {shown.map((post) => (
            <PostItem key={post.id} post={post} showVenture={ventureName === undefined} />
          ))}
        </ul>
      )}
    </>
  );
}

function PostItem({
  post,
  showVenture,
}: {
  readonly post: PostListItemDto;
  readonly showVenture: boolean;
}) {
  const timeZone = post.workspaceTimezone;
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
          <Link to={`/posts/${encodeURIComponent(post.id)}`}>{title}</Link>
        </p>
        <p className="meta">
          {showVenture && <>Venture: {post.workspaceName} · </>}
          Brand: {post.brandName}
          {post.campaignName !== null && <> · Campaign: {post.campaignName}</>}
        </p>
        {(post.postCode !== null || post.format !== null || post.effectiveFormat !== 'text') && (
          <p className="meta">
            {post.postCode !== null && <>Code: {post.postCode} · </>}
            Format: {POST_FORMAT_LABELS[post.effectiveFormat]}
          </p>
        )}
        {post.approvalState !== 'not_needed' && (
          <p className="post-approval">
            <ApprovalChip state={post.approvalState} />
          </p>
        )}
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
  const instant = variant.publishedAt ?? variant.scheduledAt ?? variant.plannedAt;
  return instant === null ? '' : formatInZone(instant, timeZone);
}

function describeVariant(variant: VariantDto, timeZone: string): string {
  const parts = [
    formatAccountWithPlatform(variant.platform, variant.handle),
    VARIANT_STATUS_LABELS[variant.status],
  ];
  const instant = variant.publishedAt ?? variant.scheduledAt ?? variant.plannedAt;
  if (instant !== null) {
    parts.push(
      `${variant.status === 'draft' && variant.plannedAt === instant ? 'planned ' : ''}${formatInZone(instant, timeZone)}`,
    );
  }
  return parts.join(', ');
}
