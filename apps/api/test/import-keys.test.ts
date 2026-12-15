import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { IMPORT_KEY_LIMIT } from '@sp/contracts';
import type { CreatedImportKeyDto, ImportKeyDto, ImportKeyScope } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { Client, anonymous, createOrganisation, createUser, withDb } from './helpers.js';
import { importCall } from './import-helpers.js';

/**
 * Import keys: made and revoked in the app by an organisation's owner or admin, shown in full
 * once, stored only as a hash.
 *
 *   Org A: kay (owner), adam (admin), mel (member)
 *   Org B: olly (owner)
 */
const ids = { orgA: '', orgB: '' };
let kay: Client;
let adam: Client;
let mel: Client;
let olly: Client;
let outsider: Client;

const listPath = (organisationId: string): string =>
  `/api/v1/organisations/${organisationId}/import-keys`;

async function createKey(
  client: Client,
  organisationId: string,
  name: string,
  scope: ImportKeyScope = 'full',
) {
  const response = await client.post(listPath(organisationId), { name, scope });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body as CreatedImportKeyDto;
}

beforeAll(async () => {
  ids.orgA = await createOrganisation('Keys org a');
  ids.orgB = await createOrganisation('Keys org b');
  await createUser('keys_kay', { organisationId: ids.orgA, role: 'owner' });
  await createUser('keys_adam', { organisationId: ids.orgA, role: 'admin' });
  await createUser('keys_mel', { organisationId: ids.orgA, role: 'member' });
  await createUser('keys_olly', { organisationId: ids.orgB, role: 'owner' });
  await createUser('keys_outsider');
  kay = await new Client().signIn('keys_kay@example.test');
  adam = await new Client().signIn('keys_adam@example.test');
  mel = await new Client().signIn('keys_mel@example.test');
  olly = await new Client().signIn('keys_olly@example.test');
  outsider = await new Client().signIn('keys_outsider@example.test');
});

