import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '@sp/contracts';
import type { ImportContextBrand, ImportContextDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { withDb } from './helpers.js';
import { importCall } from './import-helpers.js';
import { buildWorld, draftBody, makeKey, putDraft } from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';

/** `GET /import/context`: what the generator reads before it writes a draft. */
let world: DraftWorld;
let context: ImportContextDto;

const DAY = 86_400_000;
const today = (): string => new Date().toISOString().slice(0, 10);
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY);

const brandOf = (name: string, from: ImportContextDto = context): ImportContextBrand => {
  const found = from.brands.find((brand) => brand.name === name);
  if (found === undefined) throw new Error(`No brand ${name} in the context`);
  return found;
};

beforeAll(async () => {
  world = await buildWorld('dctx');
  await withDb((db) => {
    const account = db
      .select()
      .from(schema.socialAccounts)
      .all()
      .find((row) => row.handle === 'alpha-co');
    if (account === undefined) throw new Error('No account');
    const post = (
      code: string | null,
      values: Partial<typeof schema.posts.$inferInsert>,
    ): string => {
      const row = db
        .insert(schema.posts)
        .values({
          workspaceId: world.ids.studio,
          organisationId: world.ids.orgA,
          brandId: world.ids.alpha,
          title: `Post ${code ?? 'by hand'}`,
          postCode: code,
          importRef: code,
          source: code === null ? 'composer' : 'import',
          approvalState: 'awaiting_approval',
          ...values,
        })
        .returning({ id: schema.posts.id })
        .get();
      db.insert(schema.publicationVariants)
        .values({
          postId: row.id,
          workspaceId: world.ids.studio,
          socialAccountId: account.id,
          caption: 'Words',
        })
        .run();
      return row.id;
    };
    post('P-OLD', { createdAt: daysAgo(60), pillar: 'Old pillar' });
    post('P-OLD-PLANNED-RECENTLY', { createdAt: daysAgo(60), plannedDate: addDays(today(), -10) });
    post('P-OLD-PLANNED-LONG-AGO', { createdAt: daysAgo(60), plannedDate: addDays(today(), -40) });
    post('P-NEW', { pillar: 'Education', campaignId: world.ids.launch, format: 'card' });
    post('P-FUTURE', { createdAt: daysAgo(60), plannedDate: addDays(today(), 30) });
    post('P-WEEK', { createdAt: daysAgo(60), plannedWeek: 1, plannedWeekday: 2 });
    post('P-EDGE-IN', { createdAt: daysAgo(27) });
    post('P-EDGE-OUT', { createdAt: daysAgo(29) });
    post(null, { createdAt: daysAgo(1) });
    // Another brand's post must not show up under this one.
    db.insert(schema.posts)
      .values({
        workspaceId: world.ids.studio,
        organisationId: world.ids.orgA,
        brandId: world.ids.beta,
        title: 'Beta post',
        postCode: 'B-1',
        importRef: 'B-1',
        source: 'import',
        pillar: 'Beta pillar',
      })
      .run();
  });
  const drafts = (await makeKey(world, 'drafts')).secret;
  await putDraft(
    drafts,
    'D-NEW',
    draftBody({ pillar: 'Stories', campaign: 'Launch', alsoPostTo: ['X'] }),
  );
  await putDraft(drafts, 'D-NEXT-YEAR', draftBody({ plannedWeek: 3, plannedWeekday: 5 }));
  await putDraft(
    drafts,
    'D-OLD',
    draftBody({
      plannedWeek: undefined,
      plannedWeekday: undefined,
      plannedDate: addDays(today(), -50),
    }),
  );
  // D-OLD was created long ago and planned long ago, so it is left out.
  await withDb((db) => {
    db.update(schema.drafts)
      .set({ createdAt: daysAgo(60) })
      .where(eq(schema.drafts.key, 'D-OLD'))
      .run();
  });
  const response = await importCall('GET', '/context', { key: world.keys.drafts });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  context = response.body as ImportContextDto;
});

