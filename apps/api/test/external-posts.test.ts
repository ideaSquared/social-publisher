import { runDurableObjectAlarm } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  CampaignDetailDto,
  ExternalPostDto,
  ImportContextBrand,
  ImportContextDto,
} from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { appStub, inApp, withDb } from './helpers.js';
import { buildWorld, countCampaigns, draftBody, putDraft } from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';
import { importCall } from './import-helpers.js';

/** External posts: records of posts handled outside the app. Never posts, never published. */
let world: DraftWorld;

const DAY = 86_400_000;
const isoDay = (offsetDays: number): string =>
  new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

beforeAll(async () => {
  world = await buildWorld('ext');
});

const body = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  brand: 'Alpha Brand',
  title: 'Scheduled by hand',
  format: 'card',
  platforms: ['Instagram', 'X'],
  campaign: 'Launch',
  pillar: 'Education',
  plannedDate: '2099-02-10',
  note: 'Scheduled on the platform',
  ...overrides,
});

const put = (key: string, payload: unknown, secret = world.keys.full) =>
  importCall('PUT', `/external-posts/${key}`, { key: secret, body: payload });
const list = (query = '', secret = world.keys.full) =>
  importCall('GET', `/external-posts${query}`, { key: secret });
const contextOf = async (name = 'Alpha Brand'): Promise<ImportContextBrand> => {
  const response = await importCall('GET', '/context', { key: world.keys.full });
  const found = (response.body as ImportContextDto).brands.find((brand) => brand.name === name);
  if (found === undefined) throw new Error('No brand');
  return found;
};
const dbRows = () => withDb((db) => db.select().from(schema.externalPosts).all());
const dbRow = async (key: string) =>
  (await dbRows()).find((row) => row.key.toLowerCase() === key.toLowerCase());

