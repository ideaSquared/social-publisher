import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DRAFT_CONTENT_MAX_LENGTH,
  DRAFT_CREATE_LIMIT,
  DRAFT_CREATE_WINDOW_MS,
} from '@sp/contracts';
import type { DraftState } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { withDb } from './helpers.js';
import { importCall } from './import-helpers.js';
import {
  CAROUSEL_CONTENT,
  CARD_CONTENT,
  TEXT_CONTENT,
  VIDEO_CONTENT,
  buildWorld,
  countCampaigns,
  dbDraft,
  draftBody,
  getDraft,
  makeKey,
  putDraft,
  setDraft,
} from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';

/** The import API for drafts: writing, reading, every state change, and the refusals. */
let world: DraftWorld;
let drafts: string;

beforeAll(async () => {
  world = await buildWorld('dimp');
  drafts = world.keys.drafts;
});

/** Makes a draft with a fresh key, then puts it in a state by writing the row. */
async function draftIn(key: string, state: DraftState, extra: Record<string, unknown> = {}) {
  expect((await putDraft(drafts, key, draftBody())).status).toBe(201);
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
    ...(state === 'failed'
      ? { resultMessages: [{ level: 'error' as const, rule: 'x', detail: 'It failed.' }] }
      : {}),
    ...extra,
  });
}

