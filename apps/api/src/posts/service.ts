import { and, asc, desc, eq, exists, isNull, lte, ne, not, or, sql } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import {
  LOCKED_VARIANT_STATUSES,
  MANUAL_PLATFORMS,
  PUBLISHABLE_NOW_STATUSES,
  canPostByHand,
  effectivePostFormat,
  isHeldForApproval,
  platformUrlProblem,
  requestedMediaIds,
  postListFilterStatus,
  startOfZonedDay,
  trendSwitchProblem,
  utcToZonedDate,
  variantRemoval,
} from '@sp/contracts';
import type {
  DraftMessage,
  DraftSource,
  PostDraftDto,
  ApprovalState,
  ErrorBody,
  PostKind,
  Platform,
  PlanCalendar,
  PostDto,
  PostListFilter,
  PostListItemDto,
  PublishPostNowAccountDto,
  ReadyToPostImageDto,
  ReadyToPostItemDto,
  ReadyToPostVideoDto,
  SavePostRequest,
  TiktokPostSettings,
  YoutubePostSettings,
  VariantDto,
} from '@sp/contracts';
import { linkSelection, variantIsManual, variantModeOf } from '../accounts/publish-mode.js';
import type { Database, MediaAsset, Post, PublicationVariant, Transaction } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, invalid, isUniqueViolation } from '../http/errors.js';
import { toMediaDto } from '../media/routes.js';
import {
  assetProblem,
  findWorkspaceAssets,
  loadPostContent,
  loadPostMedia,
  loadPostVideos,
  postMediaIds,
  postVideoIds,
  setPostMedia,
  setPostVideo,
} from '../media/post-media.js';
import { toVideoDto } from '../media/video-uploads.js';
import { variantProblems } from './problems.js';
import type { MediaStorage } from '../media/storage.js';
import type { WorkspaceScope } from '../overview/scope.js';
import {
  loadPlanCalendar,
  plannedDayOf,
  recalculateCalculatedTimes,
  recalculatePostTimes,
} from '../schedule/service.js';

const { posts, publicationVariants, socialAccounts, brands, workspaces, campaigns, users, drafts } =
  schema;

/** What a post shows of the draft it was built from. Null for a post with no draft. */
function draftSummary(
  draft:
    { id: string; key: string; sources: DraftSource[]; resultMessages: DraftMessage[] } | undefined,
): PostDraftDto | null {
  return draft === undefined
    ? null
    : {
        id: draft.id,
        key: draft.key,
        sources: draft.sources,
        resultMessages: draft.resultMessages,
      };
}

type Fields = NonNullable<ErrorBody['error']['fields']>;
type FieldList = Array<Fields[number]>;

/**
 * A variant that is publishing or published is locked. So is one whose platform is still
 * processing a video it was handed (`processingStartedAt`): changing or re-sending it could post
 * the video twice.
 */
const isLocked = (variant: PublicationVariant): boolean =>
  LOCKED_VARIANT_STATUSES.includes(variant.status) || variant.processingStartedAt !== null;

/** Marked as posted by the owner: a post the app published itself has the platform's ID. */
export const isPostedByHand = (variant: PublicationVariant): boolean =>
  variant.status === 'published' && !variant.handledOutside && variant.externalPostId === null;

/** Values that forget everything about earlier publishing attempts. */
export const FRESH_ATTEMPT = {
  failureReason: null,
  failureKind: null,
  attemptCount: 0,
  nextAttemptAt: null,
  publishStartedAt: null,
  processingStartedAt: null,
  providerCheckpoint: null,
  /** What the platform said about an earlier publication (YouTube's read-back) no longer applies. */
  publishNote: null,
} as const;

// ---------- Reading ----------

