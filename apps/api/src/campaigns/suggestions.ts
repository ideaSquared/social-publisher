import { createHash } from 'node:crypto';
import { inList } from '../db/in-list.js';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import {
  CAMPAIGN_SUGGESTION_CREATE_LIMIT,
  CAMPAIGN_SUGGESTION_CREATE_WINDOW_MS,
  createCampaignRequestSchema,
} from '@sp/contracts';
import type {
  ApproveCampaignSuggestionRequest,
  CampaignDto,
  CampaignSuggestionDto,
  CampaignSuggestionOutcome,
  CampaignSuggestionState,
  ImportCampaignSuggestionDto,
  ImportCampaignSuggestionRequest,
  PutCampaignSuggestionResponse,
} from '@sp/contracts';
import type { CampaignSuggestion, Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, conflict, isUniqueViolation, parse } from '../http/errors.js';
import { resolveBrand } from '../import/matching.js';
import { defined } from '../workspaces/routes.js';
import { createCampaign, getCampaignDto } from './service.js';

const { campaignSuggestions, campaigns, brands, workspaces } = schema;

export const CAMPAIGNS_WEB_PATH = '/campaigns';

const HASH_VERSION = 'campaign-suggestion-v1';

function contentHashOf(content: {
  brandId: string;
  name: string;
  goal: string;
  audience: string;
  callToAction: string;
  startDate: string | null;
  endDate: string | null;
  reason: string;
  sources: ReadonlyArray<{ claim: string; source: string }>;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        HASH_VERSION,
        content.brandId,
        content.name,
        content.goal,
        content.audience,
        content.callToAction,
        content.startDate,
        content.endDate,
        content.reason,
        content.sources.map((source) => [source.claim, source.source]),
      ]),
    )
    .digest('hex');
}

export interface SaveSuggestionResult {
  readonly status: 200 | 201;
  readonly outcome: CampaignSuggestionOutcome;
  readonly suggestion: CampaignSuggestion | undefined;
  readonly message: string;
}

export function findSuggestionByKey(
  db: Database,
  organisationId: string,
  key: string,
): CampaignSuggestion | undefined {
  return db
    .select()
    .from(campaignSuggestions)
    .where(
      and(
        eq(campaignSuggestions.organisationId, organisationId),
        sql`lower(${campaignSuggestions.key}) = lower(${key})`,
      ),
    )
    .get();
}

function createdByKeyRecently(db: Database, keyId: string, now: Date): number {
  const since = new Date(now.getTime() - CAMPAIGN_SUGGESTION_CREATE_WINDOW_MS);
  return (
    db
      .select({ count: sql<number>`count(*)` })
      .from(campaignSuggestions)
      .where(
        and(
          eq(campaignSuggestions.createdByKeyId, keyId),
          gt(campaignSuggestions.createdAt, since),
        ),
      )
      .get()?.count ?? 0
  );
}

/** When the oldest of the key's recent creations leaves the window, in whole seconds from now. */
function retryAfterSeconds(db: Database, keyId: string, now: Date): number {
  const since = new Date(now.getTime() - CAMPAIGN_SUGGESTION_CREATE_WINDOW_MS);
  const recent = db
    .select({ createdAt: campaignSuggestions.createdAt })
    .from(campaignSuggestions)
    .where(
      and(eq(campaignSuggestions.createdByKeyId, keyId), gt(campaignSuggestions.createdAt, since)),
    )
    .orderBy(desc(campaignSuggestions.createdAt))
    .limit(CAMPAIGN_SUGGESTION_CREATE_LIMIT)
    .all();
  const oldest = recent[recent.length - 1];
  if (oldest === undefined) return 1;
  return Math.max(
    1,
    Math.ceil(
      (oldest.createdAt.getTime() + CAMPAIGN_SUGGESTION_CREATE_WINDOW_MS - now.getTime()) / 1000,
    ),
  );
}

const REFUSED: Record<'dismissed' | 'approved', string> = {
  dismissed:
    'The owner has already dismissed a suggestion with this name for this brand. Nothing was changed. Do not suggest it again.',
  approved:
    'The owner has already approved a suggestion with this name for this brand. Nothing was changed.',
};

/**
 * Writes a campaign suggestion. A suggestion is never a campaign and drafts cannot use one.
 *
 * - The brand already has a campaign with that name (ignoring case): `exists`, nothing stored.
 * - A suggestion with that name was dismissed: `dismissed`, nothing changed. Approved: `approved`.
 * - A new one, if the key has made fewer than 2 in the last 24 hours (429 `suggestion_limit`
 *   otherwise): `created`.
 * - A suggestion still waiting: `updated` if the content changed, `unchanged` if not.
 */
