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
import { forbidden, invalid, notFound, parseBody, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import type { MediaStorage } from '../media/storage.js';
import type { ProviderRegistry } from '../publishing/provider.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import {
  createCampaign,
  deleteCampaignKeepingPosts,
  deleteCampaignWithPosts,
  findCampaign,
  getCampaignDetail,
  getCampaignDto,
  listCampaigns,
  updateCampaign,
} from './service.js';

export interface CampaignRouteDeps {
  readonly db: Database;
  readonly storage: MediaStorage;
  readonly logger: Logger;
  readonly providers: ProviderRegistry;
  readonly onScheduleChanged: () => Promise<void>;
}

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
    const campaign = createCampaign(db, access.workspace.id, body);
    return c.json({ campaign: getCampaignDto(db, campaign) }, 201);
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
    const updated = updateCampaign(db, campaign, body);
    return c.json({ campaign: getCampaignDto(db, updated) });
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
