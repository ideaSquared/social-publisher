import { eq } from 'drizzle-orm';
import { formatAccountName, isPlatformUrl } from '@sp/contracts';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { markConnectionNeedsAttention } from '../meta/connections.js';
import { GraphError, classifyGraphError, isObjectGone } from '../meta/graph.js';
import type { FetchLike, GraphClient } from '../meta/graph.js';
import { decryptToken } from '../meta/token-crypto.js';
import {
  facebookReelExists,
  publishFacebookReel,
  recoverFacebookReel,
  removeFacebookReel,
} from './meta-video.js';
import type { ReelDeps } from './meta-video.js';
import type {
  Checkpoint,
  ExistsOutcome,
  PostReference,
  PublishOutcome,
  PublishRequest,
  PublishVideo,
  RecoveryOutcome,
  RemoveOutcome,
  SocialProvider,
} from './provider.js';

const { socialAccounts, metaConnections } = schema;

export interface FacebookProviderOptions {
  readonly db: Database;
  /** Undefined when the app secret is not set. Publishing then fails as "not connected". */
  readonly appSecret: string | undefined;
  readonly graph: GraphClient;
  readonly logger: Logger;
  readonly now?: () => Date;
  /** Waits before the second look at the Page's posts. Replaced in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly lookAgainAfterMs?: number;
  /** For reels: the upload request to `rupload.facebook.com`. Defaults to `fetch`. */
  readonly fetch?: FetchLike;
  readonly pollIntervalMs?: number;
  readonly maxPolls?: number;
  /** The wait the engine is asked to make between checks of a reel being processed. */
  readonly reelRetryAfterMs?: number;
  /** Meta's page gives `finish` and `complete` for the same step (UNVERIFIED): see meta-video.ts. */
  readonly finishPhase?: 'finish' | 'complete';
}

/** How far before the attempt began a post may be dated and still count as this attempt's. */
const CLOCK_SLACK_MS = 2 * 60 * 1000;
/**
 * The most photos the app attaches to one Facebook post. Facebook's own limit is not stated in
 * Meta's reference (UNVERIFIED); this keeps to the app's limit for any post.
 */
const FACEBOOK_MAX_PHOTOS = 10;
const FACEBOOK_ORIGIN = 'https://www.facebook.com';
const REAUTH_HINT =
  'Add pages_manage_posts, pages_read_engagement and pages_show_list to the Meta login configuration, then reconnect on the Meta accounts page.';

interface Credentials {
  /** The organisation's login token. */
  readonly loginToken: string;
  readonly pageId: string;
  readonly connectionId: string;
}

/** What publishing uses: a Page access token when Meta gave one, otherwise the login token. */
interface Access extends Credentials {
  readonly token: string;
  readonly accountId: string;
}

type Failure = Extract<PublishOutcome, { kind: 'retry' | 'rejected' | 'not_connected' }>;

