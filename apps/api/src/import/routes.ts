import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  claimDraftsRequestSchema,
  draftResultRequestSchema,
  extendDraftRequestSchema,
  importCampaignRequestSchema,
  scheduleSettingsRequestSchema,
  importDraftListQuerySchema,
  externalPostKeySchema,
  externalPostListQuerySchema,
  putExternalPostRequestSchema,
  importCampaignSuggestionRequestSchema,
  importDraftRequestSchema,
  MEDIA_MAX_BYTES,
  MEDIA_MIME_TYPE,
  PLATFORM_RULES,
  formatAccountName,
} from '@sp/contracts';
import type { AttemptLimiter } from '../auth/rate-limit.js';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, notFound, parse } from '../http/errors.js';
import type { Logger } from '../logger.js';
import { readFilename } from '../media/routes.js';
import { looksLikePng, pngToJpeg, PngError } from '../media/png.js';
import { readJpegSize } from '../media/jpeg.js';
import type { MediaStorage } from '../media/storage.js';
import { claimDrafts, extendDraft, listDraftsForBuilder, recordResult } from '../drafts/build.js';
import { putDraftResponse, readImportDraft, saveDraft } from '../drafts/service.js';
import {
  putSuggestionResponse,
  readImportSuggestion,
  saveSuggestion,
} from '../campaigns/suggestions.js';
import { importAuth } from './auth.js';
import type { ImportEnv } from './auth.js';
import { mediaTypeOf, readJson, readLimited } from './body.js';
import { importScope } from './scopes.js';
import { brandsOf, resolveBrand } from './matching.js';
import {
  IMPORT_JSON_MAX_BYTES,
  importMediaQuerySchema,
  importPostListQuerySchema,
  importPostRequestSchema,
  draftKeySchema,
  postKeySchema,
} from './schema.js';
import { readImportContext } from './context.js';
import { importCampaign } from './campaigns.js';
import { loadScheduleSettings, saveScheduleSettings } from '../schedule/service.js';
import { deleteExternalPost, listExternalPosts, saveExternalPost } from './external-posts.js';
import {
  findImportedPost,
  importPost,
  listImportedPosts,
  readImportedPost,
  withdrawImportedPost,
} from './service.js';

const { organisations, socialAccounts, mediaAssets, scheduleSettings } = schema;

export interface ImportRouteDeps {
  readonly db: Database;
  readonly storage: MediaStorage;
  readonly logger: Logger;
  readonly limiter: AttemptLimiter;
  /** Called after anything that changes when a variant is due, so the scheduler can re-plan. */
  readonly onScheduleChanged: () => Promise<void>;
}

/**
 * The import API, for the generator tool. Mounted at `/api/v1/import`, before the same-origin
 * check and the session check, because it has its own: see `importAuth`.
 *
 * These paths are reachable without Cloudflare Access (see docs/DEPLOY.md), so they are built
 * to be safe on the open internet: a key for everything, a size limit on every body, strict
 * validation, no detail in errors, and no data returned beyond what the caller sent, ids and
 * outcomes (and, in `whoami`, the names the caller needs to match its rows).
 */
