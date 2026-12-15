import { and, eq, sql } from 'drizzle-orm';
import { updateCampaignRequestSchema } from '@sp/contracts';
import type { ImportCampaignRequest, PutImportCampaignResponse } from '@sp/contracts';
import type { Campaign, Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { invalid, parse } from '../http/errors.js';
import { createCampaign, updateCampaign } from '../campaigns/service.js';
import { resolveBrand } from './matching.js';

const { campaigns } = schema;

export interface ImportCampaignResult {
  readonly status: 200 | 201;
  readonly response: PutImportCampaignResponse;
}

const webPathOf = (campaign: Campaign): string => `/campaigns/${campaign.id}`;

/**
 * Makes or changes a campaign for a `full` import key. A campaign is matched by its brand and
 * its name, ignoring case. It goes through the same two functions as the owner's screen
 * (`createCampaign`, `updateCampaign`), so every rule is the same.
 *
 * - New: made with what was sent. A field that was left out has the default the Campaigns screen
 *   gives it. A period is both dates or neither.
 * - Existing: only the fields that were sent and differ are changed, so edits the owner made in
 *   the app to other fields are kept. Nothing differs: `unchanged`.
 *
 * It never deletes. The name is never changed (it is how the campaign is found).
 */
export function importCampaign(
  db: Database,
  organisationId: string,
  request: ImportCampaignRequest,
): ImportCampaignResult {
  const { brand, workspace } = resolveBrand(db, organisationId, request);
  const existing = db
    .select()
    .from(campaigns)
    .where(
      and(eq(campaigns.brandId, brand.id), sql`lower(${campaigns.name}) = lower(${request.name})`),
    )
    .get();

  if (existing === undefined) {
    if ((request.startDate === undefined) !== (request.endDate === undefined)) {
      throw invalid([
        {
          path: request.startDate === undefined ? 'startDate' : 'endDate',
          message: 'Send both dates or neither: a period needs a start and an end.',
        },
      ]);
    }
    const created = createCampaign(db, workspace.id, {
      brandId: brand.id,
      name: request.name,
      stage: request.stage,
      type: request.type,
      status: request.status,
      goal: request.goal,
      audience: request.audience,
      callToAction: request.callToAction,
      watchFor: request.watchFor,
      pacing: request.pacing,
      startDate: request.startDate ?? null,
      endDate: request.endDate ?? null,
    });
    return {
      status: 201,
      response: {
        outcome: 'created',
        id: created.id,
        name: created.name,
        webPath: webPathOf(created),
      },
    };
  }

  const wanted = {
    stage: request.stage,
    type: request.type,
    status: request.status,
    goal: request.goal,
    audience: request.audience,
    callToAction: request.callToAction,
    watchFor: request.watchFor,
    startDate: request.startDate,
    endDate: request.endDate,
    pacing: request.pacing,
  };
  const patch: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(wanted)) {
    if (value !== undefined && value !== existing[field as keyof typeof wanted]) {
      patch[field] = value;
    }
  }
  if (Object.keys(patch).length === 0) {
    return {
      status: 200,
      response: {
        outcome: 'unchanged',
        id: existing.id,
        name: existing.name,
        webPath: webPathOf(existing),
      },
    };
  }
  const updated = updateCampaign(db, existing, parse(updateCampaignRequestSchema, patch));
  return {
    status: 200,
    response: {
      outcome: 'updated',
      id: updated.id,
      name: updated.name,
      webPath: webPathOf(updated),
    },
  };
}
