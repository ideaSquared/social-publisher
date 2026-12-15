import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DraftDto, DraftState } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { anonymous, withDb } from './helpers.js';
import {
  CARD_CONTENT,
  buildWorld,
  dbDraft,
  draftBody,
  makeKey,
  putDraft,
  setDraft,
} from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';

/** The owner's drafts API, with the session cookie: list, read, change, reject, reopen, requeue, delete. */
let world: DraftWorld;
let generator = '';

beforeAll(async () => {
  world = await buildWorld('down');
  generator = (await makeKey(world, 'drafts')).secret;
});

let made = 0;

/** Makes a draft and puts it in a state. A new key is used every 15 drafts, to stay under the limit. */
async function make(key: string, state: DraftState = 'queued', body = draftBody()) {
  made += 1;
  if (made % 15 === 0) generator = (await makeKey(world, 'drafts')).secret;
  expect((await putDraft(generator, key, body)).status).toBe(201);
  await setDraft(key, {
    state,
    ...(state === 'building'
      ? {
          claimTokenHash: 'hash',
          claimedAt: new Date(),
          leaseExpiresAt: new Date(Date.now() + 600_000),
          claimedBy: 'laptop',
        }
      : {}),
  });
  const row = await dbDraft(key);
  if (row === undefined) throw new Error('No draft');
  return row.id;
}

const path = (id: string, tail = ''): string => `/api/v1/drafts/${id}${tail}`;

async function postFor(
  key: string,
  approvalState: 'awaiting_approval' | 'approved',
  status?: string,
) {
  return withDb((db) => {
    const post = db
      .insert(schema.posts)
      .values({
        workspaceId: world.ids.studio,
        organisationId: world.ids.orgA,
        brandId: world.ids.alpha,
        title: 'Built',
        postCode: key,
        importRef: key,
        source: 'import',
        approvalState,
      })
      .returning({ id: schema.posts.id })
      .get();
    if (status !== undefined) {
      const account = db.select().from(schema.socialAccounts).all()[0];
      if (account === undefined) throw new Error('No account');
      db.insert(schema.publicationVariants)
        .values({
          postId: post.id,
          workspaceId: world.ids.studio,
          socialAccountId: account.id,
          caption: 'Words',
          status: status as 'published',
        })
        .run();
    }
    db.update(schema.drafts)
      .set({ postId: post.id, state: 'built' })
      .where(eq(schema.drafts.key, key))
      .run();
    return post.id;
  });
}