describe('writing a draft in each format', () => {
  beforeAll(async () => {
    drafts = (await makeKey(world, 'drafts')).secret;
  });

  it.each([
    ['video', 'D-VID', { format: 'video', platform: 'Instagram', content: VIDEO_CONTENT }],
    ['card', 'D-CARD', { format: 'card', platform: 'Instagram', content: CARD_CONTENT }],
    ['carousel', 'D-CAR', { format: 'carousel', platform: 'LinkedIn', content: CAROUSEL_CONTENT }],
    ['text', 'D-TXT', { format: 'text', platform: 'X', content: TEXT_CONTENT }],
  ])('creates a %s draft, waiting to be built', async (_format, key, overrides) => {
    const response = await putDraft(drafts, key, draftBody(overrides));
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const row = await dbDraft(key);
    expect(response.body).toEqual({
      outcome: 'created',
      key,
      state: 'queued',
      revision: 1,
      webPath: `/drafts#${row?.id}`,
      warnings: [],
    });
    expect(row).toMatchObject({ state: 'queued', revision: 1, format: overrides.format });
  });

  it('keeps every field, with names matched and platforms in their short form', async () => {
    const response = await putDraft(
      drafts,
      'D-FULL',
      draftBody({
        brand: 'alpha brand',
        campaign: 'launch',
        title: '  Padded title  ',
        format: 'card',
        platform: 'Instagram',
        alsoPostTo: ['LinkedIn', 'Instagram', 'twitter', 'X'],
        pillar: 'Education',
        content: CARD_CONTENT,
        checkNotes: 'Check the figure.',
        link: 'https://example.com/page',
        plannedWeek: undefined,
        plannedWeekday: undefined,
        plannedDate: '2099-02-03',
        music: 'Upbeat',
        sources: [{ claim: 'Seven in ten', source: 'Example survey 2026' }],
      }),
    );
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const read = await getDraft(drafts, 'd-full');
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      key: 'D-FULL',
      state: 'queued',
      revision: 1,
      brand: 'Alpha Brand',
      brandId: world.ids.alpha,
      title: 'Padded title',
      format: 'card',
      platform: 'instagram',
      alsoPostTo: ['linkedin', 'x'],
      campaign: 'Launch',
      pillar: 'Education',
      content: CARD_CONTENT,
      checkNotes: 'Check the figure.',
      link: 'https://example.com/page',
      plannedWeek: null,
      plannedWeekday: null,
      plannedDate: '2099-02-03',
      music: 'Upbeat',
      sources: [{ claim: 'Seven in ten', source: 'Example survey 2026' }],
      resultMessages: [],
      rejectedNote: null,
      post: null,
    });
  });

  it('warns, and still keeps the draft, for a platform the brand has no account for', async () => {
    const response = await putDraft(
      drafts,
      'D-WARN',
      draftBody({ alsoPostTo: ['TikTok'], brand: 'Alpha Brand' }),
    );
    expect(response.status).toBe(201);
    expect(response.body.warnings).toEqual([
      'Alpha Brand has no TikTok account, so nothing can be posted there until one is added.',
    ]);
  });

  it('accepts the brand by id', async () => {
    const response = await putDraft(
      drafts,
      'D-BYID',
      draftBody({
        brand: undefined,
        brandId: world.ids.beta,
        platform: 'Instagram',
        format: 'card',
        content: CARD_CONTENT,
      }),
    );
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect((await dbDraft('D-BYID'))?.brandId).toBe(world.ids.beta);
  });

  it('is never cached', async () => {
    const response = await putDraft(drafts, 'D-NOCACHE', draftBody());
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('what is refused', () => {
  beforeAll(async () => {
    drafts = (await makeKey(world, 'drafts')).secret;
  });

  it.each([
    ['an unknown field', draftBody({ state: 'built' }), 400],
    ['no brand', draftBody({ brand: undefined }), 400],
    ['an unknown format', draftBody({ format: 'reel' }), 400],
    ['an unknown platform', draftBody({ platform: 'Myspace' }), 400],
    ['a link that is not https', draftBody({ link: 'http://example.com' }), 400],
    ['a week without a weekday', draftBody({ plannedWeekday: undefined }), 400],
    ['too much content', draftBody({ content: 'x'.repeat(DRAFT_CONTENT_MAX_LENGTH + 1) }), 400],
  ])('refuses %s with %i', async (_label, body, status) => {
    const response = await putDraft(drafts, 'D-BAD', body);
    expect(response.status).toBe(status);
    expect(response.body.error.code).toBe('validation_failed');
    expect(await dbDraft('D-BAD')).toBeUndefined();
  });

  it('refuses a body that is not JSON, and a key that is not a key', async () => {
    const notJson = await importCall('PUT', '/drafts/D-BAD', {
      key: drafts,
      raw: 'nope',
      contentType: 'application/json',
    });
    expect(notJson.status).toBe(400);
    expect((await putDraft(drafts, '-bad-start', draftBody())).status).toBe(400);
    expect((await putDraft(drafts, 'x'.repeat(41), draftBody())).status).toBe(400);
  });

  it('refuses a brand that does not exist, or belongs to another organisation', async () => {
    expect((await putDraft(drafts, 'D-BAD', draftBody({ brand: 'Nothing' }))).status).toBe(422);
    const other = await putDraft(
      drafts,
      'D-BAD',
      draftBody({ brand: undefined, brandId: world.ids.orgBBrand }),
    );
    expect(other.status).toBe(422);
    expect(await dbDraft('D-BAD')).toBeUndefined();
  });
});

describe('content that does not fit its format', () => {
  beforeAll(async () => {
    drafts = (await makeKey(world, 'drafts')).secret;
  });

  it.each([
    ['video', 'Just words', ['Hook', 'Beats', 'Caption']],
    ['carousel', 'Caption: Hi', ['Slides']],
    ['card', 'Caption: Hi', ['text for the card']],
  ])('refuses %s content, listing each problem', async (format, content, mentions) => {
    const response = await putDraft(
      drafts,
      'D-INV',
      draftBody({ format, content, platform: 'LinkedIn' }),
    );
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('invalid_content');
    const messages = (response.body.error.fields as Array<{ path: string; message: string }>).map(
      (field) => {
        expect(field.path).toBe('content');
        return field.message;
      },
    );
    for (const mention of mentions) {
      expect(messages.some((message) => message.includes(mention))).toBe(true);
    }
    expect(await dbDraft('D-INV')).toBeUndefined();
  });

  it('refuses a text draft for Instagram, as the main platform or an extra one', async () => {
    for (const body of [
      draftBody({ platform: 'Instagram' }),
      draftBody({ platform: 'LinkedIn', alsoPostTo: ['Instagram'] }),
    ]) {
      const response = await putDraft(drafts, 'D-INV', body);
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('invalid_content');
      expect(response.body.error.fields[0].message).toContain('Instagram');
    }
  });

  it('refuses empty content as invalid, not as a missing field', async () => {
    const response = await putDraft(drafts, 'D-INV', draftBody({ content: '   ' }));
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('invalid_content');
  });
});

describe('campaigns', () => {
  beforeAll(async () => {
    drafts = (await makeKey(world, 'drafts')).secret;
  });

  it('uses a campaign that exists, ignoring case', async () => {
    expect((await putDraft(drafts, 'D-CAMP', draftBody({ campaign: 'LAUNCH' }))).status).toBe(201);
    expect((await dbDraft('D-CAMP'))?.campaignId).toBe(world.ids.launch);
  });

  it('refuses a campaign that does not exist, and never makes one', async () => {
    const before = await countCampaigns();
    const response = await putDraft(drafts, 'D-NOCAMP', draftBody({ campaign: 'Brand New' }));
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('unknown_campaign');
    expect(response.body.error.fields[0].path).toBe('campaign');
    expect(await countCampaigns()).toBe(before);
    expect(await dbDraft('D-NOCAMP')).toBeUndefined();
  });

  it('does not take a campaign of another brand or organisation', async () => {
    const before = await countCampaigns();
    const response = await putDraft(
      drafts,
      'D-NOCAMP',
      draftBody({
        brand: 'Beta Brand',
        campaign: 'Launch',
        platform: 'Instagram',
        format: 'card',
        content: CARD_CONTENT,
      }),
    );
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe('unknown_campaign');
    expect(await countCampaigns()).toBe(before);
  });

  it('does not make a campaign when an existing draft is updated with an unknown name either', async () => {
    await putDraft(drafts, 'D-NOCAMP2', draftBody());
    const before = await countCampaigns();
    const response = await putDraft(drafts, 'D-NOCAMP2', draftBody({ campaign: 'Brand New' }));
    expect(response.status).toBe(422);
    expect(await countCampaigns()).toBe(before);
    expect((await dbDraft('D-NOCAMP2'))?.revision).toBe(1);
  });
});

describe('sending the same draft again', () => {
  beforeAll(async () => {
    drafts = (await makeKey(world, 'drafts')).secret;
  });

  it('is unchanged, whatever state the draft is in, and nothing moves', async () => {
    for (const state of ['queued', 'building', 'built', 'failed', 'rejected'] as const) {
      const key = `D-SAME-${state}`;
      await draftIn(key, state);
      const before = await dbDraft(key);
      const response = await putDraft(drafts, key, draftBody());
      expect(response.status, state).toBe(200);
      expect(response.body).toMatchObject({ outcome: 'unchanged', state, revision: 1 });
      expect(await dbDraft(key)).toEqual(before);
    }
  });

  it('treats the key as the same ignoring case, and sources and platform spelling as content', async () => {
    await putDraft(drafts, 'D-Case', draftBody({ platform: 'X' }));
    const again = await putDraft(drafts, 'd-case', draftBody({ platform: 'twitter' }));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ outcome: 'unchanged', key: 'd-case' });
    expect((await dbDraft('D-Case'))?.key).toBe('D-Case');
  });
});

