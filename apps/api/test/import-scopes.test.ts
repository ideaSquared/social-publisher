import { beforeAll, describe, expect, it } from 'vitest';
import { IMPORT_KEY_SCOPES } from '@sp/contracts';
import type { CreatedImportKeyDto, ImportKeyDto, ImportKeyScope } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { IMPORT_ROUTE_SCOPES, isAllowed } from '../src/import/scopes.js';
import { Client, createOrganisation, createUser, withDb } from './helpers.js';
import { importCall } from './import-helpers.js';

/**
 * What each import key scope may call. `drafts` may call only `whoami` for now; `build` and
 * `full` may call every route that exists.
 */
let owner: Client;
let organisationId = '';
const keys = {} as Record<ImportKeyScope, string>;

const listPath = (): string => `/api/v1/organisations/${organisationId}/import-keys`;

beforeAll(async () => {
  organisationId = await createOrganisation('Scopes org');
  await createUser('scopes_owner', { organisationId, role: 'owner' });
  owner = await new Client().signIn('scopes_owner@example.test');
  for (const scope of IMPORT_KEY_SCOPES) {
    const made = await owner.post(listPath(), { name: `Key ${scope}`, scope });
    expect(made.status).toBe(201);
    keys[scope] = (made.body as CreatedImportKeyDto).secret;
  }
});

const bodyFor = (method: string): { body?: object } => (method === 'GET' ? {} : { body: {} });

/** Every import route, as a call that would otherwise be accepted or reach its handler. */
const ROUTES: readonly (readonly [string, string])[] = [
  ['POST', '/media'],
  ['POST', '/media/video/start'],
  ['PUT', '/media/video/abc/parts/1'],
  ['GET', '/media/video/abc'],
  ['POST', '/media/video/abc/complete'],
  ['DELETE', '/media/video/abc'],
  ['GET', '/posts'],
  ['PUT', '/posts/ISQ-A01'],
  ['GET', '/posts/ISQ-A01'],
  ['DELETE', '/posts/ISQ-A01'],
];

/** Routes only a full key may call: campaigns, schedule settings and external posts. */
const FULL_ONLY_ROUTES: readonly (readonly [string, string])[] = [
  ['PUT', '/campaigns'],
  ['GET', '/schedule-settings/00000000-0000-4000-8000-000000000000'],
  ['PUT', '/schedule-settings/00000000-0000-4000-8000-000000000000'],
  ['PUT', '/external-posts/ISQ-X01'],
  ['DELETE', '/external-posts/ISQ-X01'],
  ['GET', '/external-posts'],
];

describe('making a key with a scope', () => {
  it('returns the scope and lists it', async () => {
    const made = await owner.post(listPath(), { name: 'Listed', scope: 'drafts' });
    expect((made.body as CreatedImportKeyDto).key.scope).toBe('drafts');
    const listed = (await owner.get(listPath())).body.keys as ImportKeyDto[];
    expect(listed.find((key) => key.name === 'Listed')?.scope).toBe('drafts');
    expect(listed.find((key) => key.name === 'Key build')?.scope).toBe('build');
    expect(listed.find((key) => key.name === 'Key full')?.scope).toBe('full');
  });

  it.each([
    ['missing', { name: 'No scope' }],
    ['unknown', { name: 'Odd scope', scope: 'admin' }],
    ['empty', { name: 'Empty scope', scope: '' }],
    ['not text', { name: 'Number scope', scope: 1 }],
  ])('refuses a scope that is %s', async (_label, body) => {
    const response = await owner.post(listPath(), body);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('validation_failed');
  });

  it('gives a key made without a scope in the database the full scope', async () => {
    // What the migration does to keys that already exist: the column's default.
    const row = await withDb((db) =>
      db
        .insert(schema.importKeys)
        .values({ organisationId, name: 'Old key', keyPrefix: 'sp_import_OLD0', keyHash: 'h-old' })
        .returning()
        .get(),
    );
    expect(row.scope).toBe('full');
  });
});

describe('whoami', () => {
  it.each(IMPORT_KEY_SCOPES)('answers a %s key and says its scope', async (scope) => {
    const response = await importCall('GET', '/whoami', { key: keys[scope] });
    expect(response.status).toBe(200);
    expect(response.body.scope).toBe(scope);
  });
});

