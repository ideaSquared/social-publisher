import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  ApproveCampaignSuggestionResponse,
  CampaignDto,
  CampaignSuggestionDto,
  ImportContextDto,
} from '@sp/contracts';
import { CAMPAIGN_SUGGESTION_CREATE_LIMIT } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { anonymous, withDb } from './helpers.js';
import { buildWorld, countCampaigns, draftBody, putDraft } from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';
import { importCall } from './import-helpers.js';

/** Campaign suggestions: the key-holder's API, the owner's API, the context and the rules around them. */
let world: DraftWorld;

beforeAll(async () => {
  world = await buildWorld('sugg');
});

beforeEach(async () => {
  await withDb((db) => {
    db.update(schema.campaignSuggestions)
      .set({ createdAt: new Date(Date.now() - 48 * 3600_000) })
      .run();
  });
});

const put = (key: string, suggestionKey: string, body: unknown) =>
  importCall('PUT', `/campaign-suggestions/${suggestionKey}`, { key, body });
const read = (key: string, suggestionKey: string) =>
  importCall('GET', `/campaign-suggestions/${suggestionKey}`, { key });

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    brand: 'Alpha Brand',
    name: 'Autumn Renewals',
    goal: 'Get more renewals',
    audience: 'Existing landlords',
    callToAction: 'Renew today',
    startDate: '2099-09-01',
    endDate: '2099-09-30',
    reason: 'Renewals dipped last autumn and three posts could be built around it.',
    sources: [{ claim: 'Renewals fell 12%', source: 'Internal report, Oct 2098' }],
    ...overrides,
  };
}

const dbSuggestions = () => withDb((db) => db.select().from(schema.campaignSuggestions).all());
const ownerList = async (state = 'suggested') => {
  const response = await world.owner.get(`/api/v1/campaign-suggestions?state=${state}`);
  expect(response.status).toBe(200);
  return response.body.suggestions as CampaignSuggestionDto[];
};

/** The world's keys. The limit of two a day is cleared before each test by ageing what was made. */
function freshKey(scope: 'drafts' | 'full' = 'drafts'): string {
  return world.keys[scope];
}

describe('scopes', () => {
  it.each(['drafts', 'full'] as const)(
    'lets a %s key write and read a suggestion',
    async (scope) => {
      const secret = freshKey(scope);
      const key = `SC-${scope}`;
      const created = await put(secret, key, body({ name: `Scope ${scope}` }));
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const found = await read(secret, key);
      expect(found.status).toBe(200);
      expect(found.body.state).toBe('suggested');
    },
  );

  it('refuses a build key on both routes with key_scope, and stores nothing', async () => {
    const before = (await dbSuggestions()).length;
    const refusedPut = await put(world.keys.build, 'SC-BUILD', body({ name: 'Build key' }));
    expect(refusedPut.status).toBe(403);
    expect(refusedPut.body.error.code).toBe('key_scope');
    const refusedGet = await read(world.keys.build, 'SC-BUILD');
    expect(refusedGet.status).toBe(403);
    expect(refusedGet.body.error.code).toBe('key_scope');
    expect((await dbSuggestions()).length).toBe(before);
  });

  it('refuses a request without a key', async () => {
    expect((await importCall('PUT', '/campaign-suggestions/X-1', { body: body() })).status).toBe(
      401,
    );
  });
});