/** Builds full post DTOs, in the order the posts are given. */
export function toPostDtos(db: Database, storage: MediaStorage, rows: readonly Post[]): PostDto[] {
  if (rows.length === 0) return [];
  const postIds = rows.map((post) => post.id);
  const brandIds = [...new Set(rows.map((post) => post.brandId))];

  const variantRows = db
    .select({
      variant: publicationVariants,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
      ...linkSelection,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .where(inList(publicationVariants.postId, postIds))
    .orderBy(socialAccounts.platform, socialAccounts.handle)
    .all();
  const brandRows = db
    .select({ id: brands.id, name: brands.name })
    .from(brands)
    .where(inList(brands.id, brandIds))
    .all();
  const mediaByPost = loadPostMedia(db, postIds);
  const videoByPost = loadPostVideos(db, postIds);

  const campaignIds = [
    ...new Set(rows.map((post) => post.campaignId).filter((id): id is string => id !== null)),
  ];
  const campaignNames = new Map(
    (campaignIds.length === 0
      ? []
      : db
          .select({ id: campaigns.id, name: campaigns.name })
          .from(campaigns)
          .where(inList(campaigns.id, campaignIds))
          .all()
    ).map((campaign) => [campaign.id, campaign.name]),
  );
  const deciderIds = [
    ...new Set(
      rows.map((post) => post.approvalDecidedBy).filter((id): id is string => id !== null),
    ),
  ];
  const deciderNames = new Map(
    (deciderIds.length === 0
      ? []
      : db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inList(users.id, deciderIds))
          .all()
    ).map((user) => [user.id, user.name]),
  );
  const calendarByWorkspace = new Map<string, PlanCalendar | null>();
  for (const workspaceId of new Set(rows.map((post) => post.workspaceId))) {
    calendarByWorkspace.set(workspaceId, loadPlanCalendar(db, workspaceId));
  }
  const formats = new Map(rows.map((post) => [post.id, post.format]));
  const trendPosts = new Set(rows.filter((post) => post.kind === 'trend').map((post) => post.id));
  const draftByPost = new Map(
    db
      .select({
        id: drafts.id,
        key: drafts.key,
        sources: drafts.sources,
        resultMessages: drafts.resultMessages,
        postId: drafts.postId,
      })
      .from(drafts)
      .where(
        inList(
          drafts.postId,
          rows.map((post) => post.id),
        ),
      )
      .all()
      .map((draft) => [draft.postId, draft]),
  );

  const brandNames = new Map(brandRows.map((brand) => [brand.id, brand.name]));
  const variants = new Map<string, VariantDto[]>();
  for (const { variant, platform, handle, ...link } of variantRows) {
    const list = variants.get(variant.postId) ?? [];
    const mode = variantModeOf(
      { platform, ...link },
      formats.get(variant.postId) ?? null,
      mediaByPost.get(variant.postId)?.length ?? 0,
      variant.externalPostId,
      videoByPost.has(variant.postId),
      variant.handledOutside,
      trendPosts.has(variant.postId),
    );
    list.push({
      id: variant.id,
      socialAccountId: variant.socialAccountId,
      platform,
      handle,
      publishMode: mode,
      caption: variant.caption,
      status: variant.status,
      scheduledAt: variant.scheduledAt?.toISOString() ?? null,
      plannedAt: variant.plannedAt?.toISOString() ?? null,
      plannedAtSource: variant.plannedAtSource,
      publishedAt: variant.publishedAt?.toISOString() ?? null,
      deletedAt: variant.deletedAt?.toISOString() ?? null,
      externalPostId: variant.externalPostId,
      externalUrl: variant.externalUrl,
      removal: variantRemoval(platform, mode, variant.externalPostId),
      failureReason: variant.failureReason,
      failureKind: variant.failureKind,
      tiktok: variant.tiktokSettings ?? null,
      handledOutside: variant.handledOutside,
      youtube: variant.youtubeSettings ?? null,
      publishNote: variant.publishNote,
    });
    variants.set(variant.postId, list);
  }

  return rows.map((post) => {
    const assets = mediaByPost.get(post.id) ?? [];
    const stored = videoByPost.get(post.id);
    const calendar = calendarByWorkspace.get(post.workspaceId) ?? null;
    return {
      id: post.id,
      workspaceId: post.workspaceId,
      brandId: post.brandId,
      brandName: brandNames.get(post.brandId) ?? '',
      title: post.title,
      media: assets.map((asset) => toMediaDto(asset, storage)),
      video: stored === undefined ? null : toVideoDto(stored.video, stored.cover),
      variants: variants.get(post.id) ?? [],
      campaignId: post.campaignId,
      campaignName: post.campaignId === null ? null : (campaignNames.get(post.campaignId) ?? null),
      postCode: post.postCode,
      pillar: post.pillar,
      format: post.format,
      effectiveFormat: effectivePostFormat(post.format, assets.length, stored !== undefined),
      checkNotes: post.checkNotes,
      link: post.link,
      plannedWeek: post.plannedWeek,
      plannedWeekday: post.plannedWeekday,
      plannedDate: post.plannedDate,
      plannedOn: plannedDayOf(post, calendar),
      approvalState: post.approvalState,
      approvalDecidedByName:
        post.approvalDecidedBy === null ? null : (deciderNames.get(post.approvalDecidedBy) ?? null),
      approvalDecidedAt: post.approvalDecidedAt?.toISOString() ?? null,
      approvalNote: post.approvalNote,
      deletionRequestedAt: post.deletionRequestedAt?.toISOString() ?? null,
      source: post.source,
      importRef: post.importRef,
      draft: draftSummary(draftByPost.get(post.id)),
      lastImportedAt: post.lastImportedAt?.toISOString() ?? null,
      kind: post.kind,
      trendSound: post.trendSound,
      trendUseBy: post.trendUseBy,
      createdAt: post.createdAt.toISOString(),
      updatedAt: post.updatedAt.toISOString(),
    };
  });
}

const LIST_LIMIT = 200;

export function listPosts(db: Database, storage: MediaStorage, workspaceId: string): PostDto[] {
  const rows = db
    .select()
    .from(posts)
    .where(eq(posts.workspaceId, workspaceId))
    .orderBy(desc(posts.createdAt), desc(posts.id))
    .limit(LIST_LIMIT)
    .all();
  return toPostDtos(db, storage, rows);
}

/** The most posts one list across workspaces returns. */
const ACROSS_WORKSPACES_LIMIT = 500;

/**
 * The condition "this post has an account that matches the filter". `failed` leaves out the
 * unknown results, and a failure with no kind counts as failed.
 */
export function variantMatchesFilter(filter: PostListFilter) {
  const status = postListFilterStatus(filter);
  const kind = publicationVariants.failureKind;
  let failure;
  if (filter === 'failed') failure = or(isNull(kind), ne(kind, 'uncertain'));
  else if (filter === 'unknown_result') failure = eq(kind, 'uncertain');
  return and(eq(publicationVariants.status, status), failure);
}

/**
 * "Past" posts: every account was recorded as handled outside the app, and the latest of their
 * times is before `threshold` (the start of today in the workspace). They are history, listed
 * only when asked for.
 */
function isPastRecord(threshold: Date) {
  const own = sql`${publicationVariants.postId} = ${posts.id}`;
  return sql`(exists (select 1 from ${publicationVariants} where ${own})
    and not exists (select 1 from ${publicationVariants} where ${own} and ${publicationVariants.handledOutside} = 0)
    and (select max(${publicationVariants.publishedAt}) from ${publicationVariants} where ${own}) < ${threshold.getTime()})`;
}

/**
 * Posts in the given workspaces, newest created first, as the per-workspace list builds them.
 * Each workspace is capped as `listPosts` caps it, then the whole answer is capped. Past posts
 * (see `isPastRecord`) are left out unless `includePast`, and counted in `hiddenPast`, so they
 * never use up the cap.
 */
export function listPostsInScope(
  db: Database,
  storage: MediaStorage,
  scope: WorkspaceScope,
  filter: PostListFilter | undefined,
  options: { readonly includePast?: boolean; readonly now?: Date } = {},
): { readonly posts: PostListItemDto[]; readonly hiddenPast: number } {
  const now = options.now ?? new Date();
  const rows: Post[] = [];
  let hiddenPast = 0;
  for (const workspace of scope.workspaces) {
    const workspaceId = workspace.id;
    const threshold = startOfZonedDay(utcToZonedDate(now, workspace.timezone), workspace.timezone);
    const matching = and(
      eq(posts.workspaceId, workspaceId),
      filter === undefined
        ? undefined
        : exists(
            db
              .select({ one: sql`1` })
              .from(publicationVariants)
              .where(and(eq(publicationVariants.postId, posts.id), variantMatchesFilter(filter))),
          ),
    );
    if (options.includePast !== true) {
      hiddenPast += db
        .select({ id: posts.id })
        .from(posts)
        .where(and(matching, isPastRecord(threshold)))
        .all().length;
    }
    rows.push(
      ...db
        .select()
        .from(posts)
        .where(
          and(matching, options.includePast === true ? undefined : not(isPastRecord(threshold))),
        )
        .orderBy(desc(posts.createdAt), desc(posts.id))
        .limit(LIST_LIMIT)
        .all(),
    );
  }
  rows.sort(
    (a, b) =>
      b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
  const page = rows.slice(0, ACROSS_WORKSPACES_LIMIT);
  const timezones = new Map(
    scope.workspaces.map((workspace) => [workspace.id, workspace.timezone]),
  );
  return {
    hiddenPast,
    posts: toPostDtos(db, storage, page).map((dto, index) => {
      const workspaceId = page[index]?.workspaceId ?? '';
      return {
        ...dto,
        workspaceName: scope.names.get(workspaceId) ?? '',
        workspaceTimezone: timezones.get(workspaceId) ?? 'Europe/London',
      };
    }),
  };
}

export function findPost(db: Database, postId: string): Post | undefined {
  return db.select().from(posts).where(eq(posts.id, postId)).get();
}

export function getPostDto(db: Database, storage: MediaStorage, post: Post): PostDto {
  const dto = toPostDtos(db, storage, [post])[0];
  if (dto === undefined) throw new Error('Post vanished while being read');
  return dto;
}

// ---------- Writing ----------

export interface SaveContext {
  /** An import: an account the owner posted by hand is a record, and does not lock the post. */
  readonly byHandIsRecord?: boolean;
  readonly workspaceId: string;
  /** Who made the change. Null for an import, which has no signed-in user. */
  readonly userId: string | null;
  /** The post being replaced, or undefined to create one. */
  readonly existing?: Post | undefined;
  readonly now?: Date;
}

/**
 * Creates a post, or replaces an existing one and its list of variants.
 *
 * Everything the request refers to (brand, image, accounts) must belong to the workspace
 * the caller was checked against, so a request cannot reach into another workspace by ID.
 * A variant with a time is scheduled and must be publishable; one without is a draft.
 * A post may have no variants at all: that is a draft not yet aimed at any account.
 * Variants that are being published, or have been, cannot be changed or removed.
 *
 * The transaction is synchronous, and the Durable Object runs one piece of synchronous
 * code at a time, so nothing else can change a variant between the checks and the writes.
 */
export function savePost(db: Database, body: SavePostRequest, context: SaveContext): Post {
  return db.transaction((tx) => savePostIn(tx, body, context));
}

/**
 * `savePost` inside a transaction the caller already has open, so the import API can create a
 * campaign and save the post as one change.
 */
export function savePostIn(tx: Transaction, body: SavePostRequest, context: SaveContext): Post {
  const { workspaceId, existing } = context;
  const now = context.now ?? new Date();

  // --- The brand ---
  if (existing !== undefined && body.brandId !== existing.brandId) {
    throw invalid([{ path: 'brandId', message: 'The brand of a post cannot be changed.' }]);
  }
  const brandRow = tx
    .select({ id: brands.id })
    .from(brands)
    .where(and(eq(brands.id, body.brandId), eq(brands.workspaceId, workspaceId)))
    .get();
  if (brandRow === undefined) {
    throw invalid([{ path: 'brandId', message: 'That brand is not in this workspace.' }]);
  }
  const workspaceRow = tx
    .select({ organisationId: workspaces.organisationId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  if (workspaceRow === undefined) throw invalid([{ path: 'brandId', message: 'No workspace.' }]);

  // --- The details: what the request leaves out, the post keeps ---
  const details = {
    campaignId: body.campaignId === undefined ? (existing?.campaignId ?? null) : body.campaignId,
    postCode: body.postCode === undefined ? (existing?.postCode ?? null) : body.postCode,
    pillar: body.pillar ?? existing?.pillar ?? '',
    format: body.format === undefined ? (existing?.format ?? null) : body.format,
    checkNotes: body.checkNotes ?? existing?.checkNotes ?? '',
    link: body.link === undefined ? (existing?.link ?? null) : body.link,
    plannedWeek:
      body.plannedWeek === undefined ? (existing?.plannedWeek ?? null) : body.plannedWeek,
    plannedWeekday:
      body.plannedWeekday === undefined ? (existing?.plannedWeekday ?? null) : body.plannedWeekday,
    plannedDate:
      body.plannedDate === undefined ? (existing?.plannedDate ?? null) : body.plannedDate,
  };
  // A request that sets one way of planning replaces the other, so changing from a week to a
  // fixed date (or back) does not need the old one cleared first.
  if (body.plannedDate != null && body.plannedWeek === undefined) {
    details.plannedWeek = null;
    details.plannedWeekday = null;
  }
  if (body.plannedWeek != null && body.plannedDate === undefined) details.plannedDate = null;
  if ((details.plannedWeek === null) !== (details.plannedWeekday === null)) {
    throw invalid([
      { path: 'plannedWeek', message: 'Give both the week and the weekday, or neither.' },
    ]);
  }
  if (details.plannedDate !== null && details.plannedWeek !== null) {
    throw invalid([
      { path: 'plannedDate', message: 'Use a week and weekday, or a fixed date, not both.' },
    ]);
  }
  if (details.campaignId !== null) {
    const campaign = tx
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(
        and(
          eq(campaigns.id, details.campaignId),
          eq(campaigns.workspaceId, workspaceId),
          eq(campaigns.brandId, body.brandId),
        ),
      )
      .get();
    if (campaign === undefined) {
      throw invalid([
        { path: 'campaignId', message: 'That campaign is not in this workspace and brand.' },
      ]);
    }
  }
  if (details.postCode !== null) {
    const taken = tx
      .select({ id: posts.id })
      .from(posts)
      .where(
        and(
          eq(posts.organisationId, workspaceRow.organisationId),
          sql`lower(${posts.postCode}) = lower(${details.postCode})`,
          existing === undefined ? undefined : ne(posts.id, existing.id),
        ),
      )
      .get();
    if (taken !== undefined) {
      throw invalid([{ path: 'postCode', message: 'Another post already uses that code.' }]);
    }
    // A code kept by a post that already has it is not checked again, only a new or changed one.
    const changed =
      existing === undefined ||
      existing.postCode === null ||
      existing.postCode.toLowerCase() !== details.postCode.toLowerCase();
    const external = changed
      ? tx
          .select({ id: schema.externalPosts.id })
          .from(schema.externalPosts)
          .where(
            and(
              eq(schema.externalPosts.organisationId, workspaceRow.organisationId),
              sql`lower(${schema.externalPosts.key}) = lower(${details.postCode})`,
            ),
          )
          .get()
      : undefined;
    if (external !== undefined) {
      throw invalid([
        {
          path: 'postCode',
          message: 'An external post (one handled outside the app) already uses that code.',
        },
      ]);
    }
  }

  // --- Kind: a trend is posted by hand from the Trends page, never approved or scheduled ---
  const kindBefore: PostKind = existing?.kind ?? 'standard';
  const kind: PostKind = body.kind ?? kindBefore;
  const trend = kind === 'trend';
  const becomesTrend = trend && existing !== undefined && kindBefore !== 'trend';
  const leavesTrend = !trend && kindBefore === 'trend';
  const trendDetails = {
    trendSound: body.trendSound === undefined ? (existing?.trendSound ?? null) : body.trendSound,
    trendUseBy: body.trendUseBy === undefined ? (existing?.trendUseBy ?? null) : body.trendUseBy,
  };

  // --- Approval ---
  const before: ApprovalState = existing?.approvalState ?? 'not_needed';
  // A trend needs no approval. A trend made a normal post again waits for approval.
  const approvalState: ApprovalState = trend
    ? 'not_needed'
    : leavesTrend
      ? 'awaiting_approval'
      : body.holdForApproval === true
        ? 'awaiting_approval'
        : body.holdForApproval === false
          ? isHeldForApproval(before)
            ? 'not_needed'
            : before
          : before;
  const held = isHeldForApproval(approvalState);
  const decisionKept = approvalState === before && (before === 'approved' || before === 'rejected');

  // --- What the post holds: its images in order, or one video with a cover ---
  const mediaIds = requestedMediaIds(body);
  const videoId = body.videoAssetId ?? null;
  if (videoId !== null && mediaIds.length > 0) {
    throw invalid([
      {
        path: 'videoAssetId',
        message: 'A post has images or a video, not both. Remove the images or the video.',
      },
    ]);
  }
  const storedVideo = existing === undefined ? null : postVideoIds(tx, existing.id);
  const wantedCoverId = body.coverMediaAssetId === undefined ? null : body.coverMediaAssetId;
  const assets = findWorkspaceAssets(tx, workspaceId, [
    ...mediaIds,
    ...(videoId === null ? [] : [videoId]),
    ...(wantedCoverId === null ? [] : [wantedCoverId]),
  ]);
  const media: MediaAsset[] = [];
  mediaIds.forEach((mediaId, index) => {
    const asset = assets.get(mediaId);
    // The image path never takes a video: both live in the same table.
    const problem = assetProblem(asset, 'image');
    if (asset === undefined || problem !== null) {
      throw invalid([
        {
          path: body.mediaAssetIds === undefined ? 'mediaAssetId' : `mediaAssetIds.${index}`,
          message: problem ?? 'That image is not in this workspace.',
        },
      ]);
    }
    media.push(asset);
  });
  let video: MediaAsset | null = null;
  let cover: MediaAsset | null = null;
  if (videoId !== null) {
    video = assets.get(videoId) ?? null;
    const videoProblem = assetProblem(video ?? undefined, 'video');
    if (video === null || videoProblem !== null) {
      throw invalid([
        { path: 'videoAssetId', message: videoProblem ?? 'That video is not in this workspace.' },
      ]);
    }
    // No cover in the request: the post keeps the cover it has for this video, else the video's own.
    const coverId =
      body.coverMediaAssetId !== undefined
        ? body.coverMediaAssetId
        : storedVideo !== null && storedVideo.videoId === videoId
          ? storedVideo.coverId
          : video.coverMediaAssetId;
    if (coverId !== null) {
      cover =
        assets.get(coverId) ?? findWorkspaceAssets(tx, workspaceId, [coverId]).get(coverId) ?? null;
      const coverProblem = assetProblem(cover ?? undefined, 'image');
      if (cover === null || coverProblem !== null) {
        throw invalid([
          {
            path: 'coverMediaAssetId',
            message: coverProblem ?? 'That cover is not in this workspace.',
          },
        ]);
      }
    }
  }

  // --- The accounts ---
  // A post with no variants is a valid draft, so there may be no accounts to look up.
  const accountRows =
    body.variants.length === 0
      ? []
      : tx
          .select()
          .from(socialAccounts)
          .where(
            and(
              inList(
                socialAccounts.id,
                body.variants.map((variant) => variant.socialAccountId),
              ),
              eq(socialAccounts.workspaceId, workspaceId),
              eq(socialAccounts.brandId, body.brandId),
            ),
          )
          .all();
  const accounts = new Map(accountRows.map((account) => [account.id, account]));
  const unknownAccounts: FieldList = [];
  body.variants.forEach((variant, index) => {
    if (!accounts.has(variant.socialAccountId)) {
      unknownAccounts.push({
        path: `variants.${index}.socialAccountId`,
        message: 'That account does not belong to this brand.',
      });
    }
  });
  if (unknownAccounts.length > 0) throw invalid(unknownAccounts);

  // --- What is there now ---
  const current =
    existing === undefined
      ? []
      : tx
          .select()
          .from(publicationVariants)
          .where(eq(publicationVariants.postId, existing.id))
          .all();
  const currentByAccount = new Map(current.map((variant) => [variant.socialAccountId, variant]));
  const requested = new Set(body.variants.map((variant) => variant.socialAccountId));

  if (becomesTrend) {
    const problem = trendSwitchProblem(
      current.map((variant) => ({
        status: variant.status,
        externalPostId: variant.externalPostId,
        failureKind: variant.failureKind,
        processing: variant.processingStartedAt !== null,
      })),
    );
    if (problem !== null) throw conflict(problem);
  }
  if (
    leavesTrend &&
    current.some((variant) => variant.status === 'published' && !variant.handledOutside)
  ) {
    throw conflict(
      'Some accounts of this trend are marked as posted, so it cannot go back to approval. Undo them in Trends first, or keep it as a trend.',
    );
  }

  // An account recorded as handled outside the app does not stop the post's images changing or
  // the post being held for approval: nothing the app does can reach that account's post.
  // Nor, for an import, does one the owner posted by hand (decision 314).
  const hasLocked = current.some(
    (variant) =>
      isLocked(variant) &&
      !variant.handledOutside &&
      !(context.byHandIsRecord === true && isPostedByHand(variant)),
  );
  if (hasLocked && existing !== undefined) {
    const stored = postMediaIds(tx, existing.id);
    if (video !== null || storedVideo !== null) {
      if (
        video?.id !== storedVideo?.videoId ||
        (cover?.id ?? null) !== (storedVideo?.coverId ?? null)
      ) {
        throw conflict(
          'The video cannot be changed once the post has been published anywhere. That includes its cover, and replacing it with images.',
        );
      }
    } else if (
      stored.length !== mediaIds.length ||
      stored.some((id, index) => id !== mediaIds[index])
    ) {
      throw conflict(
        'The images cannot be changed once the post has been published anywhere. That includes adding, removing and reordering them.',
      );
    }
  }
  if (hasLocked && held && !isHeldForApproval(before)) {
    throw conflict(
      'This post has been published, or is being published, so it cannot be held for approval.',
    );
  }
  for (const variant of current) {
    if (isLocked(variant) && !requested.has(variant.socialAccountId)) {
      throw conflict('A published variant cannot be removed from its post.');
    }
  }

  // --- Check every variant before writing any ---
  const problems: FieldList = [];
  const writes: Array<{
    readonly socialAccountId: string;
    readonly caption: string;
    /** When a held post's variant is a draft, this is the time it is planned for. */
    readonly scheduledAt: Date | null;
    readonly plannedAt: Date | null;
    readonly plannedAtSource: 'calculated' | 'manual' | null;
    readonly currentId: string | undefined;
    /** Saved again with the same time: it stays ready to post instead of waiting a turn. */
    readonly keepReady: boolean;
    /**
     * The last attempt may have reached the platform. A save must not turn that into a fresh
     * schedule, which would publish again without anyone checking. Only the caption is saved;
     * the way forward is "Try again" with its confirmation.
     */
    readonly keepUncertain: boolean;
    /** TikTok accounts only: what was chosen for the post. Null for every other account. */
    readonly tiktokSettings: TiktokPostSettings | null;
    /** YouTube accounts only: what was chosen for the video. Null for every other account. */
    readonly youtubeSettings: YoutubePostSettings | null;
  }> = [];

  body.variants.forEach((variant, index) => {
    const account = accounts.get(variant.socialAccountId);
    if (account === undefined) return;
    const previous = currentByAccount.get(variant.socialAccountId);
    // TikTok's settings are only ever kept for a TikTok account. Leaving them out of the request
    // keeps what the variant has, and null clears them.
    const tiktokSettings =
      account.platform !== 'tiktok'
        ? null
        : variant.tiktok === undefined
          ? (previous?.tiktokSettings ?? null)
          : variant.tiktok;
    const youtubeSettings =
      account.platform !== 'youtube'
        ? null
        : variant.youtube === undefined
          ? (previous?.youtubeSettings ?? null)
          : variant.youtube;
    // A trend is never given a time: any time sent is ignored.
    const scheduledAt =
      trend || variant.scheduledAt === null ? null : new Date(variant.scheduledAt);
    const sameTime =
      trend || (previous?.scheduledAt?.getTime() ?? null) === (scheduledAt?.getTime() ?? null);

    if (previous !== undefined && isLocked(previous)) {
      if (variant.caption !== previous.caption || !sameTime) {
        throw conflict('A variant that is publishing or published cannot be changed.');
      }
      return;
    }
    // A deleted variant is a record of what was published. It is not rescheduled: remove it
    // from the post, save, and add the account again to post to it anew.
    if (previous?.status === 'deleted') {
      if (variant.caption !== previous.caption || !sameTime) {
        throw conflict(
          'A deleted post cannot be changed. Remove the account from this post, save, then add it again to post to it anew.',
        );
      }
      return;
    }

    const keepUncertain =
      !trend && previous?.status === 'failed' && previous.failureKind === 'uncertain';
    if (keepUncertain) {
      writes.push({
        socialAccountId: variant.socialAccountId,
        caption: variant.caption,
        scheduledAt: previous.scheduledAt,
        plannedAt: previous.plannedAt,
        plannedAtSource: previous.plannedAtSource,
        currentId: previous.id,
        keepReady: false,
        keepUncertain: true,
        tiktokSettings,
        youtubeSettings,
      });
      return;
    }

    if (held) {
      // Nothing is scheduled while a post waits for approval, so the checks that stop a
      // schedule (a time in the past, a platform rule) wait for approval too.
      const keepsCalculated =
        scheduledAt !== null &&
        previous?.plannedAtSource === 'calculated' &&
        previous.plannedAt?.getTime() === scheduledAt.getTime();
      writes.push({
        socialAccountId: variant.socialAccountId,
        caption: variant.caption,
        scheduledAt: null,
        plannedAt: scheduledAt,
        plannedAtSource: scheduledAt === null ? null : keepsCalculated ? 'calculated' : 'manual',
        currentId: previous?.id,
        keepReady: false,
        keepUncertain: false,
        tiktokSettings,
        youtubeSettings,
      });
      return;
    }

    if (scheduledAt !== null) {
      // A variant already scheduled for a time that has just passed is left alone;
      // any newly chosen time must be ahead.
      const unchangedSchedule =
        (previous?.status === 'scheduled' || previous?.status === 'ready_to_post') && sameTime;
      if (!unchangedSchedule && scheduledAt.getTime() <= now.getTime()) {
        problems.push({ path: `variants.${index}`, message: 'The time is in the past.' });
      }
      for (const message of variantProblems(
        tx,
        account,
        {
          caption: variant.caption,
          socialAccountId: account.id,
          tiktokSettings,
          youtubeSettings,
        },
        { images: media, video: video === null ? null : { video, cover } },
        details.format,
      )) {
        problems.push({ path: `variants.${index}`, message });
      }
    }
    writes.push({
      socialAccountId: variant.socialAccountId,
      caption: variant.caption,
      scheduledAt,
      plannedAt: null,
      plannedAtSource: null,
      currentId: previous?.id,
      keepReady: previous?.status === 'ready_to_post' && sameTime && scheduledAt !== null,
      keepUncertain: false,
      tiktokSettings,
      youtubeSettings,
    });
  });
  if (problems.length > 0) {
    throw new HttpError(
      422,
      'cannot_schedule',
      'Some variants cannot be scheduled yet. Fix them, or clear their time to save as drafts.',
      problems,
    );
  }

  // --- Write ---
  const postValues = {
    title: body.title,
    ...details,
    kind,
    ...trendDetails,
    approvalState,
    approvalDecidedBy: decisionKept ? (existing?.approvalDecidedBy ?? null) : null,
    approvalDecidedAt: decisionKept ? (existing?.approvalDecidedAt ?? null) : null,
    approvalNote: decisionKept ? (existing?.approvalNote ?? null) : null,
  };
  let post: Post | undefined;
  try {
    if (existing === undefined) {
      post = tx
        .insert(posts)
        .values({
          workspaceId,
          organisationId: workspaceRow.organisationId,
          brandId: body.brandId,
          createdBy: context.userId,
          ...postValues,
        })
        .returning()
        .get();
    } else {
      post = tx
        .update(posts)
        .set({
          ...postValues,
          organisationId: workspaceRow.organisationId,
          updatedAt: now,
        })
        .where(and(eq(posts.id, existing.id), eq(posts.workspaceId, workspaceId)))
        .returning()
        .get();
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw invalid([{ path: 'postCode', message: 'Another post already uses that code.' }]);
    }
    throw error;
  }
  if (post === undefined) throw new Error('Post write returned no row');
  if (video === null) setPostMedia(tx, post.id, mediaIds);
  else setPostVideo(tx, post.id, video.id, cover?.id ?? null);

  // Deleted variants are not locked, so leaving one out of the save removes it.
  const removed = current
    .filter((variant) => !isLocked(variant) && !requested.has(variant.socialAccountId))
    .map((variant) => variant.id);
  if (removed.length > 0) {
    tx.delete(publicationVariants).where(inList(publicationVariants.id, removed)).run();
  }

  for (const write of writes) {
    if (write.keepUncertain && write.currentId !== undefined) {
      tx.update(publicationVariants)
        .set({ caption: write.caption, updatedAt: now })
        .where(eq(publicationVariants.id, write.currentId))
        .run();
      continue;
    }
    const values = {
      caption: write.caption,
      scheduledAt: write.scheduledAt,
      tiktokSettings: write.tiktokSettings,
      youtubeSettings: write.youtubeSettings,
      plannedAt: write.plannedAt,
      plannedAtSource: write.plannedAtSource,
      awaitingWindow: false,
      status: write.keepReady
        ? ('ready_to_post' as const)
        : write.scheduledAt === null
          ? ('draft' as const)
          : ('scheduled' as const),
      // Saving again clears an earlier failure: the variant is a fresh draft or schedule.
      ...FRESH_ATTEMPT,
      updatedAt: now,
    };
    if (write.currentId === undefined) {
      tx.insert(publicationVariants)
        .values({
          workspaceId,
          postId: post.id,
          socialAccountId: write.socialAccountId,
          ...values,
        })
        .run();
    } else {
      tx.update(publicationVariants)
        .set(values)
        .where(eq(publicationVariants.id, write.currentId))
        .run();
    }
  }
  // A held post whose planned day changed gets its calculated times worked out again. Then any
  // account of a held post that has a planned day and no time gets one. No other time changes.
  if (held && existing !== undefined) {
    const calendar = loadPlanCalendar(tx, workspaceId);
    const dayChanged =
      plannedDayOf(existing, calendar) !== plannedDayOf(post, calendar) ||
      existing.plannedWeek !== post.plannedWeek ||
      existing.plannedWeekday !== post.plannedWeekday ||
      existing.plannedDate !== post.plannedDate;
    if (dayChanged) recalculatePostTimes(tx, post.id, now);
  }
  recalculateCalculatedTimes(tx, workspaceId, now);
  return post;
}

// ---------- Publishing actions ----------

/** Why the app does not publish a trend post itself. */
export const TREND_NOT_PUBLISHED =
  'This is a trend post. The app does not publish it: someone posts it by hand from Trends.';

export function findVariant(db: Database, variantId: string): PublicationVariant | undefined {
  return db.select().from(publicationVariants).where(eq(publicationVariants.id, variantId)).get();
}

/**
 * Why nothing may be published for a post in this approval state, or null when it may. A post
 * waiting for approval, or rejected, is held: its accounts stay drafts until it is approved.
 */
export function heldReasonOf(state: ApprovalState): string | null {
  if (state === 'awaiting_approval') {
    return 'This post is waiting for approval, so nothing can be published yet. Approve it first.';
  }
  if (state === 'rejected') {
    return 'This post was rejected, so nothing can be published. Reopen it for approval first.';
  }
  return null;
}

/**
 * Makes a variant due immediately. The scheduler publishes it; this only changes its state.
 *
 * A variant whose last attempt ended "uncertain" may already be on the platform, so it is
 * only sent again when the caller confirms they have checked that it is not.
 */
export function publishNow(
  db: Database,
  variantId: string,
  options: { readonly confirmNotPublished: boolean; readonly now?: Date },
): void {
  const now = options.now ?? new Date();
  db.transaction((tx) => {
    const row = tx
      .select({
        variant: publicationVariants,
        platform: socialAccounts.platform,
        ...linkSelection,
        format: posts.format,
        approvalState: posts.approvalState,
        kind: posts.kind,
      })
      .from(publicationVariants)
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .innerJoin(posts, eq(posts.id, publicationVariants.postId))
      .where(eq(publicationVariants.id, variantId))
      .get();
    if (row === undefined) throw new HttpError(404, 'not_found', 'Post not found.');
    if (row.kind === 'trend') throw conflict(TREND_NOT_PUBLISHED);
    const { variant } = row;
    if (variant.processingStartedAt !== null) {
      throw conflict('The platform is still processing this video. Wait for it to finish.');
    }
    const heldReason = heldReasonOf(row.approvalState);
    if (heldReason !== null) throw conflict(heldReason);

    if (!PUBLISHABLE_NOW_STATUSES.includes(variant.status)) {
      throw conflict(
        variant.status === 'published'
          ? 'This has already been published.'
          : variant.status === 'deleted'
            ? 'This has been deleted from the platform. Remove the account from the post and add it again to post to it anew.'
            : variant.status === 'ready_to_post'
              ? 'This is ready to be posted by hand.'
              : 'This is being published now.',
      );
    }
    if (variant.failureKind === 'uncertain' && !options.confirmNotPublished) {
      throw new HttpError(
        409,
        'confirmation_required',
        'The last attempt may have been published. Check the account first. If the post is not there, confirm that and try again.',
      );
    }
    const content = loadPostContent(tx, [variant.postId]).get(variant.postId);
    const problems = variantProblems(
      tx,
      row,
      variant,
      content ?? { images: [], video: null },
      row.format,
    );
    if (problems.length > 0) {
      throw new HttpError(
        422,
        'cannot_schedule',
        'This cannot be published yet.',
        problems.map((message) => ({ path: 'variant', message })),
      );
    }
    tx.update(publicationVariants)
      .set({ status: 'scheduled', scheduledAt: now, ...FRESH_ATTEMPT, updatedAt: now })
      .where(eq(publicationVariants.id, variant.id))
      .run();
  });
}

/**
 * Posts to every account of a post that can be posted now, in one transaction.
 *
 * - Automatic platforms: scheduled for now, as `publishNow` does. The scheduler publishes them.
 * - Platforms posted by hand: `ready_to_post` straight away. Their time is set to now.
 * - Left alone, with a reason: variants that are published, publishing, ready to post, already
 *   due, or whose last attempt was `uncertain` (those need the per-account confirmation), and
 *   variants with scheduling problems. One account being skipped never stops the others.
 *
 * Calling it again changes nothing, because everything it started is now skipped.
 */
export function publishPostNow(
  db: Database,
  postId: string,
  options: { readonly uncertainAccountIds?: readonly string[]; readonly now?: Date } = {},
): PublishPostNowAccountDto[] {
  const now = options.now ?? new Date();
  const uncertainBeforeSave = new Set(options.uncertainAccountIds ?? []);
  return db.transaction((tx) => {
    const rows = tx
      .select({
        variant: publicationVariants,
        platform: socialAccounts.platform,
        handle: socialAccounts.handle,
        ...linkSelection,
        format: posts.format,
        approvalState: posts.approvalState,
        kind: posts.kind,
      })
      .from(publicationVariants)
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .innerJoin(posts, eq(posts.id, publicationVariants.postId))
      .where(eq(publicationVariants.postId, postId))
      .orderBy(socialAccounts.platform, socialAccounts.handle)
      .all();
    const content = loadPostContent(tx, [postId]).get(postId) ?? { images: [], video: null };

    return rows.map(
      ({
        variant,
        platform,
        handle,
        format,
        approvalState,
        kind,
        ...link
      }): PublishPostNowAccountDto => {
        const base = {
          variantId: variant.id,
          socialAccountId: variant.socialAccountId,
          platform,
          handle,
        };
        const skip = (...reasons: string[]): PublishPostNowAccountDto => ({
          ...base,
          outcome: 'skipped',
          reasons,
        });

        if (kind === 'trend') return skip(TREND_NOT_PUBLISHED);
        const heldReason = heldReasonOf(approvalState);
        if (heldReason !== null) return skip(heldReason);
        switch (variant.status) {
          case 'published':
            return skip('This has already been published.');
          case 'publishing':
            return skip('This is being published now.');
          case 'deleted':
            return skip('This has been deleted from the platform.');
          case 'ready_to_post':
            return skip('This is already ready to be posted by hand.');
          default:
            break;
        }
        if (variant.processingStartedAt !== null) {
          return skip('The platform is still processing this video. Wait for it to finish.');
        }
        if (
          variant.failureKind === 'uncertain' ||
          uncertainBeforeSave.has(variant.socialAccountId)
        ) {
          return skip(
            'The last attempt may have been published. Check the account, then use Publish now for this account and confirm.',
          );
        }
        if (
          variant.status === 'scheduled' &&
          variant.scheduledAt !== null &&
          variant.scheduledAt.getTime() <= now.getTime()
        ) {
          return skip('This is already due and is being handled.');
        }
        const problems = variantProblems(tx, { platform, ...link }, variant, content, format);
        if (problems.length > 0) return skip(...problems);

        const manual =
          variantModeOf(
            { platform, ...link },
            format,
            content.images.length,
            null,
            content.video !== null,
          ) === 'manual';
        tx.update(publicationVariants)
          .set({
            status: manual ? 'ready_to_post' : 'scheduled',
            scheduledAt: now,
            ...FRESH_ATTEMPT,
            updatedAt: now,
          })
          .where(eq(publicationVariants.id, variant.id))
          .run();
        return { ...base, outcome: manual ? 'ready_to_post' : 'publishing', reasons: [] };
      },
    );
  });
}

/**
 * Stops a scheduled variant from being published, or takes a post that was to be made by
 * hand off the ready list. Only works while it has not started.
 */
export function cancelVariant(db: Database, variantId: string, now = new Date()): void {
  const cancelled = db
    .update(publicationVariants)
    .set({ status: 'cancelled', nextAttemptAt: null, updatedAt: now })
    .where(
      and(
        eq(publicationVariants.id, variantId),
        inList(publicationVariants.status, ['scheduled', 'ready_to_post']),
        // A video the platform is already processing may go public on its own.
        isNull(publicationVariants.processingStartedAt),
      ),
    )
    .returning({ id: publicationVariants.id })
    .all();
  if (cancelled.length === 0) {
    const processing = db
      .select({ id: publicationVariants.id })
      .from(publicationVariants)
      .where(
        and(
          eq(publicationVariants.id, variantId),
          sql`${publicationVariants.processingStartedAt} is not null`,
        ),
      )
      .get();
    if (processing !== undefined) {
      throw conflict(
        'The platform is already processing this video, so it cannot be cancelled. It will be published, or fail, within 30 minutes.',
      );
    }
    throw conflict('Only a scheduled post can be cancelled. This one is no longer scheduled.');
  }
}

// ---------- Posts made by hand ----------

/**
 * The platform of a variant's account, or a 404 if the variant is gone. Throws a conflict when
 * the variant is one the app publishes itself: an account on a platform that is never posted by
 * hand, and a post whose format is one the app can send.
 */
function platformPostedByHand(
  db: Database,
  variantId: string,
): { readonly platform: Platform; readonly trend: boolean } {
  const row = db
    .select({
      platform: socialAccounts.platform,
      ...linkSelection,
      format: posts.format,
      kind: posts.kind,
      postId: posts.id,
      externalPostId: publicationVariants.externalPostId,
      handledOutside: publicationVariants.handledOutside,
    })
    .from(publicationVariants)
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .innerJoin(posts, eq(posts.id, publicationVariants.postId))
    .where(eq(publicationVariants.id, variantId))
    .get();
  if (row === undefined) throw new HttpError(404, 'not_found', 'Post not found.');
  const imageCount = postMediaIds(db, row.postId).length;
  const hasVideo = postVideoIds(db, row.postId) !== null;
  // Instagram is never posted by hand, except for a video format with no video stored, a
  // carousel with no images to send, or a post the platform's provider cannot send.
  // A Facebook account can be, even if it has been linked to a Page since the post became ready.
  const trend = row.kind === 'trend';
  const byHand =
    variantModeOf(
      row,
      row.format,
      imageCount,
      row.externalPostId,
      hasVideo,
      row.handledOutside,
      trend,
    ) === 'manual';
  if (!canPostByHand(row.platform) && !byHand) {
    throw conflict('This account is published to by the app, not by hand.');
  }
  return { platform: row.platform, trend };
}

/**
 * Records that a person has posted a ready-to-post variant on the platform by hand, or an
 * account of a trend post (which is a draft until then: it never has a time). The address of the
 * post is optional. One guarded update, so a second click changes nothing.
 */
export function markPosted(
  db: Database,
  variantId: string,
  options: { readonly postUrl: string | null; readonly now?: Date },
): void {
  const now = options.now ?? new Date();
  const { platform, trend } = platformPostedByHand(db, variantId);
  if (options.postUrl !== null) {
    const problem = platformUrlProblem(platform, options.postUrl);
    if (problem !== null) throw invalid([{ path: 'postUrl', message: problem }]);
  }
  const changed = db
    .update(publicationVariants)
    .set({
      status: 'published',
      publishedAt: now,
      externalUrl: options.postUrl,
      externalPostId: null,
      publishNote: null,
      failureKind: null,
      failureReason: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(publicationVariants.id, variantId),
        trend
          ? inList(publicationVariants.status, ['draft', 'ready_to_post'])
          : inList(publicationVariants.status, ['ready_to_post', 'scheduled']),
      ),
    )
    .returning({ id: publicationVariants.id })
    .all();
  if (changed.length === 0) {
    throw conflict('This is not waiting to be posted. It may already be marked as posted.');
  }
}

/**
 * Puts a variant marked as posted by mistake back on the ready-to-post list. For a trend post it
 * goes back to waiting in Trends, as a draft with no time; that includes an account recorded as
 * handled outside the app, and the post stays a trend that needs no approval.
 */
export function undoPosted(db: Database, variantId: string, now = new Date()): void {
  const { trend } = platformPostedByHand(db, variantId);
  const handled = db
    .select({
      handledOutside: publicationVariants.handledOutside,
      scheduledAt: publicationVariants.scheduledAt,
    })
    .from(publicationVariants)
    .where(eq(publicationVariants.id, variantId))
    .get();
  if (handled?.handledOutside === true && !trend) {
    undoHandledOutside(db, variantId, now);
    return;
  }
  // Posted ahead of its time: it goes back to waiting for that time.
  const early = handled?.scheduledAt != null && handled.scheduledAt.getTime() > now.getTime();
  const changed = db
    .update(publicationVariants)
    .set({
      status: trend ? 'draft' : early ? 'scheduled' : 'ready_to_post',
      ...(trend ? { handledOutside: false, scheduledAt: null, plannedAt: null } : {}),
      publishedAt: null,
      externalUrl: null,
      externalPostId: null,
      publishNote: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(publicationVariants.id, variantId),
        eq(publicationVariants.status, 'published'),
        // A post the app published itself has the platform's ID. It was not posted by hand.
        isNull(publicationVariants.externalPostId),
      ),
    )
    .returning({ id: publicationVariants.id })
    .all();
  if (changed.length === 0) throw conflict('This has not been marked as posted.');
}

/**
 * Takes back "handled outside the app" for one account. The account becomes a normal draft of
 * its post, which is held for approval again (a post that needed no approval, or was approved,
 * waits for the owner: approving it is what lets the app post it). Nothing is scheduled. One
 * transaction, and a second call changes nothing.
 */
function undoHandledOutside(db: Database, variantId: string, now: Date): void {
  db.transaction((tx) => {
    const variant = tx
      .update(publicationVariants)
      .set({
        status: 'draft',
        handledOutside: false,
        publishedAt: null,
        scheduledAt: null,
        plannedAt: null,
        plannedAtSource: null,
        externalUrl: null,
        externalPostId: null,
        ...FRESH_ATTEMPT,
        updatedAt: now,
      })
      .where(
        and(
          eq(publicationVariants.id, variantId),
          eq(publicationVariants.handledOutside, true),
          eq(publicationVariants.status, 'published'),
        ),
      )
      .returning({ postId: publicationVariants.postId })
      .get();
    if (variant === undefined) throw conflict('This has not been marked as posted.');
    const post = tx.select().from(posts).where(eq(posts.id, variant.postId)).get();
    if (post === undefined) return;
    if (post.approvalState === 'not_needed' || post.approvalState === 'approved') {
      // The accounts the app already scheduled go back to drafts with their times kept as plans,
      // exactly as when imported content changes after approval.
      tx.update(publicationVariants)
        .set({ status: 'draft', scheduledAt: null, ...FRESH_ATTEMPT, updatedAt: now })
        .where(
          and(eq(publicationVariants.postId, post.id), eq(publicationVariants.status, 'scheduled')),
        )
        .run();
      tx.update(posts)
        .set({
          approvalState: 'awaiting_approval',
          approvalDecidedBy: null,
          approvalDecidedAt: null,
          approvalNote: null,
          updatedAt: now,
        })
        .where(eq(posts.id, post.id))
        .run();
    }
  });
}

/**
 * What a person downloads to post by hand: each post's images in order and its video with its
 * cover, as addresses on the app's own media route. One read for all the posts.
 */
export function loadDownloads(
  db: Database,
  storage: MediaStorage,
  postIds: readonly string[],
): (postId: string) => {
  readonly images: ReadyToPostImageDto[];
  readonly video: ReadyToPostVideoDto | null;
} {
  const mediaByPost = loadPostMedia(db, postIds);
  const videoByPost = loadPostVideos(db, postIds);
  return (postId) => {
    const stored = videoByPost.get(postId);
    const video =
      stored === undefined
        ? null
        : {
            url: storage.publicUrl(stored.video.storageKey),
            filename: stored.video.filename,
            mimeType: stored.video.mimeType,
            fileSize: stored.video.fileSize,
            width: stored.video.width,
            height: stored.video.height,
            durationMs: stored.video.durationMs ?? 0,
            cover:
              stored.cover === null
                ? null
                : {
                    url: storage.publicUrl(stored.cover.storageKey),
                    filename: stored.cover.filename,
                    width: stored.cover.width,
                    height: stored.cover.height,
                  },
          };
    const images = (mediaByPost.get(postId) ?? []).map((asset) => ({
      url: storage.publicUrl(asset.storageKey),
      filename: asset.filename,
      width: asset.width,
      height: asset.height,
    }));
    return { images, video };
  };
}

/** How far ahead the Ready to post list looks for scheduled posts that are made by hand. */
export const READY_TO_POST_DAYS = 14;

/**
 * Everything to post by hand in the given workspaces, oldest first: what is due now or overdue,
 * and what is scheduled in the next 14 days.
 */
export function listReadyToPost(
  db: Database,
  storage: MediaStorage,
  workspaceIds: readonly string[],
  now: Date = new Date(),
): ReadyToPostItemDto[] {
  const horizon = new Date(now.getTime() + READY_TO_POST_DAYS * 24 * 60 * 60 * 1000);
  if (workspaceIds.length === 0) return [];
  const rows = db
    .select({
      variantId: publicationVariants.id,
      postId: posts.id,
      workspaceId: publicationVariants.workspaceId,
      workspaceName: workspaces.name,
      workspaceTimezone: workspaces.timezone,
      brandId: brands.id,
      brandName: brands.name,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
      profileUrl: socialAccounts.profileUrl,
      title: posts.title,
      postCode: posts.postCode,
      format: posts.format,
      caption: publicationVariants.caption,
      scheduledAt: publicationVariants.scheduledAt,
    })
    .from(publicationVariants)
    .innerJoin(posts, eq(posts.id, publicationVariants.postId))
    .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
    .innerJoin(brands, eq(brands.id, posts.brandId))
    .innerJoin(workspaces, eq(workspaces.id, publicationVariants.workspaceId))
    .where(
      and(
        inList(publicationVariants.workspaceId, [...workspaceIds]),
        or(
          eq(publicationVariants.status, 'ready_to_post'),
          and(
            eq(publicationVariants.status, 'scheduled'),
            lte(publicationVariants.scheduledAt, horizon),
            // The app posts a linked account's itself, so only the ones it will not post.
            variantIsManual(db),
          ),
        ),
        // A trend is posted from the Trends page.
        ne(posts.kind, 'trend'),
        // An account on a platform that can be posted by hand, or a post that is by hand on any.
        or(inList(socialAccounts.platform, [...MANUAL_PLATFORMS]), variantIsManual(db)),
      ),
    )
    .orderBy(asc(publicationVariants.scheduledAt), asc(publicationVariants.id))
    .all();
  const downloads = loadDownloads(db, storage, [...new Set(rows.map((row) => row.postId))]);
  return rows.map((row) => {
    const { images, video } = downloads(row.postId);
    return {
      variantId: row.variantId,
      postId: row.postId,
      workspaceId: row.workspaceId,
      workspaceName: row.workspaceName,
      workspaceTimezone: row.workspaceTimezone,
      brandId: row.brandId,
      brandName: row.brandName,
      platform: row.platform,
      handle: row.handle,
      profileUrl: row.profileUrl,
      title: row.title,
      postCode: row.postCode,
      postFormat: effectivePostFormat(row.format, images.length, video !== null),
      caption: row.caption,
      // A variant only becomes ready from a scheduled time, so this is always set.
      scheduledAt: (row.scheduledAt ?? new Date(0)).toISOString(),
      image: images[0] ?? null,
      images,
      video,
    };
  });
}
