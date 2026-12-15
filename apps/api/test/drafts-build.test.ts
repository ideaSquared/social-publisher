import { beforeAll, describe, expect, it } from 'vitest';
import { DRAFT_LEASE_MS } from '@sp/contracts';
import type { ApprovalListDto, ClaimedDraftDto, DraftState } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { withDb } from './helpers.js';
import { importCall } from './import-helpers.js';
import { buildWorld, dbDraft, draftBody, makeKey, putDraft, setDraft } from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';

/** Claim, extend and result: how a builder takes drafts, and what the app does with the answer. */
let world: DraftWorld;
let writer = '';
let builder = '';
let made = 0;

beforeAll(async () => {
  world = await buildWorld('dbld');
  writer = (await makeKey(world, 'drafts')).secret;
  builder = world.keys.build;
});

/** A new draft with its own key. A new writing key is used every 15, to stay under the limit. */
async function draft(key: string, overrides: Record<string, unknown> = {}): Promise<void> {
  made += 1;
  if (made % 15 === 0) writer = (await makeKey(world, 'drafts')).secret;
  const response = await putDraft(writer, key, draftBody(overrides));
  expect(response.status, JSON.stringify(response.body)).toBe(201);
}

const claim = (body: Record<string, unknown> = {}, key = builder) =>
  importCall('POST', '/drafts/claim', { key, body });
const claimed = async (body: Record<string, unknown> = {}): Promise<ClaimedDraftDto[]> => {
  const response = await claim(body);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.drafts as ClaimedDraftDto[];
};
const result = (key: string, body: unknown, useKey = builder) =>
  importCall('POST', `/drafts/${key}/result`, { key: useKey, body });
const extend = (key: string, body: unknown, useKey = builder) =>
  importCall('POST', `/drafts/${key}/extend`, { key: useKey, body });
const putPost = (key: string, caption = 'A LinkedIn caption.') =>
  importCall('PUT', `/posts/${key}`, {
    key: builder,
    body: {
      brand: 'Alpha Brand',
      title: 'Built from a draft',
      format: 'text',
      plannedWeek: 1,
      plannedWeekday: 2,
      variants: [{ platform: 'LinkedIn', caption }],
    },
  });

/** Takes everything waiting, so a test starts with an empty queue. */
async function drain(): Promise<void> {
  await withDb((db) => {
    db.delete(schema.drafts).run();
  });
}
describe('listing what can be built', () => {
  it('lists queued drafts, oldest first, with the names of the PUT body', async () => {
    await drain();
    await draft('L-ONE');
    await draft('L-TWO', { campaign: 'Launch', alsoPostTo: ['X'], pillar: 'Education' });
    await setDraft('L-ONE', { createdAt: new Date(Date.now() - 60_000) });
    const response = await importCall('GET', '/drafts?state=queued', { key: builder });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.body.drafts.map((d: { key: string }) => d.key)).toEqual(['L-ONE', 'L-TWO']);
    expect(response.body.drafts[1]).toMatchObject({
      key: 'L-TWO',
      state: 'queued',
      revision: 1,
      brand: 'Alpha Brand',
      campaign: 'Launch',
      alsoPostTo: ['x'],
      checkNotes: '',
      sources: [],
      plannedWeek: 1,
      plannedWeekday: 2,
      plannedDate: null,
      music: '',
      leaseExpiresAt: null,
    });
    expect(response.body.drafts[0]).not.toHaveProperty('claimToken');
  });

  it('defaults to queued, and also lists building drafts whose lease has run out', async () => {
    await drain();
    await draft('L-HELD');
    await draft('L-LAPSED');
    await claimed({ limit: 2 });
    await setDraft('L-LAPSED', { leaseExpiresAt: new Date(Date.now() - 1000) });
    const response = await importCall('GET', '/drafts', { key: builder });
    expect(response.body.drafts.map((d: { key: string }) => d.key)).toEqual(['L-LAPSED']);
    expect(response.body.drafts[0].state).toBe('building');
  });

  it('lists other states on request, and refuses an unknown one', async () => {
    await drain();
    await draft('L-FAILED');
    await setDraft('L-FAILED', { state: 'failed' });
    const failed = await importCall('GET', '/drafts?state=failed', { key: builder });
    expect(failed.body.drafts.map((d: { key: string }) => d.key)).toEqual(['L-FAILED']);
    expect((await importCall('GET', '/drafts?state=nonsense', { key: builder })).status).toBe(400);
  });

  it('lists at most 100', async () => {
    await drain();
    await withDb((db) => {
      const brand = world.ids.alpha;
      for (let i = 0; i < 105; i += 1) {
        db.insert(schema.drafts)
          .values({
            organisationId: world.ids.orgA,
            key: `BULK-${i}`,
            workspaceId: world.ids.studio,
            brandId: brand,
            title: 't',
            format: 'text',
            platform: 'linkedin',
            content: 'c',
            contentHash: `h${i}`,
          })
          .run();
      }
    });
    const response = await importCall('GET', '/drafts?state=queued', { key: builder });
    expect(response.body.drafts).toHaveLength(100);
    await drain();
  });

  it('does not list another organisation’s drafts', async () => {
    await drain();
    await draft('L-MINE');
    const other = await importCall('GET', '/drafts', { key: world.orgBKey });
    expect(other.body.drafts).toEqual([]);
  });
});