describe('listing and reading', () => {
  it('lists the drafts of the workspaces the user can see, with what each needs', async () => {
    const id = await make('O-LIST', 'failed');
    await setDraft('O-LIST', {
      resultMessages: [{ level: 'error', rule: 'image', detail: 'No image.' }],
    });
    const listed = await world.owner.get('/api/v1/drafts');
    expect(listed.status).toBe(200);
    expect(listed.headers.get('cache-control')).toBe('no-store');
    const draft = (listed.body.drafts as DraftDto[]).find((item) => item.id === id);
    expect(draft).toMatchObject({
      id,
      key: 'O-LIST',
      state: 'failed',
      revision: 1,
      workspaceId: world.ids.studio,
      workspaceName: 'Studio',
      brandId: world.ids.alpha,
      brandName: 'Alpha Brand',
      title: 'A title',
      format: 'text',
      platform: 'linkedin',
      alsoPostTo: [],
      campaignId: null,
      campaignName: null,
      pillar: '',
      checkNotes: '',
      link: null,
      plannedWeek: 1,
      plannedWeekday: 2,
      plannedDate: null,
      music: '',
      sources: [],
      resultMessages: [{ level: 'error', rule: 'image', detail: 'No image.' }],
      rejectedNote: null,
      postId: null,
      postApprovalState: null,
      claimedBy: null,
      leaseExpiresAt: null,
      createdByKeyName: 'Extra drafts',
      canManage: true,
    });
    expect(typeof draft?.createdAt).toBe('string');
  });

  it('shows who is building a draft and until when, and the approval state of its post', async () => {
    const building = await make('O-BUILD', 'building');
    const read = await world.owner.get(path(building));
    expect(read.body.draft).toMatchObject({ state: 'building', claimedBy: 'laptop' });
    expect(typeof read.body.draft.leaseExpiresAt).toBe('string');
    await make('O-BUILT');
    const postId = await postFor('O-BUILT', 'awaiting_approval');
    const built = await world.owner.get(path((await dbDraft('O-BUILT'))?.id ?? ''));
    expect(built.body.draft).toMatchObject({
      state: 'built',
      postId,
      postApprovalState: 'awaiting_approval',
    });
  });

  it('filters by state and by brand', async () => {
    await make('O-F1', 'queued');
    await make('O-F2', 'rejected');
    await make(
      'O-F3',
      'queued',
      draftBody({
        brand: 'Beta Brand',
        platform: 'Instagram',
        format: 'card',
        content: CARD_CONTENT,
      }),
    );
    const rejected = (await world.owner.get('/api/v1/drafts?state=rejected')).body
      .drafts as DraftDto[];
    expect(rejected.length).toBeGreaterThan(0);
    expect(rejected.every((item) => item.state === 'rejected')).toBe(true);
    const beta = (await world.owner.get(`/api/v1/drafts?brandId=${world.ids.beta}`)).body
      .drafts as DraftDto[];
    expect(beta.map((item) => item.key)).toEqual(['O-F3']);
    expect((await world.owner.get('/api/v1/drafts?state=nonsense')).status).toBe(400);
    expect((await world.owner.get('/api/v1/drafts?brandId=nope')).status).toBe(400);
  });

  it('shows a viewer the drafts, unable to change them, and shows others nothing', async () => {
    const id = await make('O-VIEW');
    const asViewer = await world.vic.get('/api/v1/drafts');
    const seen = (asViewer.body.drafts as DraftDto[]).find((item) => item.id === id);
    expect(seen?.canManage).toBe(false);
    expect((await world.vic.get(path(id))).body.draft.canManage).toBe(false);
    expect((await world.adam.get(path(id))).body.draft.canManage).toBe(true);
    // A member with no workspace, and another organisation's owner, cannot see it exists.
    expect((await world.lone.get('/api/v1/drafts')).body.drafts).toEqual([]);
    expect((await world.lone.get(path(id))).status).toBe(404);
    expect((await world.olly.get(path(id))).status).toBe(404);
    expect(((await world.olly.get('/api/v1/drafts')).body.drafts as DraftDto[]).length).toBe(0);
  });

  it('is 404 for an id that is not one, or does not exist, and 401 without a session', async () => {
    expect((await world.owner.get('/api/v1/drafts/not-an-id')).status).toBe(404);
    expect((await world.owner.get(path(crypto.randomUUID()))).status).toBe(404);
    expect((await anonymous().get('/api/v1/drafts')).status).toBe(401);
    expect((await anonymous().get(path(crypto.randomUUID()))).status).toBe(401);
  });
});

