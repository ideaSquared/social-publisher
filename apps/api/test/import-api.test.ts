import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CAPTION_MAX_LENGTH, MEDIA_MAX_BYTES } from '@sp/contracts';
import type { ApprovalListDto, CreatedImportKeyDto, PostDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import type { VariantStatus } from '@sp/contracts';
import {
  Client,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  fakeJpeg,
  mediaIdsOf,
  withDb,
} from './helpers.js';
import { importCall } from './import-helpers.js';
import { PNG_FIXTURES } from './png-fixtures.js';
import { testTimes } from './schedule-helpers.js';

/**
 * The import API against the real Worker, Durable Object, SQLite and R2.
 *
 *   Org A: alice (owner)
 *     Workspace "Example Studio" (schedule settings saved; week 1 starts Monday 5 Jan 2099)
 *       Brand "Alpha Brand": Instagram alpha_ig, Facebook "Alpha Page", LinkedIn alpha-co,
 *         X alpha_x, TikTok tt_one and tt_two
 *       Brand "Beta Brand": Instagram beta_ig only
 *       Brand "Dup": X dup_one
 *     Workspace "Solo Workspace" (no schedule settings): brand "Solo" with Instagram solo_ig
 *     Workspace "Twin": brands "Twin One" and "Twin Two"
 *     Workspace "Other Studio": brand "Dup" (so the name "Dup" is ambiguous)
 *   Org B: olly (owner), with a brand also called "Alpha Brand"
 */
const ids = { orgA: '', orgB: '', studio: '', solo: '', twin: '', other: '' };
const brands = { alpha: '', beta: '', dup: '', solo: '', twinOne: '', otherDup: '', orgB: '' };
let alice: Client;
let key = '';
let keyId = '';
let orgBKey = '';

type Body = Record<string, unknown>;

/** A valid push for the "Alpha Brand": LinkedIn and X, planned for the given week and weekday. */
function body(overrides: Body = {}, week = 1, weekday = 2): Body {
  return {
    brand: 'Alpha Brand',
    campaign: 'Launch Campaign',
    title: 'A title',
    format: 'text',
    pillar: 'Education',
    checkNotes: 'Check the link first.',
    link: 'https://example.com/page',
    plannedWeek: week,
    plannedWeekday: weekday,
    variants: [
      { platform: 'LinkedIn', caption: 'A LinkedIn caption.' },
      { platform: 'X', caption: 'An X caption.' },
    ],
    ...overrides,
  };
}

const put = (postKey: string, payload: unknown, useKey: string | undefined = key) =>
  importCall('PUT', `/posts/${postKey}`, { key: useKey, body: payload });
const get = (postKey: string) => importCall('GET', `/posts/${postKey}`, { key });
const del = (postKey: string) => importCall('DELETE', `/posts/${postKey}`, { key });

const mediaOfPost = (postKey: string) =>
  withDb((db) => {
    const found = db.select().from(schema.posts).where(eq(schema.posts.importRef, postKey)).get();
    return found === undefined ? [] : mediaIdsOf(db, found.id);
  });
const dbPost = (postKey: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.posts)
      .all()
      .find((post) => post.importRef === postKey),
  );

const dbVariants = (postId: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.publicationVariants)
      .where(eq(schema.publicationVariants.postId, postId))
      .all(),
  );

async function setVariantStatus(postId: string, status: VariantStatus, extra: Body = {}) {
  await withDb((db) => {
    db.update(schema.publicationVariants)
      .set({ status, ...extra })
      .where(eq(schema.publicationVariants.postId, postId))
      .run();
  });
}

const addAccount = (
  workspaceId: string,
  brandId: string,
  platform: 'instagram' | 'x' | 'facebook' | 'linkedin' | 'tiktok',
  handle: string,
) =>
  withDb((db) => {
    db.insert(schema.socialAccounts).values({ workspaceId, brandId, platform, handle }).run();
  });

beforeAll(async () => {
  ids.orgA = await createOrganisation('Import org a');
  ids.orgB = await createOrganisation('Import org b');
  await createUser('imp_alice', { organisationId: ids.orgA, role: 'owner' });
  await createUser('imp_olly', { organisationId: ids.orgB, role: 'owner' });
  ids.studio = await createWorkspace(ids.orgA, 'Example Studio');
  ids.solo = await createWorkspace(ids.orgA, 'Solo Workspace');
  ids.twin = await createWorkspace(ids.orgA, 'Twin');
  ids.other = await createWorkspace(ids.orgA, 'Other Studio');
  const workspaceB = await createWorkspace(ids.orgB, 'Org B Studio');
  brands.alpha = await createBrand(ids.studio, 'Alpha Brand');
  brands.beta = await createBrand(ids.studio, 'Beta Brand');
  brands.dup = await createBrand(ids.studio, 'Dup');
  brands.solo = await createBrand(ids.solo, 'Solo');
  brands.twinOne = await createBrand(ids.twin, 'Twin One');
  await createBrand(ids.twin, 'Twin Two');
  brands.otherDup = await createBrand(ids.other, 'Dup');
  brands.orgB = await createBrand(workspaceB, 'Alpha Brand');

  await addAccount(ids.studio, brands.alpha, 'instagram', 'alpha_ig');
  await addAccount(ids.studio, brands.alpha, 'facebook', 'Alpha Page');
  await addAccount(ids.studio, brands.alpha, 'linkedin', 'alpha-co');
  await addAccount(ids.studio, brands.alpha, 'x', 'alpha_x');
  await addAccount(ids.studio, brands.alpha, 'tiktok', 'tt_one');
  await addAccount(ids.studio, brands.alpha, 'tiktok', 'tt_two');
  await addAccount(ids.studio, brands.beta, 'instagram', 'beta_ig');
  await addAccount(ids.studio, brands.dup, 'x', 'dup_one');
  await addAccount(ids.solo, brands.solo, 'instagram', 'solo_ig');
  await addAccount(workspaceB, brands.orgB, 'instagram', 'orgb_ig');

  alice = await new Client().signIn('imp_alice@example.test');
  const made = await alice.post(`/api/v1/organisations/${ids.orgA}/import-keys`, {
    name: 'Test generator',
    scope: 'full',
  });
  expect(made.status).toBe(201);
  key = (made.body as CreatedImportKeyDto).secret;
  keyId = (made.body as CreatedImportKeyDto).key.id;
  const olly = await new Client().signIn('imp_olly@example.test');
  orgBKey = (
    (await olly.post(`/api/v1/organisations/${ids.orgB}/import-keys`, { name: 'B', scope: 'full' }))
      .body as CreatedImportKeyDto
  ).secret;

  const settings = await alice.put(`/api/v1/workspaces/${ids.studio}/schedule-settings`, {
    week1Start: '2099-01-05',
    breakStart: null,
    breakWeeks: 0,
    times: testTimes,
  });
  expect(settings.status).toBe(200);
});

// ---------------------------------------------------------------------------------------------