type Verdict =
  | { readonly kind: 'published'; readonly externalPostId: string; readonly permalink?: string }
  | { readonly kind: 'not_published' }
  | { readonly kind: 'unknown' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function text(body: unknown, key: string): string | undefined {
  const value = isRecord(body) ? body[key] : undefined;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** A failure to get credentials or a token, as the outcome of a deletion. */
function asRemoval(failure: Failure): RemoveOutcome {
  return failure.kind === 'rejected' ? { kind: 'failed', message: failure.message } : failure;
}

const isFailure = (value: unknown): value is Failure =>
  isRecord(value) && typeof value['kind'] === 'string';

/** Meta writes times as "2026-12-14T10:00:00+0000". Not every runtime parses the missing colon. */
function parseMetaTime(value: string): number {
  return Date.parse(value.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
}

/** A permalink only if it is an https address on facebook.com. A relative one is completed. */
function permalinkFrom(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const full = value.startsWith('/') ? `${FACEBOOK_ORIGIN}${value}` : value;
  return isPlatformUrl('facebook', full) ? full : undefined;
}

/**
 * Publishes to a Facebook Page through Meta's Graph API.
 *
 * Steps:
 *   1. find the account's login and decrypt its token
 *   2. ask Meta for the Page's own access token (`GET /<page>?fields=access_token`). It is
 *      used for this attempt only and never stored. If Meta does not return one, the login
 *      token is used instead. Both are unverified: see docs/setup/meta-app.md
 *   3. checkpoint "publishing", then make the one call that makes the post public: `/photos`
 *      with the image address and caption, or `/feed` with the text
 *   4. read the post's permalink
 *
 * Two or more images make a multi-photo post: each photo is first uploaded unpublished
 * (`POST /<page>/photos` with `published=false`), its ID saved in the checkpoint, and then one
 * `POST /<page>/feed` with `attached_media[n]={"media_fbid":"<id>"}` makes the post public. A
 * retry reuses the saved photo IDs while Facebook still has them. Deleting such a post deletes
 * the post, then the photos recorded for it, see `remove`.
 *
 * Before step 3 nothing is public, so every failure is safe to try again. After it starts, an
 * unclear failure is settled by asking the Page for its published posts and matching on text and
 * time, never by sending again. There is no idempotency key, so when the answer cannot be
 * read from the Page's posts, the result is "uncertain".
 */
export function createFacebookProvider(options: FacebookProviderOptions): SocialProvider {
  const { db, graph, logger } = options;
  const now = (): Date => options.now?.() ?? new Date();
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const lookAgainAfterMs = options.lookAgainAfterMs ?? 5000;

  function needsReconnect(connectionId: string | null, message: string): Failure {
    if (connectionId !== null) markConnectionNeedsAttention(db, connectionId, now());
    return { kind: 'not_connected', message };
  }

  /**
   * A missing permission affects Facebook only. The login still works for Instagram, so only
   * this account is marked as needing a new login, not the whole connection.
   */
  function needsPermission(accountId: string, message: string): Failure {
    db.update(socialAccounts)
      .set({ connectionStatus: 'needs_attention', updatedAt: now() })
      .where(eq(socialAccounts.id, accountId))
      .run();
    return { kind: 'not_connected', message };
  }

  async function credentials(
    request: Pick<PublishRequest, 'account'>,
  ): Promise<Credentials | Failure> {
    const row = db
      .select({
        pageId: socialAccounts.platformAccountId,
        connectionId: socialAccounts.metaConnectionId,
        status: socialAccounts.connectionStatus,
        ciphertext: metaConnections.tokenCiphertext,
        expiresAt: metaConnections.expiresAt,
      })
      .from(socialAccounts)
      .leftJoin(metaConnections, eq(metaConnections.id, socialAccounts.metaConnectionId))
      .where(eq(socialAccounts.id, request.account.id))
      .get();
    const name = formatAccountName(request.account.platform, request.account.handle);
    if (
      row === undefined ||
      row.pageId === null ||
      row.connectionId === null ||
      row.ciphertext === null ||
      row.status === 'not_connected'
    ) {
      return {
        kind: 'not_connected',
        message: `${name} is not connected to a Facebook Page. Connect it on the Meta accounts page.`,
      };
    }
    if (options.appSecret === undefined || options.appSecret === '') {
      return {
        kind: 'not_connected',
        message: 'The Meta app secret is not configured, so nothing can be published to Facebook.',
      };
    }
    if (row.status === 'needs_attention') {
      return {
        kind: 'not_connected',
        message: `The Facebook connection for ${name} needs to be made again. ${REAUTH_HINT}`,
      };
    }
    if (row.expiresAt !== null && row.expiresAt.getTime() <= now().getTime()) {
      return needsReconnect(
        row.connectionId,
        `The Meta connection for ${name} has expired. Connect it again on the Meta accounts page.`,
      );
    }
    try {
      const loginToken = await decryptToken(row.ciphertext, options.appSecret, row.connectionId);
      return { loginToken, pageId: row.pageId, connectionId: row.connectionId };
    } catch {
      return needsReconnect(
        row.connectionId,
        `The stored Meta login for ${name} could not be read. This happens after the Meta app secret changes. Connect it again.`,
      );
    }
  }

  /** Turns an error into an outcome. Only call this for a call that cannot have published. */
  function failureFor(error: unknown, creds: Credentials, accountId: string): Failure {
    if (!(error instanceof GraphError)) {
      return { kind: 'retry', message: 'An unexpected error stopped the post to Facebook.' };
    }
    const reason = error.userMessage ?? error.message;
    switch (classifyGraphError(error)) {
      case 'token':
        return needsReconnect(
          creds.connectionId,
          'Facebook no longer accepts this connection: it has expired or been revoked. Connect it again on the Meta accounts page.',
        );
      case 'permission':
        return needsPermission(
          accountId,
          `Facebook has not given this app permission to post to the Page (${reason}). ${REAUTH_HINT}`,
        );
      case 'rate_limit':
        return {
          kind: 'retry',
          message: `Facebook is limiting requests from this app. It will be tried again later. Meta said: ${reason}`,
        };
      case 'transient':
        return {
          kind: 'retry',
          message: `Facebook had a temporary problem or could not be reached. It will be tried again later. Details: ${reason}`,
        };
      case 'rejected':
        return { kind: 'rejected', message: `Facebook refused this post: ${reason}` };
    }
  }

  /**
   * The token to post with. Meta's documentation says most Page calls need the Page's own
   * token, which `GET /<page>?fields=access_token` returns for a login that can manage the
   * Page. Whether this app's login can do that is unverified, so when no token comes back,
   * or the question is refused for a reason other than the login, the login token is used.
   * Nothing is kept: every attempt asks again.
   */
  async function accessFor(creds: Credentials, accountId: string): Promise<Access | Failure> {
    try {
      const body = await graph.get(creds.pageId, { fields: 'access_token' }, creds.loginToken);
      const pageToken = text(body, 'access_token');
      if (pageToken !== undefined) return { ...creds, token: pageToken, accountId };
      logger.warn('Meta returned no Page access token, using the login token', {
        accountId,
      });
    } catch (error) {
      if (error instanceof GraphError) {
        const kind = classifyGraphError(error);
        if (kind === 'token' || kind === 'rate_limit' || kind === 'transient') {
          return failureFor(error, creds, accountId);
        }
        logger.warn('Could not get a Page access token, using the login token', {
          accountId,
          code: error.code,
        });
      } else {
        throw error;
      }
    }
    return { ...creds, token: creds.loginToken, accountId };
  }

  function reelDeps(): ReelDeps {
    return {
      graph,
      fetch: options.fetch ?? ((input, init) => fetch(input, init)),
      now,
      sleep,
      ...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs }),
      ...(options.maxPolls === undefined ? {} : { maxPolls: options.maxPolls }),
      ...(options.reelRetryAfterMs === undefined ? {} : { retryAfterMs: options.reelRetryAfterMs }),
      ...(options.finishPhase === undefined ? {} : { facebookFinishPhase: options.finishPhase }),
    };
  }

  /** A video is sent as a Page reel: see `meta-video.ts` for the steps and what each saves. */
  async function publishReel(
    request: PublishRequest,
    creds: Credentials,
    video: PublishVideo,
  ): Promise<PublishOutcome> {
    if (!video.publiclyReachable) {
      return {
        kind: 'rejected',
        message:
          'The site address (PUBLIC_ORIGIN) is not set to an https address, so Facebook cannot be told where to fetch the video.',
      };
    }
    const access = await accessFor(creds, request.account.id);
    if (isFailure(access)) return access;
    const outcome = await publishFacebookReel(
      reelDeps(),
      { token: access.token, pageId: creds.pageId },
      {
        variantId: request.variantId,
        caption: request.caption,
        videoUrl: video.url,
        // Facebook takes no cover address for a reel: the first frame is used (UNVERIFIED that
        // none can be given; meta-app.md).
        checkpoint: request.checkpoint,
        saveCheckpoint: request.saveCheckpoint,
      },
    );
    if (outcome.kind === 'not_connected') {
      return outcome.reason === 'token'
        ? needsReconnect(creds.connectionId, outcome.message)
        : needsPermission(request.account.id, outcome.message);
    }
    return outcome;
  }

  /** Looks through the Page's recent posts for the one an unclear attempt may have made. */
  async function look(
    access: Access,
    caption: string,
    hasImage: boolean,
    startedAtMs: number,
  ): Promise<Verdict> {
    let body: unknown;
    try {
      body = await graph.get(
        `${access.pageId}/published_posts`,
        { fields: 'id,message,created_time,permalink_url', limit: '25' },
        access.token,
      );
    } catch {
      return { kind: 'unknown' };
    }
    if (!isRecord(body) || !Array.isArray(body['data'])) return { kind: 'unknown' };
    const wanted = caption.trim();
    const matches: Array<{ id: string; permalink: string | undefined; at: number }> = [];
    let otherSinceStart = 0;
    for (const row of body['data'] as unknown[]) {
      const id = text(row, 'id');
      const stamp = text(row, 'created_time');
      if (id === undefined || stamp === undefined) continue;
      const at = parseMetaTime(stamp);
      if (!Number.isFinite(at) || at < startedAtMs - CLOCK_SLACK_MS) continue;
      if ((text(row, 'message') ?? '').trim() === wanted && wanted !== '') {
        matches.push({ id, permalink: permalinkFrom(text(row, 'permalink_url')), at });
      } else {
        otherSinceStart += 1;
      }
    }
    if (matches.length > 0) {
      const best = matches.reduce((a, b) => (b.at > a.at ? b : a));
      return {
        kind: 'published',
        externalPostId: best.id,
        ...(best.permalink === undefined ? {} : { permalink: best.permalink }),
      };
    }
    if (otherSinceStart === 0) return { kind: 'not_published' };
    // Posts made since the attempt began that do not match on text. For a text post that
    // means ours is not there. For a photo post, Meta may show the caption differently (or
    // not at all), so one of them could be ours, and nothing can tell. An empty caption has
    // no text to match on either.
    return hasImage || wanted === '' ? { kind: 'unknown' } : { kind: 'not_published' };
  }

  /** Asks the Page whether an attempt published, looking twice before saying it did not. */
  async function verify(
    access: Access,
    caption: string,
    hasImage: boolean,
    startedAtMs: number,
  ): Promise<Verdict> {
    let verdict = await look(access, caption, hasImage, startedAtMs);
    if (verdict.kind === 'not_published') {
      // Meta may still be finishing a request that got no answer, and its listing may lag.
      await sleep(lookAgainAfterMs);
      verdict = await look(access, caption, hasImage, startedAtMs);
    }
    return verdict;
  }

  async function permalinkOf(access: Access, postId: string): Promise<string> {
    try {
      const body = await graph.get(postId, { fields: 'permalink_url' }, access.token);
      const found = permalinkFrom(text(body, 'permalink_url'));
      if (found !== undefined) return found;
    } catch {
      // The post is live; its address is a convenience.
    }
    return `${FACEBOOK_ORIGIN}/${postId}`;
  }

  /** Why a post could not be looked up or deleted, in words for the person using the app. */
  function removalProblem(error: unknown, creds: Credentials, accountId: string): RemoveOutcome {
    if (!(error instanceof GraphError)) {
      return { kind: 'retry', message: 'An unexpected error stopped the request to Facebook.' };
    }
    const reason = error.userMessage ?? error.message;
    switch (classifyGraphError(error)) {
      case 'token':
        return asRemoval(
          needsReconnect(
            creds.connectionId,
            'Facebook no longer accepts this connection: it has expired or been revoked. Connect it again on the Meta accounts page.',
          ),
        );
      case 'permission':
        return asRemoval(
          needsPermission(
            accountId,
            `Facebook has not given this app permission to delete posts on the Page (${reason}). ${REAUTH_HINT}`,
          ),
        );
      case 'rate_limit':
        return {
          kind: 'retry',
          message: `Facebook is limiting requests from this app. Try again later. Meta said: ${reason}`,
        };
      case 'transient':
        return {
          kind: 'retry',
          message: `Facebook had a temporary problem or could not be reached. Try again later. Details: ${reason}`,
        };
      case 'rejected':
        return { kind: 'failed', message: `Facebook refused to delete this post: ${reason}` };
    }
  }

  /** Reads `GET /<post>?fields=id`. A deleted post answers error 100, subcode 33. */
  async function lookUp(access: Access, externalPostId: string): Promise<ExistsOutcome> {
    try {
      await graph.get(externalPostId, { fields: 'id' }, access.token);
      return { kind: 'exists' };
    } catch (error) {
      if (isObjectGone(error)) return { kind: 'gone' };
      // Facebook also answers a deleted post with error 10 ("Object does not exist, cannot be
      // loaded due to missing permission..."), the same code as a missing permission. Seen on a
      // real Page in December 2026. Reading the Page itself with the same token tells the two
      // apart: if that works, the permissions are there and the post is gone.
      if (
        error instanceof GraphError &&
        classifyGraphError(error) === 'permission' &&
        (await pageStillReadable(access))
      ) {
        return { kind: 'gone' };
      }
      const problem = removalProblem(error, access, access.accountId);
      return {
        kind: 'unknown',
        message:
          'message' in problem
            ? problem.message
            : 'Facebook could not be asked whether the post is still there.',
      };
    }
  }

  /** True when the Page can be read with this token, so its permissions are in place. */
  async function pageStillReadable(access: Access): Promise<boolean> {
    try {
      await graph.get(access.pageId, { fields: 'id' }, access.token);
      return true;
    } catch {
      return false;
    }
  }

  /** True when a photo uploaded earlier is still there to attach. */
  async function photoStillThere(access: Access, photoId: string): Promise<boolean> {
    try {
      await graph.get(photoId, { fields: 'id' }, access.token);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Uploads each image as an unpublished photo and returns their IDs in order. Photos recorded
   * by an earlier attempt for the same images are reused while Facebook still has them. Nothing
   * is public until the feed post, so a failure here is a retry that keeps what was uploaded.
   */
  async function uploadPhotos(
    request: PublishRequest,
    access: Access,
    creds: Credentials,
    startedAt: string,
  ): Promise<string[] | PublishOutcome> {
    const mediaKey = request.images.map((image) => image.id).join(',');
    const earlier = request.checkpoint;
    const recorded =
      earlier !== null && earlier['mediaKey'] === mediaKey
        ? (earlier['photos'] ?? '').split(',').filter(Boolean)
        : [];
    const photoIds: string[] = [];
    for (const id of recorded.slice(0, request.images.length)) {
      if (!(await photoStillThere(access, id))) break;
      photoIds.push(id);
    }
    const state = (stage: string): Checkpoint => ({
      stage,
      startedAt,
      kind: 'multi',
      mediaKey,
      photos: photoIds.join(','),
    });
    try {
      for (let index = photoIds.length; index < request.images.length; index += 1) {
        const image = request.images[index];
        if (image === undefined) break;
        await request.saveCheckpoint(state('uploading'));
        const result = await graph.post(
          `${creds.pageId}/photos`,
          { url: image.url, published: 'false' },
          access.token,
        );
        const id = text(result, 'id');
        if (id === undefined) {
          return {
            kind: 'retry',
            message: 'Facebook did not return an ID for an uploaded photo.',
            keepCheckpoint: state('uploading'),
          };
        }
        photoIds.push(id);
        await request.saveCheckpoint(state('uploading'));
      }
    } catch (error) {
      const failure = failureFor(error, creds, request.account.id);
      return failure.kind === 'retry'
        ? { ...failure, keepCheckpoint: state('uploading') }
        : failure;
    }
    return photoIds;
  }

  /**
   * After a post is deleted, deletes the photos uploaded for it. Facebook may keep them in the
   * Page's photos otherwise (UNVERIFIED). Best effort: a photo that is already gone, or that
   * cannot be deleted, is only logged, because the post itself is already removed.
   */
  async function deleteLeftoverPhotos(
    access: Access,
    checkpoint: Checkpoint | null | undefined,
  ): Promise<void> {
    if (checkpoint?.['kind'] !== 'multi') return;
    for (const photoId of (checkpoint['photos'] ?? '').split(',').filter(Boolean)) {
      try {
        await graph.delete(photoId, {}, access.token);
      } catch (error) {
        if (!isObjectGone(error)) {
          logger.warn('A photo of a deleted Facebook post could not be deleted', { photoId });
        }
      }
    }
  }

  return {
    platform: 'facebook',

    async exists(request: PostReference): Promise<ExistsOutcome> {
      const creds = await credentials(request);
      if (isFailure(creds)) return { kind: 'unknown', message: creds.message };
      const access = await accessFor(creds, request.account.id);
      if (isFailure(access)) return { kind: 'unknown', message: access.message };
      if (request.checkpoint?.['kind'] === 'reel') {
        return facebookReelExists(
          reelDeps(),
          { token: access.token, pageId: creds.pageId },
          request.externalPostId,
        );
      }
      return lookUp(access, request.externalPostId);
    },

    async remove(request: PostReference): Promise<RemoveOutcome> {
      const creds = await credentials(request);
      if (isFailure(creds)) return asRemoval(creds);
      const access = await accessFor(creds, request.account.id);
      if (isFailure(access)) return asRemoval(access);
      if (request.checkpoint?.['kind'] === 'reel') {
        const removed = await removeFacebookReel(
          reelDeps(),
          { token: access.token, pageId: creds.pageId },
          request.externalPostId,
        );
        if (removed.kind !== 'not_connected') return removed;
        return removed.reason === 'token'
          ? asRemoval(needsReconnect(creds.connectionId, removed.message))
          : asRemoval(needsPermission(request.account.id, removed.message));
      }
      try {
        // For a photo post the stored ID is the feed post's (`post_id`), the one Facebook shows.
        // Deleting a photo post by that ID is UNVERIFIED: see docs/setup/meta-app.md.
        const result = await graph.delete(request.externalPostId, {}, access.token);
        const success = isRecord(result) ? result['success'] : undefined;
        if (success === false) {
          return { kind: 'failed', message: 'Facebook did not delete the post.' };
        }
        await deleteLeftoverPhotos(access, request.checkpoint);
        return { kind: 'removed' };
      } catch (error) {
        if (isObjectGone(error)) {
          await deleteLeftoverPhotos(access, request.checkpoint);
          return { kind: 'already_gone' };
        }
        if (error instanceof GraphError && error.kind !== 'api') {
          // No answer. The delete may have gone through, so ask before saying anything.
          const seen = await lookUp(access, request.externalPostId);
          if (seen.kind === 'gone') {
            await deleteLeftoverPhotos(access, request.checkpoint);
            return { kind: 'removed' };
          }
          return {
            kind: 'retry',
            message:
              'Contact with Facebook was lost while deleting. Check whether the post is still on the Page, then try again.',
          };
        }
        return removalProblem(error, access, request.account.id);
      }
    },

    async publish(request: PublishRequest): Promise<PublishOutcome> {
      const creds = await credentials(request);
      if (isFailure(creds)) return creds;
      if (request.video !== null) return publishReel(request, creds, request.video);
      if (request.images.length === 0 && request.caption.trim() === '') {
        return { kind: 'rejected', message: 'This post has no text and no image.' };
      }
      if (request.images.length > FACEBOOK_MAX_PHOTOS) {
        return {
          kind: 'rejected',
          message: `This post has ${request.images.length} images. The app sends at most ${FACEBOOK_MAX_PHOTOS} photos in one Facebook post.`,
        };
      }
      if (request.images.some((image) => !image.publiclyReachable)) {
        return {
          kind: 'rejected',
          message:
            'The site address (PUBLIC_ORIGIN) is not set to an https address, so Facebook cannot be told where to fetch the image.',
        };
      }
      const access = await accessFor(creds, request.account.id);
      if (isFailure(access)) return access;

      const startedAt = String(now().getTime());
      const withImage = request.images.length > 0;
      const several = request.images.length >= 2;
      let photoIds: string[] = [];
      let mediaKey = '';
      if (several) {
        const uploaded = await uploadPhotos(request, access, creds, startedAt);
        if (!Array.isArray(uploaded)) return uploaded;
        photoIds = uploaded;
        mediaKey = request.images.map((image) => image.id).join(',');
      }
      const uploadedState = (): Checkpoint => ({
        stage: 'uploaded',
        startedAt,
        kind: 'multi',
        mediaKey,
        photos: photoIds.join(','),
      });
      let postId: string;
      try {
        // After this checkpoint, the next call may make the post public.
        await request.saveCheckpoint({
          stage: 'publishing',
          startedAt,
          kind: several ? 'multi' : withImage ? 'photo' : 'feed',
          ...(several ? { mediaKey, photos: photoIds.join(',') } : {}),
        });
        let result: unknown;
        if (several) {
          const attached: Record<string, string> = {};
          photoIds.forEach((photoId, index) => {
            attached[`attached_media[${index}]`] = JSON.stringify({ media_fbid: photoId });
          });
          result = await graph.post(
            `${creds.pageId}/feed`,
            { message: request.caption, ...attached },
            access.token,
          );
        } else if (request.image === null) {
          result = await graph.post(
            `${creds.pageId}/feed`,
            { message: request.caption },
            access.token,
          );
        } else {
          result = await graph.post(
            `${creds.pageId}/photos`,
            { url: request.image.url, caption: request.caption },
            access.token,
          );
        }
        // A photo returns both `id` (the photo) and `post_id` (the feed post). The post is what is shown.
        // A feed post returns `id`, which is the post.
        const id = text(result, 'post_id') ?? text(result, 'id');
        if (id === undefined) {
          throw new GraphError('network', 'Facebook did not confirm the post.');
        }
        postId = id;
      } catch (error) {
        const definite =
          error instanceof GraphError &&
          error.kind === 'api' &&
          classifyGraphError(error) !== 'transient';
        // A refusal Meta gave in so many words means nothing was published.
        if (definite || !(error instanceof GraphError)) {
          const failure = failureFor(error, creds, request.account.id);
          return several && failure.kind === 'retry'
            ? { ...failure, keepCheckpoint: uploadedState() }
            : failure;
        }
        // The request may have gone through. Ask Facebook instead of guessing.
        logger.warn('Facebook publish result unclear, checking', { variantId: request.variantId });
        const verdict = await verify(access, request.caption, withImage, Number(startedAt));
        if (verdict.kind === 'published') return verdict;
        if (verdict.kind === 'not_published') {
          return {
            kind: 'retry',
            message: 'Facebook did not publish the post. It will be tried again.',
            ...(several ? { keepCheckpoint: uploadedState() } : {}),
          };
        }
        return {
          kind: 'uncertain',
          message:
            'Contact with Facebook was lost while publishing, and it could not be checked whether the post went out.',
        };
      }
      return {
        kind: 'published',
        externalPostId: postId,
        permalink: await permalinkOf(access, postId),
      };
    },

    async recover(request): Promise<RecoveryOutcome> {
      const checkpoint = request.checkpoint;
      // Nothing was recorded: nothing had been sent to Facebook.
      if (checkpoint === null) return { kind: 'not_published' };
      if (checkpoint['kind'] === 'reel') {
        const creds = await credentials(request);
        if (isFailure(creds)) {
          return {
            kind: 'uncertain',
            message:
              'Facebook could not be asked what happened, because the connection is not usable.',
          };
        }
        const access = await accessFor(creds, request.account.id);
        if (isFailure(access)) {
          return { kind: 'uncertain', message: 'Facebook could not be asked what happened.' };
        }
        return recoverFacebookReel(
          reelDeps(),
          { token: access.token, pageId: creds.pageId },
          { checkpoint },
        );
      }
      const startedAt = Number(checkpoint['startedAt']);
      // Photos uploaded unpublished, nothing public yet.
      if (checkpoint['stage'] === 'uploading' || checkpoint['stage'] === 'uploaded') {
        return { kind: 'not_published' };
      }
      if (checkpoint['stage'] !== 'publishing' || !Number.isFinite(startedAt)) {
        return {
          kind: 'uncertain',
          message: 'The record of what was sent to Facebook is unreadable.',
        };
      }
      const creds = await credentials(request);
      if (isFailure(creds)) {
        return {
          kind: 'uncertain',
          message:
            'Facebook could not be asked what happened, because the connection is not usable.',
        };
      }
      const access = await accessFor(creds, request.account.id);
      if (isFailure(access)) {
        return { kind: 'uncertain', message: 'Facebook could not be asked what happened.' };
      }
      const verdict = await verify(
        access,
        request.caption,
        checkpoint['kind'] === 'photo' || checkpoint['kind'] === 'multi',
        startedAt,
      );
      if (verdict.kind === 'unknown') {
        return { kind: 'uncertain', message: 'Facebook could not be asked what happened.' };
      }
      return verdict;
    },
  };
}
