import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  approveCampaignSuggestionRequestSchema,
  campaignSuggestionListQuerySchema,
} from '@sp/contracts';
import type {
  ApproveCampaignSuggestionResponse,
  CampaignSuggestionDto,
  CampaignSuggestionListDto,
  DismissCampaignSuggestionResponse,
} from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppContext, AppEnv } from '../auth/middleware.js';
import type { CampaignSuggestion, Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, forbidden, notFound, parse, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import { getWorkspaceAccess, listAccessibleWorkspaces } from '../workspaces/access.js';
import {
  approveSuggestion,
  dismissSuggestion,
  listSuggestionDtos,
  readSuggestionDto,
} from './suggestions.js';

const { campaignSuggestions } = schema;

export interface CampaignSuggestionRouteDeps {
  readonly db: Database;
  readonly logger: Logger;
}

/**
 * The owner's side of campaign suggestions. Mounted behind `requireUser`. Anyone who can see a
 * workspace sees its suggestions; approving or dismissing needs the right to manage campaigns
 * there. A suggestion in a workspace the user cannot see does not exist to them.
 */
export function campaignSuggestionRoutes({
  db,
  logger,
}: CampaignSuggestionRouteDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const manageable = (c: AppContext): CampaignSuggestion => {
    const suggestion = db
      .select()
      .from(campaignSuggestions)
      .where(eq(campaignSuggestions.id, uuidParam(c, 'suggestionId')))
      .get();
    const access =
      suggestion === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, suggestion.workspaceId);
    if (suggestion === undefined || access === undefined) {
      throw notFound('Campaign suggestion not found.');
    }
    if (!access.canManage) throw forbidden('You cannot change campaigns in this workspace.');
    return suggestion;
  };

  const view = (suggestion: CampaignSuggestion): CampaignSuggestionDto => {
    const dto = readSuggestionDto(db, suggestion.id, true);
    if (dto === undefined) throw notFound('Campaign suggestion not found.');
    return dto;
  };

  router.get('/campaign-suggestions', (c) => {
    const query = parse(campaignSuggestionListQuerySchema, {
      ...(c.req.query('state') === undefined ? {} : { state: c.req.query('state') }),
    });
    const accessible = listAccessibleWorkspaces(db, currentUser(c).id);
    const body: CampaignSuggestionListDto = {
      suggestions: listSuggestionDtos(
        db,
        accessible.map(({ workspace, canManage }) => ({ id: workspace.id, canManage })),
        query.state,
      ),
    };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.post('/campaign-suggestions/:suggestionId/approve', async (c) => {
    const suggestion = manageable(c);
    // The body is optional: without one, the suggestion is approved as it stands.
    const text = await c.req.text();
    let raw: unknown = {};
    if (text.trim() !== '') {
      try {
        raw = JSON.parse(text);
      } catch {
        throw new HttpError(400, 'validation_failed', 'The request body could not be read.');
      }
    }
    const overrides = parse(approveCampaignSuggestionRequestSchema, raw);
    const done = approveSuggestion(db, suggestion, overrides, new Date());
    logger.info('Campaign suggestion approved', {
      suggestionId: suggestion.id,
      campaignId: done.campaign.id,
      userId: currentUser(c).id,
    });
    const body: ApproveCampaignSuggestionResponse = {
      suggestion: view(done.suggestion),
      campaign: done.campaign,
    };
    return c.json(body, 201);
  });

  router.post('/campaign-suggestions/:suggestionId/dismiss', (c) => {
    const suggestion = manageable(c);
    const dismissed = dismissSuggestion(db, suggestion, new Date());
    logger.info('Campaign suggestion dismissed', {
      suggestionId: suggestion.id,
      userId: currentUser(c).id,
    });
    const body: DismissCampaignSuggestionResponse = { suggestion: view(dismissed) };
    return c.json(body);
  });

  return router;
}