describe('changing a draft by hand', () => {
  it('applies the patch, adds one to the revision, and queues it again', async () => {
    const id = await make('O-EDIT', 'failed');
    const response = await world.owner.patch(path(id), {
      title: 'Edited title',
      content: 'Edited words.',
      campaign: 'Launch',
      alsoPostTo: ['X'],
    });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toMatchObject({
      outcome: 'updated',
      warnings: [],
      draft: {
        id,
        state: 'queued',
        revision: 2,
        title: 'Edited title',
        content: 'Edited words.',
        campaignId: world.ids.launch,
        campaignName: 'Launch',
        alsoPostTo: ['x'],
        resultMessages: [],
        canManage: true,
      },
    });
    // What was not sent is as it was.
    expect(response.body.draft).toMatchObject({
      plannedWeek: 1,
      plannedWeekday: 2,
      platform: 'linkedin',
    });
  });

  it('is unchanged when the patch changes nothing', async () => {
    const id = await make('O-NOOP', 'built');
    const response = await world.owner.patch(path(id), { title: 'A title' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      outcome: 'unchanged',
      draft: { state: 'built', revision: 1 },
    });
  });

  it('follows the same rules as the generator: states, validation, campaigns', async () => {
    for (const [from, to] of [
      ['queued', 'queued'],
      ['building', 'queued'],
      ['built', 'queued'],
      ['failed', 'queued'],
      ['rejected', 'rejected'],
    ] as const) {
      const id = await make(`O-ST-${from}`, from);
      const response = await world.owner.patch(path(id), { title: `Changed ${from}` });
      expect(response.body.draft, from).toMatchObject({ state: to, revision: 2 });
      expect((await dbDraft(`O-ST-${from}`))?.claimTokenHash).toBeNull();
    }
    const id = await make('O-RULES');
    const badContent = await world.owner.patch(path(id), { format: 'video' });
    expect(badContent.status).toBe(422);
    expect(badContent.body.error.code).toBe('invalid_content');
    const unknownCampaign = await world.owner.patch(path(id), { campaign: 'Brand New' });
    expect(unknownCampaign.status).toBe(422);
    expect(unknownCampaign.body.error.code).toBe('unknown_campaign');
    const instagram = await world.owner.patch(path(id), { platform: 'Instagram' });
    expect(instagram.status).toBe(422);
    expect((await dbDraft('O-RULES'))?.revision).toBe(1);
  });

  it('takes a draft out of its campaign with null, and changes the planned slot as a whole', async () => {
    const id = await make('O-CLEAR', 'queued', draftBody({ campaign: 'Launch' }));
    const cleared = await world.owner.patch(path(id), {
      campaign: null,
      plannedDate: '2099-02-03',
    });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(cleared.body.draft).toMatchObject({
      campaignId: null,
      plannedWeek: null,
      plannedWeekday: null,
      plannedDate: '2099-02-03',
    });
    const half = await world.owner.patch(path(id), { plannedWeek: 4 });
    expect(half.status).toBe(400);
  });

  it('refuses an empty patch, an unknown field and a state change', async () => {
    const id = await make('O-BADPATCH');
    for (const body of [{}, { state: 'built' }, { key: 'OTHER' }, { revision: 9 }]) {
      expect((await world.owner.patch(path(id), body)).status).toBe(400);
    }
  });

  it('is refused when the post has gone out', async () => {
    const id = await make('O-LOCKED');
    await postFor('O-LOCKED', 'approved', 'published');
    const response = await world.owner.patch(path(id), { title: 'Too late' });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('post_locked');
  });

  it('can move a draft to another brand the user can manage, and not to one they cannot see', async () => {
    const id = await make('O-MOVE');
    const moved = await world.owner.patch(path(id), {
      brandId: world.ids.gamma,
      platform: 'X',
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.draft).toMatchObject({ brandName: 'Gamma Brand', workspaceName: 'Other' });
    // adam manages Studio only, so cannot move a draft into Other.
    const id2 = await make('O-MOVE2');
    const refused = await world.adam.patch(path(id2), { brandId: world.ids.gamma, platform: 'X' });
    expect(refused.status).toBe(404);
    expect((await dbDraft('O-MOVE2'))?.brandId).toBe(world.ids.alpha);
  });
});

describe('who may change', () => {
  it('lets a workspace admin do everything, and refuses a viewer every action', async () => {
    const id = await make('O-PERM');
    const attempts: Array<[string, () => Promise<{ status: number }>]> = [
      ['patch', () => world.vic.patch(path(id), { title: 'x' })],
      ['reject', () => world.vic.post(path(id, '/reject'), {})],
      ['reopen', () => world.vic.post(path(id, '/reopen'), {})],
      ['requeue', () => world.vic.post(path(id, '/requeue'), {})],
      ['delete', () => world.vic.delete(path(id))],
    ];
    for (const [name, attempt] of attempts) expect((await attempt()).status, name).toBe(403);
    expect(await dbDraft('O-PERM')).toMatchObject({ state: 'queued', revision: 1 });
    expect((await world.adam.post(path(id, '/reject'), {})).status).toBe(200);
  });

  it('treats a draft the user cannot see as not there, for every action', async () => {
    const id = await make('O-HIDDEN');
    for (const client of [world.lone, world.olly]) {
      expect((await client.patch(path(id), { title: 'x' })).status).toBe(404);
      expect((await client.post(path(id, '/reject'), {})).status).toBe(404);
      expect((await client.post(path(id, '/reopen'), {})).status).toBe(404);
      expect((await client.post(path(id, '/requeue'), {})).status).toBe(404);
      expect((await client.delete(path(id))).status).toBe(404);
    }
  });

  it('needs a session for every action', async () => {
    const id = await make('O-ANON');
    const nobody = anonymous();
    expect((await nobody.patch(path(id), { title: 'x' })).status).toBe(401);
    expect((await nobody.post(path(id, '/reject'), {})).status).toBe(401);
    expect((await nobody.delete(path(id))).status).toBe(401);
  });

  it('is not open to an import key', async () => {
    const id = await make('O-KEY');
    const response = await fetchWithKey(id);
    expect(response).toBe(401);
  });
});

async function fetchWithKey(id: string): Promise<number> {
  const { exports } = await import('cloudflare:workers');
  const response = await exports.default.fetch(
    new Request(`https://app.test${path(id)}`, {
      headers: { Authorization: `Bearer ${world.keys.full}` },
    }),
  );
  return response.status;
}

describe('rejecting', () => {
  it.each(['queued', 'building', 'failed', 'built'] as const)(
    'rejects a %s draft, keeps the note, and ends any claim',
    async (from) => {
      const id = await make(`O-REJ-${from}`, from);
      const response = await world.owner.post(path(id, '/reject'), { note: '  Wrong tone.  ' });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.draft).toMatchObject({
        state: 'rejected',
        rejectedNote: 'Wrong tone.',
        claimedBy: null,
        leaseExpiresAt: null,
      });
      expect((await dbDraft(`O-REJ-${from}`))?.claimTokenHash).toBeNull();
    },
  );

  it('takes no note, and rejecting twice is not an error and changes nothing', async () => {
    const id = await make('O-REJ-TWICE');
    const first = await world.owner.post(path(id, '/reject'), {});
    expect(first.body.draft).toMatchObject({ state: 'rejected', rejectedNote: null });
    const second = await world.owner.post(path(id, '/reject'), { note: 'Later note' });
    expect(second.status).toBe(200);
    expect(second.body.draft.rejectedNote).toBeNull();
  });

  it('is refused for a built draft whose post is approved, and allowed while it awaits approval', async () => {
    const approved = await make('O-REJ-APPROVED');
    await postFor('O-REJ-APPROVED', 'approved');
    const refused = await world.owner.post(path(approved, '/reject'), {});
    expect(refused.status).toBe(409);
    expect((await dbDraft('O-REJ-APPROVED'))?.state).toBe('built');

    const waiting = await make('O-REJ-WAITING');
    await postFor('O-REJ-WAITING', 'awaiting_approval');
    expect((await world.owner.post(path(waiting, '/reject'), {})).status).toBe(200);
  });

  it('refuses a note over 500 characters and unknown fields', async () => {
    const id = await make('O-REJ-LONG');
    expect((await world.owner.post(path(id, '/reject'), { note: 'x'.repeat(501) })).status).toBe(
      400,
    );
    expect((await world.owner.post(path(id, '/reject'), { reason: 'x' })).status).toBe(400);
  });

  it('means a late result cannot be accepted: the claim is gone', async () => {
    const id = await make('O-REJ-LATE', 'building');
    await world.owner.post(path(id, '/reject'), {});
    expect(await dbDraft('O-REJ-LATE')).toMatchObject({
      state: 'rejected',
      claimTokenHash: null,
      leaseExpiresAt: null,
    });
  });
});

