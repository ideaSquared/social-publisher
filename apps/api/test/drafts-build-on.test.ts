import { beforeAll, describe, expect, it } from 'vitest';
import type {
  ClaimedDraftDto,
  DraftDto,
  ImportContextDto,
  ImportDraftDto,
  UpdateDraftResponse,
} from '@sp/contracts';
import { SHOTS_NEED_LOCAL_MESSAGE } from '@sp/contracts';
import { importCall } from './import-helpers.js';
import {
  VIDEO_CONTENT,
  buildWorld,
  dbDraft,
  draftBody,
  makeKey,
  putDraft,
} from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';

/**
 * Drafts that need game footage (`buildOn: "local"`): only the owner's PC builds them. A claim
 * takes only the drafts of the `buildOn` it asks for, `any` when it says nothing, so the home
 * server's builder never takes one. A `Shots:` list in the content needs `local`.
 */
let world: DraftWorld;
let writer = '';
let made = 0;

beforeAll(async () => {
  world = await buildWorld('dbon');
  writer = (await makeKey(world, 'drafts')).secret;
});

const SHOTS_CONTENT = `Hook: Copy the pig.
Beats:
- The pig runs
Shots:
- 0–3 s: paddocks — the pig runs from the farmer
- 3-4.5 s: yard — the farmer falls in the mud
Caption:
Oink. #muckin`;

function videoBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return draftBody({
    title: 'Copy the pig',
    format: 'video',
    platform: 'Instagram',
    content: SHOTS_CONTENT,
    buildOn: 'local',
    ...overrides,
  });
}

async function write(key: string, body: Record<string, unknown>) {
  made += 1;
  if (made % 15 === 0) writer = (await makeKey(world, 'drafts')).secret;
  return putDraft(writer, key, body);
}

const claim = async (body: Record<string, unknown>): Promise<ClaimedDraftDto[]> => {
  const response = await importCall('POST', '/drafts/claim', { key: world.keys.build, body });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.drafts as ClaimedDraftDto[];
};

describe('writing and reading buildOn', () => {
  it('keeps local, with its shots, and reads it back', async () => {
    const response = await write('GF-001', videoBody());
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const read = await importCall('GET', '/drafts/GF-001', { key: writer });
    expect(read.status).toBe(200);
    expect(read.body as ImportDraftDto).toMatchObject({ buildOn: 'local', content: SHOTS_CONTENT });
  });

  it('is any when left out', async () => {
    expect(
      (await write('GF-002', draftBody({ format: 'video', content: VIDEO_CONTENT }))).status,
    ).toBe(201);
    expect((await importCall('GET', '/drafts/GF-002', { key: writer })).body).toMatchObject({
      buildOn: 'any',
    });
  });

  it('refuses a draft with shots that any computer could build, with a plain message', async () => {
    for (const buildOn of [undefined, 'any']) {
      const response = await write('GF-003', videoBody({ buildOn }));
      expect(response.status).toBe(422);
      expect(response.body.error).toMatchObject({
        code: 'invalid_content',
        fields: [{ path: 'buildOn', message: SHOTS_NEED_LOCAL_MESSAGE }],
      });
    }
    expect(SHOTS_NEED_LOCAL_MESSAGE).toBe(
      'A draft with "Shots:" needs game footage from the owner\'s PC, so set buildOn to "local".',
    );
    expect(await dbDraft('GF-003')).toBeUndefined();
  });

  it('refuses shots that do not read as shots, and shots on a format that is not a video', async () => {
    const bad = await write(
      'GF-004',
      videoBody({ content: SHOTS_CONTENT.replace('- 3-4.5 s:', '- 5-4 s:') }),
    );
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toContain('Shot 2 must read');
    const card = await write(
      'GF-004',
      videoBody({ format: 'card', content: `Some text.\nShots:\n- 0-3 s: x\nCaption: c` }),
    );
    expect(card.status).toBe(422);
    expect(JSON.stringify(card.body)).toContain('Only a video can have');
    expect((await write('GF-004', draftBody({ buildOn: 'banana' }))).status).toBe(400);
  });

  it('a local draft needs no shots', async () => {
    const response = await write(
      'GF-005',
      draftBody({ format: 'video', content: VIDEO_CONTENT, buildOn: 'local' }),
    );
    expect(response.status, JSON.stringify(response.body)).toBe(201);
  });
});