describe('writing a suggestion', () => {
  it('creates one, in the suggested state, and reads it back', async () => {
    const secret = freshKey();
    const response = await put(secret, 'SG-1', body());
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      outcome: 'created',
      key: 'SG-1',
      state: 'suggested',
      webPath: '/campaigns',
    });
    const read1 = await read(secret, 'sg-1');
    expect(read1.status).toBe(200);
    expect(read1.body).toMatchObject({
      key: 'SG-1',
      state: 'suggested',
      brand: 'Alpha Brand',
      brandId: world.ids.alpha,
      name: 'Autumn Renewals',
      goal: 'Get more renewals',
      audience: 'Existing landlords',
      callToAction: 'Renew today',
      startDate: '2099-09-01',
      endDate: '2099-09-30',
      campaign: null,
      sources: [{ claim: 'Renewals fell 12%', source: 'Internal report, Oct 2098' }],
    });
  });

  it('answers unchanged for the same content, and updated for a change, while it is waiting', async () => {
    const secret = freshKey();
    expect((await put(secret, 'SG-2', body({ name: 'Winter Warm-up' }))).status).toBe(201);
    const same = await put(secret, 'SG-2', body({ name: 'Winter Warm-up' }));
    expect(same.status).toBe(200);
    expect(same.body.outcome).toBe('unchanged');
    const changed = await put(
      secret,
      'SG-2',
      body({ name: 'Winter Warm-up', goal: 'A different goal' }),
    );
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ outcome: 'updated', state: 'suggested' });
    expect((await read(secret, 'SG-2')).body.goal).toBe('A different goal');
  });

  it('takes the brand by id and needs only a name and a reason', async () => {
    const secret = freshKey();
    const response = await put(secret, 'SG-3', {
      brandId: world.ids.beta,
      name: 'Minimal',
      reason: 'Because.',
    });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const found = await read(secret, 'SG-3');
    expect(found.body).toMatchObject({ brand: 'Beta Brand', startDate: null, endDate: null });
  });

  it.each([
    ['both brand and brandId', body({ brandId: '00000000-0000-4000-8000-000000000000' })],
    [
      'neither brand nor brandId',
      (() => {
        const b = body();
        delete b['brand'];
        return b;
      })(),
    ],
    ['no reason', body({ reason: undefined })],
    ['an empty reason', body({ reason: '   ' })],
    ['a reason over 1000 characters', body({ reason: 'x'.repeat(1001) })],
    ['a name over 100 characters', body({ name: 'n'.repeat(101) })],
    ['an empty name', body({ name: '' })],
    ['a start date without an end date', body({ endDate: null })],
    ['an end date without a start date', body({ startDate: null })],
    ['an end before the start', body({ startDate: '2099-09-30', endDate: '2099-09-01' })],
    ['a period over 731 days', body({ startDate: '2099-01-01', endDate: '2101-12-31' })],
    ['a date that is not a date', body({ startDate: '2099-02-30' })],
    [
      'more than 30 sources',
      body({ sources: Array.from({ length: 31 }, () => ({ claim: 'c', source: 's' })) }),
    ],
    ['a source with no source', body({ sources: [{ claim: 'c' }] })],
    ['an unknown field', body({ campaignId: 'x' })],
  ])('refuses %s with 400 and stores nothing', async (_label, bad) => {
    const secret = freshKey();
    const before = (await dbSuggestions()).length;
    const response = await put(secret, 'SG-BAD', bad);
    expect(response.status, JSON.stringify(response.body)).toBe(400);
    expect(response.body.error.code).toBe('validation_failed');
    expect((await dbSuggestions()).length).toBe(before);
  });

  it('refuses an unknown brand with 422', async () => {
    const secret = freshKey();
    const response = await put(secret, 'SG-NB', body({ brand: 'No Such Brand' }));
    expect(response.status).toBe(422);
  });

  it('does not reach a brand of another organisation', async () => {
    const secret = freshKey();
    const withId = body({ brandId: world.ids.orgBBrand });
    delete withId['brand'];
    const response = await put(secret, 'SG-OB', withId);
    expect(response.status).toBe(422);
  });

  it('refuses a key that is not a valid key with 400', async () => {
    const secret = freshKey();
    expect((await put(secret, 'has%20space', body())).status).toBe(400);
  });

  it('answers exists, and stores nothing, when the brand has a campaign with that name', async () => {
    const secret = freshKey();
    const before = (await dbSuggestions()).length;
    const response = await put(secret, 'SG-EX', body({ name: 'launch' }));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ outcome: 'exists', state: null, webPath: null });
    expect((await dbSuggestions()).length).toBe(before);
    expect((await read(secret, 'SG-EX')).status).toBe(404);
    // Another brand may use the name.
    expect(
      (await put(secret, 'SG-EX2', body({ brand: 'Beta Brand', name: 'Launch' }))).status,
    ).toBe(201);
  });

  it('refuses a second key for a name that is already waiting', async () => {
    const secret = freshKey();
    expect((await put(secret, 'SG-D1', body({ name: 'Same Name' }))).status).toBe(201);
    const response = await put(secret, 'SG-D2', body({ name: 'same name' }));
    expect(response.status).toBe(409);
  });
});