describe('authentication', () => {
  const noKeyBody = {
    error: { code: 'unauthenticated', message: 'A valid import key is needed.' },
  };

  it('answers a missing, unknown, malformed or revoked key identically', async () => {
    const revoked = (
      await alice.post(`/api/v1/organisations/${ids.orgA}/import-keys`, {
        name: 'Soon revoked',
        scope: 'full',
      })
    ).body as CreatedImportKeyDto;
    await alice.post(`/api/v1/import-keys/${revoked.key.id}/revoke`);
    const attempts = [
      importCall('GET', '/whoami', { headers: { 'cf-connecting-ip': '203.0.113.1' } }),
      importCall('GET', '/whoami', {
        key: `sp_import_${'x'.repeat(43)}`,
        headers: { 'cf-connecting-ip': '203.0.113.1' },
      }),
      importCall('GET', '/whoami', {
        key: 'not-a-key',
        headers: { 'cf-connecting-ip': '203.0.113.1' },
      }),
      importCall('GET', '/whoami', {
        key: 'sp_import_'.padEnd(500, 'y'),
        headers: { 'cf-connecting-ip': '203.0.113.1' },
      }),
      importCall('GET', '/whoami', {
        key: revoked.secret,
        headers: { 'cf-connecting-ip': '203.0.113.1' },
      }),
      importCall('GET', '/whoami', {
        headers: { authorization: 'Basic abc', 'cf-connecting-ip': '203.0.113.1' },
      }),
      importCall('GET', '/whoami', {
        headers: { authorization: `Bearer ${key} extra`, 'cf-connecting-ip': '203.0.113.1' },
      }),
    ];
    for (const response of await Promise.all(attempts)) {
      expect(response.status).toBe(401);
      expect(response.body).toEqual(noKeyBody);
      expect(response.headers.get('www-authenticate')).toBe('Bearer');
    }
  });

  it('applies to every import route, including unknown ones', async () => {
    for (const [method, path] of [
      ['GET', '/whoami'],
      ['POST', '/media'],
      ['PUT', '/posts/ISQ-V00'],
      ['GET', '/posts/ISQ-V00'],
      ['DELETE', '/posts/ISQ-V00'],
      ['GET', '/nothing-here'],
    ] as const) {
      const response = await importCall(method, path, {
        headers: { 'cf-connecting-ip': '203.0.113.2' },
      });
      expect(response.status, `${method} ${path}`).toBe(401);
    }
  });

  it('does not accept a signed-in browser session on its own', async () => {
    expect((await alice.get(`/api/v1/import/whoami`)).status).toBe(401);
    expect((await alice.put(`/api/v1/import/posts/ISQ-S01`, body())).status).toBe(401);
    expect((await alice.get(`/api/v1/import/posts/ISQ-S01`)).status).toBe(401);
    expect((await alice.delete(`/api/v1/import/posts/ISQ-S01`)).status).toBe(401);
    expect((await alice.post(`/api/v1/import/media?brand=Alpha`, {})).status).toBe(401);
    expect(await dbPost('ISQ-S01')).toBeUndefined();
  });

  it('does not accept an import key on any other route', async () => {
    for (const [method, path] of [
      ['GET', '/api/v1/auth/session'],
      ['GET', '/api/v1/workspaces'],
      ['GET', `/api/v1/workspaces/${ids.studio}/posts`],
      ['GET', '/api/v1/approvals'],
      ['GET', `/api/v1/organisations/${ids.orgA}/import-keys`],
      ['POST', `/api/v1/organisations/${ids.orgA}/import-keys`],
      ['POST', '/api/v1/setup/owner'],
      ['GET', '/api/v1/health/ready-not-a-route'],
    ] as const) {
      const response = await exports_default(method, path);
      expect(response.status, `${method} ${path}`).toBeGreaterThanOrEqual(401);
      expect(response.status, `${method} ${path}`).toBeLessThanOrEqual(404);
      expect(JSON.stringify(response.body), `${method} ${path}`).not.toContain('Alpha Brand');
    }
  });

  async function exports_default(method: string, path: string) {
    const { exports } = await import('cloudflare:workers');
    const response = await exports.default.fetch(
      new Request(`https://app.test${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        ...(method === 'GET' ? {} : { body: '{}' }),
      }),
    );
    return { status: response.status, body: await response.text() };
  }

  it('refuses an address that keeps failing, then lets other addresses through', async () => {
    const address = { 'cf-connecting-ip': '198.51.100.9' };
    for (let i = 0; i < 20; i += 1) {
      expect((await importCall('GET', '/whoami', { key: 'wrong', headers: address })).status).toBe(
        401,
      );
    }
    const blocked = await importCall('GET', '/whoami', { key, headers: address });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(blocked.body.error.code).toBe('too_many_attempts');
    const elsewhere = await importCall('GET', '/whoami', {
      key,
      headers: { 'cf-connecting-ip': '198.51.100.10' },
    });
    expect(elsewhere.status).toBe(200);
  });

  it('does not count a good key as a failure', async () => {
    const address = { 'cf-connecting-ip': '198.51.100.20' };
    for (let i = 0; i < 30; i += 1) {
      expect((await importCall('GET', '/whoami', { key, headers: address })).status).toBe(200);
    }
  });

  it('skips the same-origin check on purpose: it is a script, not a browser', async () => {
    const response = await importCall('PUT', '/posts/ISQ-O01', {
      key,
      body: body({}, 20, 1),
      headers: { Origin: 'https://elsewhere.example' },
    });
    expect(response.status).toBe(201);
  });

  it('never lets a key reach another organisation', async () => {
    const whoami = await importCall('GET', '/whoami', { key: orgBKey });
    expect(JSON.stringify(whoami.body)).not.toContain('Example Studio');
    expect(JSON.stringify(whoami.body)).toContain('orgb_ig');
    const crossed = await put('ISQ-X01', body({ brandId: brands.orgB, brand: undefined }));
    expect(crossed.status).toBe(422);
    expect((await put('ISQ-X02', body({ brand: 'Alpha Brand' }), orgBKey)).status).toBe(422);
  });
});

// ---------------------------------------------------------------------------------------------

describe('whoami', () => {
  it('lists the organisation, workspaces, brands and accounts, and nothing secret', async () => {
    // A Discord account with a stored webhook and a Meta-linked one, to prove none of it leaks.
    await withDb((db) => {
      db.insert(schema.socialAccounts)
        .values({
          workspaceId: ids.solo,
          brandId: brands.solo,
          platform: 'discord',
          handle: 'Solo Server',
          discordWebhookCiphertext: 'CIPHERTEXT-THAT-MUST-NOT-LEAK',
          discordChannelId: '1234567890',
          platformAccountId: 'PLATFORM-ID-THAT-MUST-NOT-LEAK',
        })
        .run();
    });
    const response = await importCall('GET', '/whoami', { key });
    expect(response.status).toBe(200);
    expect(response.body.organisation).toEqual({ name: 'Import org a' });
    const studio = response.body.workspaces.find(
      (w: { name: string }) => w.name === 'Example Studio',
    );
    expect(studio).toMatchObject({
      id: ids.studio,
      timezone: 'Europe/London',
      scheduleSettingsSaved: true,
    });
    const alpha = studio.brands.find((b: { name: string }) => b.name === 'Alpha Brand');
    expect(alpha.id).toBe(brands.alpha);
    expect(alpha.accounts).toEqual(
      expect.arrayContaining([
        {
          platform: 'instagram',
          platformLabel: 'Instagram',
          name: 'alpha_ig',
          displayName: '@alpha_ig',
        },
        {
          platform: 'facebook',
          platformLabel: 'Facebook',
          name: 'Alpha Page',
          displayName: 'Alpha Page',
        },
        { platform: 'tiktok', platformLabel: 'TikTok', name: 'tt_two', displayName: '@tt_two' },
      ]),
    );
    const solo = response.body.workspaces.find(
      (w: { name: string }) => w.name === 'Solo Workspace',
    );
    expect(solo.scheduleSettingsSaved).toBe(false);

    const text = JSON.stringify(response.body);
    for (const forbidden of [
      'CIPHERTEXT',
      'PLATFORM-ID',
      '1234567890',
      'webhook',
      'token',
      'secret',
      'hash',
      'Org B Studio',
      'orgb_ig',
    ]) {
      expect(text.toLowerCase(), forbidden).not.toContain(forbidden.toLowerCase());
    }
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

// ---------------------------------------------------------------------------------------------

describe('request checking', () => {
  it('refuses an oversize body before reading it', async () => {
    const big = JSON.stringify(body({ checkNotes: 'x'.repeat(300 * 1024) }));
    const response = await importCall('PUT', '/posts/ISQ-BIG', {
      key,
      raw: big,
      contentType: 'application/json',
    });
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('payload_too_large');
    expect(await dbPost('ISQ-BIG')).toBeUndefined();
  });

  it('refuses a body that is not JSON, or not sent as JSON', async () => {
    expect(
      (
        await importCall('PUT', '/posts/ISQ-J01', {
          key,
          raw: '{not json',
          contentType: 'application/json',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await importCall('PUT', '/posts/ISQ-J01', {
          key,
          raw: JSON.stringify(body()),
          contentType: 'text/plain',
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await importCall('PUT', '/posts/ISQ-J01', {
          key,
          raw: '[]',
          contentType: 'application/json',
        })
      ).status,
    ).toBe(400);
  });

  it.each([
    ['an unknown field', { captions: [] }, 'captions'],
    ['no brand', { brand: undefined }, 'brand'],
    ['both brand and brandId', { brandId: crypto.randomUUID() }, 'brand'],
    ['an empty title', { title: '' }, 'title'],
    ['no variants', { variants: [] }, 'variants'],
    [
      'an unknown platform',
      { variants: [{ platform: 'Threads', caption: 'x' }] },
      'variants.0.platform',
    ],
    ['an empty caption', { variants: [{ platform: 'X', caption: '' }] }, 'variants.0.caption'],
    [
      'an unknown variant field',
      { variants: [{ platform: 'X', caption: 'x', hashtags: [] }] },
      'variants.0',
    ],
    ['a week without a weekday', { plannedWeek: 3, plannedWeekday: undefined }, 'plannedWeekday'],
    ['a week and a date', { plannedDate: '2099-03-03' }, 'plannedDate'],
    ['a weekday of 8', { plannedWeekday: 8 }, 'plannedWeekday'],
    [
      'a date that is not real',
      { plannedWeek: undefined, plannedWeekday: undefined, plannedDate: '2099-02-30' },
      'plannedDate',
    ],
    ['a link that is not https', { link: 'http://example.com' }, 'link'],
    [
      'a caption too long to store',
      { variants: [{ platform: 'X', caption: 'x'.repeat(CAPTION_MAX_LENGTH + 1) }] },
      'variants.0.caption',
    ],
    ['an image id that is not an id', { mediaAssetId: 'abc' }, 'mediaAssetId'],
  ])('refuses %s with the field named', async (_label, change, path) => {
    const response = await put('ISQ-V01', body(change as Body));
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('validation_failed');
    const paths = (response.body.error.fields as Array<{ path: string }>).map((f) => f.path);
    expect(
      paths.some(
        (p) => p === path || p.startsWith(`${path}.`) || path.startsWith(`${p}.`) || p === '',
      ),
    ).toBe(true);
    expect(await dbPost('ISQ-V01')).toBeUndefined();
  });

  it.each(['bad key', '-start', 'a/b', 'x'.repeat(41), 'é'])(
    'refuses the post key %j',
    async (postKey) => {
      const response = await put(encodeURIComponent(postKey), body());
      expect(response.status).toBe(400);
    },
  );

  it('answers with no stack trace or internals', async () => {
    const response = await put('ISQ-V02', body({ title: 5 }));
    const text = JSON.stringify(response.body);
    expect(text).not.toMatch(/\bat \w+.*\.ts|node_modules|stack/i);
  });

  it('has nothing at other paths', async () => {
    expect((await importCall('GET', '/nothing', { key })).status).toBe(404);
    expect((await importCall('POST', '/posts/ISQ-V01', { key, body: {} })).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------

describe('creating a post', () => {
  it('creates it waiting for approval, in the right brand, with its campaign, details and times', async () => {
    const response = await put('ISQ-C01', body({}, 1, 2));
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body).toMatchObject({
      outcome: 'created',
      key: 'ISQ-C01',
      approvalState: 'awaiting_approval',
      newContentSinceRejection: false,
    });
    expect(response.body.webPath).toBe(`/posts/${response.body.postId}`);
    expect(response.body.variants).toEqual([
      expect.objectContaining({
        platform: 'linkedin',
        account: '@alpha-co',
        status: 'imported',
        skipReason: null,
        // Week 1 is Monday 5 January 2099, so Tuesday is the 6th. LinkedIn goes out at 08:00.
        plannedAt: '2099-01-06T08:00:00.000Z',
        warnings: [],
      }),
      expect.objectContaining({
        platform: 'x',
        account: '@alpha_x',
        plannedAt: '2099-01-06T12:30:00.000Z',
      }),
    ]);
    expect(response.body.warnings).toEqual([]);

    const post = await dbPost('ISQ-C01');
    expect(post).toMatchObject({
      source: 'import',
      importRef: 'ISQ-C01',
      postCode: 'ISQ-C01',
      brandId: brands.alpha,
      workspaceId: ids.studio,
      organisationId: ids.orgA,
      createdBy: null,
      title: 'A title',
      pillar: 'Education',
      format: 'text',
      checkNotes: 'Check the link first.',
      link: 'https://example.com/page',
      plannedWeek: 1,
      plannedWeekday: 2,
      approvalState: 'awaiting_approval',
    });
    expect(post?.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(post?.lastImportedAt).toBeInstanceOf(Date);
    const variants = await dbVariants(post?.id ?? '');
    expect(variants).toHaveLength(2);
    for (const variant of variants) {
      expect(variant).toMatchObject({
        status: 'draft',
        scheduledAt: null,
        plannedAtSource: 'calculated',
      });
    }
    const campaign = await withDb((db) => db.select().from(schema.campaigns).all());
    expect(
      campaign.filter((c) => c.name === 'Launch Campaign' && c.brandId === brands.alpha),
    ).toHaveLength(1);
  });

  it('shows up in "needs approval" like a hand-made post, with its import fields', async () => {
    const list = (await alice.get('/api/v1/approvals')).body as ApprovalListDto;
    const item = list.items.find((entry) => entry.post.importRef === 'ISQ-C01');
    expect(item?.post).toMatchObject({
      source: 'import',
      postCode: 'ISQ-C01',
      campaignName: 'Launch Campaign',
      approvalState: 'awaiting_approval',
      brandName: 'Alpha Brand',
    });
    expect(item?.post.lastImportedAt).not.toBeNull();
    const single = (await alice.get(`/api/v1/posts/${item?.post.id}`)).body.post as PostDto;
    expect(single.source).toBe('import');
  });

  it('gives a post made in the composer source "composer" and no import key', async () => {
    const made = await alice.post(`/api/v1/workspaces/${ids.studio}/posts`, {
      brandId: brands.alpha,
      title: 'By hand',
      mediaAssetId: null,
      variants: [],
    });
    expect(made.body.post).toMatchObject({
      source: 'composer',
      importRef: null,
      lastImportedAt: null,
    });
  });

  it('matches the campaign ignoring case and makes one per brand', async () => {
    await put('ISQ-C02', body({ campaign: 'launch CAMPAIGN' }, 1, 3));
    await put(
      'ISQ-C03',
      body(
        {
          brand: undefined,
          brandId: brands.dup,
          campaign: 'Launch Campaign',
          variants: [{ platform: 'X', caption: 'c' }],
        },
        1,
        4,
      ),
    );
    const campaigns = await withDb((db) => db.select().from(schema.campaigns).all());
    const named = campaigns.filter((c) => c.name.toLowerCase() === 'launch campaign');
    expect(named.map((c) => c.brandId).sort()).toEqual([brands.alpha, brands.dup].sort());
    const first = await dbPost('ISQ-C01');
    const second = await dbPost('ISQ-C02');
    expect(second?.campaignId).toBe(first?.campaignId);
  });

  it('works without a campaign, a format, a link or a slot, and says no times were worked out', async () => {
    const response = await put('ISQ-C04', {
      brand: 'Alpha Brand',
      title: 'Bare',
      variants: [{ platform: 'LinkedIn', caption: 'Only this.' }],
    });
    expect(response.status).toBe(201);
    expect(response.body.variants[0].plannedAt).toBeNull();
    expect(response.body.warnings.join(' ')).toMatch(/No planned slot/);
    expect(await dbPost('ISQ-C04')).toMatchObject({ campaignId: null, format: null, link: null });
  });

  it('uses a fixed date as it is', async () => {
    const response = await put(
      'ISQ-C05',
      body({ plannedWeek: undefined, plannedWeekday: undefined, plannedDate: '2099-03-10' }),
    );
    expect(response.status).toBe(201);
    expect(response.body.variants[0].plannedAt).toBe('2099-03-10T08:00:00.000Z');
  });

  it('warns, without refusing, when a week and weekday cannot become a date (no week 1)', async () => {
    const response = await put(
      'ISQ-C06',
      body({ brand: 'Solo', variants: [{ platform: 'Instagram', caption: 'c' }] }),
    );
    expect(response.status).toBe(201);
    expect(response.body.warnings.join(' ')).toMatch(
      /planned for Week 1 · Tue, but the Solo Workspace workspace has no week 1 saved.*Send plannedDate/,
    );
    expect(response.body.variants[0].plannedAt).toBeNull();
  });

  it('warns about a caption over the platform limit, and an Instagram post with no image', async () => {
    const response = await put(
      'ISQ-C07',
      body({
        brand: 'Alpha Brand',
        variants: [
          { platform: 'X', caption: 'x'.repeat(300) },
          { platform: 'Instagram', caption: 'An Instagram caption.' },
        ],
      }),
    );
    expect(response.status).toBe(201);
    const [x, instagram] = response.body.variants;
    expect(x.warnings.join(' ')).toMatch(/300 characters\. X allows 280/);
    expect(instagram.warnings).toEqual(['Instagram posts need an image.']);
  });

  it('says a carousel or video is posted by hand', async () => {
    const response = await put(
      'ISQ-C08',
      body({ format: 'carousel', variants: [{ platform: 'Instagram', caption: 'Swipe.' }] }),
    );
    expect(response.status).toBe(201);
    expect(response.body.warnings.join(' ')).toMatch(/format is carousel.*posted by hand/i);
    // No image is needed for a carousel, so Instagram has nothing to complain about.
    expect(response.body.variants[0].warnings).toEqual([]);
    const post = (await alice.get(`/api/v1/posts/${response.body.postId}`)).body.post as PostDto;
    expect(post.variants[0]?.publishMode).toBe('manual');
  });

  it('records no schedule: nothing can be published until the owner approves', async () => {
    const post = await dbPost('ISQ-C01');
    const variants = await dbVariants(post?.id ?? '');
    expect(variants.every((v) => v.status === 'draft' && v.scheduledAt === null)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------

describe('matching brands', () => {
  const variants = [{ platform: 'X', caption: 'c' }];

  it.each([['alpha brand'], ['ALPHABRAND'], ['  Alpha-Brand! ']])(
    'matches the brand name %j ignoring case, spaces and punctuation',
    async (name) => {
      const response = await put(`ISQ-B${name.length}`, body({ brand: name, variants }, 2, 1));
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect((await dbPost(`ISQ-B${name.length}`))?.brandId).toBe(brands.alpha);
    },
  );

  it('matches a workspace name when the workspace has a single brand', async () => {
    const response = await put(
      'ISQ-B20',
      body({ brand: 'solo workspace', variants: [{ platform: 'Instagram', caption: 'c' }] }),
    );
    expect(response.status).toBe(201);
    expect((await dbPost('ISQ-B20'))?.brandId).toBe(brands.solo);
  });

  it('prefers a brand name to a workspace name', async () => {
    // "Solo" is both the brand and part of nothing else: the brand wins by name.
    const response = await put(
      'ISQ-B21',
      body({ brand: 'Solo', variants: [{ platform: 'Instagram', caption: 'c' }] }),
    );
    expect((await dbPost('ISQ-B21'))?.brandId).toBe(brands.solo);
    expect(response.status).toBe(201);
  });

  it('accepts an explicit brand id', async () => {
    const response = await put(
      'ISQ-B22',
      body({
        brand: undefined,
        brandId: brands.beta,
        variants: [{ platform: 'Instagram', caption: 'c' }],
      }),
    );
    expect(response.status).toBe(201);
    expect((await dbPost('ISQ-B22'))?.brandId).toBe(brands.beta);
  });

  it('refuses a name that matches several brands, and says which', async () => {
    const response = await put('ISQ-B23', body({ brand: 'Dup', variants }));
    expect(response.status).toBe(422);
    expect(response.body.error.fields[0].message).toMatch(
      /Several brands are called "Dup".*Example Studio.*Other Studio.*brandId/,
    );
    expect(
      (await put('ISQ-B23', body({ brand: undefined, brandId: brands.dup, variants }))).status,
    ).toBe(201);
  });

  it('refuses a workspace name when the workspace has several brands', async () => {
    const response = await put('ISQ-B24', body({ brand: 'Twin', variants }));
    expect(response.status).toBe(422);
    expect(response.body.error.fields[0].message).toMatch(/several brands: Twin One.*Twin Two/);
  });

  it('refuses a brand nobody has, and an id nobody has', async () => {
    expect((await put('ISQ-B25', body({ brand: 'Nobody', variants }))).status).toBe(422);
    expect(
      (await put('ISQ-B25', body({ brand: undefined, brandId: crypto.randomUUID(), variants })))
        .status,
    ).toBe(422);
    expect((await put('ISQ-B25', body({ brand: '!!!', variants }))).status).toBe(422);
    expect(await dbPost('ISQ-B25')).toBeUndefined();
  });
});

describe('matching accounts', () => {
  it('chooses the only account on a platform, and understands platform names as the sheet writes them', async () => {
    const response = await put(
      'ISQ-A01',
      body(
        {
          variants: [
            { platform: 'Twitter', caption: 'a' },
            { platform: 'LinkedIn', caption: 'b' },
            { platform: 'facebook', caption: 'c' },
            { platform: 'IG', caption: 'd' },
          ],
        },
        3,
        1,
      ),
    );
    expect(response.status).toBe(201);
    expect(
      response.body.variants.map((v: { platform: string; account: string }) => [
        v.platform,
        v.account,
      ]),
    ).toEqual([
      ['x', '@alpha_x'],
      ['linkedin', '@alpha-co'],
      ['facebook', 'Alpha Page'],
      ['instagram', '@alpha_ig'],
    ]);
  });

  it('needs the caller to name one when there are several, and refuses to guess', async () => {
    const response = await put(
      'ISQ-A02',
      body({
        variants: [
          { platform: 'TikTok', caption: 'c' },
          { platform: 'X', caption: 'c' },
        ],
      }),
    );
    expect(response.status).toBe(422);
    expect(response.body.error.fields).toEqual([
      {
        path: 'variants.0.account',
        message: expect.stringMatching(
          /2 TikTok accounts \(@tt_one, @tt_two\)\. Name the one to use/,
        ),
      },
    ]);
    expect(await dbPost('ISQ-A02')).toBeUndefined();
  });

  it('takes the named account, ignoring case, spaces and a leading @', async () => {
    for (const [n, name] of ['tt_two', '@TT_Two', ' tt_two '].entries()) {
      const response = await put(
        `ISQ-A0${3 + n}`,
        body({ variants: [{ platform: 'TikTok', caption: 'c', account: name }] }, 3, 2),
      );
      expect(response.status, name).toBe(201);
      expect(response.body.variants[0].account).toBe('@tt_two');
    }
  });

  it('matches a page name for a platform that uses them', async () => {
    const response = await put(
      'ISQ-A06',
      body({ variants: [{ platform: 'Facebook', caption: 'c', account: 'alpha page' }] }, 3, 3),
    );
    expect(response.status).toBe(201);
    expect(response.body.variants[0].account).toBe('Alpha Page');
  });

  it('refuses a named account the brand does not have on that platform', async () => {
    const response = await put(
      'ISQ-A07',
      body({ variants: [{ platform: 'TikTok', caption: 'c', account: 'tt_three' }] }),
    );
    expect(response.status).toBe(422);
    expect(response.body.error.fields[0].message).toMatch(/no TikTok account called "tt_three"/);
    const elsewhere = await put(
      'ISQ-A07',
      body({ variants: [{ platform: 'X', caption: 'c', account: 'dup_one' }] }),
    );
    expect(elsewhere.status).toBe(422);
  });

  it('refuses two variants for the same account', async () => {
    const response = await put(
      'ISQ-A08',
      body({
        variants: [
          { platform: 'X', caption: 'a' },
          { platform: 'Twitter', caption: 'b' },
        ],
      }),
    );
    expect(response.status).toBe(422);
    expect(response.body.error.fields[0].message).toMatch(/same account/);
  });

  it('skips a variant for a platform the brand has no account on, and imports the rest', async () => {
    const response = await put(
      'ISQ-A09',
      body(
        {
          brand: 'Beta Brand',
          variants: [
            { platform: 'Instagram', caption: 'In' },
            { platform: 'LinkedIn', caption: 'Li' },
          ],
        },
        3,
        4,
      ),
    );
    expect(response.status).toBe(201);
    expect(response.body.variants).toEqual([
      expect.objectContaining({ platform: 'instagram', status: 'imported', account: '@beta_ig' }),
      expect.objectContaining({
        platform: 'linkedin',
        status: 'skipped',
        account: null,
        skipReason: 'no LinkedIn account for Beta Brand',
        plannedAt: null,
      }),
    ]);
    const post = await dbPost('ISQ-A09');
    expect(await dbVariants(post?.id ?? '')).toHaveLength(1);
  });

  it('refuses the whole push when every variant is skipped', async () => {
    const response = await put(
      'ISQ-A10',
      body({ brand: 'Beta Brand', variants: [{ platform: 'LinkedIn', caption: 'Li' }] }),
    );
    expect(response.status).toBe(422);
    expect(response.body.error.fields[0].message).toBe(
      'skipped: no LinkedIn account for Beta Brand',
    );
    expect(await dbPost('ISQ-A10')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------

describe('pushing again', () => {
  it('changes nothing when the same content is sent twice, in any order', async () => {
    const first = await put('ISQ-R01', body({}, 4, 1));
    expect(first.body.outcome).toBe('created');
    const before = await dbPost('ISQ-R01');
    const variantsBefore = await dbVariants(before?.id ?? '');
    const reordered = body({}, 4, 1);
    reordered['variants'] = [...(reordered['variants'] as unknown[])].reverse();
    for (const payload of [body({}, 4, 1), reordered]) {
      const again = await put('ISQ-R01', payload);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({
        outcome: 'unchanged',
        postId: first.body.postId,
        approvalState: 'awaiting_approval',
      });
      expect(again.body.variants.map((v: { plannedAt: string }) => v.plannedAt).sort()).toEqual(
        first.body.variants.map((v: { plannedAt: string }) => v.plannedAt).sort(),
      );
    }
    const after = await dbPost('ISQ-R01');
    expect(after).toEqual(before);
    expect(await dbVariants(after?.id ?? '')).toEqual(variantsBefore);
  });

  it('matches the key ignoring case, like a post code', async () => {
    const again = await put('isq-r01', body({}, 4, 1));
    expect(again.body).toMatchObject({ outcome: 'unchanged' });
  });

  it.each([
    ['title', { title: 'A new title' }],
    [
      'a caption',
      {
        variants: [
          { platform: 'LinkedIn', caption: 'Different.' },
          { platform: 'X', caption: 'An X caption.' },
        ],
      },
    ],
    ['the notes', { checkNotes: 'Something else.' }],
    ['the link', { link: 'https://example.com/other' }],
    ['the pillar', { pillar: 'Other' }],
    ['the campaign', { campaign: 'Another Campaign' }],
    ['the format', { format: 'card' }],
    ['the slot', { plannedWeekday: 5 }],
    [
      'an account being dropped',
      { variants: [{ platform: 'LinkedIn', caption: 'A LinkedIn caption.' }] },
    ],
  ])('sees a change to %s and updates in place', async (_label, change) => {
    const created = await put('ISQ-R02', body({}, 4, 2));
    const updated = await put('ISQ-R02', body(change as Body, 4, 2));
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body).toMatchObject({
      outcome: 'updated',
      postId: created.body.postId,
      approvalState: 'awaiting_approval',
    });
    // Back again: another change.
    expect((await put('ISQ-R02', body({}, 4, 2))).body.outcome).toBe('updated');
    await put('ISQ-R02', body({}, 4, 2));
    await withDb((db) => {
      db.delete(schema.posts).where(eq(schema.posts.importRef, 'ISQ-R02')).run();
    });
  });

  it('writes the new content, and keeps a time the owner typed in', async () => {
    const created = await put('ISQ-R03', body({}, 4, 3));
    const post = await dbPost('ISQ-R03');
    const manual = new Date('2099-01-20T10:45:00.000Z');
    await withDb((db) => {
      const linkedin = db
        .select({ id: schema.publicationVariants.id })
        .from(schema.publicationVariants)
        .innerJoin(
          schema.socialAccounts,
          eq(schema.socialAccounts.id, schema.publicationVariants.socialAccountId),
        )
        .where(eq(schema.publicationVariants.postId, post?.id ?? ''))
        .all();
      const one = linkedin.find((row) => row.id !== undefined);
      db.update(schema.publicationVariants)
        .set({ plannedAt: manual, plannedAtSource: 'manual' })
        .where(eq(schema.publicationVariants.id, one?.id ?? ''))
        .run();
    });
    const lastBefore = post?.lastImportedAt?.getTime() ?? 0;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const updated = await put(
      'ISQ-R03',
      body(
        {
          title: 'Retitled',
          variants: [
            { platform: 'LinkedIn', caption: 'New words.' },
            { platform: 'X', caption: 'More new words.' },
          ],
        },
        4,
        3,
      ),
    );
    expect(updated.body.outcome).toBe('updated');
    const after = await dbPost('ISQ-R03');
    expect(after?.title).toBe('Retitled');
    expect(after?.lastImportedAt?.getTime() ?? 0).toBeGreaterThan(lastBefore);
    const variants = await dbVariants(after?.id ?? '');
    expect(variants.map((v) => v.caption).sort()).toEqual(['More new words.', 'New words.']);
    expect(
      variants.filter((v) => v.plannedAtSource === 'manual').map((v) => v.plannedAt?.toISOString()),
    ).toEqual([manual.toISOString()]);
    expect(created.body.postId).toBe(updated.body.postId);
  });

  it('does not undo an edit the owner made, when the same content is pushed again', async () => {
    await put('ISQ-R04', body({}, 4, 4));
    const post = await dbPost('ISQ-R04');
    await alice.put(`/api/v1/posts/${post?.id}`, {
      brandId: brands.alpha,
      title: 'Edited by the owner',
      mediaAssetId: null,
      holdForApproval: true,
      variants: [],
    });
    const again = await put('ISQ-R04', body({}, 4, 4));
    expect(again.body.outcome).toBe('unchanged');
    expect((await dbPost('ISQ-R04'))?.title).toBe('Edited by the owner');
  });

  it('treats a skipped variant that finds its account later as a change', async () => {
    const payload = body(
      {
        brand: 'Beta Brand',
        variants: [
          { platform: 'Instagram', caption: 'In' },
          { platform: 'X', caption: 'Ex' },
        ],
      },
      5,
      1,
    );
    expect((await put('ISQ-R05', payload)).body.variants[1].status).toBe('skipped');
    await addAccount(ids.studio, brands.beta, 'x', 'beta_x');
    const again = await put('ISQ-R05', payload);
    expect(again.body.outcome).toBe('updated');
    expect(again.body.variants[1]).toMatchObject({ status: 'imported', account: '@beta_x' });
  });
});

// ---------------------------------------------------------------------------------------------

describe('what happens to a post by its state', () => {
  async function approve(postId: string) {
    const response = await alice.post(`/api/v1/posts/${postId}/approve`, {});
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  }

  it('sends an approved post back to approval when its content changes, clearing its schedule', async () => {
    const created = await put('ISQ-S10', body({}, 6, 1));
    await approve(created.body.postId);
    const approved = await dbPost('ISQ-S10');
    expect(approved?.approvalState).toBe('approved');
    expect(
      (await dbVariants(approved?.id ?? '')).every(
        (v) => v.status === 'scheduled' && v.scheduledAt !== null,
      ),
    ).toBe(true);

    // The same content again: still approved, still scheduled.
    const same = await put('ISQ-S10', body({}, 6, 1));
    expect(same.body).toMatchObject({ outcome: 'unchanged', approvalState: 'approved' });
    expect((await dbVariants(approved?.id ?? '')).every((v) => v.status === 'scheduled')).toBe(
      true,
    );

    const changed = await put(
      'ISQ-S10',
      body(
        {
          title: 'New title',
          variants: [
            { platform: 'LinkedIn', caption: 'Reworded.' },
            { platform: 'X', caption: 'An X caption.' },
          ],
        },
        6,
        1,
      ),
    );
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      outcome: 'reopened_for_approval',
      approvalState: 'awaiting_approval',
      postId: created.body.postId,
    });
    expect(changed.body.message).toMatch(
      /approved.*waiting for approval again.*times were cleared/,
    );
    const after = await dbPost('ISQ-S10');
    expect(after).toMatchObject({
      approvalState: 'awaiting_approval',
      approvalDecidedBy: null,
      approvalDecidedAt: null,
      title: 'New title',
    });
    const variants = await dbVariants(after?.id ?? '');
    expect(variants.every((v) => v.status === 'draft' && v.scheduledAt === null)).toBe(true);
    expect(variants.map((v) => v.caption)).toContain('Reworded.');
    // It is in the approval list again.
    const list = (await alice.get('/api/v1/approvals')).body as ApprovalListDto;
    expect(list.items.some((item) => item.post.importRef === 'ISQ-S10')).toBe(true);
  });

  it('keeps a rejected post rejected when new content arrives, and says so', async () => {
    const created = await put('ISQ-S11', body({}, 6, 2));
    expect(
      (await alice.post(`/api/v1/posts/${created.body.postId}/reject`, { reason: 'Too salesy.' }))
        .status,
    ).toBe(200);
    const same = await put('ISQ-S11', body({}, 6, 2));
    expect(same.body).toMatchObject({
      outcome: 'unchanged',
      approvalState: 'rejected',
      newContentSinceRejection: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const changed = await put('ISQ-S11', body({ title: 'Softer' }, 6, 2));
    expect(changed.body).toMatchObject({
      outcome: 'updated',
      approvalState: 'rejected',
      newContentSinceRejection: true,
    });
    expect(changed.body.message).toMatch(/still rejected/);
    const post = await dbPost('ISQ-S11');
    expect(post).toMatchObject({
      approvalState: 'rejected',
      approvalNote: 'Too salesy.',
      title: 'Softer',
    });
    expect(post?.lastImportedAt?.getTime()).toBeGreaterThan(
      post?.approvalDecidedAt?.getTime() ?? 0,
    );
    expect((await get('ISQ-S11')).body.newContentSinceRejection).toBe(true);
    // Reopening in the app puts it back in the list.
    expect((await alice.post(`/api/v1/posts/${created.body.postId}/reopen`)).status).toBe(200);
    expect((await get('ISQ-S11')).body).toMatchObject({
      approvalState: 'awaiting_approval',
      newContentSinceRejection: false,
    });
  });

  it.each([
    ['published', 'has already been published'],
    ['publishing', 'is being published now'],
    ['deleted', 'was published and then deleted'],
  ] as const)('refuses to change a post with an account that is %s', async (status, reason) => {
    const postKey = `ISQ-S2-${status}`;
    const created = await put(postKey, body({}, 7, 1));
    await setVariantStatus(created.body.postId, status);
    const before = await dbPost(postKey);
    const changed = await put(postKey, body({ title: 'Changed' }, 7, 1));
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('conflict');
    expect(changed.body.error.message).toContain(reason);
    expect(await dbPost(postKey)).toEqual(before);
    // The same content is not a conflict: nothing is being changed.
    const same = await put(postKey, body({}, 7, 1));
    expect(same.status).toBe(200);
    expect(same.body.outcome).toBe('unchanged');
  });

  it('also refuses when the last attempt may have reached the platform', async () => {
    const created = await put('ISQ-S30', body({}, 7, 2));
    await setVariantStatus(created.body.postId, 'failed', { failureKind: 'uncertain' });
    const changed = await put('ISQ-S30', body({ title: 'Changed' }, 7, 2));
    expect(changed.status).toBe(409);
    expect(changed.body.error.message).toMatch(/may have been published/);
  });

  it('lets a clearly failed attempt be replaced', async () => {
    const created = await put('ISQ-S31', body({}, 7, 3));
    expect((await alice.post(`/api/v1/posts/${created.body.postId}/approve`, {})).status).toBe(200);
    await setVariantStatus(created.body.postId, 'failed', { failureKind: 'rejected' });
    expect((await put('ISQ-S31', body({ title: 'Fixed' }, 7, 3))).body.outcome).toBe(
      'reopened_for_approval',
    );
  });

  it('refuses a post made in the composer with the same code, and leaves it alone', async () => {
    const made = await alice.post(`/api/v1/workspaces/${ids.studio}/posts`, {
      brandId: brands.alpha,
      title: 'Made by hand',
      postCode: 'ISQ-HAND',
      mediaAssetId: null,
      variants: [],
    });
    expect(made.status).toBe(201);
    const response = await put('isq-hand', body({}, 8, 1));
    expect(response.status).toBe(409);
    expect(response.body.error.message).toMatch(/was not imported/);
    const stored = (await alice.get(`/api/v1/posts/${made.body.post.id}`)).body.post as PostDto;
    expect(stored).toMatchObject({
      title: 'Made by hand',
      source: 'composer',
      importRef: null,
      variants: [],
    });
    // Nor can the import API read or delete it by that key.
    expect((await get('ISQ-HAND')).status).toBe(404);
    expect((await del('ISQ-HAND')).status).toBe(404);
    expect((await alice.get(`/api/v1/posts/${made.body.post.id}`)).status).toBe(200);
  });

  it('refuses to move a post to another brand', async () => {
    await put('ISQ-S40', body({}, 8, 2));
    const moved = await put(
      'ISQ-S40',
      body({ brand: 'Beta Brand', variants: [{ platform: 'Instagram', caption: 'c' }] }, 8, 2),
    );
    expect(moved.status).toBe(409);
    expect(moved.body.error.message).toMatch(/different brand/);
  });

  it('refuses a post key that belongs to a different organisation without saying so', async () => {
    await put('ISQ-S50', body({}, 8, 3));
    const other = await importCall('GET', '/posts/ISQ-S50', { key: orgBKey });
    expect(other.status).toBe(404);
    expect((await importCall('DELETE', '/posts/ISQ-S50', { key: orgBKey })).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------

describe('reading a post back', () => {
  it('gives its state and each account’s status', async () => {
    const created = await put('ISQ-G01', body({}, 9, 1));
    const response = await get('ISQ-G01');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      key: 'ISQ-G01',
      postId: created.body.postId,
      webPath: created.body.webPath,
      approvalState: 'awaiting_approval',
      newContentSinceRejection: false,
    });
    expect(response.body.lastImportedAt).not.toBeNull();
    expect(response.body.variants).toEqual([
      expect.objectContaining({
        platform: 'linkedin',
        account: '@alpha-co',
        status: 'draft',
        publishedUrl: null,
        plannedAt: '2099-03-02T08:00:00.000Z',
      }),
      expect.objectContaining({
        platform: 'x',
        account: '@alpha_x',
        status: 'draft',
        publishedUrl: null,
      }),
    ]);
  });

  it('shows the published address once an account is published', async () => {
    const created = await put('ISQ-G02', body({}, 9, 2));
    await setVariantStatus(created.body.postId, 'published', {
      publishedAt: new Date('2099-01-13T08:00:00.000Z'),
      externalUrl: 'https://platform.example/post/123',
      externalPostId: '123',
    });
    const response = await get('ISQ-G02');
    expect(response.body.variants[0]).toMatchObject({
      status: 'published',
      publishedAt: '2099-01-13T08:00:00.000Z',
      publishedUrl: 'https://platform.example/post/123',
    });
    // Nothing else about the platform is in it.
    expect(JSON.stringify(response.body)).not.toContain('externalPostId');
    expect(JSON.stringify(response.body)).not.toContain('"123"');
  });

  it('answers 404 for a key that was never imported', async () => {
    expect((await get('ISQ-NONE')).status).toBe(404);
  });
});

describe('withdrawing a post', () => {
  it('deletes a post that is waiting for approval, and the key can be used again', async () => {
    const created = await put('ISQ-D01', body({}, 10, 1));
    const response = await del('ISQ-D01');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      outcome: 'deleted',
      key: 'ISQ-D01',
      postId: created.body.postId,
    });
    expect((await get('ISQ-D01')).status).toBe(404);
    expect((await alice.get(`/api/v1/posts/${created.body.postId}`)).status).toBe(404);
    expect((await put('ISQ-D01', body({}, 10, 1))).body.outcome).toBe('created');
  });

  it('deletes a rejected post', async () => {
    const created = await put('ISQ-D02', body({}, 10, 2));
    await alice.post(`/api/v1/posts/${created.body.postId}/reject`, {});
    expect((await del('ISQ-D02')).status).toBe(200);
  });

  it.each(['scheduled', 'ready_to_post'] as const)(
    'only asks to delete a post with an account that is %s',
    async (status) => {
      const postKey = `ISQ-D1-${status}`;
      const created = await put(postKey, body({}, 11, 1));
      await setVariantStatus(created.body.postId, status);
      expect((await del(postKey)).status).toBe(202);
      expect((await get(postKey)).status).toBe(200);
    },
  );

  it.each(['publishing', 'published', 'failed'] as const)(
    'refuses a post with an account that is %s',
    async (status) => {
      const postKey = `ISQ-D1-${status}`;
      const created = await put(postKey, body({}, 11, 1));
      await setVariantStatus(created.body.postId, status);
      const response = await del(postKey);
      expect(response.status).toBe(409);
      expect((await get(postKey)).status).toBe(200);
    },
  );

  it('answers 404 for a key that is not there', async () => {
    expect((await del('ISQ-D99')).status).toBe(404);
  });
});

describe('deleting an approved post needs a person too', () => {
  const decide = (decision: 'delete' | 'keep', postIds: readonly string[], who: Client = alice) =>
    who.post('/api/v1/approvals/deletion-requests', { decision, postIds });
  const requested = async (): Promise<string[]> =>
    (
      (await alice.get('/api/v1/approvals?state=deletion_requested')).body as ApprovalListDto
    ).items.map((item) => item.post.id);
  /** An approved post the key has asked to delete. */
  async function asked(postKey: string, weekday: number): Promise<string> {
    const { postId } = (await put(postKey, body({}, 12, weekday))).body;
    expect((await alice.post(`/api/v1/posts/${postId}/approve`, {})).status).toBe(200);
    expect((await del(postKey)).status).toBe(202);
    return postId;
  }

  it('records the request and leaves the post approved and scheduled', async () => {
    const { postId } = (await put('ISQ-DR01', body({}, 12, 1))).body;
    await alice.post(`/api/v1/posts/${postId}/approve`, {});
    const before = await dbVariants(postId);
    const response = await del('ISQ-DR01');
    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({
      outcome: 'deletion_requested',
      key: 'ISQ-DR01',
      postId,
      message: expect.stringContaining('Needs approval'),
    });
    const state = (await get('ISQ-DR01')).body;
    expect(state.approvalState).toBe('approved');
    expect(state.deletionRequestedAt).not.toBeNull();
    expect(await dbVariants(postId)).toEqual(before);
    expect(await requested()).toContain(postId);

    // Asking again is not a confirmation.
    expect((await del('ISQ-DR01')).status).toBe(202);
    expect((await get('ISQ-DR01')).body.deletionRequestedAt).toBe(state.deletionRequestedAt);
  });

  it('cannot be confirmed with the import key', async () => {
    const postId = await asked('ISQ-DR02', 2);
    const path = '/approvals/deletion-requests';
    const payload = { decision: 'delete', postIds: [postId] };
    expect((await importCall('POST', path, { key, body: payload })).status).toBe(404);
    const anonymous = await new Client().post(`/api/v1${path}`, payload);
    expect(anonymous.status).toBe(401);
    expect((await get('ISQ-DR02')).status).toBe(200);
  });

  it('is deleted once a person confirms, and the key can be used again', async () => {
    const postId = await asked('ISQ-DR03', 3);
    const response = await decide('delete', [postId]);
    expect(response.body.results).toEqual([{ postId, outcome: 'deleted', reason: null }]);
    expect((await get('ISQ-DR03')).status).toBe(404);
    expect(await dbVariants(postId)).toEqual([]);
    expect((await put('ISQ-DR03', body({}, 12, 3))).body.outcome).toBe('created');
  });

  it('is left as it was when a person keeps it', async () => {
    const postId = await asked('ISQ-DR04', 4);
    expect((await decide('keep', [postId])).body.results[0].outcome).toBe('kept');
    expect((await get('ISQ-DR04')).body).toMatchObject({
      approvalState: 'approved',
      deletionRequestedAt: null,
    });
    expect(await requested()).not.toContain(postId);
  });

  it('refuses a post nobody asked to delete, and still decides the others', async () => {
    const other = (await put('ISQ-DR05', body({}, 12, 5))).body.postId;
    const postId = await asked('ISQ-DR06', 6);
    const { results } = (await decide('delete', [other, postId])).body;
    expect(results.map((result: { outcome: string }) => result.outcome)).toEqual([
      'refused',
      'deleted',
    ]);
    expect((await get('ISQ-DR05')).status).toBe(200);
  });

  it('refuses a post that has gone out since the request', async () => {
    const postId = await asked('ISQ-DR07', 7);
    await setVariantStatus(postId, 'published', { publishedAt: new Date() });
    const { results } = (await decide('delete', [postId])).body;
    expect(results[0]).toMatchObject({ outcome: 'refused' });
    expect(results[0].reason).toMatch(/gone out/);
    expect((await get('ISQ-DR07')).status).toBe(200);
  });

  it('is dropped when new content is pushed', async () => {
    const postId = await asked('ISQ-DR08', 1);
    await put('ISQ-DR08', body({ title: 'The remake' }, 12, 1));
    expect((await get('ISQ-DR08')).body.deletionRequestedAt).toBeNull();
    expect((await decide('delete', [postId])).body.results[0].outcome).toBe('refused');
  });

  it('cannot be decided by someone in another organisation', async () => {
    const postId = await asked('ISQ-DR09', 2);
    const olly = await new Client().signIn('imp_olly@example.test');
    expect((await decide('delete', [postId], olly)).body.results[0]).toMatchObject({
      outcome: 'refused',
      reason: 'Post not found.',
    });
    expect((await get('ISQ-DR09')).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------

describe('images', () => {
  const png = (name: string): Uint8Array =>
    Uint8Array.from(atob(PNG_FIXTURES[name]?.png ?? ''), (char) => char.charCodeAt(0));
  const upload = (
    bytes: Uint8Array,
    contentType: string,
    query = 'brand=Alpha%20Brand',
    useKey = key,
  ) =>
    importCall('POST', `/media?${query}`, {
      key: useKey,
      raw: bytes,
      contentType,
      headers: { 'X-Filename': 'card.png' },
    });

  it('stores a JPEG and gives its id, size and address-free details', async () => {
    const response = await upload(fakeJpeg(1080, 1350), 'image/jpeg');
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body).toMatchObject({
      width: 1080,
      height: 1350,
      converted: false,
      reused: false,
    });
    expect(response.body.mediaAssetId).toMatch(/^[0-9a-f-]{36}$/);
    const row = await withDb((db) =>
      db
        .select()
        .from(schema.mediaAssets)
        .where(eq(schema.mediaAssets.id, response.body.mediaAssetId))
        .get(),
    );
    expect(row).toMatchObject({
      workspaceId: ids.studio,
      uploadedBy: null,
      mimeType: 'image/jpeg',
      filename: 'card.png',
    });
    expect(row?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('stores the same image once', async () => {
    const first = await upload(fakeJpeg(1080, 1080), 'image/jpeg');
    const second = await upload(fakeJpeg(1080, 1080), 'image/jpeg');
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ mediaAssetId: first.body.mediaAssetId, reused: true });
    expect((await upload(fakeJpeg(1080, 1081), 'image/jpeg')).body.mediaAssetId).not.toBe(
      first.body.mediaAssetId,
    );
  });

  it('converts a PNG to a JPEG on the server', async () => {
    const response = await upload(png('rgba'), 'image/png');
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body).toMatchObject({ width: 19, height: 13, converted: true });
    const row = await withDb((db) =>
      db
        .select()
        .from(schema.mediaAssets)
        .where(eq(schema.mediaAssets.id, response.body.mediaAssetId))
        .get(),
    );
    expect(row?.mimeType).toBe('image/jpeg');
    const stored = await (await import('cloudflare:workers')).env.MEDIA.get(row?.storageKey ?? '');
    const bytes = new Uint8Array((await stored?.arrayBuffer()) ?? new ArrayBuffer(0));
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
    // Sending the same PNG again finds the same image.
    expect((await upload(png('rgba'), 'image/png')).body).toMatchObject({
      mediaAssetId: response.body.mediaAssetId,
      reused: true,
      converted: true,
    });
  });

  it('decides what a file is from its bytes, not its label', async () => {
    const response = await upload(png('rgb'), 'image/jpeg');
    expect(response.status).toBe(201);
    expect(response.body.converted).toBe(true);
    expect((await upload(fakeJpeg(1000, 1000), 'image/png')).status).toBe(201);
  });

  it.each([
    [
      'text that says it is a JPEG',
      new TextEncoder().encode('not an image at all'),
      'image/jpeg',
      415,
    ],
    [
      'a damaged PNG',
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
      'image/png',
      415,
    ],
    ['an empty body', new Uint8Array(), 'image/jpeg', 400],
    ['a GIF', new TextEncoder().encode('GIF89a'), 'image/gif', 415],
    ['a body with no type', new Uint8Array([1, 2, 3]), '', 415],
  ])('refuses %s', async (_label, bytes, contentType, status) => {
    const response = await upload(bytes, contentType);
    expect(response.status).toBe(status);
    expect(response.body.error).toBeDefined();
  });

  it('refuses an upload over 8 MB before storing anything', async () => {
    const before = await withDb((db) => db.select().from(schema.mediaAssets).all().length);
    const big = new Uint8Array(MEDIA_MAX_BYTES + 1);
    big.set(fakeJpeg(10, 10));
    const response = await upload(big, 'image/jpeg');
    expect(response.status).toBe(413);
    expect(await withDb((db) => db.select().from(schema.mediaAssets).all().length)).toBe(before);
  });

  it('refuses an interlaced PNG with a message that says what to do', async () => {
    const bytes = png('rgb').slice();
    bytes[28] = 1;
    const response = await upload(bytes, 'image/png');
    expect(response.status).toBe(415);
    expect(response.body.error.message).toMatch(/interlac/i);
  });

  it('needs to know which brand the image is for', async () => {
    expect((await upload(fakeJpeg(10, 10), 'image/jpeg', '')).status).toBe(400);
    expect((await upload(fakeJpeg(10, 10), 'image/jpeg', 'brand=Nobody')).status).toBe(422);
    expect((await upload(fakeJpeg(10, 10), 'image/jpeg', `brandId=${brands.orgB}`)).status).toBe(
      422,
    );
    expect(
      (await upload(fakeJpeg(10, 10), 'image/jpeg', `brandId=${brands.alpha}&brand=Alpha`)).status,
    ).toBe(400);
    expect((await upload(fakeJpeg(10, 10), 'image/jpeg', `brandId=${brands.alpha}`)).status).toBe(
      201,
    );
  });

  it('needs a key', async () => {
    const response = await importCall('POST', '/media?brand=Alpha%20Brand', {
      raw: fakeJpeg(10, 10),
      contentType: 'image/jpeg',
      headers: { 'cf-connecting-ip': '203.0.113.50' },
    });
    expect(response.status).toBe(401);
  });

  it('is attached to a post, and pushing the same picture again is not a change', async () => {
    const first = await upload(png('rgb'), 'image/png');
    const payload = body(
      {
        mediaAssetId: first.body.mediaAssetId,
        format: 'card',
        variants: [{ platform: 'Instagram', caption: 'With a picture.' }],
      },
      12,
      1,
    );
    const created = await put('ISQ-M01', payload);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.variants[0].warnings).toEqual([]);
    expect(await mediaOfPost('ISQ-M01')).toEqual([first.body.mediaAssetId]);

    const second = await upload(png('rgb'), 'image/png');
    expect(second.body.mediaAssetId).toBe(first.body.mediaAssetId);
    expect(
      (await put('ISQ-M01', { ...payload, mediaAssetId: second.body.mediaAssetId })).body.outcome,
    ).toBe('unchanged');

    const third = await upload(png('rgba'), 'image/png');
    const changed = await put('ISQ-M01', { ...payload, mediaAssetId: third.body.mediaAssetId });
    expect(changed.body.outcome).toBe('updated');
    expect(await mediaOfPost('ISQ-M01')).toEqual([third.body.mediaAssetId]);
  });

  describe('with several images', () => {
    const slideIds = async (shapes: Array<[number, number]>): Promise<string[]> =>
      Promise.all(
        shapes.map(async ([width, height]) => {
          const response = await upload(fakeJpeg(width, height), 'image/jpeg');
          expect(response.status).toBeLessThan(300);
          return response.body.mediaAssetId as string;
        }),
      );
    const carousel = (mediaAssetIds: string[], extra: Body = {}) =>
      body(
        {
          mediaAssetIds,
          format: 'carousel',
          variants: [
            { platform: 'Instagram', caption: 'Swipe.' },
            { platform: 'X', caption: 'Swipe on X.' },
          ],
          ...extra,
        },
        13,
        1,
      );

    it('stores the images in the order sent and says nothing about it being by hand', async () => {
      const [a = '', b = '', c = ''] = await slideIds([
        [1080, 1350],
        [1080, 1080],
        [1081, 1350],
      ]);
      const created = await put('ISQ-SLIDES1', carousel([c, a, b]));
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(await mediaOfPost('ISQ-SLIDES1')).toEqual([c, a, b]);
      expect(created.body.warnings.join(' ')).not.toMatch(/posted by hand/i);
      // Instagram takes it; X does not get several images from the app.
      expect(created.body.variants[0].warnings).toEqual([]);
      expect(created.body.variants[1].warnings.join(' ')).toMatch(
        /does not post several images to X/,
      );
    });

    it('treats the same list as unchanged, and a different order as a change', async () => {
      const [a = '', b = ''] = await slideIds([
        [1080, 1350],
        [1080, 1080],
      ]);
      expect((await put('ISQ-SLIDES2', carousel([a, b]))).body.outcome).toBe('created');
      expect((await put('ISQ-SLIDES2', carousel([a, b]))).body.outcome).toBe('unchanged');
      const reordered = await put('ISQ-SLIDES2', carousel([b, a]));
      expect(reordered.body.outcome).toBe('updated');
      expect(await mediaOfPost('ISQ-SLIDES2')).toEqual([b, a]);
      const fewer = await put('ISQ-SLIDES2', carousel([b]));
      expect(fewer.body.outcome).toBe('updated');
      expect(await mediaOfPost('ISQ-SLIDES2')).toEqual([b]);
    });

    it('still accepts the single id, and a list of one is the same post', async () => {
      const [a = ''] = await slideIds([[1080, 1350]]);
      const single = body(
        { mediaAssetId: a, format: 'card', variants: [{ platform: 'Instagram', caption: 'One.' }] },
        13,
        2,
      );
      expect((await put('ISQ-SLIDES3', single)).body.outcome).toBe('created');
      const asList = { ...single, mediaAssetId: undefined, mediaAssetIds: [a] };
      expect((await put('ISQ-SLIDES3', asList)).body.outcome).toBe('unchanged');
    });

    it('names the image that is the wrong shape for Instagram', async () => {
      const [a = '', b = ''] = await slideIds([
        [1080, 1350],
        [2000, 500],
      ]);
      const response = await put('ISQ-SLIDES4', carousel([a, b]));
      expect(response.status).toBe(201);
      expect(response.body.variants[0].warnings.join(' ')).toMatch(/Image 2 is 2000 x 500/);
    });

    it('refuses more than ten, both fields at once, an unknown id, and an image of another workspace', async () => {
      const [a = ''] = await slideIds([[1080, 1350]]);
      expect((await put('ISQ-SLIDES5', carousel(Array.from({ length: 11 }, () => a)))).status).toBe(
        400,
      );
      expect((await put('ISQ-SLIDES5', carousel([a], { mediaAssetId: a }))).status).toBe(400);
      const unknown = await put('ISQ-SLIDES5', carousel([a, crypto.randomUUID()]));
      expect(unknown.status).toBe(400);
      expect(unknown.body.error.fields[0]).toMatchObject({ path: 'mediaAssetIds.1' });
      expect(await dbPost('ISQ-SLIDES5')).toBeUndefined();
    });

    it('accepts ten, and the same image twice', async () => {
      const [a = ''] = await slideIds([[1080, 1080]]);
      const ten = Array.from({ length: 10 }, () => a);
      expect((await put('ISQ-SLIDES6', carousel(ten))).status).toBe(201);
      expect(await mediaOfPost('ISQ-SLIDES6')).toEqual(ten);
    });

    it('does not change a post that has gone out', async () => {
      const [a = '', b = ''] = await slideIds([
        [1080, 1350],
        [1080, 1080],
      ]);
      await put('ISQ-SLIDES7', carousel([a, b]));
      const post = await dbPost('ISQ-SLIDES7');
      await setVariantStatus(post?.id ?? '', 'published', { publishedAt: new Date() });
      const refused = await put('ISQ-SLIDES7', carousel([b, a]));
      expect(refused.status).toBe(409);
      expect(await mediaOfPost('ISQ-SLIDES7')).toEqual([a, b]);
    });
  });

  it('is accepted only for the workspace of the post’s brand', async () => {
    const soloImage = await upload(fakeJpeg(1080, 1080), 'image/jpeg', 'brand=Solo');
    const response = await put(
      'ISQ-M02',
      body({ mediaAssetId: soloImage.body.mediaAssetId }, 12, 2),
    );
    expect(response.status).toBe(400);
    expect(response.body.error.fields[0]).toMatchObject({ path: 'mediaAssetId' });
    expect(await dbPost('ISQ-M02')).toBeUndefined();
    expect((await put('ISQ-M02', body({ mediaAssetId: crypto.randomUUID() }, 12, 2))).status).toBe(
      400,
    );
  });

  it('reports a picture of a shape the platform refuses, without refusing the post', async () => {
    const wide = await upload(fakeJpeg(2000, 500), 'image/jpeg');
    const response = await put(
      'ISQ-M04',
      body(
        {
          mediaAssetId: wide.body.mediaAssetId,
          format: 'card',
          variants: [{ platform: 'Instagram', caption: 'Too wide.' }],
        },
        12,
        4,
      ),
    );
    expect(response.status).toBe(201);
    expect(response.body.variants[0].warnings.join(' ')).toMatch(/needs a shape between 4:5/);
  });

  it('does not warn about the picture when it fits', async () => {
    const image = await upload(fakeJpeg(1080, 1350), 'image/jpeg');
    const response = await put(
      'ISQ-M03',
      body(
        {
          mediaAssetId: image.body.mediaAssetId,
          format: 'card',
          variants: [{ platform: 'Instagram', caption: 'Fits.' }],
        },
        12,
        3,
      ),
    );
    expect(response.body.variants[0].warnings).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------

describe('audit log', () => {
  it('records each call with the key id and the post key, and nothing sensitive', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'info').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    try {
      await put(
        'ISQ-L01',
        body({ variants: [{ platform: 'LinkedIn', caption: 'SENSITIVE-CAPTION-TEXT' }] }, 13, 1),
      );
      await put(
        'ISQ-L01',
        body({ variants: [{ platform: 'LinkedIn', caption: 'SENSITIVE-CAPTION-TEXT' }] }, 13, 1),
      );
      await put('ISQ-L01', body({ brand: 'Nobody' }, 13, 1));
      await get('ISQ-L01');
      await del('ISQ-L01');
    } finally {
      spy.mockRestore();
    }
    const entries = lines
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>;
        } catch {
          return undefined;
        }
      })
      .filter((entry) => entry?.['message'] === 'Import API call');
    expect(
      entries.map((entry) => [entry?.['action'], entry?.['postKey'], entry?.['outcome']]),
    ).toEqual([
      ['put_post', 'ISQ-L01', 'created'],
      ['put_post', 'ISQ-L01', 'unchanged'],
      ['put_post', 'ISQ-L01', 'refused_422'],
      ['get_post', 'ISQ-L01', 'ok'],
      ['delete_post', 'ISQ-L01', 'deleted'],
    ]);
    expect(entries.every((entry) => entry?.['keyId'] === keyId)).toBe(true);
    const all = lines.join('\n');
    expect(all).not.toContain('SENSITIVE-CAPTION-TEXT');
    expect(all).not.toContain(key);
    expect(all).not.toContain(key.slice(10));
  });
});

// ---------------------------------------------------------------------------------------------

describe('planned dates without schedule settings (decision 273)', () => {
  beforeAll(() => addAccount(ids.solo, brands.solo, 'linkedin', 'solo-co'));
  const solo = (overrides: Body = {}): Body =>
    body({
      brand: 'Solo',
      plannedWeek: 2,
      plannedWeekday: 1,
      variants: [{ platform: 'LinkedIn', caption: 'A Solo caption.' }],
      ...overrides,
    });
  const onDate = (date: string, overrides: Body = {}): Body =>
    solo({ plannedWeek: undefined, plannedWeekday: undefined, plannedDate: date, ...overrides });

  it('gives a date a time from the default posting times, with no settings saved', async () => {
    const response = await put('ISQ-PD1', onDate('2099-03-10'));
    expect(response.status).toBe(201);
    expect(response.body.variants[0].plannedAt).toMatch(/^2099-03-10T/);
    expect(response.body.warnings.join(' ')).not.toMatch(/week 1|schedule settings/i);
  });

  it('keeps a date in the past, with no time and a warning', async () => {
    const response = await put('ISQ-PD2', onDate('2020-01-06'));
    expect(response.status).toBe(201);
    expect(response.body.variants[0].plannedAt).toBeNull();
    expect(response.body.warnings.join(' ')).toMatch(
      /planned day, Monday 6 January 2020, is in the past/,
    );
    expect(await dbPost('ISQ-PD2')).toMatchObject({ plannedDate: '2020-01-06' });
  });

  it('fills in the day of a post that had none, and works out its times', async () => {
    const first = await put('ISQ-PD3', solo());
    expect(first.body.variants[0].plannedAt).toBeNull();
    const dated = await put('ISQ-PD3', onDate('2099-03-16'));
    expect(dated.body).toMatchObject({ outcome: 'updated', approvalState: 'awaiting_approval' });
    expect(dated.body.message).toMatch(/Planned for Monday 16 March 2099\. Nothing else changed/);
    expect(dated.body.variants[0].plannedAt).toMatch(/^2099-03-16T/);
    expect(await dbPost('ISQ-PD3')).toMatchObject({
      plannedWeek: null,
      plannedWeekday: null,
      plannedDate: '2099-03-16',
    });
    expect((await put('ISQ-PD3', onDate('2099-03-16'))).body.outcome).toBe('unchanged');
  });

  it('keeps an approved post approved, with its times, when only its missing day arrives', async () => {
    const first = await put('ISQ-PD4', solo());
    const postId = first.body.postId as string;
    const [variant] = await dbVariants(postId);
    const approved = await alice.post(`/api/v1/posts/${postId}/approve`, {
      times: { [variant?.id ?? '']: '2099-03-17T09:30:00.000Z' },
    });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const before = await dbPost('ISQ-PD4');

    const dated = await put('ISQ-PD4', onDate('2099-03-17'));
    expect(dated.body).toMatchObject({ outcome: 'updated', approvalState: 'approved' });
    expect(dated.body.message).toMatch(/still approved and keeps its times/);
    const after = await dbPost('ISQ-PD4');
    expect(after).toMatchObject({ approvalState: 'approved', plannedDate: '2099-03-17' });
    expect(after?.lastImportedAt?.getTime()).toBe(before?.lastImportedAt?.getTime());
    const variants = await dbVariants(postId);
    expect(variants.map((v) => [v.status, v.scheduledAt?.toISOString()])).toEqual([
      ['scheduled', '2099-03-17T09:30:00.000Z'],
    ]);

    // Moving it to another day is a change, as before.
    const moved = await put('ISQ-PD4', onDate('2099-03-18'));
    expect(moved.body).toMatchObject({
      outcome: 'reopened_for_approval',
      approvalState: 'awaiting_approval',
    });
  });

  it('does not refuse a published post when only its missing day arrives', async () => {
    const first = await put('ISQ-PD5', solo());
    await setVariantStatus(first.body.postId as string, 'published', {
      publishedAt: new Date('2099-03-02T10:00:00Z'),
    });
    const dated = await put('ISQ-PD5', onDate('2099-03-02'));
    expect(dated.status).toBe(200);
    expect(dated.body.outcome).toBe('updated');
    expect((await dbVariants(first.body.postId as string))[0]?.status).toBe('published');
  });

  it('treats the same day written as a date as no change of content, where week 1 is saved', async () => {
    // Example Studio's week 1 starts Monday 5 Jan 2099, so week 7 Tuesday is 17 Feb 2099.
    const created = await put('ISQ-PD6', body({}, 7, 2));
    expect((await alice.post(`/api/v1/posts/${created.body.postId}/approve`, {})).status).toBe(200);
    const same = await put(
      'ISQ-PD6',
      body({ plannedWeek: undefined, plannedWeekday: undefined, plannedDate: '2099-02-17' }),
    );
    expect(same.body).toMatchObject({ outcome: 'updated', approvalState: 'approved' });
    const other = await put(
      'ISQ-PD6',
      body({ plannedWeek: undefined, plannedWeekday: undefined, plannedDate: '2099-02-18' }),
    );
    expect(other.body.outcome).toBe('reopened_for_approval');
  });

  it('still treats a day plus other new content as a change', async () => {
    const first = await put('ISQ-PD7', solo());
    const [variant] = await dbVariants(first.body.postId as string);
    await alice.post(`/api/v1/posts/${first.body.postId}/approve`, {
      times: { [variant?.id ?? '']: '2099-03-19T09:30:00.000Z' },
    });
    const changed = await put('ISQ-PD7', onDate('2099-03-19', { title: 'A new title' }));
    expect(changed.body.outcome).toBe('reopened_for_approval');
  });
});
