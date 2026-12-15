import { Hono } from 'hono';
import {
  draftListQuerySchema,
  importDraftRequestSchema,
  rejectDraftRequestSchema,
  updateDraftRequestSchema,
} from '@sp/contracts';
import type {
  DeleteDraftResponse,
  DraftDto,
  DraftListDto,
  DraftResponse,
  UpdateDraftResponse,
} from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppContext, AppEnv } from '../auth/middleware.js';
import type { Database, Draft } from '../db/index.js';
import { schema } from '../db/index.js';
import { forbidden, notFound, parse, parseBody, uuidParam } from '../http/errors.js';
import type { Logger } from '../logger.js';
import { getWorkspaceAccess, listAccessibleWorkspaces } from '../workspaces/access.js';
import {
  deleteDraft,
  listDraftDtos,
  readDraftDto,
  rejectDraft,
  reopenDraft,
  requestFromPatch,
  requeueDraft,
  saveDraft,
} from './service.js';
import { eq } from 'drizzle-orm';

const { drafts } = schema;

export interface DraftRouteDeps {
  readonly db: Database;
  readonly logger: Logger;
}

/**
 * The owner's side of drafts: look at them, change them, reject, reopen, build again, delete.
 * Mounted behind `requireUser`. Anyone who can see a workspace can see its drafts; changing one
 * needs the same right as approving a post there (owner or admin of the organisation, or admin of
 * the workspace). A draft in a workspace the user cannot see does not exist to them.
 */
export function draftRoutes({ db, logger }: DraftRouteDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  const find = (c: AppContext): { draft: Draft; canManage: boolean } => {
    const draft = db
      .select()
      .from(drafts)
      .where(eq(drafts.id, uuidParam(c, 'draftId')))
      .get();
    const access =
      draft === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, draft.workspaceId);
    if (draft === undefined || access === undefined) throw notFound('Draft not found.');
    return { draft, canManage: access.canManage };
  };

  const manageable = (c: AppContext, what: string): { draft: Draft } => {
    const { draft, canManage } = find(c);
    if (!canManage) throw forbidden(`You cannot ${what} drafts in this workspace.`);
    return { draft };
  };

  const view = (draft: Draft, canManage = true): DraftDto => {
    const dto = readDraftDto(db, draft.id, canManage);
    if (dto === undefined) throw notFound('Draft not found.');
    return dto;
  };

  const log = (c: AppContext, action: string, draft: Draft): void => {
    logger.info('Draft changed', { action, draftId: draft.id, userId: currentUser(c).id });
  };

  router.get('/drafts', (c) => {
    const query = parse(draftListQuerySchema, {
      ...(c.req.query('state') === undefined ? {} : { state: c.req.query('state') }),
      ...(c.req.query('brandId') === undefined ? {} : { brandId: c.req.query('brandId') }),
    });
    const accessible = listAccessibleWorkspaces(db, currentUser(c).id);
    const body: DraftListDto = {
      drafts: listDraftDtos(
        db,
        accessible.map(({ workspace, canManage }) => ({ id: workspace.id, canManage })),
        query,
      ),
    };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.get('/drafts/:draftId', (c) => {
    const { draft, canManage } = find(c);
    const body: DraftResponse = { draft: view(draft, canManage) };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.patch('/drafts/:draftId', async (c) => {
    const { draft } = manageable(c, 'change');
    const patch = await parseBody(updateDraftRequestSchema, c);
    // The change is the draft as it is with the patch on top, checked as a whole.
    const merged = parse(importDraftRequestSchema, requestFromPatch(db, draft, patch));
    const targetBrandId = patch.brandId;
    if (targetBrandId !== undefined && targetBrandId !== draft.brandId) {
      // Moving a draft to another brand needs the right there too.
      const brandRow = db
        .select()
        .from(schema.brands)
        .where(eq(schema.brands.id, targetBrandId))
        .get();
      const access =
        brandRow === undefined
          ? undefined
          : getWorkspaceAccess(db, currentUser(c).id, brandRow.workspaceId);
      if (access === undefined) throw notFound('Brand not found.');
      if (!access.canManage) throw forbidden('You cannot change drafts in that workspace.');
    }
    const result = saveDraft(
      db,
      { organisationId: draft.organisationId, now: new Date() },
      draft.key,
      merged,
      { kind: 'owner', draft },
    );
    log(c, `patch_${result.outcome}`, result.draft);
    const body: UpdateDraftResponse = {
      outcome: result.outcome,
      draft: view(result.draft),
      warnings: result.warnings,
    };
    return c.json(body);
  });

  router.post('/drafts/:draftId/reject', async (c) => {
    const { draft } = manageable(c, 'reject');
    const { note } = await parseBody(rejectDraftRequestSchema, c);
    const rejected = rejectDraft(db, draft, note, new Date());
    log(c, 'reject', rejected);
    const body: DraftResponse = { draft: view(rejected) };
    return c.json(body);
  });

  router.post('/drafts/:draftId/reopen', (c) => {
    const { draft } = manageable(c, 'reopen');
    const reopened = reopenDraft(db, draft, new Date());
    log(c, 'reopen', reopened);
    const body: DraftResponse = { draft: view(reopened) };
    return c.json(body);
  });

  router.post('/drafts/:draftId/requeue', (c) => {
    const { draft } = manageable(c, 'build again');
    const queued = requeueDraft(db, draft, new Date());
    log(c, 'requeue', queued);
    const body: DraftResponse = { draft: view(queued) };
    return c.json(body);
  });

  router.delete('/drafts/:draftId', (c) => {
    const { draft } = manageable(c, 'delete');
    deleteDraft(db, draft);
    log(c, 'delete', draft);
    const body: DeleteDraftResponse = { deleted: true, id: draft.id };
    return c.json(body);
  });

  return router;
}
