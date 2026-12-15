import { createHash } from 'node:crypto';
import { inList } from '../db/in-list.js';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import {
  DRAFT_CREATE_LIMIT,
  DRAFT_CREATE_WINDOW_MS,
  PLATFORM_RULES,
  plannedDateOf,
  plannedSlotOf,
  utcToZonedDate,
} from '@sp/contracts';
import type {
  ApprovalState,
  DraftBuildOn,
  DraftDto,
  DraftOutcome,
  DraftState,
  ImportDraftDto,
  ImportDraftRequest,
  Platform,
  PostKind,
  PutDraftResponse,
  UpdateDraftRequest,
} from '@sp/contracts';
import { validateDraftContent } from '@sp/contracts';
import type { Campaign, Database, Draft, Post } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, isUniqueViolation } from '../http/errors.js';
import { assertNotExternalKey } from '../import/external-posts.js';
import { resolveBrand } from '../import/matching.js';
import { findImportedPost, reachedPlatform } from '../import/service.js';

const {
  drafts,
  brands,
  workspaces,
  campaigns,
  posts,
  publicationVariants,
  socialAccounts,
  importKeys,
  scheduleSettings,
} = schema;

export const draftWebPath = (draft: { id: string }): string => `/drafts#${draft.id}`;

const CONTENT_HASH_VERSION = 'draft-content-v1';

/** What a draft says, with names already matched to records. The same content gives the same hash. */
function contentHashOf(content: {
  brandId: string;
  campaignId: string | null;
  title: string;
  format: string;
  platform: string;
  alsoPostTo: readonly string[];
  pillar: string;
  content: string;
  checkNotes: string;
  link: string | null;
  plannedWeek: number | null;
  plannedWeekday: number | null;
  plannedDate: string | null;
  music: string;
  sources: ReadonlyArray<{ claim: string; source: string }>;
  kind: PostKind;
  trendSound: string | null;
  trendUseBy: string | null;
  buildOn: DraftBuildOn;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        CONTENT_HASH_VERSION,
        content.brandId,
        content.campaignId,
        content.title,
        content.format,
        content.platform,
        [...content.alsoPostTo].sort(),
        content.pillar,
        content.content,
        content.checkNotes,
        content.link,
        content.plannedWeek,
        content.plannedWeekday,
        content.plannedDate,
        content.music,
        content.sources.map((source) => [source.claim, source.source]),
        // Only when set, so every draft written before trends, and every standard one, keeps
        // its hash and its revision.
        ...(draftTrendIsSet(content)
          ? [['trend', content.kind, content.trendSound, content.trendUseBy]]
          : []),
        // The same for a draft that needs the owner's PC: `any` adds nothing.
        ...(content.buildOn === 'any' ? [] : [['buildOn', content.buildOn]]),
      ]),
    )
    .digest('hex');
}

/** True when a draft says anything about trends that is not the default. */
export function draftTrendIsSet(content: {
  readonly kind: PostKind;
  readonly trendSound: string | null;
  readonly trendUseBy: string | null;
}): boolean {
  return content.kind === 'trend' || content.trendSound !== null || content.trendUseBy !== null;
}

/** Said when a trend draft has a planned day: trends are posted by hand, never scheduled. */
export const TREND_SLOT_IGNORED_WARNING =
  'A trend is posted by hand from Trends and is never scheduled, so its planned day is kept but not used.';

/** Where a draft's content came from: the generator (with its key) or the owner in the app. */
export type DraftWriter =
  | { readonly kind: 'key'; readonly keyId: string }
  | { readonly kind: 'owner'; readonly draft: Draft };

export interface SaveDraftResult {
  readonly status: 200 | 201;
  readonly outcome: DraftOutcome;
  readonly draft: Draft;
  readonly warnings: string[];
}

/** The draft with this key in the organisation, ignoring case. */
export function findDraftByKey(
  db: Database,
  organisationId: string,
  key: string,
): Draft | undefined {
  return db
    .select()
    .from(drafts)
    .where(
      and(eq(drafts.organisationId, organisationId), sql`lower(${drafts.key}) = lower(${key})`),
    )
    .get();
}

/**
 * The post built from a draft, or the one the builder has made for it but not yet reported:
 * an imported post with the draft's key.
 */
export function linkedPostOf(db: Database, draft: Draft): Post | undefined {
  if (draft.postId !== null) {
    const linked = db.select().from(posts).where(eq(posts.id, draft.postId)).get();
    if (linked !== undefined) return linked;
  }
  return findImportedPost(db, draft.organisationId, draft.key);
}