describe('writing', () => {
  it('creates a record, with 201 and the stored campaign', async () => {
    const response = await put('EXT-001', body());
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body).toEqual({
      outcome: 'created',
      key: 'EXT-001',
      campaign: 'Launch',
      warnings: [],
    });
    expect(await dbRow('EXT-001')).toMatchObject({
      organisationId: world.ids.orgA,
      brandId: world.ids.alpha,
      title: 'Scheduled by hand',
      format: 'card',
      platforms: ['instagram', 'x'],
      campaignId: world.ids.launch,
      pillar: 'Education',
      plannedDate: '2099-02-10',
      note: 'Scheduled on the platform',
    });
  });

  it('is unchanged when sent again, whatever the case of the key or order of platforms', async () => {
    const again = await put('ext-001', body({ platforms: ['X', 'instagram'] }));
    expect(again.status).toBe(200);
    expect(again.body).toEqual({
      outcome: 'unchanged',
      key: 'EXT-001',
      campaign: 'Launch',
      warnings: [],
    });
    expect((await dbRows()).filter((row) => row.key.toLowerCase() === 'ext-001')).toHaveLength(1);
  });

  it('updates when a field differs, and describes the whole record', async () => {
    const created = await dbRow('EXT-001');
    const response = await put('EXT-001', body({ title: 'Renamed', pillar: undefined }));
    expect(response.status).toBe(200);
    expect(response.body.outcome).toBe('updated');
    const row = await dbRow('EXT-001');
    expect(row).toMatchObject({ title: 'Renamed', pillar: '' });
    expect(row?.createdAt).toEqual(created?.createdAt);
    expect(row?.updatedAt.getTime()).toBeGreaterThanOrEqual(created?.updatedAt.getTime() ?? 0);
    // And back, so later tests start from the same record.
    expect((await put('EXT-001', body())).body.outcome).toBe('updated');
  });

  it('stores a record with no campaign, no date and no note', async () => {
    const response = await put('EXT-002', {
      brandId: world.ids.beta,
      title: 'Bare',
      format: 'text',
      platforms: ['Instagram'],
    });
    expect(response.status).toBe(201);
    expect(response.body.campaign).toBeNull();
    expect(await dbRow('EXT-002')).toMatchObject({
      campaignId: null,
      plannedDate: null,
      note: '',
      pillar: '',
    });
  });

  it('stores an unknown campaign without one, warns, and does not create a campaign', async () => {
    const campaignsBefore = await countCampaigns();
    const first = await put('EXT-003', body({ campaign: 'Not A Campaign' }));
    expect(first.status).toBe(201);
    expect(first.body.outcome).toBe('created');
    expect(first.body.campaign).toBeNull();
    expect(first.body.warnings).toHaveLength(1);
    expect(first.body.warnings[0]).toContain('Not A Campaign');
    expect((await dbRow('EXT-003'))?.campaignId).toBeNull();
    expect(await countCampaigns()).toBe(campaignsBefore);

    // Sending it again is unchanged, with the same warning.
    const again = await put('EXT-003', body({ campaign: 'Not A Campaign' }));
    expect(again.body.outcome).toBe('unchanged');
    expect(again.body.warnings).toHaveLength(1);
    expect(await countCampaigns()).toBe(campaignsBefore);
  });

  it('links the campaign when it exists by the time the record is sent again', async () => {
    await withDb((db) => {
      db.insert(schema.campaigns)
        .values({
          workspaceId: world.ids.studio,
          brandId: world.ids.alpha,
          name: 'Later Campaign',
        })
        .run();
    });
    const response = await put('EXT-003', body({ campaign: 'later campaign' }));
    expect(response.body).toMatchObject({
      outcome: 'updated',
      campaign: 'Later Campaign',
      warnings: [],
    });
  });

  it('accepts the platform names the sheet writes', async () => {
    const response = await put(
      'EXT-004',
      body({ platforms: ['Instagram', 'X', 'Twitter', 'LinkedIn'] }),
    );
    expect(response.status).toBe(201);
    expect((await dbRow('EXT-004'))?.platforms).toEqual(['instagram', 'x', 'linkedin']);
  });

  it.each([
    ['an unknown field', body({ colour: 'red' })],
    ['no brand', body({ brand: undefined })],
    ['both brand and brandId', body({ brandId: '6f1c0b6e-0000-4000-8000-000000000001' })],
    ['no title', body({ title: undefined })],
    ['a title over 120 characters', body({ title: 't'.repeat(121) })],
    ['no format', body({ format: undefined })],
    ['an unknown format', body({ format: 'reel' })],
    ['no platforms', body({ platforms: undefined })],
    ['an empty platform list', body({ platforms: [] })],
    ['an unknown platform', body({ platforms: ['Myspace'] })],
    ['a note over 500 characters', body({ note: 'n'.repeat(501) })],
    ['a pillar over 100 characters', body({ pillar: 'p'.repeat(101) })],
    ['a bad date', body({ plannedDate: '2099-13-01' })],
    ['a date in the wrong form', body({ plannedDate: '10/02/2099' })],
  ])('refuses %s with 400 and stores nothing', async (_label, payload) => {
    const before = (await dbRows()).length;
    const response = await put('EXT-BAD', payload);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('validation_failed');
    expect((await dbRows()).length).toBe(before);
  });

  it('refuses a key that does not fit the post code pattern', async () => {
    const before = (await dbRows()).length;
    expect((await put('-bad', body())).status).toBe(400);
    expect((await put('k'.repeat(41), body())).status).toBe(400);
    expect((await dbRows()).length).toBe(before);
  });

  it('refuses a brand that does not exist, or that belongs to another organisation', async () => {
    const before = (await dbRows()).length;
    expect((await put('EXT-NB', body({ brand: 'Nobody Brand' }))).status).toBe(422);
    expect(
      (await put('EXT-NB', body({ brand: undefined, brandId: world.ids.orgBBrand }))).status,
    ).toBe(422);
    expect((await dbRows()).length).toBe(before);
  });
});