describe('reopening', () => {
  it('puts a rejected draft back in the queue, clears the note, and keeps the revision', async () => {
    const id = await make('O-REOPEN', 'rejected');
    await setDraft('O-REOPEN', { rejectedNote: 'No.' });
    const response = await world.owner.post(path(id, '/reopen'), {});
    expect(response.status).toBe(200);
    expect(response.body.draft).toMatchObject({ state: 'queued', rejectedNote: null, revision: 1 });
  });

  it.each(['queued', 'building', 'built', 'failed'] as const)(
    'refuses a %s draft',
    async (from) => {
      const id = await make(`O-REOPEN-${from}`, from);
      const response = await world.owner.post(path(id, '/reopen'), {});
      expect(response.status).toBe(409);
      expect((await dbDraft(`O-REOPEN-${from}`))?.state).toBe(from);
    },
  );
});

describe('building again', () => {
  it.each(['failed', 'built'] as const)(
    'queues a %s draft again with the revision up by one and the old result forgotten',
    async (from) => {
      const id = await make(`O-REQ-${from}`, from);
      await setDraft(`O-REQ-${from}`, {
        resultMessages: [{ level: 'error', rule: 'x', detail: 'Old.' }],
      });
      const response = await world.owner.post(path(id, '/requeue'), {});
      expect(response.status).toBe(200);
      expect(response.body.draft).toMatchObject({
        state: 'queued',
        revision: 2,
        resultMessages: [],
      });
    },
  );

  it.each(['queued', 'building', 'rejected'] as const)('refuses a %s draft', async (from) => {
    const id = await make(`O-REQ-NO-${from}`, from);
    expect((await world.owner.post(path(id, '/requeue'), {})).status).toBe(409);
    expect((await dbDraft(`O-REQ-NO-${from}`))?.revision).toBe(1);
  });

  it('is refused when the post of a built draft has gone out', async () => {
    const id = await make('O-REQ-LOCKED');
    await postFor('O-REQ-LOCKED', 'approved', 'published');
    const response = await world.owner.post(path(id, '/requeue'), {});
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('post_locked');
  });
});