describe('the content hash', () => {
  it('is unchanged by saying any, and changes for local', async () => {
    expect((await write('GF-H', draftBody())).status).toBe(201);
    const before = (await dbDraft('GF-H'))?.contentHash;
    const again = await write('GF-H', draftBody({ buildOn: 'any' }));
    expect(again.body).toMatchObject({ outcome: 'unchanged', revision: 1 });
    expect((await dbDraft('GF-H'))?.contentHash).toBe(before);
    const local = await write('GF-H', draftBody({ buildOn: 'local' }));
    expect(local.body).toMatchObject({ outcome: 'updated', revision: 2 });
    const back = await write('GF-H', draftBody());
    expect(back.body).toMatchObject({ outcome: 'updated', revision: 3 });
    expect((await dbDraft('GF-H'))?.contentHash).toBe(before);
  });
});

describe('the context', () => {
  it('says which recent drafts need game footage', async () => {
    const response = await importCall('GET', '/context', { key: world.keys.drafts });
    expect(response.status).toBe(200);
    const brand = (response.body as ImportContextDto).brands.find((b) => b.name === 'Alpha Brand');
    const recent = brand?.recent ?? [];
    expect(recent.find((item) => item.code === 'GF-001')).toMatchObject({ buildOn: 'local' });
    expect(recent.find((item) => item.code === 'GF-002')).toMatchObject({ buildOn: 'any' });
  });
});

describe('claiming', () => {
  it('a builder that sends nothing, or any, never gets a local draft', async () => {
    const first = await claim({ limit: 20 });
    const keys = first.map((draft) => draft.key);
    expect(keys).toContain('GF-002');
    expect(keys).not.toContain('GF-001');
    expect(keys).not.toContain('GF-005');
    expect(first.every((draft) => draft.buildOn === 'any')).toBe(true);
    expect(await claim({ limit: 20, buildOn: 'any' })).toEqual([]);
    // Asking for a local draft by key does not get it either.
    expect(await claim({ keys: ['GF-001'] })).toEqual([]);
    expect((await dbDraft('GF-001'))?.state).toBe('queued');
  });

  it('a builder that asks for local gets only local drafts, with buildOn in the claim', async () => {
    const local = await claim({ limit: 20, buildOn: 'local', keys: ['GF-001', 'GF-002'] });
    expect(local.map((draft) => draft.key)).toEqual(['GF-001']);
    expect(local[0]).toMatchObject({ buildOn: 'local', content: SHOTS_CONTENT });
    const rest = await claim({ buildOn: 'local' });
    expect(rest.map((draft) => draft.key)).toEqual(['GF-005']);
  });

  it('refuses a buildOn it does not know', async () => {
    const response = await importCall('POST', '/drafts/claim', {
      key: world.keys.build,
      body: { buildOn: 'cloud' },
    });
    expect(response.status).toBe(400);
  });
});

describe('the owner', () => {
  it('sees buildOn, and a change by hand keeps it', async () => {
    expect((await write('GF-O1', videoBody())).status).toBe(201);
    const row = await dbDraft('GF-O1');
    if (row === undefined) throw new Error('No draft');
    const read = await world.owner.get(`/api/v1/drafts/${row.id}`);
    expect((read.body as { draft: DraftDto }).draft).toMatchObject({ buildOn: 'local' });
    const changed = await world.owner.patch(`/api/v1/drafts/${row.id}`, { title: 'Copy the pig!' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect((changed.body as UpdateDraftResponse).draft).toMatchObject({
      buildOn: 'local',
      title: 'Copy the pig!',
    });
    const any = await world.owner.patch(`/api/v1/drafts/${row.id}`, { buildOn: 'any' });
    expect(any.status).toBe(422);
    expect(JSON.stringify(any.body)).toContain(SHOTS_NEED_LOCAL_MESSAGE.replace(/"/g, '\\"'));
  });
});