describe('a drafts key', () => {
  it.each(ROUTES)('is refused on %s %s with key_scope', async (method, path) => {
    const response = await importCall(method, path, { key: keys.drafts, ...bodyFor(method) });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('key_scope');
    expect(response.body.error.message).toContain('"drafts" scope');
  });

  it.each(FULL_ONLY_ROUTES)('is refused on %s %s with key_scope', async (method, path) => {
    const response = await importCall(method, path, { key: keys.drafts, ...bodyFor(method) });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('key_scope');
  });

  it('is refused a route that does not exist, with the same answer as any other', async () => {
    const response = await importCall('GET', '/nothing-here', { key: keys.drafts });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('key_scope');
  });

  it('does not change anything when it is refused', async () => {
    await importCall('PUT', '/posts/ISQ-A02', { key: keys.drafts, body: {} });
    expect((await importCall('GET', '/posts/ISQ-A02', { key: keys.full })).status).toBe(404);
  });

  it('is still refused without a key before the scope matters', async () => {
    expect((await importCall('PUT', '/posts/ISQ-A01', { body: {} })).status).toBe(401);
  });
});

describe.each(['build', 'full'] as const)('a %s key', (scope) => {
  it.each(ROUTES)('gets past the scope check on %s %s', async (method, path) => {
    const response = await importCall(method, path, { key: keys[scope], ...bodyFor(method) });
    expect(response.body?.error?.code).not.toBe('key_scope');
    expect(response.status).not.toBe(401);
  });

  it('can read a post that does not exist as not found', async () => {
    expect((await importCall('GET', '/posts/ISQ-NONE', { key: keys[scope] })).status).toBe(404);
  });
});

describe('a build key on the full-only routes', () => {
  it.each(FULL_ONLY_ROUTES)('is refused on %s %s with key_scope', async (method, path) => {
    const response = await importCall(method, path, { key: keys.build, ...bodyFor(method) });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('key_scope');
    expect(response.body.error.message).toContain('"build" scope');
  });
});

describe('a full key', () => {
  it.each(FULL_ONLY_ROUTES)('gets past the scope check on %s %s', async (method, path) => {
    const response = await importCall(method, path, { key: keys.full, ...bodyFor(method) });
    expect(response.body?.error?.code).not.toBe('key_scope');
    expect(response.status).not.toBe(401);
  });

  it('still gets the usual 404 for a route that does not exist', async () => {
    expect((await importCall('GET', '/nothing-here', { key: keys.full })).status).toBe(404);
  });
});

describe('the scope table', () => {
  it('lets every scope read, and only the right scopes write', () => {
    const everyone = new Set(['GET /whoami', 'GET /context', 'GET /drafts/:key']);
    const writers = new Set([
      'PUT /drafts/:key',
      'PUT /campaign-suggestions/:key',
      'GET /campaign-suggestions/:key',
    ]);
    const fullOnly = new Set([
      'PUT /campaigns',
      'GET /schedule-settings/:workspaceId',
      'PUT /schedule-settings/:workspaceId',
      'PUT /external-posts/:key',
      'DELETE /external-posts/:key',
      'GET /external-posts',
    ]);
    for (const rule of IMPORT_ROUTE_SCOPES) {
      const name = `${rule.method} ${rule.path}`;
      const expected = everyone.has(name)
        ? IMPORT_KEY_SCOPES
        : fullOnly.has(name)
          ? (['full'] as const)
          : writers.has(name)
            ? (['drafts', 'full'] as const)
            : (['build', 'full'] as const);
      expect(rule.scopes, name).toEqual(expected);
    }
  });

  it('treats a head request as a get, and a trailing slash as the same path', () => {
    expect(isAllowed('drafts', 'HEAD', '/whoami')).toBe(true);
    expect(isAllowed('drafts', 'GET', '/whoami/')).toBe(true);
    expect(isAllowed('drafts', 'HEAD', '/posts/ISQ-A01')).toBe(false);
  });

  it('allows only a full key on a path no row covers, so a forgotten row refuses', () => {
    expect(isAllowed('full', 'GET', '/not-in-the-table')).toBe(true);
    expect(isAllowed('build', 'GET', '/not-in-the-table')).toBe(false);
    expect(isAllowed('drafts', 'GET', '/not-in-the-table')).toBe(false);
    expect(isAllowed('build', 'PATCH', '/whoami')).toBe(false);
  });
});