describe('claiming', () => {
  it('hands over queued drafts oldest first, building, with a token and a lease of 30 minutes', async () => {
    await drain();
    await draft('C-ONE');
    await draft('C-TWO');
    await draft('C-THREE');
    await setDraft('C-ONE', { createdAt: new Date(Date.now() - 3000) });
    await setDraft('C-TWO', { createdAt: new Date(Date.now() - 2000) });
    const before = Date.now();
    const response = await claim({ limit: 2, builder: 'laptop' });
    expect(response.status).toBe(200);
    const drafts = response.body.drafts as ClaimedDraftDto[];
    expect(drafts.map((d) => d.key)).toEqual(['C-ONE', 'C-TWO']);
    for (const claimedDraft of drafts) {
      expect(claimedDraft).toMatchObject({ state: 'building', revision: 1, brand: 'Alpha Brand' });
      expect(claimedDraft.claimToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const lease = Date.parse(claimedDraft.leaseExpiresAt);
      expect(lease).toBeGreaterThanOrEqual(before + DRAFT_LEASE_MS - 1000);
      expect(lease).toBeLessThanOrEqual(Date.now() + DRAFT_LEASE_MS);
    }
    expect(drafts[0]?.claimToken).not.toBe(drafts[1]?.claimToken);
    const row = await dbDraft('C-ONE');
    expect(row).toMatchObject({ state: 'building', claimedBy: 'laptop' });
    // Only a hash is kept.
    expect(JSON.stringify(row)).not.toContain(drafts[0]?.claimToken ?? 'x');
    expect(row?.claimTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await dbDraft('C-THREE'))?.state).toBe('queued');
  });

  it('defaults to 10, accepts an empty body, and says so when there is nothing', async () => {
    await drain();
    for (let i = 0; i < 12; i += 1) await draft(`C-DEF-${i}`);
    expect(await claimed({})).toHaveLength(10);
    expect(await claimed({})).toHaveLength(2);
    expect(await claimed({})).toEqual([]);
  });

  it('refuses a limit of 0 or over 20, more than 20 keys and unknown fields', async () => {
    for (const body of [
      { limit: 0 },
      { limit: 21 },
      { limit: 1.5 },
      { keys: Array.from({ length: 21 }, (_, i) => `K-${i}`) },
      { builder: 'x'.repeat(101) },
      { other: 1 },
    ]) {
      expect((await claim(body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
  });

  it('never gives the same draft to two claims made at the same time', async () => {
    await drain();
    for (let i = 0; i < 8; i += 1) await draft(`C-RACE-${i}`);
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => claim({ limit: 3, builder: 'racer' })),
    );
    const keys = answers.flatMap((a) => (a.body.drafts as ClaimedDraftDto[]).map((d) => d.key));
    expect(keys).toHaveLength(8);
    expect(new Set(keys).size).toBe(8);
    expect(await claimed({})).toEqual([]);
  });

  it('offers a draft again, with a new token, when its lease has run out', async () => {
    await drain();
    await draft('C-LAPSE');
    const [first] = await claimed({});
    expect(await claimed({})).toEqual([]);
    await setDraft('C-LAPSE', { leaseExpiresAt: new Date(Date.now() - 1000) });
    const [second] = await claimed({});
    expect(second?.key).toBe('C-LAPSE');
    expect(second?.claimToken).not.toBe(first?.claimToken);
    // The first builder's result is now refused, and the second one's is not.
    const late = await result('C-LAPSE', {
      claimToken: first?.claimToken,
      revision: 1,
      outcome: 'failed',
    });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('stale_claim');
    expect(
      (await result('C-LAPSE', { claimToken: second?.claimToken, revision: 1, outcome: 'failed' }))
        .status,
    ).toBe(200);
  });

  it('does not take built, failed or rejected drafts, or ones whose lease is still running', async () => {
    await drain();
    for (const state of ['built', 'failed', 'rejected'] as const) {
      await draft(`C-NO-${state}`);
      await setDraft(`C-NO-${state}`, { state });
    }
    await draft('C-NO-HELD');
    await setDraft('C-NO-HELD', {
      state: 'building',
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    expect(await claimed({})).toEqual([]);
  });

  it('takes only the keys asked for, ignoring case, and only if they can be claimed', async () => {
    await drain();
    for (const key of ['C-K1', 'C-K2', 'C-K3', 'C-K4']) await draft(key);
    await setDraft('C-K4', { state: 'rejected' });
    const taken = await claimed({ keys: ['c-k2', 'C-K3', 'C-K4', 'C-NOT-THERE'] });
    expect(taken.map((d) => d.key).sort()).toEqual(['C-K2', 'C-K3']);
    expect((await dbDraft('C-K1'))?.state).toBe('queued');
    expect((await dbDraft('C-K4'))?.state).toBe('rejected');
  });

  it('only takes the organisation’s own drafts', async () => {
    await drain();
    await draft('C-OWN');
    const other = await claim({}, world.orgBKey);
    expect(other.body.drafts).toEqual([]);
    expect(await claimed({})).toHaveLength(1);
  });
});

describe('extending a claim', () => {
  it('gives 30 minutes more, from now', async () => {
    await drain();
    await draft('E-ONE');
    const [item] = await claimed({});
    await setDraft('E-ONE', { leaseExpiresAt: new Date(Date.now() + 60_000) });
    const response = await extend('E-ONE', { claimToken: item?.claimToken });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const lease = Date.parse(response.body.leaseExpiresAt);
    expect(lease).toBeGreaterThan(Date.now() + DRAFT_LEASE_MS - 5000);
    expect(response.body.key).toBe('E-ONE');
    expect((await dbDraft('E-ONE'))?.leaseExpiresAt?.getTime()).toBe(lease);
  });

  it('is refused for the wrong token, a lease that has run out, and a draft not being built', async () => {
    await drain();
    await draft('E-BAD');
    expect((await extend('E-BAD', { claimToken: 'x' })).body.error.code).toBe('stale_claim');
    const [item] = await claimed({});
    const wrong = await extend('E-BAD', { claimToken: 'not-it' });
    expect(wrong.status).toBe(409);
    await setDraft('E-BAD', { leaseExpiresAt: new Date(Date.now() - 1000) });
    const lapsed = await extend('E-BAD', { claimToken: item?.claimToken });
    expect(lapsed.status).toBe(409);
    expect(lapsed.body.error.code).toBe('stale_claim');
    expect((await extend('E-NONE', { claimToken: 'x' })).status).toBe(404);
    expect((await extend('E-BAD', {})).status).toBe(400);
  });
});

describe('reporting a result', () => {
  async function claimOne(key: string): Promise<ClaimedDraftDto> {
    await drain();
    await draft(key);
    const [item] = await claimed({});
    if (item === undefined) throw new Error('Nothing claimed');
    return item;
  }

  it('records failed, with the messages, and keeps the post link empty', async () => {
    const item = await claimOne('R-FAIL');
    const messages = [
      { level: 'error', rule: 'claims', detail: 'A figure has no source.' },
      { level: 'warning', rule: 'music', detail: 'Used the usual track.' },
    ];
    const response = await result('R-FAIL', {
      claimToken: item.claimToken,
      revision: 1,
      outcome: 'failed',
      messages,
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toEqual({ key: 'R-FAIL', state: 'failed', revision: 1, post: null });
    expect(await dbDraft('R-FAIL')).toMatchObject({
      state: 'failed',
      resultMessages: messages,
      postId: null,
      leaseExpiresAt: null,
    });
  });

  it('records built, links the post and keeps the warnings', async () => {
    const item = await claimOne('R-BUILT');
    expect((await putPost('R-BUILT')).status).toBe(201);
    const warnings = [{ level: 'warning', rule: 'alt', detail: 'Alt text is short.' }];
    const response = await result('R-BUILT', {
      claimToken: item.claimToken,
      revision: 1,
      outcome: 'built',
      messages: warnings,
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const row = await dbDraft('R-BUILT');
    expect(response.body).toMatchObject({
      key: 'R-BUILT',
      state: 'built',
      revision: 1,
      post: { id: row?.postId, approvalState: 'awaiting_approval' },
    });
    expect(row).toMatchObject({ state: 'built', resultMessages: warnings });
    expect(row?.postId).not.toBeNull();
  });

  it('is 422 post_missing when the post was not sent first, and changes nothing', async () => {
    const item = await claimOne('R-NOPOST');
    const response = await result('R-NOPOST', {
      claimToken: item.claimToken,
      revision: 1,
      outcome: 'built',
    });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('post_missing');
    expect(await dbDraft('R-NOPOST')).toMatchObject({ state: 'building', postId: null });
    // Once the post is there the same claim still works.
    await putPost('R-NOPOST');
    expect(
      (await result('R-NOPOST', { claimToken: item.claimToken, revision: 1, outcome: 'built' }))
        .status,
    ).toBe(200);
  });

  it('does not take a hand-made post with the same code as the built one', async () => {
    const item = await claimOne('R-HAND');
    await withDb((db) => {
      db.insert(schema.posts)
        .values({
          workspaceId: world.ids.studio,
          organisationId: world.ids.orgA,
          brandId: world.ids.alpha,
          title: 'By hand',
          postCode: 'R-HAND',
          source: 'composer',
        })
        .run();
    });
    const response = await result('R-HAND', {
      claimToken: item.claimToken,
      revision: 1,
      outcome: 'built',
    });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('post_missing');
  });

  describe('a stale claim: 409, and nothing changes', () => {
    const expectStale = async (key: string, body: unknown) => {
      const before = await dbDraft(key);
      const response = await result(key, body);
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('stale_claim');
      expect(await dbDraft(key)).toEqual(before);
    };

    it('for a token that is not the one handed out', async () => {
      const item = await claimOne('S-TOKEN');
      await putPost('S-TOKEN');
      await expectStale('S-TOKEN', { claimToken: 'wrong', revision: 1, outcome: 'built' });
      await expectStale('S-TOKEN', {
        claimToken: `${item.claimToken.slice(0, -1)}${item.claimToken.endsWith('A') ? 'B' : 'A'}`,
        revision: 1,
        outcome: 'built',
      });
    });

    it('for a lease that has run out', async () => {
      const item = await claimOne('S-LEASE');
      await putPost('S-LEASE');
      await setDraft('S-LEASE', { leaseExpiresAt: new Date(Date.now() - 1000) });
      await expectStale('S-LEASE', { claimToken: item.claimToken, revision: 1, outcome: 'built' });
    });

    it('for a draft that is not being built', async () => {
      const item = await claimOne('S-STATE');
      await setDraft('S-STATE', { state: 'queued' });
      await expectStale('S-STATE', { claimToken: item.claimToken, revision: 1, outcome: 'failed' });
      await setDraft('S-STATE', { state: 'rejected' });
      await expectStale('S-STATE', { claimToken: item.claimToken, revision: 1, outcome: 'failed' });
    });

    it('for a revision that is not the draft’s', async () => {
      const item = await claimOne('S-REV');
      await putPost('S-REV');
      await expectStale('S-REV', { claimToken: item.claimToken, revision: 2, outcome: 'built' });
    });

    it('when the owner changed the draft during the build', async () => {
      const item = await claimOne('S-PATCH');
      await putPost('S-PATCH');
      const id = (await dbDraft('S-PATCH'))?.id;
      const patched = await world.owner.patch(`/api/v1/drafts/${id}`, {
        title: 'Edited meanwhile',
      });
      expect(patched.body.draft).toMatchObject({ state: 'queued', revision: 2 });
      await expectStale('S-PATCH', { claimToken: item.claimToken, revision: 1, outcome: 'built' });
      // Even sending the new revision does not help: the token is gone.
      await expectStale('S-PATCH', { claimToken: item.claimToken, revision: 2, outcome: 'built' });
    });

    it('when the owner rejected the draft during the build', async () => {
      const item = await claimOne('S-REJECT');
      await putPost('S-REJECT');
      const id = (await dbDraft('S-REJECT'))?.id;
      await world.owner.post(`/api/v1/drafts/${id}/reject`, {});
      await expectStale('S-REJECT', { claimToken: item.claimToken, revision: 1, outcome: 'built' });
      expect((await dbDraft('S-REJECT'))?.state).toBe('rejected');
    });

    it('is 404 for a key with no draft, and 400 for a body that is not valid', async () => {
      expect(
        (await result('S-NONE', { claimToken: 'x', revision: 1, outcome: 'failed' })).status,
      ).toBe(404);
      const item = await claimOne('S-BODY');
      for (const body of [
        { revision: 1, outcome: 'failed' },
        { claimToken: item.claimToken, outcome: 'failed' },
        { claimToken: item.claimToken, revision: 0, outcome: 'failed' },
        { claimToken: item.claimToken, revision: 1, outcome: 'approved' },
        { claimToken: item.claimToken, revision: 1, outcome: 'failed', state: 'built' },
        {
          claimToken: item.claimToken,
          revision: 1,
          outcome: 'failed',
          messages: [{ level: 'info', rule: 'x', detail: 'y' }],
        },
        {
          claimToken: item.claimToken,
          revision: 1,
          outcome: 'failed',
          messages: Array.from({ length: 101 }, () => ({ level: 'error', rule: 'x', detail: 'y' })),
        },
      ]) {
        expect((await result('S-BODY', body)).status, JSON.stringify(body).slice(0, 60)).toBe(400);
      }
      expect((await dbDraft('S-BODY'))?.state).toBe('building');
    });
  });

  describe('sending the same result again', () => {
    it('is accepted again after built, and after failed, and changes nothing', async () => {
      const built = await claimOne('I-BUILT');
      await putPost('I-BUILT');
      const body = { claimToken: built.claimToken, revision: 1, outcome: 'built' };
      const first = await result('I-BUILT', body);
      const before = await dbDraft('I-BUILT');
      const second = await result('I-BUILT', body);
      expect(second.status).toBe(200);
      expect(second.body).toEqual(first.body);
      expect(await dbDraft('I-BUILT')).toEqual(before);

      const failed = await claimOne('I-FAILED');
      const failure = {
        claimToken: failed.claimToken,
        revision: 1,
        outcome: 'failed',
        messages: [{ level: 'error', rule: 'x', detail: 'y' }],
      };
      expect((await result('I-FAILED', failure)).status).toBe(200);
      expect((await result('I-FAILED', failure)).status).toBe(200);
    });

    it('is refused when it is a different outcome, token or revision from the one accepted', async () => {
      const item = await claimOne('I-OTHER');
      await putPost('I-OTHER');
      await result('I-OTHER', { claimToken: item.claimToken, revision: 1, outcome: 'built' });
      for (const body of [
        { claimToken: item.claimToken, revision: 1, outcome: 'failed' },
        { claimToken: 'other', revision: 1, outcome: 'built' },
        { claimToken: item.claimToken, revision: 2, outcome: 'built' },
      ]) {
        expect((await result('I-OTHER', body)).status).toBe(409);
      }
      expect((await dbDraft('I-OTHER'))?.state).toBe('built');
    });

    it('is refused once the draft was changed and queued again', async () => {
      const item = await claimOne('I-EDITED');
      await putPost('I-EDITED');
      const body = { claimToken: item.claimToken, revision: 1, outcome: 'built' };
      await result('I-EDITED', body);
      const id = (await dbDraft('I-EDITED'))?.id;
      await world.owner.patch(`/api/v1/drafts/${id}`, { title: 'Changed' });
      expect((await result('I-EDITED', body)).status).toBe(409);
    });
  });
});

describe('scopes', () => {
  it('refuses a drafts key every building route, without changing anything', async () => {
    await drain();
    await draft('Z-ONE');
    const drafts = writer;
    const calls = [
      importCall('GET', '/drafts', { key: drafts }),
      importCall('POST', '/drafts/claim', { key: drafts, body: {} }),
      importCall('POST', '/drafts/Z-ONE/extend', { key: drafts, body: { claimToken: 'x' } }),
      importCall('POST', '/drafts/Z-ONE/result', {
        key: drafts,
        body: { claimToken: 'x', revision: 1, outcome: 'failed' },
      }),
    ];
    for (const response of await Promise.all(calls)) {
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe('key_scope');
    }
    expect((await dbDraft('Z-ONE'))?.state).toBe('queued');
  });

  it('lets build and full keys use them, and refuses no key and a session', async () => {
    for (const scope of ['build', 'full'] as const) {
      expect((await importCall('GET', '/drafts', { key: world.keys[scope] })).status, scope).toBe(
        200,
      );
      expect(
        (
          await importCall('POST', '/drafts/claim', {
            key: world.keys[scope],
            body: { limit: 1, keys: ['NOPE'] },
          })
        ).status,
      ).toBe(200);
    }
    expect((await importCall('POST', '/drafts/claim', { body: {} })).status).toBe(401);
    expect((await world.owner.post('/api/v1/import/drafts/claim', {})).status).toBe(401);
  });

  it('keeps `claim` as a name for the route, not a draft key', async () => {
    const response = await putDraft(writer, 'claim', draftBody());
    expect(response.status).toBe(400);
    expect((await putDraft(writer, 'CLAIM', draftBody())).status).toBe(400);
    expect((await importCall('GET', '/drafts/claim', { key: builder })).status).toBe(400);
  });
});

describe('the whole way through', () => {
  const states = async (key: string): Promise<[DraftState, number]> => {
    const row = await dbDraft(key);
    return [row?.state ?? 'rejected', row?.revision ?? 0];
  };

  it('write, claim, build the post, report, edit, claim again, update the post, report', async () => {
    await drain();
    // 1. The drafting step writes a draft with a drafts key.
    await draft('W-ONE', {
      pillar: 'Education',
      sources: [{ claim: 'Seven in ten', source: 'Survey 2026' }],
    });

    // 2. The builder claims it.
    const [first] = await claimed({ builder: 'laptop' });
    expect(first).toMatchObject({ key: 'W-ONE', revision: 1, state: 'building' });
    expect(await states('W-ONE')).toEqual(['building', 1]);

    // 3. It sends the post, then the result.
    const created = await putPost('W-ONE', 'First words.');
    expect(created.status).toBe(201);
    expect(created.body.approvalState).toBe('awaiting_approval');
    const built = await result('W-ONE', {
      claimToken: first?.claimToken,
      revision: 1,
      outcome: 'built',
      messages: [{ level: 'warning', rule: 'alt', detail: 'Short alt text.' }],
    });
    expect(built.status).toBe(200);
    expect(await states('W-ONE')).toEqual(['built', 1]);
    const row = await dbDraft('W-ONE');
    expect(row?.postId).toBe(created.body.postId);

    // 4. The owner sees the post with its draft's sources and messages, in Needs approval and on the post.
    const approvals = (await world.owner.get('/api/v1/approvals')).body as ApprovalListDto;
    const item = approvals.items.find((entry) => entry.post.id === created.body.postId);
    const expectedDraft = {
      id: row?.id,
      key: 'W-ONE',
      sources: [{ claim: 'Seven in ten', source: 'Survey 2026' }],
      resultMessages: [{ level: 'warning', rule: 'alt', detail: 'Short alt text.' }],
    };
    expect(item?.post.draft).toEqual(expectedDraft);
    const page = await world.owner.get(`/api/v1/posts/${created.body.postId}`);
    expect(page.body.post.draft).toEqual(expectedDraft);
    expect(page.body.post.approvalState).toBe('awaiting_approval');

    // 5. The owner edits the draft: it is queued again, revision 2.
    const patched = await world.owner.patch(`/api/v1/drafts/${row?.id}`, { title: 'Edited title' });
    expect(patched.body.draft).toMatchObject({ state: 'queued', revision: 2, postId: row?.postId });

    // 6. The builder claims it again, updates the same post, and reports built at revision 2.
    const [second] = await claimed({});
    expect(second).toMatchObject({ key: 'W-ONE', revision: 2, title: 'Edited title' });
    expect(second?.claimToken).not.toBe(first?.claimToken);
    const updated = await putPost('W-ONE', 'Second words.');
    expect(updated.status).toBe(200);
    expect(updated.body.outcome).toBe('updated');
    expect(updated.body.postId).toBe(created.body.postId);
    const again = await result('W-ONE', {
      claimToken: second?.claimToken,
      revision: 2,
      outcome: 'built',
    });
    expect(again.status).toBe(200);
    expect(await states('W-ONE')).toEqual(['built', 2]);
    expect(again.body.post).toMatchObject({
      id: created.body.postId,
      approvalState: 'awaiting_approval',
    });

    // The first claim's result, sent late, is refused.
    expect(
      (await result('W-ONE', { claimToken: first?.claimToken, revision: 1, outcome: 'built' }))
        .status,
    ).toBe(409);
  });

  it('shows no draft on a post that was not built from one', async () => {
    const created = await putPost('W-PLAIN');
    expect(created.status).toBe(201);
    const page = await world.owner.get(`/api/v1/posts/${created.body.postId}`);
    expect(page.body.post.draft).toBeNull();
    const list = await world.owner.get(`/api/v1/workspaces/${world.ids.studio}/posts`);
    const own = list.body.posts.find((p: { id: string }) => p.id === created.body.postId);
    expect(own.draft).toBeNull();
  });
});
