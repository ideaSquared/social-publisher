import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { CampaignDto, ImportContextDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { withDb } from './helpers.js';
import { buildWorld, countCampaigns } from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';
import { importCall } from './import-helpers.js';

/** `PUT /import/campaigns`: a full key makes or changes a campaign, through the owner's rules. */
let world: DraftWorld;

beforeAll(async () => {
  world = await buildWorld('icamp');
});

const put = (body: unknown, key = world.keys.full) =>
  importCall('PUT', '/campaigns', { key, body });

const stored = (name: string, brandId = world.ids.alpha) =>
  withDb((db) =>
    db
      .select()
      .from(schema.campaigns)
      .all()
      .find((row) => row.brandId === brandId && row.name.toLowerCase() === name.toLowerCase()),
  );

describe('creating', () => {
  it('makes a campaign with only a brand and a name, with the screen defaults', async () => {
    const before = await countCampaigns();
    const response = await put({ brand: 'Alpha Brand', name: 'Bare Campaign' });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body.outcome).toBe('created');
    expect(response.body.name).toBe('Bare Campaign');
    expect(response.body.webPath).toBe(`/campaigns/${response.body.id}`);
    expect(await countCampaigns()).toBe(before + 1);
    expect(await stored('Bare Campaign')).toMatchObject({
      id: response.body.id,
      stage: null,
      type: '',
      status: 'planned',
      pacing: 'even',
      goal: '',
      audience: '',
      callToAction: '',
      watchFor: '',
      startDate: null,
      endDate: null,
      workspaceId: world.ids.studio,
    });
  });

  it('makes a campaign with every field, and the owner sees it like any other', async () => {
    const response = await put({
      brandId: world.ids.alpha,
      name: 'Full Campaign',
      stage: 'consideration',
      type: 'Direct ask',
      status: 'active',
      goal: 'Get sign-ups',
      audience: 'Landlords',
      callToAction: 'Join now',
      watchFor: 'No promises',
      startDate: '2099-05-01',
      endDate: '2099-05-31',
      pacing: 'front_loaded',
    });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const list = await world.owner.get(`/api/v1/workspaces/${world.ids.studio}/campaigns`);
    const dto = (list.body.campaigns as CampaignDto[]).find((c) => c.id === response.body.id);
    expect(dto).toMatchObject({
      name: 'Full Campaign',
      stage: 'consideration',
      type: 'Direct ask',
      goal: 'Get sign-ups',
      audience: 'Landlords',
      callToAction: 'Join now',
      watchFor: 'No promises',
      startDate: '2099-05-01',
      endDate: '2099-05-31',
      pacing: 'front_loaded',
      status: 'planned',
      statusSource: 'dates',
    });
  });

  it('accepts a stage of null, as the owner form does', async () => {
    const response = await put({ brand: 'Alpha Brand', name: 'No Stage', stage: null });
    expect(response.status).toBe(201);
    expect((await stored('No Stage'))?.stage).toBeNull();
  });

  it('allows any of the four statuses on a campaign without dates', async () => {
    for (const status of ['planned', 'active', 'paused', 'finished'] as const) {
      const response = await put({ brand: 'Alpha Brand', name: `Status ${status}`, status });
      expect(response.status, status).toBe(201);
      expect((await stored(`Status ${status}`))?.status).toBe(status);
    }
  });

  it('refuses planned or finished on a campaign with dates, as the owner API does', async () => {
    const before = await countCampaigns();
    for (const status of ['planned', 'finished']) {
      const response = await put({
        brand: 'Alpha Brand',
        name: `Dated ${status}`,
        status,
        startDate: '2099-06-01',
        endDate: '2099-06-30',
      });
      expect(response.status).toBe(400);
      expect(response.body.error.fields[0].path).toBe('status');
    }
    expect(await countCampaigns()).toBe(before);
  });

  it('puts the campaign in the brand of the right workspace', async () => {
    const response = await put({ brand: 'Gamma Brand', name: 'Gamma Campaign' });
    expect(response.status).toBe(201);
    expect(await stored('Gamma Campaign', world.ids.gamma)).toMatchObject({
      workspaceId: world.ids.other,
    });
  });

  it.each([
    ['an unknown field', { brand: 'Alpha Brand', name: 'X1', colour: 'red' }],
    ['no brand', { name: 'X2' }],
    ['both brand and brandId', { brand: 'Alpha Brand', brandId: 'x', name: 'X3' }],
    ['an empty name', { brand: 'Alpha Brand', name: '   ' }],
    ['a name over 100 characters', { brand: 'Alpha Brand', name: 'n'.repeat(101) }],
    ['an unknown stage', { brand: 'Alpha Brand', name: 'X4', stage: 'loyalty' }],
    ['an unknown status', { brand: 'Alpha Brand', name: 'X5', status: 'archived' }],
    ['an unknown pacing', { brand: 'Alpha Brand', name: 'X6', pacing: 'random' }],
    ['a type over 60 characters', { brand: 'Alpha Brand', name: 'X7', type: 't'.repeat(61) }],
    ['a goal over 1000 characters', { brand: 'Alpha Brand', name: 'X8', goal: 'g'.repeat(1001) }],
    [
      'a bad date',
      { brand: 'Alpha Brand', name: 'X9', startDate: '2099-02-30', endDate: '2099-03-01' },
    ],
    [
      'an end before the start',
      { brand: 'Alpha Brand', name: 'X10', startDate: '2099-03-10', endDate: '2099-03-01' },
    ],
    [
      'a period over 731 days',
      { brand: 'Alpha Brand', name: 'X11', startDate: '2099-01-01', endDate: '2101-12-31' },
    ],
  ])('refuses %s with 400 and stores nothing', async (_label, body) => {
    const before = await countCampaigns();
    const response = await put(body);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('validation_failed');
    expect(await countCampaigns()).toBe(before);
  });

  it('refuses a new campaign with one date only', async () => {
    const before = await countCampaigns();
    const response = await put({ brand: 'Alpha Brand', name: 'One Date', startDate: '2099-01-01' });
    expect(response.status).toBe(400);
    expect(response.body.error.fields[0].path).toBe('endDate');
    expect(await countCampaigns()).toBe(before);
  });

  it('refuses a brand that does not exist, and a brand of another organisation', async () => {
    const before = await countCampaigns();
    expect((await put({ brand: 'Nobody Brand', name: 'Lost' })).status).toBe(422);
    expect((await put({ brandId: world.ids.orgBBrand, name: 'Lost' })).status).toBe(422);
    expect(await countCampaigns()).toBe(before);
  });
});

