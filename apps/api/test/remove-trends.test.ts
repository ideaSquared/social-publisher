import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import migrations from '../migrations/migrations.js';
import { withDb } from './helpers.js';
import { buildWorld, dbDraft, draftBody, makeKey, putDraft } from './drafts-helpers.js';
import type { DraftWorld } from './drafts-helpers.js';
import { importCall } from './import-helpers.js';

/** Trends were removed (decision 316): what the migration does, and what old builders still send. */
let world: DraftWorld;
let writer = '';

beforeAll(async () => {
  world = await buildWorld('notr');
  writer = (await makeKey(world, 'drafts')).secret;
});

describe('the migration', () => {
  it('keeps a trend\u2019s sound and date in its notes, rejects unbuilt trend drafts, and drops the columns', async () => {
    for (const key of ['NT-STD', 'NT-TREND', 'NT-LOCAL', 'NT-BUILT']) {
      expect((await putDraft(writer, key, draftBody())).status).toBe(201);
    }
    const result = await withDb((db) => {
      const run = (text: string) => db.run(sql.raw(text));
      for (const [table, column] of [
        ['posts', "kind text DEFAULT 'standard' NOT NULL"],
        ['posts', 'trend_sound text'],
        ['posts', 'trend_use_by text'],
        ['drafts', "kind text DEFAULT 'standard' NOT NULL"],
        ['drafts', 'trend_sound text'],
        ['drafts', 'trend_use_by text'],
        ['drafts', "build_on text DEFAULT 'any' NOT NULL"],
        ['publication_variants', 'inbox_sent_at integer'],
        ['publication_variants', 'inbox_postiz_post_id text'],
      ]) {
        run(`ALTER TABLE ${table} ADD ${column}`);
      }
      const post = (code: string, notes: string, kind: string, sound: string, useBy: string) =>
        run(
          `INSERT INTO posts (id, organisation_id, workspace_id, brand_id, title, post_code, check_notes, kind, trend_sound, trend_use_by, created_at, updated_at)
           SELECT '${crypto.randomUUID()}', organisation_id, workspace_id, brand_id, 'T', '${code}', '${notes}', '${kind}', ${sound}, ${useBy}, 0, 0 FROM drafts WHERE key = 'NT-STD'`,
        );
      post('NT-P1', 'Check it.', 'trend', "'One drink'", "'2026-12-25'");
      post('NT-P2', '', 'trend', 'NULL', 'NULL');
      post('NT-P3', 'Leave me.', 'standard', 'NULL', 'NULL');
      run("UPDATE drafts SET kind = 'trend' WHERE key IN ('NT-TREND', 'NT-BUILT')");
      run("UPDATE drafts SET build_on = 'local' WHERE key = 'NT-LOCAL'");
      run("UPDATE drafts SET state = 'built' WHERE key = 'NT-BUILT'");

      for (const statement of (migrations.migrations['m0028'] ?? '').split(
        '--> statement-breakpoint',
      )) {
        run(statement);
      }
      return {
        posts: db.all(
          sql`select post_code as code, check_notes as notes from posts where post_code like 'NT-P%' order by post_code`,
        ),
        drafts: db.all(sql`select key, state from drafts where key like 'NT-%' order by key`),
        columns: db.all(
          sql`select name from pragma_table_info('posts') where name in ('kind', 'trend_sound', 'trend_use_by')`,
        ),
      };
    });
    expect(result.posts).toEqual([
      { code: 'NT-P1', notes: 'Check it.\nWas a trend. Sound: One drink Use by: 2026-12-25' },
      { code: 'NT-P2', notes: 'Was a trend.' },
      { code: 'NT-P3', notes: 'Leave me.' },
    ]);
    expect(result.drafts).toEqual([
      { key: 'NT-BUILT', state: 'built' },
      { key: 'NT-LOCAL', state: 'rejected' },
      { key: 'NT-STD', state: 'queued' },
      { key: 'NT-TREND', state: 'rejected' },
    ]);
    expect(result.columns).toEqual([]);
  });
});

describe('the API without trends', () => {
  it('still takes a claim from an older builder, which sends buildOn any', async () => {
    const claim = (body: object) =>
      importCall('POST', '/drafts/claim', { key: world.keys.build, body });
    expect((await claim({ limit: 1, buildOn: 'any' })).status).toBe(200);
    expect((await claim({ limit: 1, buildOn: 'local' })).status).toBe(400);
  });

  it('refuses a draft that says it is a trend', async () => {
    expect((await putDraft(writer, 'NT-NEW', draftBody({ kind: 'trend' }))).status).toBe(400);
  });

  it('keeps the content hash every standard draft already has', async () => {
    expect((await putDraft(writer, 'NT-HASH', draftBody())).status).toBe(201);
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
    expect((await dbDraft('NT-HASH'))?.contentHash).toBe(before);
  });
});