describe('the limit on new suggestions', () => {
  it('allows two new suggestions in 24 hours for a key, then refuses with Retry-After', async () => {
    const secret = freshKey();
    for (let index = 0; index < CAMPAIGN_SUGGESTION_CREATE_LIMIT; index += 1) {
      const response = await put(secret, `LIM-${index}`, body({ name: `Limit ${index}` }));
      expect(response.status, JSON.stringify(response.body)).toBe(201);
    }
    const refused = await put(secret, 'LIM-EXTRA', body({ name: 'Limit extra' }));
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('suggestion_limit');
    const wait = Number(refused.headers.get('retry-after'));
    expect(wait).toBeGreaterThan(24 * 3600 - 120);
    expect(wait).toBeLessThanOrEqual(24 * 3600);
    expect((await read(secret, 'LIM-EXTRA')).status).toBe(404);

    // Updating, repeating, and an existing campaign name are not new suggestions.
    expect((await put(secret, 'LIM-0', body({ name: 'Limit 0' }))).body.outcome).toBe('unchanged');
    expect((await put(secret, 'LIM-0', body({ name: 'Limit 0', goal: 'New' }))).body.outcome).toBe(
      'updated',
    );
    expect((await put(secret, 'LIM-EXTRA', body({ name: 'Launch' }))).body.outcome).toBe('exists');
  });

  it('counts the database, so it does not depend on the server staying up, and a key at a time', async () => {
    const secret = freshKey();
    const other = freshKey('full');
    expect((await put(secret, 'LIM2-0', body({ name: 'Persisted 0' }))).status).toBe(201);
    expect((await put(secret, 'LIM2-1', body({ name: 'Persisted 1' }))).status).toBe(201);
    expect((await put(secret, 'LIM2-2', body({ name: 'Persisted 2' }))).status).toBe(429);
    // Another key has its own allowance.
    expect((await put(other, 'LIM2-2', body({ name: 'Persisted 2' }))).status).toBe(201);
    // Rows made more than 24 hours ago no longer count.
    await withDb((db) => {
      db.update(schema.campaignSuggestions)
        .set({ createdAt: new Date(Date.now() - 25 * 3600_000) })
        .run();
    });
    expect((await put(secret, 'LIM2-3', body({ name: 'Persisted 3' }))).status).toBe(201);
  });
});