describe('listing and deleting', () => {
  it('lists the records, narrowed by brand, with campaign names', async () => {
    const all = await list();
    expect(all.status).toBe(200);
    const keys = (all.body.externalPosts as ExternalPostDto[]).map((row) => row.key);
    expect(keys).toEqual(expect.arrayContaining(['EXT-001', 'EXT-002', 'EXT-003', 'EXT-004']));
    const alpha = await list('?brand=Alpha%20Brand');
    const rows = alpha.body.externalPosts as ExternalPostDto[];
    expect(rows.every((row) => row.brand === 'Alpha Brand')).toBe(true);
    expect(rows.map((row) => row.key)).not.toContain('EXT-002');
    expect(rows.find((row) => row.key === 'EXT-001')).toMatchObject({
      brandId: world.ids.alpha,
      title: 'Scheduled by hand',
      format: 'card',
      platforms: ['instagram', 'x'],
      campaign: 'Launch',
      pillar: 'Education',
      plannedDate: '2099-02-10',
      note: 'Scheduled on the platform',
    });
    const byId = await list(`?brandId=${world.ids.beta}`);
    expect((byId.body.externalPosts as ExternalPostDto[]).map((row) => row.key)).toEqual([
      'EXT-002',
    ]);
  });

  it('does not list another organisation, and refuses an unknown brand', async () => {
    const orgB = await list('', world.orgBKey);
    expect(orgB.status).toBe(200);
    expect(orgB.body.externalPosts).toEqual([]);
    expect((await list('?brand=Nobody')).status).toBe(422);
  });

  it('deletes only the record, and 404 when there is none', async () => {
    await put('EXT-DEL', body());
    const campaigns = await countCampaigns();
    const deleted = await importCall('DELETE', '/external-posts/ext-del', { key: world.keys.full });
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ outcome: 'deleted', key: 'EXT-DEL' });
    expect(await dbRow('EXT-DEL')).toBeUndefined();
    expect(await countCampaigns()).toBe(campaigns);
    const again = await importCall('DELETE', '/external-posts/EXT-DEL', { key: world.keys.full });
    expect(again.status).toBe(404);
  });

  it('keeps the record, without its campaign, when the campaign is deleted', async () => {
    await withDb((db) => {
      db.insert(schema.campaigns)
        .values({ workspaceId: world.ids.studio, brandId: world.ids.alpha, name: 'Doomed' })
        .run();
    });
    await put('EXT-DOOM', body({ campaign: 'Doomed' }));
    const doomed = (await withDb((db) => db.select().from(schema.campaigns).all())).find(
      (row) => row.name === 'Doomed',
    );
    const response = await world.owner.post(
      `/api/v1/campaigns/${doomed?.id}/delete-keep-posts`,
      {},
    );
    expect(response.status).toBe(200);
    expect((await dbRow('EXT-DOOM'))?.campaignId).toBeNull();
  });

  it("does not touch another organisation's record with the same key", async () => {
    const foreign = await put('EXT-ORGB', body({ brand: 'Alpha Brand' }), world.orgBKey);
    expect(foreign.status).toBe(201);
    const mine = await put('EXT-ORGB', body(), world.keys.full);
    expect(mine.status).toBe(201);
    expect(
      (await dbRows()).filter((row) => row.key === 'EXT-ORGB').map((row) => row.organisationId),
    ).toEqual(expect.arrayContaining([world.ids.orgA, world.ids.orgB]));
  });
});