describe('changing a draft', () => {
  beforeAll(async () => {
    drafts = (await makeKey(world, 'drafts')).secret;
  });

  it.each([
    ['queued', 'queued'],
    ['building', 'queued'],
    ['built', 'queued'],
    ['failed', 'queued'],
    ['rejected', 'rejected'],
  ] as const)('a %s draft with changed content ends up %s, revision 2', async (from, to) => {
    const key = `D-CHG-${from}`;
    await draftIn(key, from);
    const response = await putDraft(drafts, key, draftBody({ title: 'A new title' }));
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toMatchObject({ outcome: 'updated', state: to, revision: 2 });
    const row = await dbDraft(key);
    expect(row).toMatchObject({
      state: to,
      revision: 2,
      title: 'A new title',
      claimTokenHash: null,
      claimedAt: null,
      leaseExpiresAt: null,
      claimedBy: null,
    });
  });

  it('adds one to the revision on every change', async () => {
    await putDraft(drafts, 'D-REV', draftBody());
    for (const [index, title] of ['Two', 'Three', 'Four'].entries()) {
      const response = await putDraft(drafts, 'D-REV', draftBody({ title }));
      expect(response.body.revision).toBe(index + 2);
    }
  });

  it('forgets what an earlier build reported when it is queued again, but keeps a rejection note', async () => {
    await draftIn('D-MSG-F', 'failed');
    await putDraft(drafts, 'D-MSG-F', draftBody({ title: 'Fixed' }));
    expect((await dbDraft('D-MSG-F'))?.resultMessages).toEqual([]);

    await draftIn('D-MSG-R', 'rejected', { rejectedNote: 'Too long.' });
    await putDraft(drafts, 'D-MSG-R', draftBody({ title: 'Shorter' }));
    expect((await dbDraft('D-MSG-R'))?.rejectedNote).toBe('Too long.');
  });

  it('changes of any single field count as a change', async () => {
    await putDraft(drafts, 'D-FIELDS', draftBody());
    const changes: Array<Record<string, unknown>> = [
      { pillar: 'New pillar' },
      { checkNotes: 'New notes' },
      { link: 'https://example.com/new' },
      { music: 'Slow' },
      { content: 'Different words.' },
      { campaign: 'Launch' },
      { alsoPostTo: ['X'] },
      { plannedWeekday: 4 },
      { sources: [{ claim: 'A', source: 'B' }] },
      // A different brand is not a change: it is refused (import-draft-brand.test.ts).
      { platform: 'Instagram', format: 'card', content: CARD_CONTENT },
    ];
    let revision = 1;
    for (const change of changes) {
      const response = await putDraft(drafts, 'D-FIELDS', draftBody(change));
      expect(response.body.outcome, JSON.stringify(change)).toBe('updated');
      revision += 1;
      expect(response.body.revision).toBe(revision);
      // Put the draft back to a known shape, which is a change too.
      await putDraft(drafts, 'D-FIELDS', draftBody());
      revision += 1;
    }
  });
});

