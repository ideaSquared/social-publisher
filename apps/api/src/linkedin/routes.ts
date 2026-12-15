import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { linkLinkedinPageRequestSchema } from '@sp/contracts';
import type { LinkedinOverviewDto } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database, LinkedinConnection } from '../db/index.js';
import { schema } from '../db/index.js';
import { conflict, forbidden, notFound, parseBody, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import { AssignmentRefused } from '../meta/assignment.js';
import { canManageOrganisation, isOrganisationMember } from '../workspaces/access.js';
import { getLinkedinConnection } from './access.js';
import type { LinkedinAccess } from './access.js';
import { LinkedInError } from './client.js';
import type { LinkedInClient } from './client.js';
import { configuredLinkedin } from './config.js';
import type { LinkedinConfig } from './config.js';
import { disconnect, linkPage, overviewOf, syncPages, toConnectionDto } from './pages.js';

const { linkedinPages, linkedinConnections } = schema;

export interface LinkedinRoutesDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly config: LinkedinConfig;
  readonly client: LinkedInClient;
  readonly access: LinkedinAccess;
  /** True when the stand-in LinkedIn is used. */
  readonly mock: boolean;
  readonly now?: () => Date;
}

/**
 * Mounted behind `requireUser`: the organisation's LinkedIn login, its pages, and which LinkedIn
 * account uses each. Only an organisation owner or admin may see or change it, as for Meta.
 * Connecting is the OAuth route, which runs before the sign-in check.
 */
export function linkedinRoutes(deps: LinkedinRoutesDeps): Hono<AppEnv> {
  const { db, logger } = deps;
  const router = new Hono<AppEnv>();
  const now = (): Date => deps.now?.() ?? new Date();

  function requireManager(userId: string, organisationId: string): void {
    if (!isOrganisationMember(db, userId, organisationId))
      throw notFound('Organisation not found.');
    if (!canManageOrganisation(db, userId, organisationId)) {
      throw forbidden('Only an organisation owner or admin can manage the LinkedIn connection.');
    }
  }

  function connectionOf(organisationId: string): LinkedinConnection {
    const connection = getLinkedinConnection(db, organisationId);
    if (connection === undefined)
      throw conflict('LinkedIn is not connected. Connect LinkedIn first.');
    return connection;
  }

  function overview(organisationId: string): LinkedinOverviewDto {
    const connection = getLinkedinConnection(db, organisationId);
    const { pages, accounts } = overviewOf(db, organisationId, connection);
    return {
      configured: configuredLinkedin(deps.config) !== undefined,
      mock: deps.mock,
      canManage: true,
      connection: connection === undefined ? null : toConnectionDto(connection, now()),
      pages,
      accounts,
    };
  }

  router.get('/organisations/:organisationId/linkedin', (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    requireManager(currentUser(c).id, organisationId);
    c.header('Cache-Control', 'no-store');
    return c.json({ overview: overview(organisationId) });
  });

  /**
   * Reads the pages again. Accounts are not linked automatically here: a page the person
   * unlinked stays unlinked.
   */
  router.post('/organisations/:organisationId/linkedin/refresh', async (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    requireManager(currentUser(c).id, organisationId);
    const connection = connectionOf(organisationId);
    const token = await deps.access.tokenFor(connection);
    if (typeof token !== 'string') throw conflict(token.message);
    try {
      const pages = await deps.client.administeredPages(token);
      syncPages(db, connection.id, pages, now());
      db.update(linkedinConnections)
        .set({ pagesCheckedAt: now(), updatedAt: now() })
        .where(eq(linkedinConnections.id, connection.id))
        .run();
    } catch (error) {
      if (error instanceof LinkedInError) {
        logger.warn('LinkedIn did not list the pages', { status: error.httpStatus ?? error.kind });
        throw conflict(`LinkedIn did not list the pages: ${error.message}`);
      }
      throw error;
    }
    return c.json({ overview: overview(organisationId) });
  });

  router.put('/organisations/:organisationId/linkedin/pages/:pageId', async (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    requireManager(currentUser(c).id, organisationId);
    const connection = connectionOf(organisationId);
    const page = db
      .select()
      .from(linkedinPages)
      .where(
        and(
          eq(linkedinPages.id, uuidParam(c, 'pageId')),
          eq(linkedinPages.connectionId, connection.id),
        ),
      )
      .get();
    if (page === undefined) throw notFound('Page not found.');
    const body = await parseBody(linkLinkedinPageRequestSchema, c);
    try {
      linkPage(db, connection, page, body.accountId, now());
    } catch (error) {
      if (error instanceof AssignmentRefused) throw conflict(error.message);
      throw error;
    }
    logger.info(body.accountId === null ? 'LinkedIn page unlinked' : 'LinkedIn page linked', {
      pageId: page.id,
    });
    return c.json({ overview: overview(organisationId) });
  });

  /**
   * Forgets the login: the stored tokens and pages are deleted and every linked account is posted
   * by hand. LinkedIn documents no way for this kind of app to revoke a token
   * (UNVERIFIED), so the person can also remove the app under LinkedIn's Settings, Data privacy,
   * Permitted services.
   */
  router.delete('/organisations/:organisationId/linkedin', (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    requireManager(currentUser(c).id, organisationId);
    const connection = getLinkedinConnection(db, organisationId);
    if (connection !== undefined) {
      try {
        disconnect(db, connection, now());
      } catch (error) {
        if (error instanceof AssignmentRefused) throw conflict(error.message);
        throw error;
      }
      logger.info('LinkedIn disconnected');
    }
    return c.json({ overview: overview(organisationId) });
  });

  return router;
}
