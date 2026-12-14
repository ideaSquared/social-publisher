import { eq } from 'drizzle-orm';
import { Router } from 'express';
import {
  createBrandRequestSchema,
  createWorkspaceRequestSchema,
  slugify,
  updateBrandRequestSchema,
  updateWorkspaceRequestSchema,
} from '@sp/contracts';
import type { BrandDto } from '@sp/contracts';
import type { Brand, Database } from '@sp/database';
import { schema } from '@sp/database';
import { currentUser } from '../auth/middleware.js';
import {
  HttpError,
  conflict,
  forbidden,
  isForeignKeyViolation,
  isUniqueViolation,
  notFound,
  parseBody,
  uuidParam,
} from '../http/errors.js';
import {
  canManageOrganisation,
  getBrandAccess,
  getWorkspaceAccess,
  listAccessibleWorkspaces,
  toWorkspaceDto,
} from './access.js';

const { workspaces, brands } = schema;

function toBrandDto(brand: Brand): BrandDto {
  return {
    id: brand.id,
    workspaceId: brand.workspaceId,
    name: brand.name,
    slug: brand.slug,
    description: brand.description,
  };
}

/** The slug the client sent, or one made from the name. Rejects names with no usable characters. */
function resolveSlug(name: string, slug: string | undefined): string {
  const resolved = slug ?? slugify(name);
  if (resolved === '') {
    throw new HttpError(400, 'validation_failed', 'Some fields are not valid.', [
      { path: 'name', message: 'Use at least one letter or number.' },
    ]);
  }
  return resolved;
}

/** Drops keys whose value is undefined, so a partial update only sets what was sent. */
function defined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

/** Mounted behind `requireUser`: every handler here has a signed-in user. */
export function workspaceRouter(db: Database): Router {
  const router = Router();

  router.get('/workspaces', async (req, res) => {
    const accesses = await listAccessibleWorkspaces(db, currentUser(req).id);
    res.json({ workspaces: accesses.map(toWorkspaceDto) });
  });

  router.post('/organisations/:organisationId/workspaces', async (req, res) => {
    const organisationId = uuidParam(req, 'organisationId');
    if (!(await canManageOrganisation(db, currentUser(req).id, organisationId))) {
      // Members and outsiders get the same answer, so organisation IDs cannot be probed.
      throw forbidden('Only an organisation owner or admin can create workspaces.');
    }
    const body = parseBody(createWorkspaceRequestSchema, req);
    try {
      const inserted = await db
        .insert(workspaces)
        .values({
          organisationId,
          name: body.name,
          slug: resolveSlug(body.name, body.slug),
          ...defined({
            description: body.description,
            timezone: body.timezone,
            status: body.status,
          }),
        })
        .returning();
      const workspace = inserted[0];
      if (workspace === undefined) throw new Error('Insert returned no row');
      res.status(201).json({ workspace: toWorkspaceDto({ workspace, canManage: true }) });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflict('A workspace with that slug already exists in this organisation.');
      }
      throw error;
    }
  });

  router.get('/workspaces/:workspaceId', async (req, res) => {
    const access = await getWorkspaceAccess(db, currentUser(req).id, uuidParam(req, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    res.json({ workspace: toWorkspaceDto(access) });
  });

  router.patch('/workspaces/:workspaceId', async (req, res) => {
    const access = await getWorkspaceAccess(db, currentUser(req).id, uuidParam(req, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    if (!access.canManage) throw forbidden('You cannot change this workspace.');
    const body = parseBody(updateWorkspaceRequestSchema, req);
    const updated = await db
      .update(workspaces)
      .set({ ...defined(body), updatedAt: new Date() })
      .where(eq(workspaces.id, access.workspace.id))
      .returning();
    const workspace = updated[0];
    if (workspace === undefined) throw notFound('Workspace not found.');
    res.json({ workspace: toWorkspaceDto({ workspace, canManage: true }) });
  });

  router.get('/workspaces/:workspaceId/brands', async (req, res) => {
    const access = await getWorkspaceAccess(db, currentUser(req).id, uuidParam(req, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    const rows = await db
      .select()
      .from(brands)
      .where(eq(brands.workspaceId, access.workspace.id))
      .orderBy(brands.name);
    res.json({ brands: rows.map(toBrandDto) });
  });

  router.post('/workspaces/:workspaceId/brands', async (req, res) => {
    const access = await getWorkspaceAccess(db, currentUser(req).id, uuidParam(req, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    if (!access.canManage) throw forbidden('You cannot add brands to this workspace.');
    const body = parseBody(createBrandRequestSchema, req);
    try {
      const inserted = await db
        .insert(brands)
        .values({
          // Always the workspace the access check ran on, never an ID from the body.
          workspaceId: access.workspace.id,
          name: body.name,
          slug: resolveSlug(body.name, body.slug),
          ...defined({ description: body.description }),
        })
        .returning();
      const brand = inserted[0];
      if (brand === undefined) throw new Error('Insert returned no row');
      res.status(201).json({ brand: toBrandDto(brand) });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflict('A brand with that slug already exists in this workspace.');
      }
      throw error;
    }
  });

  router.patch('/brands/:brandId', async (req, res) => {
    const access = await getBrandAccess(db, currentUser(req).id, uuidParam(req, 'brandId'));
    if (access === undefined) throw notFound('Brand not found.');
    if (!access.canManage) throw forbidden('You cannot change this brand.');
    const body = parseBody(updateBrandRequestSchema, req);
    const updated = await db
      .update(brands)
      .set({ ...defined(body), updatedAt: new Date() })
      .where(eq(brands.id, access.brand.id))
      .returning();
    const brand = updated[0];
    if (brand === undefined) throw notFound('Brand not found.');
    res.json({ brand: toBrandDto(brand) });
  });

  router.delete('/brands/:brandId', async (req, res) => {
    const access = await getBrandAccess(db, currentUser(req).id, uuidParam(req, 'brandId'));
    if (access === undefined) throw notFound('Brand not found.');
    if (!access.canManage) throw forbidden('You cannot delete this brand.');
    try {
      await db.delete(brands).where(eq(brands.id, access.brand.id));
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw conflict('This brand is still in use and cannot be deleted.');
      }
      throw error;
    }
    res.status(204).end();
  });

  return router;
}