describe('a draft whose post exists', () => {
  beforeAll(async () => {
    drafts = (await makeKey(world, 'drafts')).secret;
  });

  async function makePost(
    key: string,
    options: { source?: 'import' | 'composer'; status?: string } = {},
  ): Promise<string> {
    return withDb((db) => {
      const post = db
        .insert(schema.posts)
        .values({
          workspaceId: world.ids.studio,
          organisationId: world.ids.orgA,
          brandId: world.ids.alpha,
          title: 'Built post',
          postCode: key,
          source: options.source ?? 'import',
          importRef: options.source === 'composer' ? null : key,
          approvalState: 'awaiting_approval',
        })
        .returning()
        .get();
      if (options.status !== undefined) {
        const account = db
          .select()
          .from(schema.socialAccounts)
          .where(eq(schema.socialAccounts.brandId, world.ids.alpha))
          .all()[0];
        if (account === undefined) throw new Error('No account');
        db.insert(schema.publicationVariants)
          .values({
            postId: post.id,
            workspaceId: world.ids.studio,
            socialAccountId: account.id,
            caption: 'Words',
            status: options.status as 'published',
          })
          .run();
      }
      return post.id;
    });
  }

  it('is locked when its post has a published, publishing or deleted account', async () => {
    for (const status of ['published', 'publishing', 'deleted']) {
      const key = `D-LOCK-${status}`;
      await putDraft(drafts, key, draftBody());
      const postId = await makePost(key, { status });
      await setDraft(key, { postId, state: 'built' });
      const response = await putDraft(drafts, key, draftBody({ title: 'Changed' }));
      expect(response.status, status).toBe(409);
      expect(response.body.error.code).toBe('post_locked');
      expect(await dbDraft(key)).toMatchObject({ revision: 1, state: 'built', title: 'A title' });
    }
  });

  it('is locked by the post the builder made, before the result is reported', async () => {
    await putDraft(drafts, 'D-LOCK-NOLINK', draftBody());
    await makePost('D-LOCK-NOLINK', { status: 'published' });
    const response = await putDraft(drafts, 'D-LOCK-NOLINK', draftBody({ title: 'Changed' }));
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('post_locked');
  });

  it('can still be sent unchanged when locked', async () => {
    await putDraft(drafts, 'D-LOCK-SAME', draftBody());
    const postId = await makePost('D-LOCK-SAME', { status: 'published' });
    await setDraft('D-LOCK-SAME', { postId, state: 'built' });
    expect((await putDraft(drafts, 'D-LOCK-SAME', draftBody())).body.outcome).toBe('unchanged');
  });

  it('can be changed when its post is only waiting for approval', async () => {
    await putDraft(drafts, 'D-OPEN', draftBody());
    const postId = await makePost('D-OPEN', { status: 'draft' });
    await setDraft('D-OPEN', { postId, state: 'built' });
    const response = await putDraft(drafts, 'D-OPEN', draftBody({ title: 'Changed' }));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ outcome: 'updated', state: 'queued', revision: 2 });
    expect((await dbDraft('D-OPEN'))?.postId).toBe(postId);
  });

  it('is refused when a post made by hand already has the key, and leaves that post alone', async () => {
    await makePost('D-HAND', { source: 'composer' });
    const response = await putDraft(drafts, 'D-HAND', draftBody());
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('conflict');
    expect(await dbDraft('D-HAND')).toBeUndefined();
  });

  it('is refused when an imported post with the key exists but there is no draft', async () => {
    await makePost('D-ORPHAN');
    expect((await putDraft(drafts, 'D-ORPHAN', draftBody())).status).toBe(409);
  });

  it('is refused for an existing draft when a hand-made post takes its key', async () => {
    await putDraft(drafts, 'D-LATE', draftBody());
    await makePost('D-LATE', { source: 'composer' });
    expect((await putDraft(drafts, 'D-LATE', draftBody({ title: 'Changed' }))).status).toBe(409);
  });
});