describe('keys are never used twice', () => {
  it('refuses an external post whose key is a draft key, with code_taken', async () => {
    const draft = await putDraft(world.keys.full, 'TAKEN-DRAFT', draftBody());
    expect(draft.status).toBe(201);
    const response = await put('taken-draft', body());
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('code_taken');
    expect(await dbRow('TAKEN-DRAFT')).toBeUndefined();
  });

  it('refuses an external post whose key is a post code or an imported key', async () => {
    await withDb((db) => {
      db.insert(schema.posts)
        .values({
          workspaceId: world.ids.studio,
          organisationId: world.ids.orgA,
          brandId: world.ids.alpha,
          title: 'A post',
          postCode: 'TAKEN-POST',
        })
        .run();
      db.insert(schema.posts)
        .values({
          workspaceId: world.ids.studio,
          organisationId: world.ids.orgA,
          brandId: world.ids.alpha,
          title: 'Imported post',
          source: 'import',
          importRef: 'TAKEN-IMPORT',
        })
        .run();
    });
    for (const key of ['taken-post', 'TAKEN-IMPORT']) {
      const response = await put(key, body());
      expect(response.status, key).toBe(409);
      expect(response.body.error.code).toBe('code_taken');
    }
  });

  it('refuses a draft whose key is an external post, with code_taken, and stores no draft', async () => {
    await put('EXT-DRAFTCLASH', body());
    const response = await putDraft(world.keys.drafts, 'ext-draftclash', draftBody());
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('code_taken');
    const drafts = await withDb((db) => db.select().from(schema.drafts).all());
    expect(drafts.find((draft) => draft.key.toLowerCase() === 'ext-draftclash')).toBeUndefined();
  });

  it('refuses a post whose key is an external post, with code_taken, and stores no post', async () => {
    await put('EXT-POSTCLASH', body());
    const response = await importCall('PUT', '/posts/EXT-POSTCLASH', {
      key: world.keys.build,
      body: {
        brand: 'Alpha Brand',
        title: 'Should not be stored',
        variants: [{ platform: 'LinkedIn', caption: 'Hello' }],
      },
    });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('code_taken');
    const posts = await withDb((db) => db.select().from(schema.posts).all());
    expect(posts.find((post) => post.importRef === 'EXT-POSTCLASH')).toBeUndefined();
  });

  it('still lets a draft or a post use a key that no external post has', async () => {
    expect((await putDraft(world.keys.drafts, 'FREE-DRAFT', draftBody())).status).toBe(201);
    const post = await importCall('PUT', '/posts/FREE-POST', {
      key: world.keys.build,
      body: {
        brand: 'Alpha Brand',
        title: 'Fine',
        variants: [{ platform: 'LinkedIn', caption: 'Hello' }],
      },
    });
    expect(post.status).toBe(201);
  });

  it('frees the key when the external post is deleted', async () => {
    await put('EXT-FREED', body());
    expect((await putDraft(world.keys.drafts, 'EXT-FREED', draftBody())).status).toBe(409);
    await importCall('DELETE', '/external-posts/EXT-FREED', { key: world.keys.full });
    expect((await putDraft(world.keys.drafts, 'EXT-FREED', draftBody())).status).toBe(201);
  });
});