describe('who may read it', () => {
  it('lets every scope read it, and nobody without a key', async () => {
    for (const scope of ['drafts', 'build', 'full'] as const) {
      expect((await importCall('GET', '/context', { key: world.keys[scope] })).status).toBe(200);
    }
    expect((await importCall('GET', '/context')).status).toBe(401);
    expect((await world.owner.get('/api/v1/import/context')).status).toBe(401);
  });

  it('is never cached, and says nothing about another organisation', async () => {
    const response = await importCall('GET', '/context', { key: world.keys.full });
    expect(response.headers.get('cache-control')).toBe('no-store');
    const text = JSON.stringify(response.body);
    expect(text).not.toContain('Org B Studio');
    expect(text).not.toContain('orgb_ig');
    const other = (await importCall('GET', '/context', { key: world.orgBKey }))
      .body as ImportContextDto;
    expect(other.brands.map((brand) => brand.name)).toEqual(['Alpha Brand']);
    expect(other.brands[0]?.id).toBe(world.ids.orgBBrand);
    expect(other.brands[0]?.codes).toEqual([]);
  });
});

describe('brands, ventures and accounts', () => {
  it('lists each brand with its venture, time zone and accounts', () => {
    expect(context.brands.map((brand) => brand.name).sort()).toEqual([
      'Alpha Brand',
      'Beta Brand',
      'Gamma Brand',
    ]);
    expect(brandOf('Alpha Brand')).toMatchObject({
      id: world.ids.alpha,
      venture: 'Studio',
      ventureId: world.ids.studio,
    });
    expect(brandOf('Alpha Brand').timezone).toMatch(/\//);
    expect(brandOf('Alpha Brand').accounts).toEqual([
      { platform: 'instagram', name: 'alpha_ig' },
      { platform: 'linkedin', name: 'alpha-co' },
      { platform: 'x', name: 'alpha_x' },
    ]);
    expect(brandOf('Gamma Brand').accounts).toEqual([{ platform: 'x', name: 'gamma_x' }]);
  });

  it('gives each venture its week 1 start when the schedule is set, and null when not', () => {
    expect(context.ventures.find((v) => v.name === 'Studio')).toMatchObject({
      id: world.ids.studio,
      scheduleWeek1Start: '2099-01-05',
    });
    expect(context.ventures.find((v) => v.name === 'Other')?.scheduleWeek1Start).toBeNull();
  });
});

describe('campaigns', () => {
  it('lists the campaigns still open, with their details, and leaves out finished ones', () => {
    const names = brandOf('Alpha Brand').campaigns.map((campaign) => campaign.name);
    expect(names).toContain('Launch');
    expect(names).toContain('Future Push');
    expect(names).not.toContain('Past Push');
  });

  it('reports the status the dates give today, not the stored one', () => {
    const campaigns = brandOf('Alpha Brand').campaigns;
    expect(campaigns.find((c) => c.name === 'Future Push')).toMatchObject({
      status: 'planned',
      startDate: '2099-03-01',
      endDate: '2099-03-31',
    });
    expect(campaigns.find((c) => c.name === 'Launch')).toEqual({
      name: 'Launch',
      stage: 'awareness',
      type: 'Always-on',
      status: 'planned',
      startDate: null,
      endDate: null,
      goal: 'Get sign-ups',
      audience: 'Landlords',
      callToAction: 'Join the waiting list',
      watchFor: 'No promises about dates',
    });
  });

  it('keeps a finished campaign out even when its stored status says active', async () => {
    await withDb((db) => {
      db.update(schema.campaigns).set({ status: 'active' }).run();
    });
    const again = (await importCall('GET', '/context', { key: world.keys.drafts }))
      .body as ImportContextDto;
    expect(brandOf('Alpha Brand', again).campaigns.map((c) => c.name)).not.toContain('Past Push');
    expect(
      brandOf('Alpha Brand', again).campaigns.find((c) => c.name === 'Future Push')?.status,
    ).toBe('planned');
  });

  it('leaves out a campaign that has finished, and shows a running one as active', async () => {
    await withDb((db) => {
      db.insert(schema.campaigns)
        .values({
          workspaceId: world.ids.studio,
          brandId: world.ids.beta,
          name: 'Running',
          startDate: addDays(today(), -5),
          endDate: addDays(today(), 5),
        })
        .run();
      db.insert(schema.campaigns)
        .values({
          workspaceId: world.ids.studio,
          brandId: world.ids.beta,
          name: 'Paused one',
          status: 'paused',
          startDate: addDays(today(), -5),
          endDate: addDays(today(), 5),
        })
        .run();
    });
    const again = (await importCall('GET', '/context', { key: world.keys.drafts }))
      .body as ImportContextDto;
    const beta = brandOf('Beta Brand', again).campaigns;
    expect(beta.find((c) => c.name === 'Running')?.status).toBe('active');
    expect(beta.find((c) => c.name === 'Paused one')?.status).toBe('paused');
  });
});

describe('pillars and codes', () => {
  it('lists every pillar in use by the brand’s posts and drafts, sorted, and no other brand’s', () => {
    expect(brandOf('Alpha Brand').pillars).toEqual(['Education', 'Old pillar', 'Stories']);
    expect(brandOf('Beta Brand').pillars).toEqual(['Beta pillar']);
  });

  it('lists every post code and draft key of the brand, and not codes of other brands', () => {
    const codes = brandOf('Alpha Brand').codes;
    expect(codes).toEqual(
      expect.arrayContaining([
        'P-OLD',
        'P-NEW',
        'P-FUTURE',
        'P-WEEK',
        'D-NEW',
        'D-NEXT-YEAR',
        'D-OLD',
      ]),
    );
    expect(codes).not.toContain('B-1');
    expect(brandOf('Beta Brand').codes).toEqual(['B-1']);
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe('recent', () => {
  const recentCodes = (): Array<string | null> =>
    brandOf('Alpha Brand').recent.map((item) => item.code);

  it('has what was created in the last 28 days, or planned since then, or planned later', () => {
    const codes = recentCodes();
    for (const expected of [
      'P-NEW',
      'P-OLD-PLANNED-RECENTLY',
      'P-FUTURE',
      'P-WEEK',
      'P-EDGE-IN',
      'D-NEW',
      'D-NEXT-YEAR',
    ]) {
      expect(codes, expected).toContain(expected);
    }
  });

  it('leaves out what was created and planned longer ago', () => {
    const codes = recentCodes();
    for (const left of ['P-OLD', 'P-OLD-PLANNED-LONG-AGO', 'P-EDGE-OUT']) {
      expect(codes, left).not.toContain(left);
    }
  });

  it('includes a post made by hand, with no code', () => {
    expect(recentCodes()).toContain(null);
  });

  it('describes each item, a week and weekday turned into a date', () => {
    const items = brandOf('Alpha Brand').recent;
    expect(items.find((item) => item.code === 'P-WEEK')).toMatchObject({
      kind: 'post',
      state: 'awaiting_approval',
      plannedDate: '2099-01-06',
      platforms: ['linkedin'],
    });
    expect(items.find((item) => item.code === 'P-NEW')).toMatchObject({
      kind: 'post',
      pillar: 'Education',
      format: 'card',
      campaign: 'Launch',
      plannedDate: null,
    });
    expect(items.find((item) => item.code === 'D-NEW')).toMatchObject({
      kind: 'draft',
      state: 'queued',
      campaign: 'Launch',
      pillar: 'Stories',
      format: 'text',
      platforms: ['linkedin', 'x'],
      plannedDate: '2099-01-06',
    });
    expect(items.find((item) => item.code === 'D-NEXT-YEAR')?.plannedDate).toBe('2099-01-23');
  });

  it('gives no date for a week and weekday when the schedule has no week 1', () => {
    expect(brandOf('Gamma Brand').recent).toEqual([]);
  });
});