describe('the limit on new drafts', () => {
  it('allows 20 new drafts in 24 hours for a key, then refuses with a wait, and counts the database', async () => {
    const fresh = await makeKey(world, 'full');
    const limited = fresh.secret;
    const keyId = fresh.id;
    for (let index = 0; index < DRAFT_CREATE_LIMIT; index += 1) {
      const response = await putDraft(limited, `D-LIM-${index}`, draftBody());
      expect(response.status, `${index}: ${JSON.stringify(response.body)}`).toBe(201);
    }
    const refused = await putDraft(limited, 'D-LIM-EXTRA', draftBody());
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('draft_limit');
    const wait = Number(refused.headers.get('retry-after'));
    expect(wait).toBeGreaterThan(24 * 3600 - 120);
    expect(wait).toBeLessThanOrEqual(24 * 3600);
    expect(await dbDraft('D-LIM-EXTRA')).toBeUndefined();

    // Updates and unchanged writes are not creations.
    expect((await putDraft(limited, 'D-LIM-0', draftBody())).body.outcome).toBe('unchanged');
    expect((await putDraft(limited, 'D-LIM-0', draftBody({ title: 'New' }))).body.outcome).toBe(
      'updated',
    );
    // Another key has its own allowance.
    expect((await putDraft(world.keys.drafts, 'D-LIM-OTHER', draftBody())).status).toBe(201);

    // The count is the table, so it is the same after a restart: nothing is held in memory.
    // When the oldest ones are more than 24 hours old, room opens up.
    await withDb((db) => {
      const old = new Date(Date.now() - DRAFT_CREATE_WINDOW_MS - 60_000);
      db.update(schema.drafts)
        .set({ createdAt: old })
        .where(eq(schema.drafts.key, 'D-LIM-0'))
        .run();
    });
    const again = await putDraft(limited, 'D-LIM-AGAIN', draftBody());
    expect(again.status).toBe(201);
    const row = await dbDraft('D-LIM-AGAIN');
    expect(row?.createdByKeyId).toBe(keyId);
    expect((await putDraft(limited, 'D-LIM-AGAIN-2', draftBody())).status).toBe(429);
  });
});