export function importRoutes(deps: ImportRouteDeps): Hono<ImportEnv> {
  const { db, storage, logger, onScheduleChanged } = deps;
  const router = new Hono<ImportEnv>();
  router.use('*', importAuth({ db, logger, limiter: deps.limiter }), importScope());

  /** Every call is logged with the key's id and the post's key, never with a caption or a key. */
  const audit = (
    c: Context<ImportEnv>,
    action: string,
    postKey: string | null,
    outcome: string,
  ): void => {
    logger.info('Import API call', {
      keyId: c.get('importKey').id,
      action,
      postKey,
      outcome,
    });
  };

  /** Runs a handler, logging how it ended. A refusal is logged with its status. */
  const audited = async <T>(
    c: Context<ImportEnv>,
    action: string,
    postKey: string | null,
    run: () => T | Promise<T>,
    outcomeOf: (result: T) => string,
  ): Promise<T> => {
    try {
      const result = await run();
      audit(c, action, postKey, outcomeOf(result));
      return result;
    } catch (error) {
      audit(c, action, postKey, error instanceof HttpError ? `refused_${error.status}` : 'error');
      throw error;
    }
  };

  const keyParam = (c: Context<ImportEnv>): string =>
    parse(postKeySchema, c.req.param('key') ?? '');

  const draftKeyParam = (c: Context<ImportEnv>): string =>
    parse(draftKeySchema, c.req.param('key') ?? '');

  const suggestionKeyParam = (c: Context<ImportEnv>): string =>
    parse(postKeySchema, c.req.param('key') ?? '');

  const externalKeyParam = (c: Context<ImportEnv>): string =>
    parse(externalPostKeySchema, c.req.param('key') ?? '');

  const scheduleChanged = async (): Promise<void> => {
    try {
      await onScheduleChanged();
    } catch (error) {
      logger.warn('Could not tell the scheduler about an import; it will re-plan on its own', {
        error,
      });
    }
  };

  // ---------- who am I ----------

  router.get('/whoami', (c) => {
    const { organisationId } = c.get('importKey');
    const organisation = db
      .select({ name: organisations.name })
      .from(organisations)
      .where(eq(organisations.id, organisationId))
      .get();
    const entries = brandsOf(db, organisationId);
    const accounts = db
      .select({
        brandId: socialAccounts.brandId,
        platform: socialAccounts.platform,
        handle: socialAccounts.handle,
      })
      .from(socialAccounts)
      .innerJoin(schema.brands, eq(schema.brands.id, socialAccounts.brandId))
      .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.brands.workspaceId))
      .where(
        and(
          eq(schema.workspaces.organisationId, organisationId),
          eq(schema.workspaces.isInternal, false),
        ),
      )
      .orderBy(socialAccounts.platform, socialAccounts.handle)
      .all();
    const withSettings = new Set(
      db
        .select({ id: scheduleSettings.workspaceId })
        .from(scheduleSettings)
        .all()
        .map((row) => row.id),
    );
    const workspaceList = [...new Map(entries.map((e) => [e.workspace.id, e.workspace])).values()];
    audit(c, 'whoami', null, 'ok');
    return c.json({
      scope: c.get('importKey').scope,
      organisation: { name: organisation?.name ?? '' },
      workspaces: workspaceList.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        timezone: workspace.timezone,
        scheduleSettingsSaved: withSettings.has(workspace.id),
        brands: entries
          .filter((entry) => entry.workspace.id === workspace.id)
          .map((entry) => ({
            id: entry.brand.id,
            name: entry.brand.name,
            accounts: accounts
              .filter((account) => account.brandId === entry.brand.id)
              .map((account) => ({
                platform: account.platform,
                platformLabel: PLATFORM_RULES[account.platform].label,
                // The name to send in a variant's `account`, and the way the app shows it.
                name: account.handle,
                displayName: formatAccountName(account.platform, account.handle),
              })),
          })),
      })),
    });
  });

  // ---------- images ----------

  router.post('/media', async (c) => {
    const { organisationId } = c.get('importKey');
    return audited(
      c,
      'media',
      null,
      async () => {
        const type = mediaTypeOf(c);
        if (type !== 'image/jpeg' && type !== 'image/png') {
          throw new HttpError(
            415,
            'unsupported_media',
            'Send a JPEG or a PNG image, with its Content-Type.',
          );
        }
        const query = parse(importMediaQuerySchema, {
          ...(c.req.query('brand') === undefined ? {} : { brand: c.req.query('brand') }),
          ...(c.req.query('brandId') === undefined ? {} : { brandId: c.req.query('brandId') }),
        });
        const { workspace } = resolveBrand(db, organisationId, query);

        const bytes = await readLimited(c, MEDIA_MAX_BYTES);
        if (bytes.length === 0) {
          throw new HttpError(400, 'validation_failed', 'The upload was empty.');
        }
        // The file decides what it is, not the header.
        let jpeg: Uint8Array;
        let converted = false;
        if (looksLikePng(bytes)) {
          try {
            jpeg = await pngToJpeg(bytes);
          } catch (error) {
            if (error instanceof PngError) {
              throw new HttpError(415, 'unsupported_media', error.message);
            }
            throw error;
          }
          converted = true;
          if (jpeg.length > MEDIA_MAX_BYTES) {
            throw new HttpError(
              413,
              'payload_too_large',
              'The converted image is larger than 8 MB. Send a smaller image.',
            );
          }
        } else {
          jpeg = bytes;
        }
        const size = readJpegSize(jpeg);
        if (size === undefined) {
          throw new HttpError(415, 'unsupported_media', 'That file is not a readable JPEG or PNG.');
        }

        const sha256 = createHash('sha256').update(jpeg).digest('hex');
        const same = db
          .select()
          .from(mediaAssets)
          .where(and(eq(mediaAssets.workspaceId, workspace.id), eq(mediaAssets.sha256, sha256)))
          .get();
        if (same !== undefined) {
          return {
            status: 200 as const,
            body: {
              mediaAssetId: same.id,
              width: same.width,
              height: same.height,
              fileSize: same.fileSize,
              converted,
              reused: true,
            },
          };
        }

        const storageKey = `${workspace.id}/${crypto.randomUUID()}.jpg`;
        await storage.put(storageKey, jpeg, MEDIA_MIME_TYPE);
        try {
          const asset = db
            .insert(mediaAssets)
            .values({
              workspaceId: workspace.id,
              uploadedBy: null,
              filename: readFilename(c.req.header('x-filename')),
              storageKey,
              mimeType: MEDIA_MIME_TYPE,
              fileSize: jpeg.length,
              width: size.width,
              height: size.height,
              sha256,
            })
            .returning()
            .get();
          return {
            status: 201 as const,
            body: {
              mediaAssetId: asset.id,
              width: asset.width,
              height: asset.height,
              fileSize: asset.fileSize,
              converted,
              reused: false,
            },
          };
        } catch (error) {
          await storage.delete(storageKey).catch(() => undefined);
          throw error;
        }
      },
      (result) => (result.body.reused ? 'reused' : 'stored'),
    ).then((result) => c.json(result.body, result.status));
  });

  // ---------- posts ----------

  router.put('/posts/:key', async (c) => {
    const { organisationId } = c.get('importKey');
    const key = keyParam(c);
    const body = parse(importPostRequestSchema, await readJson(c, IMPORT_JSON_MAX_BYTES));
    // Recording an account as already posted keeps the app from posting it, so it is a decision
    // only a fully trusted key may make. An empty list says nothing and is allowed.
    if ((body.handledOutside?.length ?? 0) > 0 && c.get('importKey').scope !== 'full') {
      throw new HttpError(
        403,
        'key_scope',
        `This import key has the "${c.get('importKey').scope}" scope. Recording accounts as handled outside the app (handledOutside) needs a key with the "full" scope.`,
      );
    }
    const result = await audited(
      c,
      'put_post',
      key,
      () => importPost({ db, organisationId, now: new Date() }, key, body),
      (done) => done.response.outcome,
    );
    if (result.response.outcome !== 'unchanged') await scheduleChanged();
    return c.json(result.response, result.status);
  });

  router.get('/posts', async (c) => {
    const { organisationId } = c.get('importKey');
    const query = parse(importPostListQuerySchema, c.req.query());
    const list = await audited(
      c,
      'list_posts',
      null,
      () => listImportedPosts(db, organisationId, query),
      (done) => `${done.posts.length}`,
    );
    return c.json(list);
  });

  router.get('/posts/:key', async (c) => {
    const { organisationId } = c.get('importKey');
    const key = keyParam(c);
    const state = await audited(
      c,
      'get_post',
      key,
      () => {
        const post = findImportedPost(db, organisationId, key);
        if (post === undefined) throw notFound('No imported post has that key.');
        return readImportedPost(db, post, key);
      },
      () => 'ok',
    );
    return c.json(state);
  });

  router.delete('/posts/:key', async (c) => {
    const { organisationId } = c.get('importKey');
    const key = keyParam(c);
    const { postId, outcome } = await audited(
      c,
      'delete_post',
      key,
      () => {
        const post = findImportedPost(db, organisationId, key);
        if (post === undefined) throw notFound('No imported post has that key.');
        return { postId: post.id, outcome: withdrawImportedPost(db, post, key, new Date()) };
      },
      (done) => done.outcome,
    );
    if (outcome === 'deleted') return c.json({ outcome, key, postId });
    return c.json(
      {
        outcome,
        key,
        postId,
        message:
          'This post is approved or scheduled, so it was not deleted. It stays as it is, and still goes out at its time, until someone confirms the deletion in the app under Needs approval.',
      },
      202,
    );
  });

  // ---------- context ----------

  router.get('/context', async (c) => {
    const { organisationId } = c.get('importKey');
    const context = await audited(
      c,
      'context',
      null,
      () => readImportContext(db, organisationId, new Date()),
      () => 'ok',
    );
    return c.json(context);
  });

  // ---------- drafts ----------

  router.put('/drafts/:key', async (c) => {
    const { organisationId, id: keyId } = c.get('importKey');
    const key = draftKeyParam(c);
    const body = parse(importDraftRequestSchema, await readJson(c, IMPORT_JSON_MAX_BYTES));
    const result = await audited(
      c,
      'put_draft',
      key,
      () => saveDraft(db, { organisationId, now: new Date() }, key, body, { kind: 'key', keyId }),
      (done) => done.outcome,
    );
    return c.json(putDraftResponse(result, key), result.status);
  });

  router.get('/drafts/:key', async (c) => {
    const { organisationId } = c.get('importKey');
    const key = draftKeyParam(c);
    const draft = await audited(
      c,
      'get_draft',
      key,
      () => {
        const found = readImportDraft(db, organisationId, key);
        if (found === undefined) throw notFound('No draft has that key.');
        return found;
      },
      () => 'ok',
    );
    return c.json(draft);
  });

  router.get('/drafts', async (c) => {
    const { organisationId } = c.get('importKey');
    const query = parse(importDraftListQuerySchema, {
      ...(c.req.query('state') === undefined ? {} : { state: c.req.query('state') }),
    });
    const list = await audited(
      c,
      'list_drafts',
      null,
      () => listDraftsForBuilder(db, organisationId, query.state ?? 'queued', new Date()),
      (done) => `${done.length}`,
    );
    return c.json({ drafts: list });
  });

  router.post('/drafts/claim', async (c) => {
    const { organisationId } = c.get('importKey');
    const body = parse(claimDraftsRequestSchema, await readJson(c, IMPORT_JSON_MAX_BYTES));
    const claimed = await audited(
      c,
      'claim_drafts',
      null,
      () => claimDrafts(db, organisationId, body, new Date()),
      (done) => `${done.length}`,
    );
    return c.json({ drafts: claimed });
  });

  router.post('/drafts/:key/extend', async (c) => {
    const { organisationId } = c.get('importKey');
    const key = draftKeyParam(c);
    const body = parse(extendDraftRequestSchema, await readJson(c, IMPORT_JSON_MAX_BYTES));
    const done = await audited(
      c,
      'extend_draft',
      key,
      () => extendDraft(db, organisationId, key, body.claimToken, new Date()),
      () => 'extended',
    );
    return c.json(done);
  });

  router.post('/drafts/:key/result', async (c) => {
    const { organisationId } = c.get('importKey');
    const key = draftKeyParam(c);
    const body = parse(draftResultRequestSchema, await readJson(c, IMPORT_JSON_MAX_BYTES));
    const done = await audited(
      c,
      'draft_result',
      key,
      () => recordResult(db, organisationId, key, body, new Date()),
      (result) => result.state,
    );
    return c.json(done);
  });

  // ---------- campaign suggestions ----------

  router.put('/campaign-suggestions/:key', async (c) => {
    const { organisationId, id: keyId } = c.get('importKey');
    const key = suggestionKeyParam(c);
    const body = parse(
      importCampaignSuggestionRequestSchema,
      await readJson(c, IMPORT_JSON_MAX_BYTES),
    );
    const result = await audited(
      c,
      'put_campaign_suggestion',
      key,
      () => saveSuggestion(db, { organisationId, now: new Date() }, key, body, keyId),
      (done) => done.outcome,
    );
    return c.json(putSuggestionResponse(result, key), result.status);
  });

  router.get('/campaign-suggestions/:key', async (c) => {
    const { organisationId } = c.get('importKey');
    const key = suggestionKeyParam(c);
    const found = await audited(
      c,
      'get_campaign_suggestion',
      key,
      () => {
        const suggestion = readImportSuggestion(db, organisationId, key);
        if (suggestion === undefined) throw notFound('No campaign suggestion has that key.');
        return suggestion;
      },
      () => 'ok',
    );
    return c.json(found);
  });

  // ---------- campaigns (full keys only) ----------

  router.put('/campaigns', async (c) => {
    const { organisationId } = c.get('importKey');
    const body = parse(importCampaignRequestSchema, await readJson(c, IMPORT_JSON_MAX_BYTES));
    const result = await audited(
      c,
      'put_campaign',
      null,
      () => importCampaign(db, organisationId, body),
      (done) => done.response.outcome,
    );
    return c.json(result.response, result.status);
  });

  // ---------- schedule settings (full keys only) ----------

  /** A venture of the key's organisation, by id. Internal workspaces are not offered. */
  const importWorkspace = (c: Context<ImportEnv>) => {
    const workspace = db
      .select()
      .from(schema.workspaces)
      .where(
        and(
          eq(schema.workspaces.id, c.req.param('workspaceId') ?? ''),
          eq(schema.workspaces.organisationId, c.get('importKey').organisationId),
          eq(schema.workspaces.isInternal, false),
        ),
      )
      .get();
    if (workspace === undefined) throw notFound('Venture not found.');
    return workspace;
  };

  router.get('/schedule-settings/:workspaceId', (c) => {
    const workspace = importWorkspace(c);
    audit(c, 'get_schedule_settings', null, 'ok');
    c.header('Cache-Control', 'no-store');
    return c.json({ settings: loadScheduleSettings(db, workspace.id) });
  });

  /** The same save as the Schedule settings page: it changes no post's time. */
  router.put('/schedule-settings/:workspaceId', async (c) => {
    const workspace = importWorkspace(c);
    const body = parse(scheduleSettingsRequestSchema, await readJson(c, IMPORT_JSON_MAX_BYTES));
    const settings = await audited(
      c,
      'put_schedule_settings',
      null,
      () => saveScheduleSettings(db, workspace.id, body),
      () => 'saved',
    );
    return c.json({ settings });
  });

  // ---------- external posts (full keys only) ----------

  router.put('/external-posts/:key', async (c) => {
    const { organisationId } = c.get('importKey');
    const key = externalKeyParam(c);
    const body = parse(putExternalPostRequestSchema, await readJson(c, IMPORT_JSON_MAX_BYTES));
    const result = await audited(
      c,
      'put_external_post',
      key,
      () => saveExternalPost(db, { organisationId, now: new Date() }, key, body),
      (done) => done.response.outcome,
    );
    return c.json(result.response, result.status);
  });

  router.delete('/external-posts/:key', async (c) => {
    const { organisationId } = c.get('importKey');
    const key = externalKeyParam(c);
    const stored = await audited(
      c,
      'delete_external_post',
      key,
      () => {
        const deleted = deleteExternalPost(db, organisationId, key);
        if (deleted === undefined) throw notFound('No external post has that key.');
        return deleted;
      },
      () => 'deleted',
    );
    return c.json({ outcome: 'deleted', key: stored });
  });

  router.get('/external-posts', async (c) => {
    const { organisationId } = c.get('importKey');
    const query = parse(externalPostListQuerySchema, {
      ...(c.req.query('brand') === undefined ? {} : { brand: c.req.query('brand') }),
      ...(c.req.query('brandId') === undefined ? {} : { brandId: c.req.query('brandId') }),
    });
    const list = await audited(
      c,
      'list_external_posts',
      null,
      () => listExternalPosts(db, organisationId, query),
      (done) => `${done.length}`,
    );
    return c.json({ externalPosts: list });
  });

  // Nothing else is under /import. Answering here keeps an unknown path from reaching the
  // session-guarded routes behind this router.
  router.all('*', (c) =>
    c.json({ error: { code: 'not_found', message: 'No such API route.' } }, 404),
  );

  return router;
}