describe('deleting', () => {
  it('deletes a draft that has no post, and it is gone', async () => {
    const id = await make('O-DEL');
    const response = await world.owner.delete(path(id));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ deleted: true, id });
    expect(await dbDraft('O-DEL')).toBeUndefined();
    expect((await world.owner.get(path(id))).status).toBe(404);
    expect((await world.owner.delete(path(id))).status).toBe(404);
  });

  it('deletes drafts in any state that has no post', async () => {
    for (const state of ['queued', 'building', 'failed', 'rejected'] as const) {
      const id = await make(`O-DEL-${state}`, state);
      expect((await world.owner.delete(path(id))).status, state).toBe(200);
    }
  });

  it('refuses a draft that has a post, or whose builder has made one', async () => {
    const id = await make('O-DEL-POST');
    await postFor('O-DEL-POST', 'awaiting_approval');
    expect((await world.owner.delete(path(id))).status).toBe(409);
    expect(await dbDraft('O-DEL-POST')).toBeDefined();

    const early = await make('O-DEL-EARLY');
    await withDb((db) => {
      db.insert(schema.posts)
        .values({
          workspaceId: world.ids.studio,
          organisationId: world.ids.orgA,
          brandId: world.ids.alpha,
          title: 'Built before the result',
          postCode: 'O-DEL-EARLY',
          importRef: 'O-DEL-EARLY',
          source: 'import',
        })
        .run();
    });
    expect((await world.owner.delete(path(early))).status).toBe(409);
  });

  it('frees the key, so the generator can use it again', async () => {
    const id = await make('O-DEL-REUSE');
    await world.owner.delete(path(id));
    expect((await putDraft(generator, 'O-DEL-REUSE', draftBody())).status).toBe(201);
  });
});
