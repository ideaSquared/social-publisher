import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  ClaimedDraftDto,
  DraftDto,
  ImportContextDto,
  ImportDraftDto,
  UpdateDraftResponse,
} from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { TREND_SLOT_IGNORED_WARNING } from '../src/drafts/service.js';
import { withDb } from './helpers.js';
import { importCall } from './import-helpers.js';
import {
  VIDEO_CONTENT,
  buildWorld,
  dbDraft,
  draftBody,
  getDraft,
  makeKey,
  putDraft,
} from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';

/**
 * Trend drafts: a draft with `kind: "trend"` builds a post that goes straight to Trends, with no
 * approval and no schedule, whether or not the builder sends the trend fields on its post.
 */
let world: DraftWorld;
let writer = '';
let made = 0;

beforeAll(async () => {
  world = await buildWorld('dtrd');
  writer = (await makeKey(world, 'drafts')).secret;
});

const SOUND = 'https://www.tiktok.com/music/original-sound-123';

/** A trend video draft for Instagram, with no planned day. */
function trendBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const {
    plannedWeek: _week,
    plannedWeekday: _weekday,
    ...body
  } = draftBody({
    title: 'Only staying for one drink',
    format: 'video',
    platform: 'Instagram',
    content: VIDEO_CONTENT,
    kind: 'trend',
    trendSound: SOUND,
    trendUseBy: '2099-01-31',
    ...overrides,
  });
  void _week;
  void _weekday;
  return body;
}

async function write(key: string, body: Record<string, unknown>) {
  made += 1;
  if (made % 15 === 0) writer = (await makeKey(world, 'drafts')).secret;
  return putDraft(writer, key, body);
}

const builderPost = (key: string, extra: Record<string, unknown> = {}) =>
  importCall('PUT', `/posts/${key}`, {
    key: world.keys.build,
    body: {
      brand: 'Alpha Brand',
      title: 'Only staying for one drink',
      format: 'video',
      variants: [{ platform: 'Instagram', caption: 'Only one drink. #farmlife' }],
      ...extra,
    },
  });

const claimKey = async (key: string): Promise<ClaimedDraftDto> => {
  const response = await importCall('POST', '/drafts/claim', {
    key: world.keys.build,
    body: { keys: [key] },
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  const [claimed] = response.body.drafts as ClaimedDraftDto[];
  if (claimed === undefined) throw new Error(`Nothing claimed for ${key}`);
  return claimed;
};

const postRow = (key: string) =>
  withDb((db) =>
    db
      .select()
      .from(schema.posts)
      .all()
      .find((post) => post.importRef?.toLowerCase() === key.toLowerCase()),
  );

describe('writing and reading a trend draft', () => {
  it('keeps kind, sound and use-by, with no planned day and no warnings', async () => {
    const response = await write('TR-001', trendBody());
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body.warnings).toEqual([]);
    const read = await getDraft(writer, 'TR-001');
    expect(read.status).toBe(200);
    expect(read.body as ImportDraftDto).toMatchObject({
      kind: 'trend',
      trendSound: SOUND,
      trendUseBy: '2099-01-31',
      plannedWeek: null,
      plannedWeekday: null,
      plannedDate: null,
    });
  });

  it('keeps a planned day on a trend, warns that it is not used, and gives no date warnings', async () => {
    const response = await write('TR-002', trendBody({ plannedDate: '2020-01-06' }));
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body.warnings).toEqual([TREND_SLOT_IGNORED_WARNING]);
    expect((await getDraft(writer, 'TR-002')).body.plannedDate).toBe('2020-01-06');
  });

  it('refuses a bad kind, use-by date or sound, as the import post fields do', async () => {
    for (const bad of [
      { kind: 'viral' },
      { trendUseBy: '31/01/2099' },
      { trendUseBy: '2099-02-30' },
      { trendSound: 'x'.repeat(501) },
    ]) {
      const response = await write('TR-BAD', trendBody(bad));
      expect(response.status, JSON.stringify(bad)).toBe(400);
      expect(response.body.error.code).toBe('validation_failed');
    }
    expect(await dbDraft('TR-BAD')).toBeUndefined();
  });

  it('an empty sound is none', async () => {
    expect((await write('TR-003', trendBody({ trendSound: '' }))).status).toBe(201);
    expect((await getDraft(writer, 'TR-003')).body.trendSound).toBeNull();
  });

  it('a draft that leaves kind out is standard, with no sound or date', async () => {
    expect((await write('TR-004', draftBody())).status).toBe(201);
    expect((await getDraft(writer, 'TR-004')).body).toMatchObject({
      kind: 'standard',
      trendSound: null,
      trendUseBy: null,
    });
  });
});