describe('writing again', () => {
  it('is unchanged when the same thing is sent, ignoring the case of the name', async () => {
    const body = { brand: 'Alpha Brand', name: 'Repeat Me', goal: 'One goal', stage: 'awareness' };
    const first = await put(body);
    expect(first.status).toBe(201);
    const again = await put({ ...body, name: 'REPEAT ME' });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({
      outcome: 'unchanged',
      id: first.body.id,
      name: 'Repeat Me',
      webPath: first.body.webPath,
    });
    const count = await countCampaigns();
    await put(body);
    expect(await countCampaigns()).toBe(count);
  });

  it('changes only the fields that were sent, and keeps every other field', async () => {
    const made = await put({
      brand: 'Alpha Brand',
      name: 'Keep Others',
      stage: 'awareness',
      type: 'Always-on',
      goal: 'Original goal',
      audience: 'Original audience',
      callToAction: 'Original call',
      watchFor: 'Original watch',
      startDate: '2099-07-01',
      endDate: '2099-07-31',
      pacing: 'phases',
    });
    const before = await stored('Keep Others');
    const updated = await put({ brand: 'Alpha Brand', name: 'Keep Others', goal: 'New goal' });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ outcome: 'updated', id: made.body.id });
    const after = await stored('Keep Others');
    expect(after).toMatchObject({
      goal: 'New goal',
      stage: 'awareness',
      type: 'Always-on',
      audience: 'Original audience',
      callToAction: 'Original call',
      watchFor: 'Original watch',
      startDate: '2099-07-01',
      endDate: '2099-07-31',
      pacing: 'phases',
      status: before?.status,
    });
  });

  it('keeps a change the owner made in the app to a field the import did not send', async () => {
    const made = await put({ brand: 'Alpha Brand', name: 'Owner Edits', goal: 'Sheet goal' });
    const patched = await world.owner.patch(`/api/v1/campaigns/${made.body.id}`, {
      audience: 'Chosen by the owner',
    });
    expect(patched.status).toBe(200);
    const again = await put({ brand: 'Alpha Brand', name: 'Owner Edits', goal: 'Sheet goal' });
    expect(again.body.outcome).toBe('unchanged');
    expect((await stored('Owner Edits'))?.audience).toBe('Chosen by the owner');
  });

  it('can set the stage to null, change the dates and change the pacing', async () => {
    await put({ brand: 'Alpha Brand', name: 'Moving', stage: 'conversion', pacing: 'even' });
    const response = await put({
      brand: 'Alpha Brand',
      name: 'Moving',
      stage: null,
      pacing: 'phases',
      startDate: '2099-08-01',
      endDate: '2099-08-10',
    });
    expect(response.body.outcome).toBe('updated');
    expect(await stored('Moving')).toMatchObject({
      stage: null,
      pacing: 'phases',
      startDate: '2099-08-01',
      endDate: '2099-08-10',
    });
  });

  it('checks one date sent alone against the stored other one', async () => {
    await put({
      brand: 'Alpha Brand',
      name: 'Half Date',
      startDate: '2099-09-10',
      endDate: '2099-09-20',
    });
    const bad = await put({ brand: 'Alpha Brand', name: 'Half Date', endDate: '2099-09-01' });
    expect(bad.status).toBe(400);
    expect((await stored('Half Date'))?.endDate).toBe('2099-09-20');
    const good = await put({ brand: 'Alpha Brand', name: 'Half Date', endDate: '2099-09-30' });
    expect(good.body.outcome).toBe('updated');
    expect((await stored('Half Date'))?.endDate).toBe('2099-09-30');
  });

  it('refuses planned or finished for a campaign that has dates, and changes nothing', async () => {
    await put({
      brand: 'Alpha Brand',
      name: 'Dated Stays',
      goal: 'Same',
      startDate: '2099-10-01',
      endDate: '2099-10-31',
    });
    const response = await put({
      brand: 'Alpha Brand',
      name: 'Dated Stays',
      goal: 'Different',
      status: 'finished',
    });
    expect(response.status).toBe(400);
    expect((await stored('Dated Stays'))?.goal).toBe('Same');
  });

  it('can pause and resume a campaign that has dates', async () => {
    await put({
      brand: 'Alpha Brand',
      name: 'Pausable',
      startDate: '2099-11-01',
      endDate: '2099-11-30',
    });
    expect(
      (await put({ brand: 'Alpha Brand', name: 'Pausable', status: 'paused' })).body.outcome,
    ).toBe('updated');
    expect((await stored('Pausable'))?.status).toBe('paused');
    expect(
      (await put({ brand: 'Alpha Brand', name: 'Pausable', status: 'active' })).body.outcome,
    ).toBe('updated');
  });

  it('finds the existing campaign by brand, so the same name in another brand is a new one', async () => {
    const alpha = await put({ brand: 'Alpha Brand', name: 'Shared Name' });
    const beta = await put({ brand: 'Beta Brand', name: 'Shared Name' });
    expect(beta.status).toBe(201);
    expect(beta.body.id).not.toBe(alpha.body.id);
  });

  it('finds a campaign that already existed before any import', async () => {
    const response = await put({ brand: 'Alpha Brand', name: 'launch', goal: 'Get sign-ups' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      outcome: 'unchanged',
      id: world.ids.launch,
      name: 'Launch',
    });
  });

  it('never deletes anything', async () => {
    const before = await countCampaigns();
    await put({ brand: 'Alpha Brand', name: 'Launch', goal: 'Another goal' });
    expect(await countCampaigns()).toBe(before);
    expect(await world.owner.get(`/api/v1/campaigns/${world.ids.launch}`)).toMatchObject({
      status: 200,
    });
    await withDb((db) =>
      db
        .update(schema.campaigns)
        .set({ goal: 'Get sign-ups' })
        .where(eq(schema.campaigns.id, world.ids.launch))
        .run(),
    );
  });
});

