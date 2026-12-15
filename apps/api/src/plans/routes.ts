import { Hono } from 'hono';
import {
  applyPlanRequestSchema,
  campaignPlanRequestSchema,
  recommendedTimesRequestSchema,
  workspacePlanRequestSchema,
} from '@sp/contracts';
import type { z } from 'zod';
import { currentUser } from '../auth/middleware.js';
import type { AppContext, AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { HttpError, forbidden, notFound, parse, parseBody, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import { findCampaign } from '../campaigns/service.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import {
  applyPlan,
  previewCampaignPlan,
  previewWorkspacePlan,
  recommendedTimes,
} from './service.js';

export interface PlanRouteDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly onScheduleChanged: () => Promise<void>;
}

/** A body that may be left out altogether: an empty request means every option is unset. */
async function optionalBody<T extends z.ZodType>(schema: T, c: AppContext): Promise<z.infer<T>> {
  const text = await c.req.text();
  if (text.trim() === '') return parse(schema, {});
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'validation_failed', 'The request body could not be read.');
  }
  return parse(schema, value);
}

/**
 * Plans: previews of the times proposed for posts, and applying the rows the owner accepted.
 * Mounted behind `requireUser`. Anyone who can see the workspace may preview; managers apply.
 */
export function planRoutes({ db, logger, onScheduleChanged }: PlanRouteDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const workspaceAccess = (c: AppContext) => {
    const access = getWorkspaceAccess(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    return access;
  };

  router.post('/campaigns/:campaignId/plan', async (c) => {
    const campaign = findCampaign(db, uuidParam(c, 'campaignId'));
    const access =
      campaign === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, campaign.workspaceId);
    if (campaign === undefined || access === undefined) throw notFound('Campaign not found.');
    const body = await optionalBody(campaignPlanRequestSchema, c);
    c.header('Cache-Control', 'no-store');
    return c.json(previewCampaignPlan(db, campaign, body));
  });

  router.post('/workspaces/:workspaceId/plan', async (c) => {
    const access = workspaceAccess(c);
    const body = await optionalBody(workspacePlanRequestSchema, c);
    c.header('Cache-Control', 'no-store');
    return c.json(previewWorkspacePlan(db, access.workspace.id, body));
  });

  router.post('/workspaces/:workspaceId/plan/apply', async (c) => {
    const access = workspaceAccess(c);
    if (!access.canManage)
      throw forbidden('You cannot change the times of posts in this workspace.');
    const body = await parseBody(applyPlanRequestSchema, c);
    const response = applyPlan(db, access.workspace.id, body.rows);
    if (response.results.some((result) => result.outcome === 'scheduled')) {
      try {
        await onScheduleChanged();
      } catch (error) {
        logger.warn('Could not tell the scheduler about a change; it will re-plan on its own', {
          error,
        });
      }
    }
    return c.json(response);
  });

  router.post('/workspaces/:workspaceId/recommended-times', async (c) => {
    const access = workspaceAccess(c);
    const body = await parseBody(recommendedTimesRequestSchema, c);
    c.header('Cache-Control', 'no-store');
    return c.json(recommendedTimes(db, access.workspace.id, body));
  });

  return router;
}