/** Refuses a change to a draft whose post has gone, or may have gone, out. */
function assertPostNotLocked(db: Database, draft: Draft): void {
  const post = linkedPostOf(db, draft);
  if (post === undefined) return;
  const variants = db
    .select()
    .from(publicationVariants)
    .where(eq(publicationVariants.postId, post.id))
    .all();
  for (const variant of variants) {
    const reason = reachedPlatform(variant);
    if (reason !== null) {
      throw new HttpError(
        409,
        'post_locked',
        `The draft ${draft.key} was not changed, because its post has one account that ${reason}. Changes to a post that has gone out must be made by hand.`,
      );
    }
  }
}

/** What a content change does to the state. A rejected draft stays rejected. */
function stateAfterChange(state: DraftState): DraftState {
  return state === 'rejected' ? 'rejected' : 'queued';
}

/** The fields that end a build or a claim, for any change of state away from `building`. */
export const NO_CLAIM = {
  claimTokenHash: null,
  claimedAt: null,
  leaseExpiresAt: null,
  claimedBy: null,
} as const;

/** When the oldest of the key's recent creations leaves the window, in whole seconds from now. */
function retryAfterSeconds(db: Database, keyId: string, now: Date): number {
  const since = new Date(now.getTime() - DRAFT_CREATE_WINDOW_MS);
  const recent = db
    .select({ createdAt: drafts.createdAt })
    .from(drafts)
    .where(and(eq(drafts.createdByKeyId, keyId), gt(drafts.createdAt, since)))
    .orderBy(desc(drafts.createdAt))
    .limit(DRAFT_CREATE_LIMIT)
    .all();
  const oldest = recent[recent.length - 1];
  if (oldest === undefined) return 1;
  return Math.max(
    1,
    Math.ceil((oldest.createdAt.getTime() + DRAFT_CREATE_WINDOW_MS - now.getTime()) / 1000),
  );
}

/** How many drafts the key has made in the last 24 hours. Kept in the database, so it survives a restart. */
export function createdByKeyRecently(db: Database, keyId: string, now: Date): number {
  const since = new Date(now.getTime() - DRAFT_CREATE_WINDOW_MS);
  return (
    db
      .select({ count: sql<number>`count(*)` })
      .from(drafts)
      .where(and(eq(drafts.createdByKeyId, keyId), gt(drafts.createdAt, since)))
      .get()?.count ?? 0
  );
}

/**
 * Creates or updates a draft. By what the draft is now:
 *
 * - none: created (queued), if the key has made fewer than 20 in the last 24 hours.
 * - the same content as last time: nothing changes, whatever state it is in.
 * - changed: updated, the revision goes up by one, and the state becomes `queued` (a build in
 *   progress is abandoned: its claim is cleared, so a late result is refused). A rejected draft
 *   stays rejected.
 * - changed, but its post has gone out: refused (409 `post_locked`).
 * - a post with the key exists and is not this draft's: refused (409).
 *
 * The campaign must already exist; a draft never makes one (422 `unknown_campaign`). The content
 * script is checked against its format (422 `invalid_content`).
 */
