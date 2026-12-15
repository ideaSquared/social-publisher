import { useEffect, useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type {
  ApprovalState,
  Platform,
  PostListFilter,
  PostListItemDto,
  VariantDto,
} from '@sp/contracts';
import {
  APPROVAL_STATES,
  APPROVAL_STATE_LABELS,
  POST_FORMAT_LABELS,
  PLATFORMS,
  PLATFORM_RULES,
  POST_LIST_FILTERS,
  formatAccountWithPlatform,
} from '@sp/contracts';
import { listAllPostsWithPast, toApiError } from '../api/client.js';
import type { ApiError } from '../api/client.js';
import { ApprovalChip } from '../components/ApprovalChip.js';
import { ImageLoadFailure } from '../components/MediaPreview.js';
import { StatusChip } from '../components/StatusChip.js';
import { VentureNote } from '../components/VentureNote.js';
import { VideoCover, videoMarkerText } from '../components/VideoMarker.js';
import {
  UNTITLED_POST,
  VARIANT_STATUS_LABELS,
  formatInZone,
  handledOutsideLabel,
} from '../format.js';
import { useDocumentTitle } from '../hooks.js';
import { useVenture } from '../venture.js';

const NO_CAMPAIGN = 'none';

/** The words for the "Show" choices. */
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

/** The filters that are applied in the browser, to the posts already loaded. */
export interface LocalFilters {
  readonly campaign: string;
  readonly approval: ApprovalState | '';
  readonly platform: Platform | '';
  readonly brand: string;
  readonly query: string;
}

/** Everything on a post that the search looks in, in lower case. */
function searchText(post: PostListItemDto): string {
  return [
    post.title,
    post.postCode ?? '',
    post.brandName,
    post.campaignName ?? '',
    ...post.variants.flatMap((variant) => [variant.caption, variant.handle]),
  ]
    .join('\n')
    .toLowerCase();
}

/** Keeps the posts that match the search and the filters from the address. */
export function filterPosts(
  posts: readonly PostListItemDto[],
  filters: LocalFilters,
): PostListItemDto[] {
  const query = filters.query.trim().toLowerCase();
  return posts.filter(
    (post) =>
      (filters.campaign === '' ||
        (filters.campaign === NO_CAMPAIGN
          ? post.campaignId === null
          : post.campaignId === filters.campaign)) &&
      (filters.approval === '' || post.approvalState === filters.approval) &&
      (filters.platform === '' ||
        post.variants.some((variant) => variant.platform === filters.platform)) &&
      (filters.brand === '' || post.brandId === filters.brand) &&
      (query === '' || searchText(post).includes(query)),
  );
}

type Loaded =
  | {
      readonly key: string;
      readonly status: 'ready';
      readonly posts: readonly PostListItemDto[];
      /** Past posts left out because "Show past posts" is off. */
      readonly hiddenPast: number;
    }
  | { readonly key: string; readonly status: 'error'; readonly error: ApiError };

const FILTER_PARAMS = ['q', 'platform', 'brand', 'campaign', 'approval', 'filter'] as const;

/** The address parameter behind "Show past posts". Not a filter: clearing the filters leaves it. */
const PAST_PARAM = 'past';

/** Every post of every venture, or of the chosen venture, newest first. */
export function PostsPage() {
  useDocumentTitle('Posts');
  const { venture } = useVenture();
  const [searchParams, setSearchParams] = useSearchParams();
  const ids = {
    search: useId(),
    show: useId(),
    platform: useId(),
    brand: useId(),
    campaign: useId(),
    approval: useId(),
    past: useId(),
  };
  const includePast = searchParams.get(PAST_PARAM) === '1';
  const rawFilter = searchParams.get('filter');
  const filter = isPostListFilter(rawFilter) ? rawFilter : undefined;
  const workspaceId = venture?.id;
  const requestKey = `${workspaceId ?? ''}|${filter ?? ''}|${includePast}`;

  const [loaded, setLoaded] = useState<Loaded | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    const key = `${workspaceId ?? ''}|${filter ?? ''}|${includePast}`;
    listAllPostsWithPast(
      {
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(filter === undefined ? {} : { filter }),
        ...(includePast ? { includePast: 'true' as const } : {}),
      },
      controller.signal,
    ).then(
      ({ posts, hiddenPast }) => {
        if (!controller.signal.aborted) setLoaded({ key, status: 'ready', posts, hiddenPast });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ key, status: 'error', error: toApiError(error) });
        }
      },
    );
    return () => controller.abort();
  }, [workspaceId, filter, includePast]);
  // Posts loaded for another venture or filter count as still loading.
  const current = loaded?.key === requestKey ? loaded : undefined;
  const posts = current?.status === 'ready' ? current.posts : [];
  const hiddenPast = current?.status === 'ready' ? current.hiddenPast : 0;

  const change = (name: string, value: string): void => {
    const next = new URLSearchParams(searchParams);
    if (value === '') next.delete(name);
    else next.set(name, value);
    // Typing in the search field must not fill the browser's history.
    setSearchParams(next, { replace: name === 'q' });
  };
  const clearAll = (): void => {
    const next = new URLSearchParams(searchParams);
    for (const name of FILTER_PARAMS) next.delete(name);
    setSearchParams(next);
  };

  const campaigns = new Map<string, string>();
  const brands = new Map<string, string>();
  const platforms = new Set<Platform>();
  for (const post of posts) {
    if (post.campaignId !== null && post.campaignName !== null) {
      campaigns.set(post.campaignId, post.campaignName);
    }
    brands.set(post.brandId, post.brandName);
    for (const variant of post.variants) platforms.add(variant.platform);
  }
  const platformOptions = PLATFORMS.filter((platform) => platforms.has(platform));
  const brandOptions = [...brands].sort((a, b) => a[1].localeCompare(b[1]));
  const query = searchParams.get('q') ?? '';
  const rawCampaign = searchParams.get('campaign') ?? '';
  const rawPlatform = searchParams.get('platform') ?? '';
  const rawBrand = searchParams.get('brand') ?? '';
  const rawApproval = searchParams.get('approval') ?? '';
  const localFilters: LocalFilters = {
    campaign: rawCampaign === NO_CAMPAIGN || campaigns.has(rawCampaign) ? rawCampaign : '',
    approval: APPROVAL_STATES.find((value) => value === rawApproval) ?? '',
    platform: platformOptions.find((value) => value === rawPlatform) ?? '',
    brand: brands.has(rawBrand) && brands.size > 1 ? rawBrand : '',
    query,
  };
  const anySet =
    filter !== undefined ||
    localFilters.query.trim() !== '' ||
    localFilters.campaign !== '' ||
    localFilters.approval !== '' ||
    localFilters.platform !== '' ||
    localFilters.brand !== '';
  const hasPosts = current?.status === 'ready' && posts.length > 0;
  const shown = filterPosts(posts, localFilters);

  return (
    <>
      <h1>Posts</h1>
      <VentureNote />
      <div className="list-filters" role="group" aria-label="Filter posts">
        <div className="calendar-filter">
          <label htmlFor={ids.search}>Search posts</label>
          <input
            id={ids.search}
            type="search"
            value={query}
            onChange={(event) => change('q', event.target.value)}
          />
        </div>
        <div className="calendar-filter">
          <label htmlFor={ids.show}>Show</label>
          <select
            id={ids.show}
            value={filter ?? ''}
            onChange={(event) => change('filter', event.target.value)}
          >
            <option value="">All posts</option>
            {POST_LIST_FILTERS.map((value) => (
              <option key={value} value={value}>
                {POST_FILTER_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        {hasPosts && (
          <>
            <div className="calendar-filter">
              <label htmlFor={ids.platform}>Platform</label>
              <select
                id={ids.platform}
                value={localFilters.platform}
                onChange={(event) => change('platform', event.target.value)}
              >
                <option value="">All platforms</option>
                {platformOptions.map((platform) => (
                  <option key={platform} value={platform}>
                    {PLATFORM_RULES[platform].label}
                  </option>
                ))}
              </select>
            </div>
            {brandOptions.length > 1 && (
              <div className="calendar-filter">
                <label htmlFor={ids.brand}>Brand</label>
                <select
                  id={ids.brand}
                  value={localFilters.brand}
                  onChange={(event) => change('brand', event.target.value)}
                >
                  <option value="">All brands</option>
                  {brandOptions.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="calendar-filter">
              <label htmlFor={ids.campaign}>Campaign</label>
              <select
                id={ids.campaign}
                value={localFilters.campaign}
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
              <label htmlFor={ids.approval}>Approval</label>
              <select
                id={ids.approval}
                value={localFilters.approval}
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
          </>
        )}
        <div className="calendar-filter">
          <label className="check" htmlFor={ids.past}>
            <input
              id={ids.past}
              type="checkbox"
              checked={includePast}
              onChange={(event) => change(PAST_PARAM, event.target.checked ? '1' : '')}
            />
            <span>Show past posts</span>
          </label>
        </div>
      </div>
      {current?.status === 'ready' && hiddenPast > 0 && (
        <p className="meta" role="status">
          {hiddenPast === 1
            ? '1 past post is hidden: it was posted by hand outside the app, before today.'
            : `${hiddenPast} past posts are hidden: they were posted by hand outside the app, before today.`}{' '}
          <button type="button" onClick={() => change(PAST_PARAM, '1')}>
            Show past posts
          </button>
        </p>
      )}
      {current === undefined && <p role="status">Loading posts.</p>}
      {current?.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {current.error.message}
        </p>
      )}
      {current?.status === 'ready' && posts.length === 0 && hiddenPast === 0 && (
        <div className="empty">
          <p>
            {filter === undefined
              ? venture === undefined
                ? 'There are no posts yet.'
                : `${venture.name} has no posts yet.`
              : `${NOTHING_FOUND[filter]} in ${venture === undefined ? 'any venture' : venture.name}.`}
          </p>
          {filter !== undefined && (
            <button type="button" onClick={() => change('filter', '')}>
              Show all posts
            </button>
          )}
        </div>
      )}
      {hasPosts && (
        <>
          <p className="list-count">
            <span role="status">
              {shown.length === 0
                ? 'No posts match these filters.'
                : shown.length === 1
                  ? '1 post'
                  : `${shown.length} posts`}
            </span>
            {anySet && (
              <button type="button" onClick={clearAll}>
                Clear filters
              </button>
            )}
          </p>
          {shown.length > 0 && (
            <ul className="post-list">
              {shown.map((post) => (
                <PostItem key={post.id} post={post} showVenture={venture === undefined} />
              ))}
            </ul>
          )}
        </>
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
  const cover = post.media[0];
  return (
    <li className="post-item">
      {post.video !== null && <VideoCover video={post.video} title={title} />}
      {cover !== undefined &&
        (imageFailed ? (
          <ImageLoadFailure announce={false} />
        ) : (
          <img
            className="thumbnail"
            src={cover.url}
            alt={`Image for ${title}`}
            width={cover.width}
            height={cover.height}
            onError={() => setImageFailed(true)}
          />
        ))}
      <div className="post-body">
        <p className="item-name">
          <Link to={`/posts/${encodeURIComponent(post.id)}`}>{title}</Link>
          {post.kind === 'trend' && (
            <>
              {' '}
              <span className="post-kind-tag">Trend</span>
            </>
          )}
        </p>
        {post.kind === 'trend' && (
          <p className="meta">
            Posted by hand from <Link to="/trends">Trends</Link>.
          </p>
        )}
        <p className="meta">
          {showVenture && <>Venture: {post.workspaceName} · </>}
          Brand: {post.brandName}
          {post.campaignName !== null && <> · Campaign: {post.campaignName}</>}
        </p>
        {(post.postCode !== null || post.format !== null || post.effectiveFormat !== 'text') && (
          <p className="meta">
            {post.postCode !== null && <>Code: {post.postCode} · </>}
            Format: {POST_FORMAT_LABELS[post.effectiveFormat]}
            {post.media.length >= 2 && <> · {post.media.length} images</>}
            {post.video !== null && (
              <>
                {' · '}
                <span className="video-marker">{videoMarkerText(post.video)}</span>
              </>
            )}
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
                  <StatusChip
                    status={variant.status}
                    {...(variant.handledOutside
                      ? { label: handledOutsideLabel(variant.publishedAt) }
                      : {})}
                  />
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
    variant.handledOutside
      ? handledOutsideLabel(variant.publishedAt)
      : VARIANT_STATUS_LABELS[variant.status],
  ];
  const instant = variant.publishedAt ?? variant.scheduledAt ?? variant.plannedAt;
  if (instant !== null) {
    parts.push(
      `${variant.status === 'draft' && variant.plannedAt === instant ? 'planned ' : ''}${formatInZone(instant, timeZone)}`,
    );
  }
  return parts.join(', ');
}
