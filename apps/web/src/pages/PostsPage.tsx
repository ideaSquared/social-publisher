import { useCallback, useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { ApprovalState, PostDto, VariantDto } from '@sp/contracts';
import {
  APPROVAL_STATES,
  APPROVAL_STATE_LABELS,
  POST_FORMAT_LABELS,
  formatAccountWithPlatform,
} from '@sp/contracts';
import { listCampaigns, listPosts } from '../api/client.js';
import { ApprovalChip } from '../components/ApprovalChip.js';
import { ImageLoadFailure } from '../components/MediaPreview.js';
import { useWorkspace } from '../components/WorkspaceLayout.js';
import { StatusChip } from '../components/StatusChip.js';
import { VARIANT_STATUS_LABELS, formatInZone } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';

export const UNTITLED_POST = 'Untitled post';

const NO_CAMPAIGN = 'none';

/** Keeps the posts that match the campaign and approval filters from the address. */
export function filterPosts(
  posts: readonly PostDto[],
  campaign: string,
  approval: ApprovalState | '',
): PostDto[] {
  return posts.filter(
    (post) =>
      (campaign === '' ||
        (campaign === NO_CAMPAIGN ? post.campaignId === null : post.campaignId === campaign)) &&
      (approval === '' || post.approvalState === approval),
  );
}

/** The Posts tab: every post in the workspace, newest first. */
export function PostsPage() {
  const { workspace } = useWorkspace();
  const { state } = useResource(
    useCallback((signal: AbortSignal) => listPosts(workspace.id, signal), [workspace.id]),
  );
  const campaigns = useResource(
    useCallback((signal: AbortSignal) => listCampaigns(workspace.id, signal), [workspace.id]),
  ).state;
  const [searchParams, setSearchParams] = useSearchParams();
  const campaignId = useId();
  const approvalId = useId();
  useDocumentTitle(`Posts - ${workspace.name}`);
  const base = `/workspaces/${encodeURIComponent(workspace.id)}/posts`;
  const campaignList = campaigns.status === 'ready' ? campaigns.data : [];
  const rawCampaign = searchParams.get('campaign') ?? '';
  const campaignFilter =
    rawCampaign === NO_CAMPAIGN || campaignList.some((campaign) => campaign.id === rawCampaign)
      ? rawCampaign
      : '';
  const rawApproval = searchParams.get('approval') ?? '';
  const approvalFilter = APPROVAL_STATES.find((state) => state === rawApproval) ?? '';
  const change = (name: string, value: string): void => {
    const next = new URLSearchParams(searchParams);
    if (value === '') next.delete(name);
    else next.set(name, value);
    setSearchParams(next);
  };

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
      {state.status === 'ready' && state.data.length > 0 && (
        <div className="list-filters" role="group" aria-label="Filter posts">
          <div className="calendar-filter">
            <label htmlFor={campaignId}>Campaign</label>
            <select
              id={campaignId}
              value={campaignFilter}
              onChange={(event) => change('campaign', event.target.value)}
            >
              <option value="">All posts</option>
              <option value={NO_CAMPAIGN}>Not in a campaign</option>
              {campaignList.map((campaign) => (
                <option key={campaign.id} value={campaign.id}>
                  {campaign.name}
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
      )}
      {state.status === 'ready' &&
        (state.data.length === 0 ? (
          <p className="empty">This workspace has no posts yet.</p>
        ) : (
          <PostList
            posts={filterPosts(state.data, campaignFilter, approvalFilter)}
            base={base}
            timeZone={workspace.timezone}
          />
        ))}
    </>
  );
}

function PostList({
  posts,
  base,
  timeZone,
}: {
  readonly posts: readonly PostDto[];
  readonly base: string;
  readonly timeZone: string;
}) {
  if (posts.length === 0) return <p className="empty">No posts match these filters.</p>;
  return (
    <ul className="post-list">
      {posts.map((post) => (
        <PostItem key={post.id} post={post} base={base} timeZone={timeZone} />
      ))}
    </ul>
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
        <p className="meta">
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
