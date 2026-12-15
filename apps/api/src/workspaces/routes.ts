import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  createBrandRequestSchema,
  createWorkspaceRequestSchema,
  knownVentureColour,
  slugify,
  updateBrandRequestSchema,
  updateWorkspaceRequestSchema,
} from '@sp/contracts';
import type { BrandDto } from '@sp/contracts';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Brand, Database } from '../db/index.js';
import { schema } from '../db/index.js';
import {
  conflict,
  forbidden,
  invalid,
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
  if (resolved === '')
    throw invalid([{ path: 'name', message: 'Use at least one letter or number.' }]);
  return resolved;
}

/** Drops keys whose value is undefined, so a partial update only sets what was sent. */
export function defined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

/** Mounted behind `requireUser`: every handler here has a signed-in user. */
export function workspaceRoutes(db: Database): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get('/workspaces', (c) =>
    c.json({ workspaces: listAccessibleWorkspaces(db, currentUser(c).id).map(toWorkspaceDto) }),
  );

  router.post('/organisations/:organisationId/workspaces', async (c) => {
    const organisationId = uuidParam(c, 'organisationId');
    if (!canManageOrganisation(db, currentUser(c).id, organisationId)) {
      // Members and outsiders get the same answer, so organisation IDs cannot be probed.
      throw forbidden('Only an organisation owner or admin can create workspaces.');
    }
    const body = await parseBody(createWorkspaceRequestSchema, c);
    try {
      const workspace = db
        .insert(workspaces)
        .values({
          organisationId,
          name: body.name,
          slug: resolveSlug(body.name, body.slug),
          // A venture named like one of the four starts with its brand colour.
          colour: knownVentureColour(body.name),
          ...defined({
            description: body.description,
            timezone: body.timezone,
            status: body.status,
          }),
        })
        .returning()
        .get();
      return c.json({ workspace: toWorkspaceDto({ workspace, canManage: true }) }, 201);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflict('A workspace with that slug already exists in this organisation.');
      }
      throw error;
    }
  });

  router.get('/workspaces/:workspaceId', (c) => {
    const access = getWorkspaceAccess(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    return c.json({ workspace: toWorkspaceDto(access) });
  });

  router.patch('/workspaces/:workspaceId', async (c) => {
    const access = getWorkspaceAccess(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    if (!access.canManage) throw forbidden('You cannot change this workspace.');
    const body = await parseBody(updateWorkspaceRequestSchema, c);
    if (
      body.colour !== undefined &&
      !canManageOrganisation(db, currentUser(c).id, access.workspace.organisationId)
    ) {
      throw forbidden("Only an organisation owner or admin can change a venture's colour.");
    }
    const workspace = db
      .update(workspaces)
      .set({ ...defined(body), updatedAt: new Date() })
      .where(eq(workspaces.id, access.workspace.id))
      .returning()
      .get();
    if (workspace === undefined) throw notFound('Workspace not found.');
    return c.json({ workspace: toWorkspaceDto({ workspace, canManage: true }) });
  });

  router.get('/workspaces/:workspaceId/brands', (c) => {
    const access = getWorkspaceAccess(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    const rows = db
      .select()
      .from(brands)
      .where(eq(brands.workspaceId, access.workspace.id))
      .orderBy(brands.name)
      .all();
    return c.json({ brands: rows.map(toBrandDto) });
  });

  router.post('/workspaces/:workspaceId/brands', async (c) => {
    const access = getWorkspaceAccess(db, currentUser(c).id, uuidParam(c, 'workspaceId'));
    if (access === undefined) throw notFound('Workspace not found.');
    if (!access.canManage) throw forbidden('You cannot add brands to this workspace.');
    const body = await parseBody(createBrandRequestSchema, c);
    try {
      const brand = db
        .insert(brands)
        .values({
          // Always the workspace the access check ran on, never an ID from the body.
          workspaceId: access.workspace.id,
          name: body.name,
          slug: resolveSlug(body.name, body.slug),
          ...defined({ description: body.description }),
        })
        .returning()
        .get();
      return c.json({ brand: toBrandDto(brand) }, 201);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflict('A brand with that slug already exists in this workspace.');
      }
      throw error;
    }
  });

  router.patch('/brands/:brandId', async (c) => {
    const access = getBrandAccess(db, currentUser(c).id, uuidParam(c, 'brandId'));
    if (access === undefined) throw notFound('Brand not found.');
    if (!access.canManage) throw forbidden('You cannot change this brand.');
    const body = await parseBody(updateBrandRequestSchema, c);
    const brand = db
      .update(brands)
      .set({ ...defined(body), updatedAt: new Date() })
      .where(eq(brands.id, access.brand.id))
      .returning()
      .get();
    if (brand === undefined) throw notFound('Brand not found.');
    return c.json({ brand: toBrandDto(brand) });
  });

  router.delete('/brands/:brandId', (c) => {
    const access = getBrandAccess(db, currentUser(c).id, uuidParam(c, 'brandId'));
    if (access === undefined) throw notFound('Brand not found.');
    if (!access.canManage) throw forbidden('You cannot delete this brand.');
    try {
      db.delete(brands).where(eq(brands.id, access.brand.id)).run();
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw conflict('This brand is still in use and cannot be deleted.');
      }
      throw error;
    }
    return c.body(null, 204);
  });

  return router;
}