describe('the content hash', () => {
  it('is the same as before trends for a standard draft', async () => {
    expect((await write('TR-HASH', draftBody())).status).toBe(201);
    const row = await dbDraft('TR-HASH');
    if (row === undefined) throw new Error('No draft');
    // The hash a draft had before trend drafts existed.
    const before = createHash('sha256')
      .update(
        JSON.stringify([
          'draft-content-v1',
          world.ids.alpha,
          null,
          'A title',
          'text',
          'linkedin',
          [],
          '',
          'A short thought about tenancy.',
          '',
          null,
          1,
          2,
          null,
          '',
          [],
        ]),
      )
      .digest('hex');
    expect(row.contentHash).toBe(before);
    // Saying "standard" out loud is no change either.
    const again = await write(
      'TR-HASH',
      draftBody({ kind: 'standard', trendSound: null, trendUseBy: null }),
    );
    expect(again.body).toMatchObject({ outcome: 'unchanged', revision: 1 });
  });

  it('changes when a draft becomes a trend, or its sound or date changes', async () => {
    const trend = await write('TR-HASH', draftBody({ kind: 'trend' }));
    expect(trend.body).toMatchObject({ outcome: 'updated', revision: 2 });
    const sound = await write('TR-HASH', draftBody({ kind: 'trend', trendSound: 'A sound' }));
    expect(sound.body).toMatchObject({ outcome: 'updated', revision: 3 });
    const date = await write(
      'TR-HASH',
      draftBody({ kind: 'trend', trendSound: 'A sound', trendUseBy: '2099-02-01' }),
    );
    expect(date.body).toMatchObject({ outcome: 'updated', revision: 4 });
    const same = await write(
      'TR-HASH',
      draftBody({ kind: 'trend', trendSound: 'A sound', trendUseBy: '2099-02-01' }),
    );
    expect(same.body).toMatchObject({ outcome: 'unchanged', revision: 4 });
  });
});

describe('the context', () => {
  it('lists the kind, sound and use-by of recent drafts and posts', async () => {
    const response = await importCall('GET', '/context', { key: world.keys.drafts });
    expect(response.status).toBe(200);
    const brand = (response.body as ImportContextDto).brands.find((b) => b.name === 'Alpha Brand');
    const recent = brand?.recent ?? [];
    expect(recent.find((item) => item.code === 'TR-001')).toMatchObject({
      kind: 'draft',
      postKind: 'trend',
      trendSound: SOUND,
      trendUseBy: '2099-01-31',
    });
    expect(recent.find((item) => item.code === 'TR-004')).toMatchObject({
      postKind: 'standard',
      trendSound: null,
      trendUseBy: null,
    });
  });
});