describe('the owner approves a suggestion', () => {
  it('lists the waiting ones, with their reason and sources, and nothing for a user who cannot see them', async () => {
    const secret = freshKey();
    expect((await put(secret, 'OW-1', body({ name: 'Owner List' }))).status).toBe(201);
    const list = await ownerList();
    const found = list.find((item) => item.key === 'OW-1');
    expect(found).toMatchObject({
      state: 'suggested',
      brandName: 'Alpha Brand',
      workspaceName: 'Studio',
      name: 'Owner List',
      reason: 'Renewals dipped last autumn and three posts could be built around it.',
      sources: [{ claim: 'Renewals fell 12%', source: 'Internal report, Oct 2098' }],
      canManage: true,
      campaignId: null,
    });
    expect(list.every((item) => item.state === 'suggested')).toBe(true);
    // A viewer sees it but cannot manage it; a member of no workspace, or of another organisation, sees nothing.
    const viewer = (await world.vic.get('/api/v1/campaign-suggestions?state=suggested')).body
      .suggestions as CampaignSuggestionDto[];
    expect(viewer.find((item) => item.key === 'OW-1')?.canManage).toBe(false);
    expect((await world.lone.get('/api/v1/campaign-suggestions')).body.suggestions).toEqual([]);
    expect((await world.olly.get('/api/v1/campaign-suggestions')).body.suggestions).toEqual([]);
    expect((await anonymous().get('/api/v1/campaign-suggestions')).status).toBe(401);
    expect((await world.owner.get('/api/v1/campaign-suggestions?state=nonsense')).status).toBe(400);
  });

  it('creates exactly one campaign with the suggested fields, links it and marks it approved', async () => {
    const secret = freshKey();
    await put(secret, 'AP-1', body({ name: 'Approve As Is' }));
    const id = (await ownerList()).find((item) => item.key === 'AP-1')?.id ?? '';
    const campaignsBefore = await countCampaigns();
    const response = await world.owner.post(`/api/v1/campaign-suggestions/${id}/approve`, {});
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const { campaign, suggestion } = response.body as ApproveCampaignSuggestionResponse;
    expect(await countCampaigns()).toBe(campaignsBefore + 1);
    expect(campaign).toMatchObject({
      name: 'Approve As Is',
      brandId: world.ids.alpha,
      goal: 'Get more renewals',
      audience: 'Existing landlords',
      callToAction: 'Renew today',
      startDate: '2099-09-01',
      endDate: '2099-09-30',
    });
    expect(suggestion).toMatchObject({ state: 'approved', campaignId: campaign.id });
    const found = await read(secret, 'AP-1');
    expect(found.body).toMatchObject({ state: 'approved', campaign: 'Approve As Is' });
    // It shows in the normal campaign list and is no longer waiting.
    const listed = (await world.owner.get(`/api/v1/workspaces/${world.ids.studio}/campaigns`)).body
      .campaigns as CampaignDto[];
    expect(listed.filter((item) => item.name === 'Approve As Is')).toHaveLength(1);
    expect((await ownerList()).find((item) => item.key === 'AP-1')).toBeUndefined();
    // A second approval changes nothing.
    const again = await world.owner.post(`/api/v1/campaign-suggestions/${id}/approve`, {});
    expect(again.status).toBe(409);
    expect(await countCampaigns()).toBe(campaignsBefore + 1);
  });

  it('uses the fields the owner sends instead of the suggested ones', async () => {
    const secret = freshKey();
    await put(secret, 'AP-2', body({ name: 'Approve Edited' }));
    const id = (await ownerList()).find((item) => item.key === 'AP-2')?.id ?? '';
    const response = await world.owner.post(`/api/v1/campaign-suggestions/${id}/approve`, {
      name: 'Approve Edited Final',
      goal: 'The owner wrote this goal',
      stage: 'conversion',
      endDate: '2099-10-15',
    });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const { campaign } = response.body as ApproveCampaignSuggestionResponse;
    expect(campaign).toMatchObject({
      name: 'Approve Edited Final',
      goal: 'The owner wrote this goal',
      stage: 'conversion',
      audience: 'Existing landlords',
      startDate: '2099-09-01',
      endDate: '2099-10-15',
    });
    const names = await withDb((db) =>
      db
        .select({ name: schema.campaigns.name })
        .from(schema.campaigns)
        .all()
        .map((row) => row.name),
    );
    expect(names.filter((name) => name.startsWith('Approve Edited'))).toEqual([
      'Approve Edited Final',
    ]);
  });

  it('needs a period, as any campaign does, and keeps the suggestion waiting when it is refused', async () => {
    const secret = freshKey();
    await put(secret, 'AP-3', body({ name: 'No Dates', startDate: null, endDate: null }));
    const id = (await ownerList()).find((item) => item.key === 'AP-3')?.id ?? '';
    const campaignsBefore = await countCampaigns();
    const refused = await world.owner.post(`/api/v1/campaign-suggestions/${id}/approve`, {});
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('validation_failed');
    expect(await countCampaigns()).toBe(campaignsBefore);
    expect((await read(secret, 'AP-3')).body.state).toBe('suggested');
    const given = await world.owner.post(`/api/v1/campaign-suggestions/${id}/approve`, {
      startDate: '2099-11-01',
      endDate: '2099-11-30',
    });
    expect(given.status).toBe(201);
  });

  it('refuses with 409, and creates nothing, when the brand now has a campaign with that name', async () => {
    const secret = freshKey();
    await put(secret, 'AP-4', body({ name: 'Taken Meanwhile' }));
    const id = (await ownerList()).find((item) => item.key === 'AP-4')?.id ?? '';
    await withDb((db) => {
      db.insert(schema.campaigns)
        .values({
          workspaceId: world.ids.studio,
          brandId: world.ids.alpha,
          name: 'TAKEN meanwhile',
        })
        .run();
    });
    const campaignsBefore = await countCampaigns();
    const refused = await world.owner.post(`/api/v1/campaign-suggestions/${id}/approve`, {});
    expect(refused.status).toBe(409);
    expect(await countCampaigns()).toBe(campaignsBefore);
    expect((await read(secret, 'AP-4')).body.state).toBe('suggested');
    // A different name resolves it.
    const renamed = await world.owner.post(`/api/v1/campaign-suggestions/${id}/approve`, {
      name: 'Taken Meanwhile 2',
    });
    expect(renamed.status).toBe(201);
  });

  it('refuses unknown fields and a brand change', async () => {
    const secret = freshKey();
    await put(secret, 'AP-5', body({ name: 'Strict' }));
    const id = (await ownerList()).find((item) => item.key === 'AP-5')?.id ?? '';
    const response = await world.owner.post(`/api/v1/campaign-suggestions/${id}/approve`, {
      brandId: world.ids.beta,
    });
    expect(response.status).toBe(400);
  });

  it('is for people who can manage campaigns in the workspace', async () => {
    const secret = freshKey();
    await put(secret, 'AP-6', body({ name: 'Rights' }));
    const id = (await ownerList()).find((item) => item.key === 'AP-6')?.id ?? '';
    expect((await world.vic.post(`/api/v1/campaign-suggestions/${id}/approve`, {})).status).toBe(
      403,
    );
    expect((await world.vic.post(`/api/v1/campaign-suggestions/${id}/dismiss`)).status).toBe(403);
    expect((await world.lone.post(`/api/v1/campaign-suggestions/${id}/approve`, {})).status).toBe(
      404,
    );
    expect((await world.olly.post(`/api/v1/campaign-suggestions/${id}/dismiss`)).status).toBe(404);
    expect((await anonymous().post(`/api/v1/campaign-suggestions/${id}/dismiss`)).status).toBe(401);
    // A workspace admin may.
    expect((await world.adam.post(`/api/v1/campaign-suggestions/${id}/approve`, {})).status).toBe(
      201,
    );
    expect(
      (await world.owner.post('/api/v1/campaign-suggestions/not-an-id/approve', {})).status,
    ).toBe(404);
  });
});

