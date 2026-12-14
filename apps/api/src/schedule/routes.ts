import { Hono } from 'hono';
import { scheduleSettingsRequestSchema } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppContext, AppEnv } from '../auth/middleware.js';
import type { Database } from '../db/index.js';
import { forbidden, notFound, parseBody, uuidParam } from '../http/errors.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { loadScheduleSettings, saveScheduleSettings } from './service.js';

/** Mounted behind `requireUser`. Schedule settings are for the people who manage the workspace. */
export function scheduleRoutes(db: Database): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const managerAccess = (c: AppContext) => {
    const access = getWorkspaceAccess(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    if (!access.canManage) throw forbidden("You cannot see or change this workspace's schedule.");
    return access;
  };

  router.get('/workspaces/:workspaceId/schedule-settings', (c) => {
    const access = managerAccess(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ settings: loadScheduleSettings(db, access.workspace.id) });
  });

  router.put('/workspaces/:workspaceId/schedule-settings', async (c) => {
    const access = managerAccess(c);
    const body = await parseBody(scheduleSettingsRequestSchema, c);
    return c.json({ settings: saveScheduleSettings(db, access.workspace.id, body) });
  });

  return router;
}