describe('the context', () => {
  it('lists the keys in codes, and the planned ones as recent items of kind external', async () => {
    await put('EXT-CTX1', body({ title: 'Soon', plannedDate: isoDay(5), pillar: 'Stories' }));
    await put('EXT-CTX2', body({ title: 'Last week', plannedDate: isoDay(-7) }));
    await put('EXT-CTX3', body({ title: 'Long ago', plannedDate: isoDay(-60) }));
    const brand = await contextOf();
    expect(brand.codes).toEqual(expect.arrayContaining(['EXT-CTX1', 'EXT-CTX2', 'EXT-CTX3']));
    const recent = brand.recent.filter((item) => item.kind === 'external');
    expect(recent.find((item) => item.code === 'EXT-CTX1')).toEqual({
      code: 'EXT-CTX1',
      title: 'Soon',
      pillar: 'Stories',
      format: 'card',
      campaign: 'Launch',
      platforms: ['instagram', 'x'],
      plannedDate: isoDay(5),
      kind: 'external',
      state: 'external',
      postKind: 'standard',
      trendSound: null,
      trendUseBy: null,
      buildOn: 'any',
    });
    expect(recent.find((item) => item.code === 'EXT-CTX2')).toBeDefined();
    // Out of the window, so not recent, but its code is still taken.
    expect(recent.find((item) => item.code === 'EXT-CTX3')).toBeUndefined();
    expect(brand.pillars).toContain('Stories');
  });

  it('uses the time it was recorded when there is no date', async () => {
    await put('EXT-NODATE', body({ title: 'No date', plannedDate: null }));
    expect((await contextOf()).recent.find((item) => item.code === 'EXT-NODATE')).toMatchObject({
      kind: 'external',
      plannedDate: null,
    });
    await withDb((db) => {
      db.update(schema.externalPosts)
        .set({ createdAt: new Date(Date.now() - 40 * DAY) })
        .run();
    });
    const brand = await contextOf();
    expect(brand.recent.find((item) => item.code === 'EXT-NODATE')).toBeUndefined();
    expect(brand.codes).toContain('EXT-NODATE');
  });

  it('keeps each brand to its own records, and other organisations out', async () => {
    const beta = await contextOf('Beta Brand');
    expect(beta.codes).toContain('EXT-002');
    expect(beta.codes).not.toContain('EXT-001');
    const orgB = (await importCall('GET', '/context', { key: world.orgBKey }))
      .body as ImportContextDto;
    expect(orgB.brands.flatMap((brand) => brand.codes)).not.toContain('EXT-001');
  });

  it('lets a drafts key and a build key read the context with external records in it', async () => {
    for (const scope of ['drafts', 'build'] as const) {
      const response = await importCall('GET', '/context', { key: world.keys[scope] });
      expect(response.status).toBe(200);
      const alpha = (response.body as ImportContextDto).brands.find(
        (b) => b.name === 'Alpha Brand',
      );
      expect(alpha?.codes).toContain('EXT-001');
    }
  });
});

describe('scope', () => {
  it.each(['drafts', 'build'] as const)('refuses a %s key on all three routes', async (scope) => {
    const before = await dbRows();
    const secret = world.keys[scope];
    const results = [
      await put('EXT-SCOPE', body(), secret),
      await importCall('DELETE', '/external-posts/EXT-001', { key: secret }),
      await list('', secret),
    ];
    for (const result of results) {
      expect(result.status).toBe(403);
      expect(result.body.error.code).toBe('key_scope');
    }
    expect(await dbRows()).toEqual(before);
  });
});