describe('the owner dismisses a suggestion', () => {
  it('marks it dismissed, makes no campaign, and a later suggestion with that name gets "dismissed"', async () => {
    const secret = freshKey();
    await put(secret, 'DI-1', body({ name: 'Dismiss Me' }));
    const id = (await ownerList()).find((item) => item.key === 'DI-1')?.id ?? '';
    const campaignsBefore = await countCampaigns();
    const response = await world.owner.post(`/api/v1/campaign-suggestions/${id}/dismiss`);
    expect(response.status).toBe(200);
    expect(response.body.suggestion.state).toBe('dismissed');
    expect(await countCampaigns()).toBe(campaignsBefore);
    expect((await ownerList()).find((item) => item.key === 'DI-1')).toBeUndefined();
    expect((await ownerList('dismissed')).find((item) => item.key === 'DI-1')).toBeDefined();

    // Same key, changed content: nothing changes.
    const sameKey = await put(secret, 'DI-1', body({ name: 'Dismiss Me', goal: 'Changed' }));
    expect(sameKey.status).toBe(200);
    expect(sameKey.body).toMatchObject({ outcome: 'dismissed', state: 'dismissed' });
    expect((await read(secret, 'DI-1')).body.goal).toBe('Get more renewals');
    // A different key, same name, any case.
    const otherKey = await put(secret, 'DI-1B', body({ name: 'DISMISS me' }));
    expect(otherKey.body.outcome).toBe('dismissed');
    expect((await read(secret, 'DI-1B')).status).toBe(404);
    // Another brand may suggest the name.
    expect(
      (await put(secret, 'DI-1C', body({ brand: 'Beta Brand', name: 'Dismiss Me' }))).body.outcome,
    ).toBe('created');
  });

  it('answers dismissing twice with the same result, and refuses to dismiss an approved one', async () => {
    const secret = freshKey();
    await put(secret, 'DI-2', body({ name: 'Dismiss Twice' }));
    await put(secret, 'DI-3', body({ name: 'Approved Then Dismiss' }));
    const list = await ownerList();
    const twice = list.find((item) => item.key === 'DI-2')?.id ?? '';
    const approved = list.find((item) => item.key === 'DI-3')?.id ?? '';
    expect((await world.owner.post(`/api/v1/campaign-suggestions/${twice}/dismiss`)).status).toBe(
      200,
    );
    expect((await world.owner.post(`/api/v1/campaign-suggestions/${twice}/dismiss`)).status).toBe(
      200,
    );
    expect(
      (await world.owner.post(`/api/v1/campaign-suggestions/${twice}/approve`, {})).status,
    ).toBe(409);
    expect(
      (await world.owner.post(`/api/v1/campaign-suggestions/${approved}/approve`, {})).status,
    ).toBe(201);
    expect(
      (await world.owner.post(`/api/v1/campaign-suggestions/${approved}/dismiss`)).status,
    ).toBe(409);
    // Writing an approved one again reports it, and the campaign itself is now "exists" by name.
    expect((await put(secret, 'DI-3', body({ name: 'Approved Then Dismiss' }))).body.outcome).toBe(
      'approved',
    );
  });
});

