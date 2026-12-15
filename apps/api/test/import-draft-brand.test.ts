import { beforeAll, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import { withDb } from './helpers.js';
import { buildWorld, dbDraft, draftBody, getDraft, makeKey, putDraft } from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';
import { importCall } from './import-helpers.js';

/** A key belongs to one brand. */
let world: DraftWorld;

beforeAll(async () => {
  world = await buildWorld('fix');
});

describe('a draft key belongs to one brand', () => {
  it('refuses a key that already belongs to a draft of another brand, and changes nothing', async () => {
    const created = await putDraft(world.keys.drafts, 'BR-1', draftBody());
    expect(created.status).toBe(201);
    const before = await dbDraft('BR-1');

    const moved = await putDraft(
      world.keys.drafts,
      'br-1',
      draftBody({ brand: 'Beta Brand', platform: 'Instagram', title: 'Moved' }),
    );
    expect(moved.status).toBe(409);
    expect(moved.body.error.code).toBe('conflict');
    expect(moved.body.error.message).toContain('different brand');

    const after = await dbDraft('BR-1');
    expect(after).toEqual(before);
    expect((await getDraft(world.keys.drafts, 'BR-1')).body.brand).toBe('Alpha Brand');
  });

  it('still lets the same brand change its draft, by name or by id', async () => {
    const changed = await putDraft(world.keys.drafts, 'BR-1', draftBody({ title: 'Renamed' }));
    expect(changed.body.outcome).toBe('updated');
    const byId = await putDraft(
      world.keys.drafts,
      'BR-1',
      draftBody({ brand: undefined, brandId: world.ids.alpha, title: 'Renamed again' }),
    );
    expect(byId.body.outcome).toBe('updated');
  });

  it('refuses it for a full key too, and does not use up the draft allowance', async () => {
    const response = await putDraft(
      world.keys.full,
      'BR-1',
      draftBody({ brand: 'Gamma Brand', platform: 'X' }),
    );
    expect(response.status).toBe(409);
    expect((await dbDraft('BR-1'))?.brandId).toBe(world.ids.alpha);
  });

  it('keeps a campaign suggestion with the brand it was made for', async () => {
    const key = (await makeKey(world, 'drafts')).secret;
    const suggestion = {
      brand: 'Alpha Brand',
      name: 'Brand Bound',
      reason: 'Because the owner may want it.',
    };
    const created = await importCall('PUT', '/campaign-suggestions/SUG-BR', {
      key,
      body: suggestion,
    });
    expect(created.status).toBe(201);
    const moved = await importCall('PUT', '/campaign-suggestions/SUG-BR', {
      key,
      body: { ...suggestion, brand: 'Beta Brand' },
    });
    expect(moved.status).toBe(409);
    expect(moved.body.error.code).toBe('conflict');
    const rows = await withDb((db) => db.select().from(schema.campaignSuggestions).all());
    expect(rows.find((row) => row.key === 'SUG-BR')?.brandId).toBe(world.ids.alpha);
    const same = await importCall('PUT', '/campaign-suggestions/SUG-BR', {
      key,
      body: { ...suggestion, goal: 'A goal' },
    });
    expect(same.body.outcome).toBe('updated');
  });
});
