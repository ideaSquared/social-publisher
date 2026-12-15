import { isPlatformUrl } from '@sp/contracts';
import { GraphError, classifyGraphError, isObjectGone } from '../meta/graph.js';
import type { FetchLike, GraphClient } from '../meta/graph.js';
import type {
  Checkpoint,
  ExistsOutcome,
  PublishOutcome,
  RecoveryOutcome,
  RemoveOutcome,
} from './provider.js';

/**
 * Publishing a video to Instagram and Facebook as reels, as plain functions.
 *
 * They are not registered in any provider yet. A provider finds the account's token and calls
 * these, passing the Graph client, the token, the public address of the video, the caption, and
 * the same `saveCheckpoint` / checkpoint pair the other providers use. See
 * docs/video-wiring-notes.md for what the wiring has to do.
 *
 * The same safety rules as the image providers apply:
 * - a checkpoint is saved before every step that can make the post public;
 * - processing a video can take longer than one scheduler tick, so processing is checked for a
 *   short while and then the function returns `in_progress`. Calling it again with the saved
 *   checkpoint carries on from where it stopped and never starts again;
 * - an unclear publish is settled by asking the platform, never by sending again, and the
 *   answer is `uncertain` only when the platform cannot be asked.
 */

/** The login is no good: `token`, or the app lacks a permission: `permission`. */
export type ReelNotConnected = Extract<PublishOutcome, { kind: 'not_connected' }> & {
  readonly reason: 'token' | 'permission';
};

export type ReelPublishOutcome =
  Exclude<PublishOutcome, { kind: 'not_connected' }> | ReelNotConnected;

type ReelInProgress = Extract<PublishOutcome, { kind: 'in_progress' }>;

export type ReelRemoveOutcome =
  | Exclude<RemoveOutcome, { kind: 'not_connected' }>
  | (Extract<RemoveOutcome, { kind: 'not_connected' }> & {
      readonly reason: 'token' | 'permission';
    });

export interface ReelDeps {
  readonly graph: GraphClient;
  /** Used for the upload to `rupload.facebook.com`, which is not the Graph API. */
  readonly fetch: FetchLike;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  /** The wait between two checks of processing, within one call. Default 5 seconds. */
  readonly pollIntervalMs?: number;
  /** Checks of processing within one call before it returns `in_progress`. Default 5. */
  readonly maxPolls?: number;
  /** Meta's advice is to check about once a minute. Default 60 seconds. */
  readonly retryAfterMs?: number;
  /** The timeout of the upload request to rupload.facebook.com. Default 60 seconds. */
  readonly uploadTimeoutMs?: number;
  /**
   * The `upload_phase` that publishes a Facebook reel. Meta's page lists `finish` as the value
   * but its text says `complete` in one place (UNVERIFIED), so it can be changed in one place.
   */
  readonly facebookFinishPhase?: 'finish' | 'complete';
}

export interface ReelRequest {
  /** Identifies the variant. Used in messages only. */
  readonly variantId: string;
  readonly caption: string;
  /** The full https address Meta fetches the video from. */
  readonly videoUrl: string;
  /** The full https address of the cover image, if there is one. */
  readonly coverUrl?: string | undefined;
  /** What an earlier call saved, or null on a first attempt. */
  readonly checkpoint: Checkpoint | null;
  readonly saveCheckpoint: (checkpoint: Checkpoint) => Promise<void>;
}