describe('building a trend draft', () => {
  let claimedB1: ClaimedDraftDto | undefined;
  it('hands the trend fields to the builder in the claim', async () => {
    expect((await write('TR-B1', trendBody())).status).toBe(201);
    const claimed = await claimKey('TR-B1');
    claimedB1 = claimed;
    expect(claimed).toMatchObject({ kind: 'trend', trendSound: SOUND, trendUseBy: '2099-01-31' });
  });

  it('makes the post a trend from the draft when the builder leaves kind out', async () => {
    const claimed = claimedB1;
    if (claimed === undefined) throw new Error('TR-B1 was not claimed');
    const pushed = await builderPost('TR-B1');
    expect(pushed.status, JSON.stringify(pushed.body)).toBe(201);
    expect(pushed.body).toMatchObject({ kind: 'trend', approvalState: 'not_needed' });
    const post = await postRow('TR-B1');
    expect(post).toMatchObject({
      kind: 'trend',
      trendSound: SOUND,
      trendUseBy: '2099-01-31',
      approvalState: 'not_needed',
    });

    const result = await importCall('POST', '/drafts/TR-B1/result', {
      key: world.keys.build,
      body: { claimToken: claimed.claimToken, revision: claimed.revision, outcome: 'built' },
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body).toMatchObject({
      state: 'built',
      post: { id: post?.id, approvalState: 'not_needed' },
    });

    // On Trends, not in Needs approval.
    const trends = await world.owner.get(`/api/v1/trends?workspaceId=${world.ids.studio}`);
    expect(trends.status).toBe(200);
    expect(
      (trends.body as { items: Array<{ postCode: string | null }> }).items.map((i) => i.postCode),
    ).toContain('TR-B1');
    const approvals = await world.owner.get('/api/v1/approvals');
    expect(JSON.stringify(approvals.body)).not.toContain(post?.id ?? 'none');
  });

  it('gives the same post, and the same hash, when the builder sends the trend fields itself', async () => {
    expect((await write('TR-B2', trendBody())).status).toBe(201);
    await claimKey('TR-B2');
    const fields = { kind: 'trend', trendSound: SOUND, trendUseBy: '2099-01-31' };
    const pushed = await builderPost('TR-B2', fields);
    expect(pushed.status).toBe(201);
    expect(pushed.body).toMatchObject({ kind: 'trend', approvalState: 'not_needed' });
    // An older builder pushing the same post without them changes nothing.
    expect((await builderPost('TR-B2')).body.outcome).toBe('unchanged');
    expect((await builderPost('TR-B2', fields)).body.outcome).toBe('unchanged');
  });

  it('takes a kind the builder sends as it is', async () => {
    expect((await write('TR-B3', trendBody())).status).toBe(201);
    const pushed = await builderPost('TR-B3', { kind: 'standard' });
    expect(pushed.status).toBe(201);
    expect(pushed.body).toMatchObject({ kind: 'standard', approvalState: 'awaiting_approval' });
  });

  it('leaves the post of a standard draft standard', async () => {
    expect(
      (
        await write(
          'TR-B4',
          trendBody({ kind: 'standard', trendSound: undefined, trendUseBy: undefined }),
        )
      ).status,
    ).toBe(201);
    const pushed = await builderPost('TR-B4');
    expect(pushed.body).toMatchObject({ kind: 'standard', approvalState: 'awaiting_approval' });
  });

  it('a post with no draft is unchanged by any of this', async () => {
    const pushed = await builderPost('TR-NODRAFT');
    expect(pushed.body).toMatchObject({ kind: 'standard', approvalState: 'awaiting_approval' });
  });
});

describe('the owner', () => {
  it('sees the trend fields and can change them', async () => {
    expect((await write('TR-O1', draftBody())).status).toBe(201);
    const row = await dbDraft('TR-O1');
    if (row === undefined) throw new Error('No draft');
    const read = await world.owner.get(`/api/v1/drafts/${row.id}`);
    expect((read.body as { draft: DraftDto }).draft).toMatchObject({
      kind: 'standard',
      trendSound: null,
      trendUseBy: null,
    });

    const changed = await world.owner.patch(`/api/v1/drafts/${row.id}`, {
      kind: 'trend',
      trendSound: 'Only one drink',
      trendUseBy: '2099-03-01',
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    const body = changed.body as UpdateDraftResponse;
    expect(body.outcome).toBe('updated');
    expect(body.draft).toMatchObject({
      kind: 'trend',
      trendSound: 'Only one drink',
      trendUseBy: '2099-03-01',
      revision: 2,
    });
    // It keeps its planned week and weekday, which a trend does not use.
    expect(body.warnings).toEqual([TREND_SLOT_IGNORED_WARNING]);

    const cleared = await world.owner.patch(`/api/v1/drafts/${row.id}`, { trendSound: null });
    expect((cleared.body as UpdateDraftResponse).draft).toMatchObject({
      kind: 'trend',
      trendSound: null,
      trendUseBy: '2099-03-01',
    });

    const bad = await world.owner.patch(`/api/v1/drafts/${row.id}`, { trendUseBy: 'soon' });
    expect(bad.status).toBe(400);
  });
});