describe('scope and the context', () => {
  it.each(['drafts', 'build'] as const)('refuses a %s key and stores nothing', async (scope) => {
    const before = await countCampaigns();
    const response = await put({ brand: 'Alpha Brand', name: `By ${scope}` }, world.keys[scope]);
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe('key_scope');
    expect(await countCampaigns()).toBe(before);
  });

  it('refuses a request without a key', async () => {
    const response = await importCall('PUT', '/campaigns', {
      body: { brand: 'Alpha Brand', name: 'Anon' },
    });
    expect(response.status).toBe(401);
  });

  it('puts a campaign without dates in the context with its stored status, unless finished', async () => {
    await put({ brand: 'Alpha Brand', name: 'Undated Active', status: 'active' });
    await put({ brand: 'Alpha Brand', name: 'Undated Finished', status: 'finished' });
    const context = (await importCall('GET', '/context', { key: world.keys.full }))
      .body as ImportContextDto;
    const alpha = context.brands.find((brand) => brand.name === 'Alpha Brand');
    const active = alpha?.campaigns.find((c) => c.name === 'Undated Active');
    expect(active).toMatchObject({ status: 'active', startDate: null, endDate: null });
    expect(alpha?.campaigns.find((c) => c.name === 'Undated Finished')).toBeUndefined();
    expect(alpha?.campaigns.find((c) => c.name === 'Bare Campaign')?.status).toBe('planned');
  });

  it('does not let a campaign be made in another organisation by id', async () => {
    const before = await countCampaigns();
    const response = await put({ brandId: world.ids.orgBBrand, name: 'Cross Org' });
    expect(response.status).toBe(422);
    expect(await countCampaigns()).toBe(before);
  });
});