export function saveSuggestion(
  db: Database,
  ctx: { readonly organisationId: string; readonly now: Date },
  key: string,
  request: ImportCampaignSuggestionRequest,
  keyId: string,
): SaveSuggestionResult {
  const { organisationId, now } = ctx;
  const { brand, workspace } = resolveBrand(db, organisationId, request);
  const fields = {
    brandId: brand.id,
    name: request.name,
    goal: request.goal ?? '',
    audience: request.audience ?? '',
    callToAction: request.callToAction ?? '',
    startDate: request.startDate ?? null,
    endDate: request.endDate ?? null,
    reason: request.reason,
    sources: request.sources ?? [],
  };
  const hash = contentHashOf(fields);
  const existing = findSuggestionByKey(db, organisationId, key);
  if (existing !== undefined && existing.brandId !== brand.id) {
    throw conflict(
      `The suggestion ${key} belongs to a different brand, so nothing was changed. Use a different key.`,
    );
  }
  const sameName =
    existing !== undefined
      ? undefined
      : db
          .select()
          .from(campaignSuggestions)
          .where(
            and(
              eq(campaignSuggestions.brandId, brand.id),
              sql`lower(${campaignSuggestions.name}) = lower(${request.name})`,
            ),
          )
          .get();
  const prior = existing ?? sameName;
  if (prior !== undefined && prior.state !== 'suggested') {
    return {
      status: 200,
      outcome: prior.state,
      suggestion: prior,
      message: REFUSED[prior.state],
    };
  }
  if (existing === undefined && sameName !== undefined) {
    throw conflict(
      `A suggestion with this name for ${brand.name} is already waiting under the key ${sameName.key}. Use that key to change it.`,
    );
  }

  const campaignExists =
    db
      .select({ id: campaigns.id })
      .from(campaigns)
      .where(
        and(
          eq(campaigns.brandId, brand.id),
          sql`lower(${campaigns.name}) = lower(${request.name})`,
        ),
      )
      .get() !== undefined;
  if (campaignExists) {
    return {
      status: 200,
      outcome: 'exists',
      suggestion: undefined,
      message: `${brand.name} already has a campaign called "${request.name}". Nothing was stored. Write content for that campaign instead.`,
    };
  }

  if (existing === undefined) {
    if (createdByKeyRecently(db, keyId, now) >= CAMPAIGN_SUGGESTION_CREATE_LIMIT) {
      const wait = retryAfterSeconds(db, keyId, now);
      throw new HttpError(
        429,
        'suggestion_limit',
        `This key has already made ${CAMPAIGN_SUGGESTION_CREATE_LIMIT} campaign suggestions in the last 24 hours. Try again in ${Math.ceil(wait / 60)} minutes.`,
        undefined,
        { 'Retry-After': String(wait) },
      );
    }
    try {
      const created = db
        .insert(campaignSuggestions)
        .values({
          organisationId,
          key,
          workspaceId: workspace.id,
          ...fields,
          state: 'suggested',
          contentHash: hash,
          createdByKeyId: keyId,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      return {
        status: 201,
        outcome: 'created',
        suggestion: created,
        message: 'Suggested. The owner sees it on the Campaigns screen and decides.',
      };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflict(
          'A suggestion with this key or name already exists. Send the request again.',
        );
      }
      throw error;
    }
  }

  if (existing.contentHash === hash) {
    return {
      status: 200,
      outcome: 'unchanged',
      suggestion: existing,
      message: 'Nothing changed.',
    };
  }
  try {
    const updated = db
      .update(campaignSuggestions)
      .set({ ...fields, workspaceId: workspace.id, contentHash: hash, updatedAt: now })
      .where(eq(campaignSuggestions.id, existing.id))
      .returning()
      .get();
    return {
      status: 200,
      outcome: 'updated',
      suggestion: updated,
      message: 'Updated. It is still waiting for the owner.',
    };
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict(`${brand.name} already has a suggestion with that name under another key.`);
    }
    throw error;
  }
}

export function putSuggestionResponse(
  result: SaveSuggestionResult,
  key: string,
): PutCampaignSuggestionResponse {
  return {
    outcome: result.outcome,
    key,
    state: result.suggestion?.state ?? null,
    webPath: result.suggestion === undefined ? null : CAMPAIGNS_WEB_PATH,
    message: result.message,
  };
}

// ---------- Reading ----------

interface SuggestionRow {
  readonly suggestion: CampaignSuggestion;
  readonly brandName: string;
  readonly workspaceName: string;
  readonly campaignName: string | null;
}

function suggestionRows(db: Database, where: ReturnType<typeof and>): SuggestionRow[] {
  return db
    .select({
      suggestion: campaignSuggestions,
      brandName: brands.name,
      workspaceName: workspaces.name,
      campaignName: campaigns.name,
    })
    .from(campaignSuggestions)
    .innerJoin(brands, eq(brands.id, campaignSuggestions.brandId))
    .innerJoin(workspaces, eq(workspaces.id, campaignSuggestions.workspaceId))
    .leftJoin(campaigns, eq(campaigns.id, campaignSuggestions.campaignId))
    .where(where)
    .orderBy(desc(campaignSuggestions.createdAt), campaignSuggestions.name)
    .all();
}