describe('external posts are not posts', () => {
  const snapshot = async () => {
    const range = `from=${encodeURIComponent(isoDay(-10) + 'T00:00:00.000Z')}&to=${encodeURIComponent(isoDay(30) + 'T00:00:00.000Z')}`;
    const paths = [
      '/api/v1/posts',
      '/api/v1/approvals',
      '/api/v1/approvals?state=rejected',
      '/api/v1/ready-to-post',
      '/api/v1/attention',
      '/api/v1/publishing/summary',
      `/api/v1/calendar?${range}`,
      '/api/v1/search?q=Scheduled',
      `/api/v1/workspaces/${world.ids.studio}/posts`,
      `/api/v1/workspaces/${world.ids.studio}/campaigns`,
    ];
    const out: Record<string, unknown> = {};
    for (const path of paths) {
      const response = await world.owner.get(path);
      expect(response.status, path).toBe(200);
      out[path] = response.body;
    }
    return out;
  };

  it('are in none of the lists, the calendar, approvals, ready to post or the counts', async () => {
    // Something real to compare with: a post waiting for approval, due-looking.
    const account = await withDb((db) =>
      db
        .select()
        .from(schema.socialAccounts)
        .all()
        .find((row) => row.handle === 'alpha-co'),
    );
    await withDb((db) => {
      const post = db
        .insert(schema.posts)
        .values({
          workspaceId: world.ids.studio,
          organisationId: world.ids.orgA,
          brandId: world.ids.alpha,
          title: 'Scheduled real post',
          approvalState: 'awaiting_approval',
        })
        .returning({ id: schema.posts.id })
        .get();
      db.insert(schema.publicationVariants)
        .values({
          postId: post.id,
          workspaceId: world.ids.studio,
          socialAccountId: account?.id ?? '',
          caption: 'Words',
          plannedAt: new Date(Date.now() + 2 * DAY),
        })
        .run();
    });
    const before = await snapshot();
    expect(JSON.stringify(before['/api/v1/posts'])).toContain('Scheduled real post');
    for (const path of Object.keys(before).filter(
      (key) => key.includes('/calendar') || key === '/api/v1/approvals',
    )) {
      expect(JSON.stringify(before[path]), path).toContain('Scheduled real post');
    }

    await withDb((db) => {
      db.delete(schema.externalPosts).run();
    });
    const without = await snapshot();
    for (let index = 0; index < 4; index += 1) {
      const response = await put(
        `EXT-INV${index}`,
        body({
          title: `Scheduled external ${index}`,
          brand: 'Alpha Brand',
          plannedDate: isoDay(index),
        }),
      );
      expect(response.status).toBe(201);
    }
    const withExternal = await snapshot();
    expect(withExternal).toEqual(without);
    expect(JSON.stringify(withExternal)).not.toContain('Scheduled external');
    expect(JSON.stringify(withExternal)).not.toContain('EXT-INV');
  });

  it('are not counted on the campaign, and its page lists no posts for them', async () => {
    await put('EXT-CAMP', body({ campaign: 'Launch' }));
    const detail = await world.owner.get(`/api/v1/campaigns/${world.ids.launch}`);
    const campaign = detail.body.campaign as CampaignDetailDto;
    expect(campaign.posts.map((post) => post.title)).not.toContain('Scheduled by hand');
    expect(campaign.counts.total).toBe(campaign.posts.length);
    expect(campaign.deletion.posts).toBe(campaign.posts.length);
  });

  it('are never touched or published by the scheduler', async () => {
    await withDb((db) => {
      db.update(schema.socialAccounts).set({ connectionStatus: 'connected' }).run();
    });
    await put('EXT-DUE', body({ title: 'Due external', plannedDate: isoDay(-1) }));
    const before = await dbRows();
    const published = await inApp((app) => app.mockProvider?.published.length ?? 0);

    // A real due variant, to show the scheduler does run and publish what is a post.
    const variantId = await withDb((db) => {
      const account = db
        .select()
        .from(schema.socialAccounts)
        .all()
        .find((row) => row.handle === 'alpha_ig');
      const post = db
        .insert(schema.posts)
        .values({
          workspaceId: world.ids.studio,
          organisationId: world.ids.orgA,
          brandId: world.ids.alpha,
          title: 'Real due post',
        })
        .returning({ id: schema.posts.id })
        .get();
      return db
        .insert(schema.publicationVariants)
        .values({
          postId: post.id,
          workspaceId: world.ids.studio,
          socialAccountId: account?.id ?? '',
          caption: 'Due now',
          status: 'scheduled',
          scheduledAt: new Date(Date.now() - 1000),
        })
        .returning({ id: schema.publicationVariants.id })
        .get().id;
    });
    await inApp((app) => app.scheduler.plan());
    await runDurableObjectAlarm(appStub());
    await inApp((app) => app.scheduler.wake());

    const published2 = await inApp(
      (app) => app.mockProvider?.published.map((item) => item.variantId) ?? [],
    );
    expect(published2).toHaveLength(published + 1);
    expect(published2).toContain(variantId);
    expect(await dbRows()).toEqual(before);
    const variants = await withDb((db) => db.select().from(schema.publicationVariants).all());
    expect(variants.some((variant) => variant.caption === 'Scheduled by hand')).toBe(false);
  });
});