describe('making a key', () => {
  it('shows the whole key once, with a recognisable prefix and at least 32 random bytes', async () => {
    const made = await createKey(kay, ids.orgA, 'Generator on my laptop');
    expect(made.secret).toMatch(/^sp_import_[A-Za-z0-9_-]{43,}$/);
    expect(made.key).toMatchObject({
      organisationId: ids.orgA,
      name: 'Generator on my laptop',
      prefix: made.secret.slice(0, 14),
      lastUsedAt: null,
      revokedAt: null,
      createdByName: 'keys_kay',
    });
    // The part shown for identification is far too short to use.
    expect(made.key.prefix.length).toBeLessThan(made.secret.length / 3);
  });

  it('is not in any later response, and only its hash is stored', async () => {
    const made = await createKey(kay, ids.orgA, 'Stored as a hash');
    const listed = await kay.get(listPath(ids.orgA));
    expect(JSON.stringify(listed.body)).not.toContain(made.secret);
    expect(JSON.stringify(listed.body)).not.toContain(made.secret.slice(14));
    const row = await withDb((db) =>
      db
        .select()
        .from(schema.importKeys)
        .all()
        .find((key) => key.id === made.key.id),
    );
    expect(row?.keyHash).toBe(createHash('sha256').update(made.secret).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(made.secret);
  });

  it('is never cached', async () => {
    const response = await kay.post(listPath(ids.orgA), { name: 'No cache', scope: 'full' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('gives each key different bytes', async () => {
    const a = await createKey(kay, ids.orgA, 'One');
    const b = await createKey(kay, ids.orgA, 'Two');
    expect(a.secret).not.toBe(b.secret);
  });

  it.each([
    ['empty', { name: '', scope: 'full' }],
    ['blank', { name: '   ', scope: 'full' }],
    ['too long', { name: 'x'.repeat(81), scope: 'full' }],
    ['no name', { scope: 'full' }],
    ['an unknown field', { name: 'Fine', scope: 'full', role: 'owner' }],
  ])('refuses a name that is %s', async (_label, body) => {
    expect((await kay.post(listPath(ids.orgA), body)).status).toBe(400);
  });

  it('stops at the limit of keys in use, and revoked keys do not count', async () => {
    const orgId = await createOrganisation('Keys limit org');
    await createUser('keys_limit', { organisationId: orgId, role: 'owner' });
    const owner = await new Client().signIn('keys_limit@example.test');
    const first = await createKey(owner, orgId, 'Key 0');
    for (let i = 1; i < IMPORT_KEY_LIMIT; i += 1) await createKey(owner, orgId, `Key ${i}`);
    const refused = await owner.post(listPath(orgId), { name: 'One too many', scope: 'full' });
    expect(refused.status).toBe(409);
    expect((await owner.post(`/api/v1/import-keys/${first.key.id}/revoke`)).status).toBe(200);
    expect((await owner.post(listPath(orgId), { name: 'Room again', scope: 'full' })).status).toBe(
      201,
    );
  });
});

describe('who may manage keys', () => {
  it('lets an owner and an admin list and make keys', async () => {
    expect(
      (await adam.post(listPath(ids.orgA), { name: 'Made by admin', scope: 'build' })).status,
    ).toBe(201);
    const listed = await adam.get(listPath(ids.orgA));
    expect(listed.status).toBe(200);
    const names = (listed.body.keys as ImportKeyDto[]).map((key) => key.name);
    expect(names).toContain('Made by admin');
    expect(names).toContain('Generator on my laptop');
  });

  it('refuses an ordinary member, with a reason', async () => {
    expect((await mel.get(listPath(ids.orgA))).status).toBe(403);
    expect((await mel.post(listPath(ids.orgA), { name: 'Nope', scope: 'full' })).status).toBe(403);
  });

  it('treats an organisation the user is not in as not existing', async () => {
    expect((await olly.get(listPath(ids.orgA))).status).toBe(404);
    expect((await olly.post(listPath(ids.orgA), { name: 'Nope', scope: 'full' })).status).toBe(404);
    expect((await outsider.get(listPath(ids.orgA))).status).toBe(404);
    expect((await kay.get(listPath(ids.orgB))).status).toBe(404);
    expect((await kay.get('/api/v1/organisations/not-an-id/import-keys')).status).toBe(404);
  });

  it('needs a signed-in user', async () => {
    expect((await anonymous().get(listPath(ids.orgA))).status).toBe(401);
    expect((await anonymous().post(listPath(ids.orgA), { name: 'x', scope: 'full' })).status).toBe(
      401,
    );
    expect(
      (await anonymous().post(`/api/v1/import-keys/${crypto.randomUUID()}/revoke`)).status,
    ).toBe(401);
  });

  it('keeps one organisation’s keys out of another’s list', async () => {
    await createKey(olly, ids.orgB, 'Org B key');
    const listA = (await kay.get(listPath(ids.orgA))).body.keys as ImportKeyDto[];
    expect(listA.some((key) => key.name === 'Org B key')).toBe(false);
    const listB = (await olly.get(listPath(ids.orgB))).body.keys as ImportKeyDto[];
    expect(listB.map((key) => key.name)).toEqual(['Org B key']);
  });
});

describe('using and revoking a key', () => {
  it('works at once, records when it was last used, and stops working at once when revoked', async () => {
    const made = await createKey(kay, ids.orgA, 'Short lived');
    expect((await importCall('GET', '/whoami', { key: made.secret })).status).toBe(200);
    const used = (await kay.get(listPath(ids.orgA))).body.keys as ImportKeyDto[];
    expect(used.find((key) => key.id === made.key.id)?.lastUsedAt).not.toBeNull();

    const revoked = await kay.post(`/api/v1/import-keys/${made.key.id}/revoke`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.key.revokedAt).not.toBeNull();
    expect((await importCall('GET', '/whoami', { key: made.secret })).status).toBe(401);

    // It stays in the list, marked, so what existed is visible.
    const after = (await kay.get(listPath(ids.orgA))).body.keys as ImportKeyDto[];
    expect(after.find((key) => key.id === made.key.id)?.revokedAt).not.toBeNull();
  });

  it('can be revoked again without harm, and does not come back', async () => {
    const made = await createKey(kay, ids.orgA, 'Twice');
    const first = await kay.post(`/api/v1/import-keys/${made.key.id}/revoke`);
    const second = await kay.post(`/api/v1/import-keys/${made.key.id}/revoke`);
    expect(second.status).toBe(200);
    expect(second.body.key.revokedAt).toBe(first.body.key.revokedAt);
  });

  it('is revoked only by someone who manages that organisation', async () => {
    const made = await createKey(kay, ids.orgA, 'Guarded');
    expect((await mel.post(`/api/v1/import-keys/${made.key.id}/revoke`)).status).toBe(403);
    expect((await olly.post(`/api/v1/import-keys/${made.key.id}/revoke`)).status).toBe(404);
    expect((await kay.post(`/api/v1/import-keys/${crypto.randomUUID()}/revoke`)).status).toBe(404);
    expect((await importCall('GET', '/whoami', { key: made.secret })).status).toBe(200);
    expect((await adam.post(`/api/v1/import-keys/${made.key.id}/revoke`)).status).toBe(200);
  });
});
