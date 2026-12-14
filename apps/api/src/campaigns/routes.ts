import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  createCampaignRequestSchema,
  deleteCampaignRequestSchema,
  updateCampaignRequestSchema,
} from '@sp/contracts';
import type { DeleteCampaignKeepPostsResponse } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppContext, AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import {
  conflict,
  forbidden,
  invalid,
  isUniqueViolation,
  notFound,
  parseBody,
  uuidParam,
} from '../http/errors.js';
import type { Logger } from '../logger.js';
import type { MediaStorage } from '../media/storage.js';
import type { ProviderRegistry } from '../publishing/provider.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { defined } from '../workspaces/routes.js';
import {
  deleteCampaignKeepingPosts,
  deleteCampaignWithPosts,
  findCampaign,
  getCampaignDetail,
  getCampaignDto,
  listCampaigns,
} from './service.js';

const { campaigns, brands } = schema;

export interface CampaignRouteDeps {
  readonly db: Database;
  readonly storage: MediaStorage;
  readonly logger: Logger;
  readonly providers: ProviderRegistry;
  readonly onScheduleChanged: () => Promise<void>;
}

const DUPLICATE_NAME = 'This brand already has a campaign with that name.';

/** Mounted behind `requireUser`. Anyone who can see the workspace reads; managers change. */
export function campaignRoutes({
  db,
  storage,
  logger,
  providers,
  onScheduleChanged,
}: CampaignRouteDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const campaignAccess = (c: AppContext) => {
    const campaign = findCampaign(db, uuidParam(c, 'campaignId'));
    const access =
      campaign === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, campaign.workspaceId);
    if (campaign === undefined || access === undefined) throw notFound('Campaign not found.');
    return { campaign, access };
  };

  router.get('/workspaces/:workspaceId/campaigns', (c) => {
    const access = getWorkspaceAccess(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    const brandId = c.req.query('brandId');
    c.header('Cache-Control', 'no-store');
    return c.json({ campaigns: listCampaigns(db, access.workspace.id, brandId) });
  });

  router.post('/workspaces/:workspaceId/campaigns', async (c) => {
    const access = getWorkspaceAccess(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    if (!access.canManage) throw forbidden('You cannot create campaigns in this workspace.');
    const body = await parseBody(createCampaignRequestSchema, c);
    const inWorkspace =
      db
        .select({ id: brands.id })
        .from(brands)
        .where(and(eq(brands.id, body.brandId), eq(brands.workspaceId, access.workspace.id)))
        .get() !== undefined;
    if (!inWorkspace) {
      throw invalid([{ path: 'brandId', message: 'That brand is not in this workspace.' }]);
    }
    try {
      const campaign = db
        .insert(campaigns)
        .values({
          workspaceId: access.workspace.id,
          brandId: body.brandId,
          name: body.name,
          ...defined({
            stage: body.stage,
            type: body.type,
            status: body.status,
            goal: body.goal,
            audience: body.audience,
            callToAction: body.callToAction,
            watchFor: body.watchFor,
          }),
        })
        .returning()
        .get();
      return c.json({ campaign: getCampaignDto(db, campaign) }, 201);
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict(DUPLICATE_NAME);
      throw error;
    }
  });

  router.get('/campaigns/:campaignId', (c) => {
    const { campaign } = campaignAccess(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ campaign: getCampaignDetail(db, storage, campaign) });
  });

  router.patch('/campaigns/:campaignId', async (c) => {
    const { campaign, access } = campaignAccess(c);
    if (!access.canManage) throw forbidden('You cannot change this campaign.');
    const body = await parseBody(updateCampaignRequestSchema, c);
    try {
      const updated = db
        .update(campaigns)
        .set({ ...defined(body), updatedAt: new Date() })
        .where(eq(campaigns.id, campaign.id))
        .returning()
        .get();
      if (updated === undefined) throw notFound('Campaign not found.');
      return c.json({ campaign: getCampaignDto(db, updated) });
    } catch (error) {
      if (isUniqueViolation(error)) throw conflict(DUPLICATE_NAME);
      throw error;
    }
  });

  /**
   * Deletes the campaign and, one by one, its posts. Needs the campaign's name typed exactly.
   * Always answers 200 with what happened to each post: a post that could not be deleted is kept,
   * and then so is the campaign.
   */
  router.post('/campaigns/:campaignId/delete', async (c) => {
    const { campaign, access } = campaignAccess(c);
    if (!access.canManage) throw forbidden('You cannot delete this campaign.');
    const body = await parseBody(deleteCampaignRequestSchema, c);
    if (body.confirmName !== campaign.name) {
      throw invalid([
        { path: 'confirmName', message: "Type the campaign's name exactly to delete it." },
      ]);
    }
    const result = await deleteCampaignWithPosts({ db, providers, logger }, campaign);
    try {
      await onScheduleChanged();
    } catch (error) {
      logger.warn('Could not tell the scheduler about a change; it will re-plan on its own', {
        error,
      });
    }
    return c.json(result);
  });

  /** Deletes the campaign only. Its posts stay, outside any campaign. */
  router.post('/campaigns/:campaignId/delete-keep-posts', (c) => {
    const { campaign, access } = campaignAccess(c);
    if (!access.canManage) throw forbidden('You cannot delete this campaign.');
    const response: DeleteCampaignKeepPostsResponse = {
      postsKept: deleteCampaignKeepingPosts(db, campaign),
    };
    return c.json(response);
  });

  return router;
}