describe('the context', () => {
  it('lists waiting and dismissed suggestions per brand, never in campaigns, and not approved ones', async () => {
    const secret = freshKey();
    await put(secret, 'CX-1', body({ name: 'Context Waiting' }));
    await put(secret, 'CX-2', body({ name: 'Context Dismissed' }));
    const list = await ownerList();
    const dismissId = list.find((item) => item.key === 'CX-2')?.id ?? '';
    await world.owner.post(`/api/v1/campaign-suggestions/${dismissId}/dismiss`);
    const approvedKey = freshKey('full');
    await put(approvedKey, 'CX-3', body({ name: 'Context Approved' }));
    const approveId = (await ownerList()).find((item) => item.key === 'CX-3')?.id ?? '';
    await world.owner.post(`/api/v1/campaign-suggestions/${approveId}/approve`, {});
    await put(approvedKey, 'CX-4', body({ brand: 'Beta Brand', name: 'Context Beta' }));

    for (const scope of ['drafts', 'build', 'full'] as const) {
      const response = await importCall('GET', '/context', { key: world.keys[scope] });
      expect(response.status).toBe(200);
      const context = response.body as ImportContextDto;
      const alpha = context.brands.find((brand) => brand.id === world.ids.alpha);
      const suggestions = alpha?.campaignSuggestions ?? [];
      expect(suggestions).toEqual(
        expect.arrayContaining([
          { key: 'CX-1', name: 'Context Waiting', state: 'suggested' },
          { key: 'CX-2', name: 'Context Dismissed', state: 'dismissed' },
        ]),
      );
      expect(suggestions.find((item) => item.name === 'Context Approved')).toBeUndefined();
      expect(suggestions.find((item) => item.name === 'Context Beta')).toBeUndefined();
      const names = alpha?.campaigns.map((campaign) => campaign.name) ?? [];
      expect(names).not.toContain('Context Waiting');
      expect(names).not.toContain('Context Dismissed');
      // The approved one is a real campaign now.
      expect(names).toContain('Context Approved');
      const beta = context.brands.find((brand) => brand.id === world.ids.beta);
      expect(beta?.campaignSuggestions.map((item) => item.name)).toContain('Context Beta');
    }
  });

  it('shows nothing of another organisation', async () => {
    const response = await importCall('GET', '/context', { key: world.orgBKey });
    const context = response.body as ImportContextDto;
    expect(context.brands.every((brand) => brand.campaignSuggestions.length === 0)).toBe(true);
  });
});

describe('drafts and suggestions', () => {
  it('still refuses a draft that names a suggested campaign that is not approved, and makes no campaign', async () => {
    const secret = freshKey();
    await put(secret, 'DR-1', body({ name: 'Only A Suggestion' }));
    const campaignsBefore = await countCampaigns();
    const draft = await putDraft(
      world.keys.drafts,
      'DR-DRAFT-1',
      draftBody({ campaign: 'Only A Suggestion' }),
    );
    expect(draft.status).toBe(422);
    expect(draft.body.error.code).toBe('unknown_campaign');
    expect(await countCampaigns()).toBe(campaignsBefore);
    // A dismissed one is no different.
    const id = (await ownerList()).find((item) => item.key === 'DR-1')?.id ?? '';
    await world.owner.post(`/api/v1/campaign-suggestions/${id}/dismiss`);
    expect(
      (
        await putDraft(
          world.keys.drafts,
          'DR-DRAFT-2',
          draftBody({ campaign: 'Only A Suggestion' }),
        )
      ).status,
    ).toBe(422);
  });

  it('accepts the draft once the owner has approved the suggestion', async () => {
    const secret = freshKey();
    await put(secret, 'DR-2', body({ name: 'Approved For Drafts' }));
    const id = (await ownerList()).find((item) => item.key === 'DR-2')?.id ?? '';
    await world.owner.post(`/api/v1/campaign-suggestions/${id}/approve`, {});
    const draft = await putDraft(
      world.keys.drafts,
      'DR-DRAFT-3',
      draftBody({ campaign: 'Approved For Drafts' }),
    );
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
  });
});