const CLOCK_SLACK_MS = 2 * 60 * 1000;
const RUPLOAD_HOST = 'rupload.facebook.com';
const FACEBOOK_ORIGIN = 'https://www.facebook.com';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function text(body: unknown, key: string): string | undefined {
  const value = isRecord(body) ? body[key] : undefined;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function child(body: unknown, key: string): Record<string, unknown> | undefined {
  const value = isRecord(body) ? body[key] : undefined;
  return isRecord(value) ? value : undefined;
}

function settings(deps: ReelDeps) {
  return {
    now: (): Date => deps.now?.() ?? new Date(),
    sleep:
      deps.sleep ??
      ((ms: number): Promise<void> => new Promise<void>((done) => setTimeout(done, ms))),
    pollIntervalMs: deps.pollIntervalMs ?? 5000,
    maxPolls: deps.maxPolls ?? 5,
    retryAfterMs: deps.retryAfterMs ?? 60_000,
    uploadTimeoutMs: deps.uploadTimeoutMs ?? 60_000,
  };
}

type Platform = 'Instagram' | 'Facebook';

type Failure = Exclude<ReelPublishOutcome, { kind: 'published' | 'uncertain' | 'in_progress' }>;

const REAUTH: Record<Platform, string> = {
  Instagram: 'Connect it again and allow every permission requested.',
  Facebook:
    'Add pages_manage_posts, pages_read_engagement and pages_show_list to the Meta login configuration, then reconnect on the Meta accounts page.',
};

/** Turns an error from a call that cannot have published into an outcome. */
export function reelFailureFor(error: unknown, platform: Platform): Failure {
  if (!(error instanceof GraphError)) {
    return {
      kind: 'retry',
      message: `An unexpected error stopped the video upload to ${platform}.`,
    };
  }
  const reason = error.userMessage ?? error.message;
  switch (classifyGraphError(error)) {
    case 'token':
      return {
        kind: 'not_connected',
        reason: 'token',
        message: `${platform} no longer accepts this connection: it has expired or been revoked. Connect the account again.`,
      };
    case 'permission':
      return {
        kind: 'not_connected',
        reason: 'permission',
        message: `${platform} has not given this app permission to publish videos to the account (${reason}). ${REAUTH[platform]}`,
      };
    case 'rate_limit':
      return {
        kind: 'retry',
        message: `${platform} is limiting requests from this app. It will be tried again later. Meta said: ${reason}`,
      };
    case 'transient':
      return {
        kind: 'retry',
        message: `${platform} had a temporary problem or could not be reached. It will be tried again later. Details: ${reason}`,
      };
    case 'rejected':
      return { kind: 'rejected', message: `${platform} refused this video: ${reason}` };
  }
}

/** True when a Graph error means the request itself was refused, so nothing was published. */
function isDefiniteRefusal(error: unknown): boolean {
  return (
    error instanceof GraphError && error.kind === 'api' && classifyGraphError(error) !== 'transient'
  );
}

function startedAtOf(checkpoint: Checkpoint | null, fallback: number): number {
  const value = Number(checkpoint?.['startedAt']);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// ======================================================================
// Instagram
// ======================================================================

export interface InstagramReelAccess {
  readonly token: string;
  readonly instagramUserId: string;
}

export interface InstagramReelRequest extends ReelRequest {
  /** Whether the reel also shows in the feed. Default true. */
  readonly shareToFeed?: boolean;
}

type IgVerdict =
  | { readonly kind: 'published'; readonly externalPostId: string; readonly permalink?: string }
  | { readonly kind: 'not_published' }
  | { readonly kind: 'unknown' };

async function findPublishedReel(
  deps: ReelDeps,
  access: InstagramReelAccess,
  caption: string,
  startedAtMs: number,
): Promise<{ id: string; permalink: string | undefined } | undefined> {
  const body = await deps.graph.get(
    `${access.instagramUserId}/media`,
    { fields: 'id,caption,permalink,timestamp,media_product_type', limit: '25' },
    access.token,
  );
  const rows = isRecord(body) && Array.isArray(body['data']) ? (body['data'] as unknown[]) : [];
  let best: { id: string; permalink: string | undefined; at: number } | undefined;
  for (const row of rows) {
    const id = text(row, 'id');
    const stamp = text(row, 'timestamp');
    if (id === undefined || stamp === undefined) continue;
    const at = Date.parse(stamp);
    if (!Number.isFinite(at) || at < startedAtMs - CLOCK_SLACK_MS) continue;
    if ((text(row, 'caption') ?? '').trim() !== caption.trim()) continue;
    if (best === undefined || at > best.at) best = { id, permalink: text(row, 'permalink'), at };
  }
  return best === undefined ? undefined : { id: best.id, permalink: best.permalink };
}

/** Asks Instagram whether a container was published. */
async function verifyInstagram(
  deps: ReelDeps,
  access: InstagramReelAccess,
  containerId: string,
  caption: string,
  startedAtMs: number,
): Promise<IgVerdict> {
  const found = async (): Promise<IgVerdict | undefined> => {
    try {
      const post = await findPublishedReel(deps, access, caption, startedAtMs);
      if (post !== undefined) {
        return {
          kind: 'published',
          externalPostId: post.id,
          ...(post.permalink === undefined ? {} : { permalink: post.permalink }),
        };
      }
    } catch {
      // Nothing could be learned from the account's posts.
    }
    return undefined;
  };
  try {
    const body = await deps.graph.get(containerId, { fields: 'status_code' }, access.token);
    if (text(body, 'status_code') !== 'PUBLISHED') return { kind: 'not_published' };
  } catch {
    return (await found()) ?? { kind: 'unknown' };
  }
  // Published, but the post's own ID is a separate question. The container ID stands in if the
  // account's posts cannot be read.
  return (await found()) ?? { kind: 'published', externalPostId: containerId };
}

async function instagramQuotaFull(deps: ReelDeps, access: InstagramReelAccess): Promise<boolean> {
  const body = await deps.graph.get(
    `${access.instagramUserId}/content_publishing_limit`,
    { fields: 'config,quota_usage' },
    access.token,
  );
  const entry =
    isRecord(body) && Array.isArray(body['data']) ? (body['data'] as unknown[])[0] : undefined;
  if (!isRecord(entry)) return false;
  const used = entry['quota_usage'];
  const total = child(entry, 'config')?.['quota_total'];
  return typeof used === 'number' && typeof total === 'number' && used >= total;
}

/**
 * Publishes a reel to Instagram.
 *
 *   1. check the daily limit
 *   2. checkpoint "creating", then `POST /<ig>/media` with `media_type=REELS` and the video address
 *   3. checkpoint the container ID, then check `status_code` until `FINISHED`. If it is still
 *      `IN_PROGRESS` after a few checks, return `in_progress`: a later call carries on at this step
 *   4. checkpoint "publishing", then `POST /<ig>/media_publish`
 *   5. read the permalink
 *
 * Nothing is public before step 4, so every failure before it is safe to try again.
 */
export async function publishInstagramReel(
  deps: ReelDeps,
  access: InstagramReelAccess,
  request: InstagramReelRequest,
): Promise<ReelPublishOutcome> {
  const { now, sleep, pollIntervalMs, maxPolls, retryAfterMs } = settings(deps);
  const checkpoint = request.checkpoint;
  const stage = checkpoint?.['stage'];
  let startedAt = startedAtOf(checkpoint, now().getTime());
  let containerId = checkpoint?.['containerId'];

  // An earlier call got as far as publishing: ask before doing anything else.
  if (stage === 'publishing' && containerId !== undefined) {
    const verdict = await verifyInstagram(deps, access, containerId, request.caption, startedAt);
    if (verdict.kind === 'published') return verdict;
    if (verdict.kind === 'unknown') {
      return {
        kind: 'uncertain',
        message:
          'Contact with Instagram was lost while publishing, and it could not be checked whether the reel went out.',
      };
    }
    // Not published: the container is still there, so go on from the check below.
  }

  if (containerId === undefined || (stage !== 'container' && stage !== 'publishing')) {
    try {
      if (await instagramQuotaFull(deps, access)) {
        return {
          kind: 'retry',
          message:
            "This account has reached Instagram's limit of API-published posts for the last 24 hours. It will be tried again later.",
        };
      }
    } catch (error) {
      const failure = reelFailureFor(error, 'Instagram');
      // A failed limit check is not a reason to stop unless it says the login is bad.
      if (failure.kind === 'not_connected' || failure.kind === 'retry') return failure;
    }
    startedAt = now().getTime();
    try {
      await request.saveCheckpoint({
        stage: 'creating',
        kind: 'reel',
        startedAt: String(startedAt),
      });
      const created = await deps.graph.post(
        `${access.instagramUserId}/media`,
        {
          media_type: 'REELS',
          video_url: request.videoUrl,
          caption: request.caption,
          share_to_feed: request.shareToFeed === false ? 'false' : 'true',
          cover_url: request.coverUrl,
        },
        access.token,
      );
      const id = text(created, 'id');
      if (id === undefined) {
        return { kind: 'retry', message: 'Instagram did not return an upload ID.' };
      }
      containerId = id;
      await request.saveCheckpoint({
        stage: 'container',
        kind: 'reel',
        startedAt: String(startedAt),
        containerId,
      });
    } catch (error) {
      return reelFailureFor(error, 'Instagram');
    }
  }

  // Processing. A video can take minutes, so only a few checks are made per call. How long the
  // whole wait may last is the engine's to decide (`MAX_PROCESSING_MS`).
  let ready = false;
  for (let attempt = 0; attempt < maxPolls && !ready; attempt += 1) {
    if (attempt > 0) await sleep(pollIntervalMs);
    let body: unknown;
    try {
      body = await deps.graph.get(containerId, { fields: 'status_code,status' }, access.token);
    } catch (error) {
      return reelFailureFor(error, 'Instagram');
    }
    const code = text(body, 'status_code');
    if (code === 'FINISHED') ready = true;
    else if (code === 'ERROR') {
      const detail = text(body, 'status');
      return {
        kind: 'rejected',
        message: `Instagram could not process the video${detail === undefined ? '.' : `: ${detail}`}`,
      };
    } else if (code === 'EXPIRED') {
      return { kind: 'retry', message: 'Instagram discarded the upload before it was published.' };
    } else if (code === 'PUBLISHED') {
      const verdict = await verifyInstagram(deps, access, containerId, request.caption, startedAt);
      if (verdict.kind === 'published') return verdict;
    }
  }
  if (!ready) {
    return {
      kind: 'in_progress',
      message: 'Instagram is still processing the video.',
      retryAfterMs,
      // Nothing is public until `media_publish`, which has not been sent.
      mayPublish: false,
    };
  }

  await request.saveCheckpoint({
    stage: 'publishing',
    kind: 'reel',
    startedAt: String(startedAt),
    containerId,
  });
  let mediaId: string;
  try {
    const published = await deps.graph.post(
      `${access.instagramUserId}/media_publish`,
      { creation_id: containerId },
      access.token,
    );
    const id = text(published, 'id');
    if (id === undefined) throw new GraphError('network', 'Instagram did not confirm the reel.');
    mediaId = id;
  } catch (error) {
    if (isDefiniteRefusal(error) || !(error instanceof GraphError)) {
      return reelFailureFor(error, 'Instagram');
    }
    // The request may have gone through. Ask Instagram instead of guessing.
    let verdict = await verifyInstagram(deps, access, containerId, request.caption, startedAt);
    if (verdict.kind === 'not_published') {
      // Instagram may still be finishing the request that got no answer.
      await sleep(pollIntervalMs);
      verdict = await verifyInstagram(deps, access, containerId, request.caption, startedAt);
    }
    if (verdict.kind === 'published') return verdict;
    if (verdict.kind === 'not_published') {
      return {
        kind: 'retry',
        message: 'Instagram did not publish the reel. It will be tried again.',
      };
    }
    return {
      kind: 'uncertain',
      message:
        'Contact with Instagram was lost while publishing, and it could not be checked whether the reel went out.',
    };
  }

  let permalink: string | undefined;
  try {
    permalink = text(
      await deps.graph.get(mediaId, { fields: 'permalink' }, access.token),
      'permalink',
    );
  } catch {
    // The reel is live; its address is a convenience.
  }
  return { kind: 'published', externalPostId: mediaId, permalink };
}

/** What an interrupted Instagram attempt did, from its checkpoint. */
export async function recoverInstagramReel(
  deps: ReelDeps,
  access: InstagramReelAccess,
  request: { readonly caption: string; readonly checkpoint: Checkpoint | null },
): Promise<RecoveryOutcome> {
  const checkpoint = request.checkpoint;
  // Nothing was recorded, or nothing could have been public yet.
  if (checkpoint === null) return { kind: 'not_published' };
  const stage = checkpoint['stage'];
  if (stage === 'creating') return { kind: 'not_published' };
  // The container exists and nothing is public: carry on checking it instead of making another.
  if (stage === 'container') {
    return {
      kind: 'in_progress',
      message: 'Instagram was processing the video when the attempt was interrupted.',
      retryAfterMs: settings(deps).retryAfterMs,
      mayPublish: false,
    };
  }
  const containerId = checkpoint['containerId'];
  const startedAt = Number(checkpoint['startedAt']);
  if (stage !== 'publishing' || containerId === undefined || !Number.isFinite(startedAt)) {
    return {
      kind: 'uncertain',
      message: 'The record of what was sent to Instagram is unreadable.',
    };
  }
  const verdict = await verifyInstagram(deps, access, containerId, request.caption, startedAt);
  if (verdict.kind === 'unknown') {
    return { kind: 'uncertain', message: 'Instagram could not be asked what happened.' };
  }
  return verdict;
}

/** Whether a published reel is still on Instagram: `GET /<media>?fields=id`. */
export async function instagramReelExists(
  deps: ReelDeps,
  access: InstagramReelAccess,
  externalPostId: string,
): Promise<ExistsOutcome> {
  try {
    await deps.graph.get(externalPostId, { fields: 'id' }, access.token);
    return { kind: 'exists' };
  } catch (error) {
    if (isObjectGone(error)) return { kind: 'gone' };
    if (error instanceof GraphError && classifyGraphError(error) === 'token') {
      return {
        kind: 'unknown',
        message:
          'Instagram no longer accepts this connection: it has expired or been revoked. Connect the account again.',
      };
    }
    const reason = error instanceof GraphError ? (error.userMessage ?? error.message) : '';
    return {
      kind: 'unknown',
      message: `Instagram could not be asked whether the reel is still there. ${reason}`.trim(),
    };
  }
}

/**
 * Instagram reels are not deleted from here: Meta documents `DELETE /<media>` only with the
 * `instagram_manage_contents` permission, which this app does not request. Nothing is sent.
 */
export function removeInstagramReel(): RemoveOutcome {
  return { kind: 'not_supported' };
}

// ======================================================================
// Facebook
// ======================================================================

export interface FacebookReelAccess {
  /** The Page's access token, or the login token when Meta gives no Page token. */
  readonly token: string;
  readonly pageId: string;
}

interface ReelStatus {
  readonly videoStatus: string | undefined;
  readonly uploading: string | undefined;
  readonly processing: string | undefined;
  readonly publishing: string | undefined;
  readonly publishStatus: string | undefined;
  readonly problem: string | undefined;
}

/** `complete` and `completed` both appear in Meta's page for the same state. */
const isDone = (value: string | undefined): boolean =>
  value !== undefined && value.startsWith('complete');

function readStatus(body: unknown): ReelStatus {
  const status = child(body, 'status');
  const uploading = child(status, 'uploading_phase');
  const processing = child(status, 'processing_phase');
  const publishing = child(status, 'publishing_phase');
  const problem = (phase: Record<string, unknown> | undefined): string | undefined => {
    const error = phase?.['error'];
    if (typeof error === 'string' && error !== '') return error;
    const message = text(error, 'message');
    if (message !== undefined) return message;
    const errors = phase?.['errors'];
    if (Array.isArray(errors) && errors.length > 0) {
      const first: unknown = errors[0];
      return typeof first === 'string' ? first : (text(first, 'message') ?? undefined);
    }
    return undefined;
  };
  return {
    videoStatus: text(status, 'video_status'),
    uploading: text(uploading, 'status'),
    processing: text(processing, 'status'),
    publishing: text(publishing, 'status'),
    publishStatus: text(publishing, 'publish_status'),
    problem: problem(processing) ?? problem(uploading),
  };
}

const wasFinishReceived = (status: ReelStatus): boolean =>
  status.publishStatus === 'published' ||
  status.publishStatus === 'scheduled' ||
  status.publishing === 'in_progress' ||
  isDone(status.publishing) ||
  status.processing === 'in_progress' ||
  isDone(status.processing);

function permalinkFrom(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const full = value.startsWith('/') ? `${FACEBOOK_ORIGIN}${value}` : value;
  return isPlatformUrl('facebook', full) ? full : undefined;
}

/** Reads what the upload request to rupload.facebook.com answered, as a failure or success. */
async function readUpload(
  response: Response,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly failure: Failure }> {
  let body: unknown;
  try {
    body = JSON.parse(await response.text());
  } catch {
    body = undefined;
  }
  if (response.ok && isRecord(body) && body['success'] === true) return { ok: true };
  const debug = child(body, 'debug_info');
  const apiError = child(body, 'error');
  const detail =
    text(debug, 'message') ??
    text(apiError, 'message') ??
    `Facebook answered with status ${response.status}.`;
  if (response.status === 401) {
    return {
      ok: false,
      failure: {
        kind: 'not_connected',
        reason: 'token',
        message:
          'Facebook no longer accepts this connection: it has expired or been revoked. Connect the account again.',
      },
    };
  }
  if (response.status === 403) {
    return {
      ok: false,
      failure: {
        kind: 'not_connected',
        reason: 'permission',
        message: `Facebook has not given this app permission to publish videos to the Page (${detail}). ${REAUTH.Facebook}`,
      },
    };
  }
  const retriable = debug?.['retriable'] === true;
  if (response.status >= 500 || response.status === 429 || retriable) {
    return {
      ok: false,
      failure: {
        kind: 'retry',
        message: `Facebook had a temporary problem receiving the video. It will be tried again later. Details: ${detail}`,
      },
    };
  }
  return {
    ok: false,
    failure: { kind: 'rejected', message: `Facebook refused the video: ${detail}` },
  };
}

/**
 * Publishes a Page reel to Facebook with `POST /<page>/video_reels`.
 *
 *   1. checkpoint "starting", then `upload_phase=start`, which returns the video ID
 *   2. checkpoint the video ID, then tell Meta to fetch the file from the public address (the
 *      `file_url` header on `rupload.facebook.com`)
 *   3. check the upload until Meta has the whole file (`in_progress` meanwhile)
 *   4. checkpoint "finishing", then `upload_phase=finish` with `video_state=PUBLISHED` and the caption
 *   5. checkpoint "processing", then check until the reel is published (`in_progress` meanwhile)
 *
 * Nothing is public before step 4. After it, an unclear answer is settled by reading the video's
 * status, never by sending `finish` again.
 */
export async function publishFacebookReel(
  deps: ReelDeps,
  access: FacebookReelAccess,
  request: ReelRequest,
): Promise<ReelPublishOutcome> {
  const { now, sleep, pollIntervalMs, maxPolls, retryAfterMs, uploadTimeoutMs } = settings(deps);
  const finishPhase = deps.facebookFinishPhase ?? 'finish';
  const checkpoint = request.checkpoint;
  const stage = checkpoint?.['stage'];
  let videoId = checkpoint?.['videoId'];
  let startedAt = startedAtOf(checkpoint, now().getTime());
  const save = (next: string): Promise<void> =>
    request.saveCheckpoint({
      stage: next,
      kind: 'reel',
      startedAt: String(startedAt),
      ...(videoId === undefined ? {} : { videoId }),
    });

  const readVideoStatus = async (): Promise<ReelStatus | Failure> => {
    try {
      return readStatus(await deps.graph.get(videoId ?? '', { fields: 'status' }, access.token));
    } catch (error) {
      return reelFailureFor(error, 'Facebook');
    }
  };
  const isFailure = (value: ReelStatus | Failure): value is Failure => 'kind' in value;

  // Step 1: start.
  let uploadUrl =
    videoId === undefined ? undefined : `https://${RUPLOAD_HOST}/video-upload/${videoId}`;
  if (videoId === undefined) {
    startedAt = now().getTime();
    try {
      await save('starting');
      const started = await deps.graph.post(
        `${access.pageId}/video_reels`,
        { upload_phase: 'start' },
        access.token,
      );
      const id = text(started, 'video_id');
      if (id === undefined)
        return { kind: 'retry', message: 'Facebook did not return a video ID.' };
      videoId = id;
      const given = text(started, 'upload_url');
      uploadUrl = given ?? `https://${RUPLOAD_HOST}/video-upload/${id}`;
      await save('started');
    } catch (error) {
      return reelFailureFor(error, 'Facebook');
    }
  }
  const target = videoId;

  /** `mayPublish` is true once the request to publish may have been received. */
  const waiting = (message: string, mayPublish: boolean): ReelInProgress => ({
    kind: 'in_progress',
    message,
    retryAfterMs,
    mayPublish,
  });

  // Steps 2 and 3: the upload.
  if (stage !== 'finishing' && stage !== 'processing') {
    if (stage !== 'uploaded') {
      // The address is Meta's own, but the token is only ever sent to Meta's upload host.
      let url: URL | undefined;
      try {
        url = new URL(uploadUrl ?? '');
      } catch {
        url = undefined;
      }
      if (url === undefined || url.protocol !== 'https:' || url.hostname !== RUPLOAD_HOST) {
        return {
          kind: 'retry',
          message: 'Facebook gave an upload address that cannot be trusted.',
        };
      }
      let response: Response;
      try {
        response = await deps.fetch(url.href, {
          method: 'POST',
          headers: { Authorization: `OAuth ${access.token}`, file_url: request.videoUrl },
          signal: AbortSignal.timeout(uploadTimeoutMs),
        });
      } catch {
        return {
          kind: 'retry',
          message:
            'Facebook did not answer when it was told where to fetch the video. It will be tried again later.',
        };
      }
      const upload = await readUpload(response);
      if (!upload.ok) return upload.failure;
      await save('uploaded');
    }
    for (let attempt = 0; ; attempt += 1) {
      if (attempt > 0) await sleep(pollIntervalMs);
      const status = await readVideoStatus();
      if (isFailure(status)) return status;
      if (
        status.videoStatus === 'upload_failed' ||
        status.videoStatus === 'error' ||
        status.uploading === 'error'
      ) {
        return {
          kind: 'rejected',
          message: `Facebook could not fetch the video${status.problem === undefined ? '.' : `: ${status.problem}`}`,
        };
      }
      if (status.videoStatus === 'expired') {
        return { kind: 'retry', message: 'Facebook discarded the upload before it was finished.' };
      }
      if (
        isDone(status.uploading) ||
        status.videoStatus === 'upload_complete' ||
        wasFinishReceived(status)
      ) {
        break;
      }
      if (attempt + 1 >= maxPolls) return waiting('Facebook is still fetching the video.', false);
    }
  }

  // Step 4: finish. After a "finishing" checkpoint the call may have gone through, so the
  // status decides and the call is never repeated.
  let finishLanded = stage === 'processing';
  if (stage === 'finishing') {
    const status = await readVideoStatus();
    // The request to publish may have landed. A failed question is never an answer: keep the
    // checkpoint and ask again later, so the reel is not started a second time.
    if (isFailure(status)) {
      return status.kind === 'not_connected'
        ? status
        : waiting('Facebook could not be asked about the reel just now.', true);
    }
    if (status.publishStatus === 'published') {
      return publishedReel(deps, access, target);
    }
    if (!wasFinishReceived(status)) {
      return {
        kind: 'retry',
        message:
          'Facebook did not receive the request to publish the reel. It will be tried again.',
      };
    }
    finishLanded = true;
  }
  if (!finishLanded) {
    try {
      await save('finishing');
      const finished = await deps.graph.post(
        `${access.pageId}/video_reels`,
        {
          video_id: target,
          upload_phase: finishPhase,
          video_state: 'PUBLISHED',
          description: request.caption,
        },
        access.token,
      );
      if (isRecord(finished) && finished['success'] === false) {
        return {
          kind: 'rejected',
          message: 'Facebook did not accept the request to publish the reel.',
        };
      }
    } catch (error) {
      if (isDefiniteRefusal(error) || !(error instanceof GraphError)) {
        return reelFailureFor(error, 'Facebook');
      }
      const status = await readVideoStatus();
      if (isFailure(status)) {
        return {
          kind: 'uncertain',
          message:
            'Contact with Facebook was lost while publishing, and it could not be checked whether the reel went out.',
        };
      }
      if (status.publishStatus === 'published') return publishedReel(deps, access, target);
      if (!wasFinishReceived(status)) {
        return {
          kind: 'retry',
          message:
            'Facebook did not receive the request to publish the reel. It will be tried again.',
        };
      }
    }
  }

  // Step 5: wait for the reel to be published.
  await save('processing');
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    if (attempt > 0) await sleep(pollIntervalMs);
    const status = await readVideoStatus();
    if (isFailure(status)) {
      // The request was accepted, so a failed question is not a reason to say it failed.
      if (status.kind === 'not_connected') return status;
      return waiting('Facebook could not be asked about the reel just now.', true);
    }
    if (status.publishStatus === 'published') return publishedReel(deps, access, target);
    if (status.processing === 'error' || status.videoStatus === 'error') {
      return {
        kind: 'rejected',
        message: `Facebook could not process the video${status.problem === undefined ? '.' : `: ${status.problem}`}`,
      };
    }
    if (status.videoStatus === 'expired') {
      return { kind: 'rejected', message: 'Facebook discarded the video before it was published.' };
    }
  }
  return waiting('Facebook is still processing the reel.', true);
}

async function publishedReel(
  deps: ReelDeps,
  access: FacebookReelAccess,
  videoId: string,
): Promise<ReelPublishOutcome> {
  let permalink: string | undefined;
  try {
    permalink = permalinkFrom(
      text(
        await deps.graph.get(videoId, { fields: 'permalink_url' }, access.token),
        'permalink_url',
      ),
    );
  } catch {
    // The reel is live; its address is a convenience.
  }
  // UNVERIFIED: the address format of a reel, used only when Meta gives no permalink.
  return {
    kind: 'published',
    externalPostId: videoId,
    permalink: permalink ?? `${FACEBOOK_ORIGIN}/reel/${videoId}`,
  };
}

/** What an interrupted Facebook attempt did, from its checkpoint. */
export async function recoverFacebookReel(
  deps: ReelDeps,
  access: FacebookReelAccess,
  request: { readonly checkpoint: Checkpoint | null },
): Promise<RecoveryOutcome> {
  const checkpoint = request.checkpoint;
  if (checkpoint === null) return { kind: 'not_published' };
  const stage = checkpoint['stage'];
  // Up to the upload, nothing was asked to be public.
  if (stage === 'starting' || stage === 'started') return { kind: 'not_published' };
  // Facebook has (or is fetching) the file, and has not been asked to publish it: carry on.
  if (stage === 'uploaded') {
    return {
      kind: 'in_progress',
      message: 'Facebook was fetching the video when the attempt was interrupted.',
      retryAfterMs: settings(deps).retryAfterMs,
      mayPublish: false,
    };
  }
  const videoId = checkpoint['videoId'];
  if ((stage !== 'finishing' && stage !== 'processing') || videoId === undefined) {
    return { kind: 'uncertain', message: 'The record of what was sent to Facebook is unreadable.' };
  }
  const stillWaiting: RecoveryOutcome = {
    kind: 'in_progress',
    message: 'Facebook has the video and was processing it when the attempt was interrupted.',
    retryAfterMs: settings(deps).retryAfterMs,
    mayPublish: true,
  };
  let status: ReelStatus;
  try {
    status = readStatus(await deps.graph.get(videoId, { fields: 'status' }, access.token));
  } catch {
    // The request to publish may have landed, so the reel is neither started again nor given up
    // on: ask again later.
    return stillWaiting;
  }
  if (status.publishStatus === 'published') {
    const done = await publishedReel(deps, access, videoId);
    if (done.kind === 'published') return done;
  }
  if (wasFinishReceived(status) || stage === 'processing') return stillWaiting;
  return { kind: 'not_published' };
}

/** Whether a published reel is still on the Page: `GET /<video>?fields=id`. */
export async function facebookReelExists(
  deps: ReelDeps,
  access: FacebookReelAccess,
  externalPostId: string,
): Promise<ExistsOutcome> {
  try {
    await deps.graph.get(externalPostId, { fields: 'id' }, access.token);
    return { kind: 'exists' };
  } catch (error) {
    if (isObjectGone(error)) return { kind: 'gone' };
    const reason = error instanceof GraphError ? (error.userMessage ?? error.message) : '';
    return {
      kind: 'unknown',
      message: `Facebook could not be asked whether the reel is still there. ${reason}`.trim(),
    };
  }
}

/**
 * Deletes a reel with `DELETE /<video-id>`. Meta's pages do not say that this works for reels or
 * which permission it needs (UNVERIFIED), so a refusal is reported as a failure the person can
 * settle by deleting the reel on Facebook.
 */
export async function removeFacebookReel(
  deps: ReelDeps,
  access: FacebookReelAccess,
  externalPostId: string,
): Promise<ReelRemoveOutcome> {
  try {
    const result = await deps.graph.delete(externalPostId, {}, access.token);
    if (isRecord(result) && result['success'] === false) {
      return { kind: 'failed', message: 'Facebook did not delete the reel.' };
    }
    return { kind: 'removed' };
  } catch (error) {
    if (isObjectGone(error)) return { kind: 'already_gone' };
    if (error instanceof GraphError && error.kind !== 'api') {
      // No answer. The delete may have gone through, so ask before saying anything.
      const seen = await facebookReelExists(deps, access, externalPostId);
      if (seen.kind === 'gone') return { kind: 'removed' };
      return {
        kind: 'retry',
        message:
          'Contact with Facebook was lost while deleting. Check whether the reel is still on the Page, then try again.',
      };
    }
    if (!(error instanceof GraphError)) {
      return { kind: 'retry', message: 'An unexpected error stopped the request to Facebook.' };
    }
    const reason = error.userMessage ?? error.message;
    switch (classifyGraphError(error)) {
      case 'token':
        return {
          kind: 'not_connected',
          reason: 'token',
          message:
            'Facebook no longer accepts this connection: it has expired or been revoked. Connect it again on the Meta accounts page.',
        };
      case 'permission':
        return {
          kind: 'not_connected',
          reason: 'permission',
          message: `Facebook has not given this app permission to delete reels on the Page (${reason}). ${REAUTH.Facebook}`,
        };
      case 'rate_limit':
      case 'transient':
        return {
          kind: 'retry',
          message: `Facebook is limiting requests or had a temporary problem. Try again later. Meta said: ${reason}`,
        };
      case 'rejected':
        return { kind: 'failed', message: `Facebook refused to delete this reel: ${reason}` };
    }
  }
}

/** True for a checkpoint left by `in_progress`: carry on by calling publish again with it. */
export function isResumableReelCheckpoint(checkpoint: Checkpoint | null): boolean {
  if (checkpoint === null || checkpoint['kind'] !== 'reel') return false;
  const stage = checkpoint['stage'];
  return stage === 'container' || stage === 'uploaded' || stage === 'processing';
}