describe('reading a draft', () => {
  beforeAll(async () => {
    drafts = (await makeKey(world, 'drafts')).secret;
  });

  it('gives the post built from it and its approval state', async () => {
    await putDraft(drafts, 'D-READ', draftBody());
    const postId = await withDb(
      (db) =>
        db
          .insert(schema.posts)
          .values({
            workspaceId: world.ids.studio,
            organisationId: world.ids.orgA,
            brandId: world.ids.alpha,
            title: 'Built',
            postCode: 'D-READ',
            importRef: 'D-READ',
            source: 'import',
            approvalState: 'awaiting_approval',
          })
          .returning({ id: schema.posts.id })
          .get().id,
    );
    await setDraft('D-READ', {
      postId,
      state: 'built',
      resultMessages: [{ level: 'warning', rule: 'caption_long', detail: 'A bit long.' }],
    });
    const read = await getDraft(world.keys.build, 'D-READ');
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      state: 'built',
      post: { id: postId, approvalState: 'awaiting_approval' },
      resultMessages: [{ level: 'warning', rule: 'caption_long', detail: 'A bit long.' }],
    });
  });

  it('shows a rejected draft its note', async () => {
    await draftIn('D-READ-R', 'rejected', { rejectedNote: 'Wrong tone.' });
    expect((await getDraft(drafts, 'D-READ-R')).body).toMatchObject({
      state: 'rejected',
      rejectedNote: 'Wrong tone.',
    });
  });

  it('is 404 for a key that has no draft, and for another organisation’s draft', async () => {
    expect((await getDraft(drafts, 'D-NOPE')).status).toBe(404);
    await putDraft(
      world.orgBKey,
      'D-ORGB',
      draftBody({
        brand: undefined,
        brandId: world.ids.orgBBrand,
        platform: 'Instagram',
        format: 'card',
        content: CARD_CONTENT,
      }),
    );
    expect((await getDraft(world.orgBKey, 'D-ORGB')).status).toBe(200);
    expect((await getDraft(drafts, 'D-ORGB')).status).toBe(404);
    expect((await getDraft(world.orgBKey, 'D-SAME-queued')).status).toBe(404);
  });
});

describe('scopes', () => {
  beforeAll(async () => {
    world = { ...world, keys: { ...world.keys, full: (await makeKey(world, 'full')).secret } };
  });

  it('lets a drafts key and a full key write, and refuses a build key without writing anything', async () => {
    expect((await putDraft(world.keys.full, 'D-SC-FULL', draftBody())).status).toBe(201);
    expect((await putDraft(world.keys.drafts, 'D-SC-DRAFTS', draftBody())).status).toBe(201);
    const refused = await putDraft(world.keys.build, 'D-SC-BUILD', draftBody());
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('key_scope');
    expect(await dbDraft('D-SC-BUILD')).toBeUndefined();
  });

  it('lets every scope read a draft', async () => {
    for (const scope of ['drafts', 'build', 'full'] as const) {
      expect((await getDraft(world.keys[scope], 'D-SC-FULL')).status, scope).toBe(200);
    }
  });

  it('refuses the posts and media routes to a drafts key, and drafts to nobody without a key', async () => {
    expect((await importCall('PUT', '/posts/D-X', { key: drafts, body: {} })).body.error.code).toBe(
      'key_scope',
    );
    expect((await importCall('PUT', '/drafts/D-X', { body: draftBody() })).status).toBe(401);
    expect((await importCall('GET', '/drafts/D-X')).status).toBe(401);
  });

  it('refuses a session cookie on the draft routes', async () => {
    expect((await world.owner.put('/api/v1/import/drafts/D-X', draftBody())).status).toBe(401);
    expect((await world.owner.get('/api/v1/import/drafts/D-SC-FULL')).status).toBe(401);
  });
});