export function saveDraft(
  db: Database,
  ctx: { readonly organisationId: string; readonly now: Date },
  key: string,
  request: ImportDraftRequest,
  writer: DraftWriter,
): SaveDraftResult {
  const { organisationId, now } = ctx;
  const { brand, workspace } = resolveBrand(db, organisationId, request);
  // Checked first: a key belongs to the brand it was made for, whatever else is wrong.
  const owned = writer.kind === 'key' ? findDraftByKey(db, organisationId, key) : undefined;
  if (writer.kind === 'key' && owned !== undefined && owned.brandId !== brand.id) {
    throw conflict(
      `The draft ${key} belongs to a different brand, so nothing was changed. Use a different key, or ask the owner to move it.`,
    );
  }

  let campaignId: string | null = null;
  let campaignRow: Campaign | undefined;
  if (request.campaign != null) {
    const campaign = db
      .select()
      .from(campaigns)
      .where(
        and(
          eq(campaigns.brandId, brand.id),
          sql`lower(${campaigns.name}) = lower(${request.campaign})`,
        ),
      )
      .get();
    if (campaign === undefined) {
      throw new HttpError(
        422,
        'unknown_campaign',
        `${brand.name} has no campaign called "${request.campaign}". Drafts can only use a campaign that already exists.`,
        [
          {
            path: 'campaign',
            message: `No campaign called "${request.campaign}" for ${brand.name}. Check GET /import/context.`,
          },
        ],
      );
    }
    campaignId = campaign.id;
    campaignRow = campaign;
  }

  const main: Platform = request.platform;
  const alsoPostTo = [...new Set(request.alsoPostTo ?? [])].filter((platform) => platform !== main);
  const platforms: Platform[] = [main, ...alsoPostTo];
  const buildOn: DraftBuildOn = request.buildOn ?? 'any';
  const problems = validateDraftContent({
    format: request.format,
    content: request.content,
    platforms,
    buildOn,
  });
  if (problems.length > 0) {
    throw new HttpError(
      422,
      'invalid_content',
      'The content does not fit its format.',
      problems.map((problem) => ({
        path: problem.rule === 'shots_need_local' ? 'buildOn' : 'content',
        message: problem.message,
      })),
    );
  }

  const accounts = db
    .select({ platform: socialAccounts.platform })
    .from(socialAccounts)
    .where(eq(socialAccounts.brandId, brand.id))
    .all();
  const warnings = platforms
    .filter((platform) => !accounts.some((account) => account.platform === platform))
    .map(
      (platform) =>
        `${brand.name} has no ${PLATFORM_RULES[platform].label} account, so nothing can be posted there until one is added.`,
    );
  const kind: PostKind = request.kind ?? 'standard';
  const slot = {
    plannedWeek: request.plannedWeek ?? null,
    plannedWeekday: request.plannedWeekday ?? null,
    plannedDate: request.plannedDate ?? null,
  };
  if (kind === 'trend') {
    // The date warnings are about scheduling, which a trend never has.
    if (plannedSlotOf(slot) !== null) warnings.push(TREND_SLOT_IGNORED_WARNING);
  } else {
    warnings.push(...dateWarnings({ db, workspace, now, campaign: campaignRow, slot }));
  }

  const fields = {
    brandId: brand.id,
    workspaceId: workspace.id,
    title: request.title,
    format: request.format,
    platform: main,
    alsoPostTo,
    campaignId,
    pillar: request.pillar ?? '',
    content: request.content,
    checkNotes: request.checkNotes ?? '',
    link: request.link ?? null,
    ...slot,
    music: request.music ?? '',
    sources: request.sources ?? [],
    kind,
    trendSound: request.trendSound ?? null,
    trendUseBy: request.trendUseBy ?? null,
    buildOn,
  };
  const hash = contentHashOf(fields);

  const existing = writer.kind === 'owner' ? writer.draft : findDraftByKey(db, organisationId, key);
  if (existing === undefined) assertNotExternalKey(db, organisationId, key);

  // A post that is not this draft's has the key: leave it alone.
  const clash = db
    .select({ id: posts.id, importRef: posts.importRef })
    .from(posts)
    .where(
      and(
        eq(posts.organisationId, organisationId),
        sql`(lower(${posts.postCode}) = lower(${key}) or lower(${posts.importRef}) = lower(${key}))`,
      ),
    )
    .get();
  if (clash !== undefined) {
    const ownPost =
      existing !== undefined &&
      (existing.postId === clash.id || clash.importRef?.toLowerCase() === key.toLowerCase());
    if (!ownPost) {
      throw conflict(
        `A post with the code ${key} already exists and was not built from this draft, so nothing was saved. Use a different key.`,
      );
    }
  }

  if (existing === undefined) {
    if (writer.kind !== 'key') throw new Error('An owner change needs an existing draft');
    if (createdByKeyRecently(db, writer.keyId, now) >= DRAFT_CREATE_LIMIT) {
      const wait = retryAfterSeconds(db, writer.keyId, now);
      throw new HttpError(
        429,
        'draft_limit',
        `This key has already made ${DRAFT_CREATE_LIMIT} drafts in the last 24 hours. Try again in ${Math.ceil(wait / 60)} minutes.`,
        undefined,
        { 'Retry-After': String(wait) },
      );
    }
    try {
      const created = db
        .insert(drafts)
        .values({
          organisationId,
          key,
          ...fields,
          state: 'queued',
          revision: 1,
          contentHash: hash,
          createdByKeyId: writer.keyId,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      return { status: 201, outcome: 'created', draft: created, warnings };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflict(`A draft with the key ${key} already exists. Send the request again.`);
      }
      throw error;
    }
  }

  if (existing.contentHash === hash) {
    return { status: 200, outcome: 'unchanged', draft: existing, warnings };
  }
  assertPostNotLocked(db, existing);
  const state = stateAfterChange(existing.state);
  const updated = db
    .update(drafts)
    .set({
      ...fields,
      state,
      revision: existing.revision + 1,
      contentHash: hash,
      ...NO_CLAIM,
      // What a build reported is about the old content.
      ...(state === 'queued' ? { resultMessages: [] } : {}),
      updatedAt: now,
    })
    .where(eq(drafts.id, existing.id))
    .returning()
    .get();
  return { status: 200, outcome: 'updated', draft: updated, warnings };
}

/**
 * Warnings about a draft's planned date. Neither stops the draft being kept: a date outside the
 * period of the campaign it names, and a date that has already passed. A week and weekday count
 * only when the venture has a week 1 start to turn them into a date.
 */
function dateWarnings(input: {
  readonly db: Database;
  readonly workspace: { readonly id: string; readonly timezone: string };
  readonly now: Date;
  readonly campaign: Campaign | undefined;
  readonly slot: {
    readonly plannedWeek: number | null;
    readonly plannedWeekday: number | null;
    readonly plannedDate: string | null;
  };
}): string[] {
  const { db, workspace, now, campaign } = input;
  const slot = plannedSlotOf(input.slot);
  if (slot === null) return [];
  let date: string;
  if (slot.kind === 'date') {
    date = slot.date;
  } else {
    const settings = db
      .select()
      .from(scheduleSettings)
      .where(eq(scheduleSettings.workspaceId, workspace.id))
      .get();
    if (settings === undefined) return [];
    date = plannedDateOf(slot, {
      week1Start: settings.week1Start,
      breakStart: settings.breakStart,
      breakWeeks: settings.breakWeeks,
    });
  }
  const warnings: string[] = [];
  if (campaign !== undefined && campaign.startDate !== null && campaign.endDate !== null) {
    if (date < campaign.startDate || date > campaign.endDate) {
      warnings.push(
        `The planned date ${date} is outside the dates of the campaign "${campaign.name}" (${campaign.startDate} to ${campaign.endDate}). The draft was kept as it is.`,
      );
    }
  }
  if (date < utcToZonedDate(now, workspace.timezone)) {
    warnings.push(`The planned date ${date} has already passed. The draft was kept as it is.`);
  }
  return warnings;
}

export function putDraftResponse(result: SaveDraftResult, key: string): PutDraftResponse {
  return {
    outcome: result.outcome,
    key,
    state: result.draft.state,
    revision: result.draft.revision,
    webPath: draftWebPath(result.draft),
    warnings: result.warnings,
  };
}

// ---------- Reading ----------

export interface DraftRow {
  readonly draft: Draft;
  readonly brandName: string;
  readonly workspaceName: string;
  readonly campaignName: string | null;
  readonly postApprovalState: ApprovalState | null;
  readonly keyName: string | null;
}

export function draftRows(
  db: Database,
  where: ReturnType<typeof and>,
  options: { oldestFirst?: boolean; limit?: number } = {},
): DraftRow[] {
  const query = db
    .select({
      draft: drafts,
      brandName: brands.name,
      workspaceName: workspaces.name,
      campaignName: campaigns.name,
      postApprovalState: posts.approvalState,
      keyName: importKeys.name,
    })
    .from(drafts)
    .innerJoin(brands, eq(brands.id, drafts.brandId))
    .innerJoin(workspaces, eq(workspaces.id, drafts.workspaceId))
    .leftJoin(campaigns, eq(campaigns.id, drafts.campaignId))
    .leftJoin(posts, eq(posts.id, drafts.postId))
    .leftJoin(importKeys, eq(importKeys.id, drafts.createdByKeyId))
    .where(where)
    .orderBy(options.oldestFirst === true ? asc(drafts.createdAt) : desc(drafts.updatedAt))
    .limit(options.limit ?? -1)
    .all();
  return query;
}

/** One draft of the organisation, as the import API shows it. */
export function readImportDraft(
  db: Database,
  organisationId: string,
  key: string,
): ImportDraftDto | undefined {
  const row = draftRows(
    db,
    and(eq(drafts.organisationId, organisationId), sql`lower(${drafts.key}) = lower(${key})`),
  )[0];
  return row === undefined ? undefined : toImportDraftDto(row);
}

export function toImportDraftDto({
  draft,
  brandName,
  campaignName,
  postApprovalState,
}: DraftRow): ImportDraftDto {
  return {
    key: draft.key,
    state: draft.state,
    revision: draft.revision,
    brand: brandName,
    brandId: draft.brandId,
    title: draft.title,
    format: draft.format,
    platform: draft.platform,
    alsoPostTo: draft.alsoPostTo,
    campaign: campaignName,
    pillar: draft.pillar,
    content: draft.content,
    checkNotes: draft.checkNotes,
    link: draft.link,
    plannedWeek: draft.plannedWeek,
    plannedWeekday: draft.plannedWeekday,
    plannedDate: draft.plannedDate,
    music: draft.music,
    sources: draft.sources,
    kind: draft.kind,
    trendSound: draft.trendSound,
    trendUseBy: draft.trendUseBy,
    buildOn: draft.buildOn,
    resultMessages: draft.resultMessages,
    rejectedNote: draft.rejectedNote,
    post:
      draft.postId === null || postApprovalState === null
        ? null
        : { id: draft.postId, approvalState: postApprovalState },
    leaseExpiresAt: draft.leaseExpiresAt?.toISOString() ?? null,
    webPath: draftWebPath(draft),
    createdAt: draft.createdAt.toISOString(),
    updatedAt: draft.updatedAt.toISOString(),
  };
}

function toDraftDto(row: DraftRow, canManage: boolean): DraftDto {
  const { draft } = row;
  return {
    id: draft.id,
    key: draft.key,
    state: draft.state,
    revision: draft.revision,
    workspaceId: draft.workspaceId,
    workspaceName: row.workspaceName,
    brandId: draft.brandId,
    brandName: row.brandName,
    title: draft.title,
    format: draft.format,
    platform: draft.platform,
    alsoPostTo: draft.alsoPostTo,
    campaignId: draft.campaignId,
    campaignName: row.campaignName,
    pillar: draft.pillar,
    content: draft.content,
    checkNotes: draft.checkNotes,
    link: draft.link,
    plannedWeek: draft.plannedWeek,
    plannedWeekday: draft.plannedWeekday,
    plannedDate: draft.plannedDate,
    music: draft.music,
    sources: draft.sources,
    kind: draft.kind,
    trendSound: draft.trendSound,
    trendUseBy: draft.trendUseBy,
    buildOn: draft.buildOn,
    resultMessages: draft.resultMessages,
    rejectedNote: draft.rejectedNote,
    postId: draft.postId,
    postApprovalState: row.postApprovalState,
    claimedBy: draft.claimedBy,
    leaseExpiresAt: draft.leaseExpiresAt?.toISOString() ?? null,
    createdByKeyName: row.keyName,
    canManage,
    createdAt: draft.createdAt.toISOString(),
    updatedAt: draft.updatedAt.toISOString(),
  };
}

/** One draft by id, as the owner's API shows it. Access is checked by the caller. */
export function readDraftDto(
  db: Database,
  draftId: string,
  canManage: boolean,
): DraftDto | undefined {
  const row = draftRows(db, eq(drafts.id, draftId))[0];
  return row === undefined ? undefined : toDraftDto(row, canManage);
}

/** Drafts in the given workspaces, newest change first. `canManage` says which the user may change. */
export function listDraftDtos(
  db: Database,
  workspaces_: ReadonlyArray<{ readonly id: string; readonly canManage: boolean }>,
  filter: { readonly state?: DraftState | undefined; readonly brandId?: string | undefined },
): DraftDto[] {
  if (workspaces_.length === 0) return [];
  const manageable = new Map(workspaces_.map((entry) => [entry.id, entry.canManage]));
  return draftRows(
    db,
    and(
      inList(drafts.workspaceId, [...manageable.keys()]),
      filter.state === undefined ? undefined : eq(drafts.state, filter.state),
      filter.brandId === undefined ? undefined : eq(drafts.brandId, filter.brandId),
    ),
  ).map((row) => toDraftDto(row, manageable.get(row.draft.workspaceId) ?? false));
}

// ---------- The owner's decisions ----------

const stateLabel: Record<DraftState, string> = {
  queued: 'waiting to be built',
  building: 'being built',
  built: 'built',
  failed: 'one that could not be built',
  rejected: 'rejected',
};

function wrongState(draft: Draft, action: string): HttpError {
  return conflict(`A draft that is ${stateLabel[draft.state]} cannot be ${action}.`);
}

function setState(
  db: Database,
  draft: Draft,
  values: Partial<typeof drafts.$inferInsert>,
  now: Date,
): Draft {
  return db
    .update(drafts)
    .set({ ...values, updatedAt: now })
    .where(eq(drafts.id, draft.id))
    .returning()
    .get();
}

/**
 * Rejects a draft that is waiting, being built, could not be built, or was built but whose post
 * has not been approved. A build in progress is abandoned. Rejecting a rejected draft changes nothing.
 */
export function rejectDraft(
  db: Database,
  draft: Draft,
  note: string | undefined,
  now: Date,
): Draft {
  if (draft.state === 'rejected') return draft;
  if (draft.state === 'built') {
    const post = linkedPostOf(db, draft);
    if (post !== undefined && post.approvalState === 'approved') {
      throw conflict(
        'This draft was built and its post has been approved, so it cannot be rejected. Deal with the post instead.',
      );
    }
  }
  return setState(
    db,
    draft,
    {
      state: 'rejected',
      rejectedNote: note === undefined || note === '' ? null : note,
      ...NO_CLAIM,
    },
    now,
  );
}

/** Puts a rejected draft back in the queue. */
export function reopenDraft(db: Database, draft: Draft, now: Date): Draft {
  if (draft.state !== 'rejected') throw wrongState(draft, 'reopened');
  return setState(db, draft, { state: 'queued', rejectedNote: null, resultMessages: [] }, now);
}

/** Builds a failed or built draft again: the revision goes up and it joins the queue. */
export function requeueDraft(db: Database, draft: Draft, now: Date): Draft {
  if (draft.state !== 'failed' && draft.state !== 'built') throw wrongState(draft, 'built again');
  assertPostNotLocked(db, draft);
  return setState(
    db,
    draft,
    { state: 'queued', revision: draft.revision + 1, resultMessages: [], ...NO_CLAIM },
    now,
  );
}

/** Deletes a draft that has no post. */
export function deleteDraft(db: Database, draft: Draft): void {
  if (draft.postId !== null || linkedPostOf(db, draft) !== undefined) {
    throw conflict(
      'This draft has a post. Delete or reject the post in Needs approval first, and the draft can then be rejected instead.',
    );
  }
  db.delete(drafts).where(eq(drafts.id, draft.id)).run();
}

/**
 * The full request an owner's change amounts to: the draft as it is, with the fields of the patch
 * on top. Planned dates are taken as a group, so changing the slot never leaves half of the old
 * one behind. The result goes through `saveDraft`, so a change by hand obeys the same rules as one
 * by the generator.
 */
export function requestFromPatch(
  db: Database,
  draft: Draft,
  patch: UpdateDraftRequest,
): ImportDraftRequest {
  const campaignName =
    patch.campaign !== undefined
      ? patch.campaign
      : draft.campaignId === null
        ? null
        : (db
            .select({ name: campaigns.name })
            .from(campaigns)
            .where(eq(campaigns.id, draft.campaignId))
            .get()?.name ?? null);
  const slotGiven =
    patch.plannedWeek !== undefined ||
    patch.plannedWeekday !== undefined ||
    patch.plannedDate !== undefined;
  return {
    brandId: patch.brandId ?? draft.brandId,
    title: patch.title ?? draft.title,
    format: patch.format ?? draft.format,
    platform: patch.platform ?? draft.platform,
    alsoPostTo: patch.alsoPostTo ?? draft.alsoPostTo,
    campaign: campaignName,
    pillar: patch.pillar ?? draft.pillar,
    content: patch.content ?? draft.content,
    checkNotes: patch.checkNotes ?? draft.checkNotes,
    link: patch.link !== undefined ? patch.link : draft.link,
    plannedWeek: slotGiven ? (patch.plannedWeek ?? null) : draft.plannedWeek,
    plannedWeekday: slotGiven ? (patch.plannedWeekday ?? null) : draft.plannedWeekday,
    plannedDate: slotGiven ? (patch.plannedDate ?? null) : draft.plannedDate,
    music: patch.music ?? draft.music,
    sources: patch.sources ?? draft.sources,
    kind: patch.kind ?? draft.kind,
    trendSound: patch.trendSound !== undefined ? patch.trendSound : draft.trendSound,
    trendUseBy: patch.trendUseBy !== undefined ? patch.trendUseBy : draft.trendUseBy,
    buildOn: patch.buildOn ?? draft.buildOn,
  };
}