export function readImportSuggestion(
  db: Database,
  organisationId: string,
  key: string,
): ImportCampaignSuggestionDto | undefined {
  const row = suggestionRows(
    db,
    and(
      eq(campaignSuggestions.organisationId, organisationId),
      sql`lower(${campaignSuggestions.key}) = lower(${key})`,
    ),
  )[0];
  if (row === undefined) return undefined;
  const { suggestion } = row;
  return {
    key: suggestion.key,
    state: suggestion.state,
    brand: row.brandName,
    brandId: suggestion.brandId,
    name: suggestion.name,
    goal: suggestion.goal,
    audience: suggestion.audience,
    callToAction: suggestion.callToAction,
    startDate: suggestion.startDate,
    endDate: suggestion.endDate,
    reason: suggestion.reason,
    sources: suggestion.sources,
    campaign: row.campaignName,
    webPath: CAMPAIGNS_WEB_PATH,
    createdAt: suggestion.createdAt.toISOString(),
    updatedAt: suggestion.updatedAt.toISOString(),
  };
}

function toDto(row: SuggestionRow, canManage: boolean): CampaignSuggestionDto {
  const { suggestion } = row;
  return {
    id: suggestion.id,
    key: suggestion.key,
    state: suggestion.state,
    workspaceId: suggestion.workspaceId,
    workspaceName: row.workspaceName,
    brandId: suggestion.brandId,
    brandName: row.brandName,
    name: suggestion.name,
    goal: suggestion.goal,
    audience: suggestion.audience,
    callToAction: suggestion.callToAction,
    startDate: suggestion.startDate,
    endDate: suggestion.endDate,
    reason: suggestion.reason,
    sources: suggestion.sources,
    campaignId: suggestion.campaignId,
    canManage,
    createdAt: suggestion.createdAt.toISOString(),
    updatedAt: suggestion.updatedAt.toISOString(),
  };
}

export function readSuggestionDto(
  db: Database,
  id: string,
  canManage: boolean,
): CampaignSuggestionDto | undefined {
  const row = suggestionRows(db, eq(campaignSuggestions.id, id))[0];
  return row === undefined ? undefined : toDto(row, canManage);
}

/** Suggestions in the given workspaces, newest first. */
export function listSuggestionDtos(
  db: Database,
  workspaces_: ReadonlyArray<{ readonly id: string; readonly canManage: boolean }>,
  state: CampaignSuggestionState | undefined,
): CampaignSuggestionDto[] {
  if (workspaces_.length === 0) return [];
  const manageable = new Map(workspaces_.map((entry) => [entry.id, entry.canManage]));
  return suggestionRows(
    db,
    and(
      inList(campaignSuggestions.workspaceId, [...manageable.keys()]),
      state === undefined ? undefined : eq(campaignSuggestions.state, state),
    ),
  ).map((row) => toDto(row, manageable.get(row.suggestion.workspaceId) ?? false));
}

// ---------- The owner's decisions ----------

/**
 * Approves a suggestion: makes the campaign through `createCampaign`, the same code the Campaigns
 * screen uses, with the suggested fields and any the owner changed, and marks the suggestion
 * approved with a link to the campaign. Both happen together or not at all. A campaign needs a
 * period, so one not suggested must be given here (400). A name the brand now uses is 409.
 */
export function approveSuggestion(
  db: Database,
  suggestion: CampaignSuggestion,
  overrides: ApproveCampaignSuggestionRequest,
  now: Date,
): { suggestion: CampaignSuggestion; campaign: CampaignDto } {
  if (suggestion.state !== 'suggested') {
    throw conflict(`This suggestion has already been ${suggestion.state}.`);
  }
  const body = parse(createCampaignRequestSchema, {
    brandId: suggestion.brandId,
    name: suggestion.name,
    goal: suggestion.goal,
    audience: suggestion.audience,
    callToAction: suggestion.callToAction,
    ...(suggestion.startDate === null ? {} : { startDate: suggestion.startDate }),
    ...(suggestion.endDate === null ? {} : { endDate: suggestion.endDate }),
    ...defined(overrides),
  });
  const made = db.transaction((tx) => {
    const campaign = createCampaign(tx, suggestion.workspaceId, body);
    const approved = tx
      .update(campaignSuggestions)
      .set({ state: 'approved', campaignId: campaign.id, updatedAt: now })
      .where(
        and(eq(campaignSuggestions.id, suggestion.id), eq(campaignSuggestions.state, 'suggested')),
      )
      .returning()
      .get();
    if (approved === undefined) throw conflict('This suggestion has already been decided.');
    return { suggestion: approved, campaign };
  });
  return { suggestion: made.suggestion, campaign: getCampaignDto(db, made.campaign, now) };
}

/** Dismisses a waiting suggestion. Dismissing a dismissed one changes nothing. */
export function dismissSuggestion(
  db: Database,
  suggestion: CampaignSuggestion,
  now: Date,
): CampaignSuggestion {
  if (suggestion.state === 'dismissed') return suggestion;
  if (suggestion.state === 'approved') throw conflict('This suggestion has already been approved.');
  return db
    .update(campaignSuggestions)
    .set({ state: 'dismissed', updatedAt: now })
    .where(eq(campaignSuggestions.id, suggestion.id))
    .returning()
    .get();
}
