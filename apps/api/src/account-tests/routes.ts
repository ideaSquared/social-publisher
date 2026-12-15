import { Hono } from 'hono';
import { startAccountTestsRequestSchema, workspaceScopeQuerySchema } from '@sp/contracts';
import type {
  AccountTestListDto,
  AccountTestResponse,
  StartAccountTestsResponse,
} from '@sp/contracts';
import { z } from 'zod';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { ContentDeps } from '../content-routes.js';
import { testImageBytes } from './test-image.js';
import { testVideoBytes } from './test-video.js';
import { forbidden, notFound, parse, parseBody, uuidParam } from '../http/errors.js';
import { resolveScope } from '../overview/scope.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import {
  getTestRow,
  listTests,
  resolveTest,
  retryDelete,
  startAccountTests,
  toTestDto,
} from './service.js';

const listQuerySchema = workspaceScopeQuerySchema.extend({ accountId: z.uuid().optional() });

/** Mounted behind `requireUser`. Starting, retrying and resolving need the right to manage the account. */
export function accountTestRoutes(deps: ContentDeps): Hono<AppEnv> {
  const { db } = deps;
  const router = new Hono<AppEnv>();
  const testDeps = { db, storage: deps.storage, providers: deps.providers, logger: deps.logger };
  const now = (): Date => new Date();

  const loadManaged = (userId: string, testId: string) => {
    const row = getTestRow(db, testId);
    const access =
      row === undefined ? undefined : getWorkspaceAccess(db, userId, row.test.workspaceId);
    if (row === undefined || access === undefined) throw notFound('Test not found.');
    if (!access.canManage) throw forbidden('You cannot manage tests for this account.');
    return row;
  };

  /** The picture a test posts, so the confirmation can show exactly what will appear. */
  router.get('/account-tests/image', () => {
    return new Response(testImageBytes(), {
      headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' },
    });
  });

  /**
   * The video a TikTok test posts, so the confirmation can show exactly what will appear. Answers
   * a single byte range too, because some browsers will not play a video without that.
   */
  router.get('/account-tests/video', (c) => {
    const bytes = testVideoBytes();
    const headers = {
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=86400',
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('Range') ?? '');
    if (range !== null && (range[1] !== '' || range[2] !== '')) {
      const size = bytes.length;
      const first = range[1] === '' ? Math.max(size - Number(range[2]), 0) : Number(range[1]);
      const last =
        range[1] === '' || range[2] === '' ? size - 1 : Math.min(Number(range[2]), size - 1);
      if (first > last || first >= size) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      }
      return new Response(bytes.slice(first, last + 1), {
        status: 206,
        headers: {
          ...headers,
          'Content-Range': `bytes ${first}-${last}/${size}`,
          'Content-Length': String(last - first + 1),
        },
      });
    }
    return new Response(bytes, { headers: { ...headers, 'Content-Length': String(bytes.length) } });
  });

  router.get('/account-tests', (c) => {
    const query = parse(listQuerySchema, c.req.query());
    const scope = resolveScope(db, currentUser(c).id, query.workspaceId);
    const body: AccountTestListDto = { tests: listTests(db, scope.ids, now(), query.accountId) };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.get('/account-tests/:testId', (c) => {
    const row = getTestRow(db, uuidParam(c, 'testId'));
    const access =
      row === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, row.test.workspaceId);
    if (row === undefined || access === undefined) throw notFound('Test not found.');
    const body: AccountTestResponse = { test: toTestDto(row, now()) };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.post('/account-tests', async (c) => {
    const body = await parseBody(startAccountTestsRequestSchema, c);
    const result: StartAccountTestsResponse = startAccountTests(
      { ...testDeps, now },
      currentUser(c).id,
      body,
    );
    // The scheduler starts the test: a failure to plan must not fail the request.
    if (result.tests.length > 0) await deps.onScheduleChanged().catch(() => undefined);
    return c.json(result, 201);
  });

  router.post('/account-tests/:testId/retry-delete', async (c) => {
    const row = loadManaged(currentUser(c).id, uuidParam(c, 'testId'));
    retryDelete(db, row.test.id, now());
    await deps.onScheduleChanged().catch(() => undefined);
    const fresh = getTestRow(db, row.test.id);
    if (fresh === undefined) throw notFound('Test not found.');
    const body: AccountTestResponse = { test: toTestDto(fresh, now()) };
    return c.json(body);
  });

  router.post('/account-tests/:testId/resolve', async (c) => {
    const row = loadManaged(currentUser(c).id, uuidParam(c, 'testId'));
    await resolveTest({ ...testDeps, now }, row.test.id, currentUser(c).id);
    const fresh = getTestRow(db, row.test.id);
    if (fresh === undefined) throw notFound('Test not found.');
    const body: AccountTestResponse = { test: toTestDto(fresh, now()) };
    return c.json(body);
  });

  return router;
}
