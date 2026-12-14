import { eq } from 'drizzle-orm';
import { formatAccountName } from '@sp/contracts';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { markConnectionNeedsAttention } from '../meta/connections.js';
import { GraphError, classifyGraphError, isObjectGone } from '../meta/graph.js';
import type { GraphClient } from '../meta/graph.js';
import { decryptToken } from '../meta/token-crypto.js';
import type {
  ExistsOutcome,
  PostReference,
  PublishOutcome,
  PublishRequest,
  RecoveryOutcome,
  SocialProvider,
} from './provider.js';

const { socialAccounts, metaConnections } = schema;

export interface InstagramProviderOptions {
  readonly db: Database;
  /** Undefined when the app secret is not set. Publishing then fails as "not connected". */
  readonly appSecret: string | undefined;
  readonly graph: GraphClient;
  readonly logger: Logger;
  readonly now?: () => Date;
  /** Waits between checks of an upload. Replaced in tests. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly pollIntervalMs?: number;
  readonly maxPolls?: number;
}

/** How far before the attempt began a post may be dated and still count as this attempt's. */
const CLOCK_SLACK_MS = 2 * 60 * 1000;

interface Credentials {
  readonly token: string;
  readonly instagramUserId: string;
  readonly connectionId: string;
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

/**
 * Publishes to Instagram through Meta's Graph API.
 *
 * Steps, with what is recorded before each so a crash is never answered by posting twice:
 *   1. check the daily publishing limit
 *   2. checkpoint "creating", then create a media container from the image address
 *   3. checkpoint the container ID, then wait until Instagram has processed the image
 *   4. checkpoint "publishing", then publish the container
 *   5. read the post's address
 *
 * Before step 4 nothing is public, so every failure is safe to retry. After step 4 starts, an
 * unclear failure is settled by asking Instagram about the container, never by sending again.
 */
export function createInstagramProvider(options: InstagramProviderOptions): SocialProvider {
  const { db, graph, logger } = options;
  const now = (): Date => options.now?.() ?? new Date();
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const pollIntervalMs = options.pollIntervalMs ?? 3000;
  const maxPolls = options.maxPolls ?? 10;

  function needsReconnect(connectionId: string | null, message: string): Failure {
    if (connectionId !== null) markConnectionNeedsAttention(db, connectionId, now());
    return { kind: 'not_connected', message };
  }

  /** Finds the account's login and decrypts its token, or says why publishing cannot start. */
  async function credentials(
    request: Pick<PublishRequest, 'account'>,
  ): Promise<Credentials | Failure> {
    const row = db
      .select({
        instagramUserId: socialAccounts.platformAccountId,
        connectionId: socialAccounts.metaConnectionId,
        status: socialAccounts.connectionStatus,
        ciphertext: metaConnections.tokenCiphertext,
        expiresAt: metaConnections.expiresAt,
      })
      .from(socialAccounts)
      .leftJoin(metaConnections, eq(metaConnections.id, socialAccounts.metaConnectionId))
      .where(eq(socialAccounts.id, request.account.id))
      .get();
    const handle = formatAccountName(request.account.platform, request.account.handle);
    if (
      row === undefined ||
      row.instagramUserId === null ||
      row.connectionId === null ||
      row.ciphertext === null ||
      row.status === 'not_connected'
    ) {
      return {
        kind: 'not_connected',
        message: `${handle} is not connected to Instagram. Connect it on the Meta accounts page.`,
      };
    }
    if (options.appSecret === undefined || options.appSecret === '') {
      return {
        kind: 'not_connected',
        message: 'The Meta app secret is not configured, so nothing can be published to Instagram.',
      };
    }
    if (row.status === 'needs_attention') {
      return {
        kind: 'not_connected',
        message: `The Instagram connection for ${handle} needs to be made again. Connect it on the Meta accounts page.`,
      };
    }
    if (row.expiresAt !== null && row.expiresAt.getTime() <= now().getTime()) {
      return needsReconnect(
        row.connectionId,
        `The Instagram connection for ${handle} has expired. Connect it again on the Meta accounts page.`,
      );
    }
    try {
      const token = await decryptToken(row.ciphertext, options.appSecret, row.connectionId);
      return { token, instagramUserId: row.instagramUserId, connectionId: row.connectionId };
    } catch {
      return needsReconnect(
        row.connectionId,
        `The stored Instagram login for ${handle} could not be read. This happens after the Meta app secret changes. Connect it again.`,
      );
    }
  }

  const isFailure = (value: Credentials | Failure): value is Failure => 'kind' in value;

  /** Turns an error from before anything was published into an outcome. */
  function failureFor(error: unknown, creds: Credentials): Failure {
    if (!(error instanceof GraphError)) {
      return { kind: 'retry', message: 'An unexpected error stopped the upload to Instagram.' };
    }
    const reason = error.userMessage ?? error.message;
    switch (classifyGraphError(error)) {
      case 'token':
        return needsReconnect(
          creds.connectionId,
          'Instagram no longer accepts this connection: it has expired or been revoked. Connect the account again.',
        );
      case 'permission':
        return needsReconnect(
          creds.connectionId,
          `Instagram has not given this app permission to publish to the account (${reason}). Connect it again and allow every permission requested.`,
        );
      case 'rate_limit':
        return {
          kind: 'retry',
          message: `Instagram is limiting requests from this app. It will be tried again later. Meta said: ${reason}`,
        };
      case 'transient':
        return {
          kind: 'retry',
          message: `Instagram had a temporary problem or could not be reached. It will be tried again later. Details: ${reason}`,
        };
      case 'rejected':
        return { kind: 'rejected', message: `Instagram refused this post: ${reason}` };
    }
  }

  /** Finds the post that an interrupted publish step may have created. */
  async function findPublishedMedia(
    creds: Credentials,
    caption: string,
    startedAtMs: number,
  ): Promise<{ id: string; permalink: string | undefined } | undefined> {
    const body = await graph.get(
      `${creds.instagramUserId}/media`,
      { fields: 'id,caption,permalink,timestamp', limit: '25' },
      creds.token,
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
  async function verify(
    creds: Credentials,
    containerId: string,
    caption: string,
    startedAtMs: number,
  ): Promise<Verdict> {
    try {
      const body = await graph.get(containerId, { fields: 'status_code' }, creds.token);
      if (text(body, 'status_code') !== 'PUBLISHED') return { kind: 'not_published' };
    } catch {
      // The container could not be read. The account's recent posts are the other place to look.
      try {
        const found = await findPublishedMedia(creds, caption, startedAtMs);
        if (found !== undefined) {
          return {
            kind: 'published',
            externalPostId: found.id,
            ...(found.permalink === undefined ? {} : { permalink: found.permalink }),
          };
        }
      } catch {
        // Fall through: nothing could be learned.
      }
      return { kind: 'unknown' };
    }
    try {
      const found = await findPublishedMedia(creds, caption, startedAtMs);
      if (found !== undefined) {
        return {
          kind: 'published',
          externalPostId: found.id,
          ...(found.permalink === undefined ? {} : { permalink: found.permalink }),
        };
      }
    } catch {
      // Published, but the post's own ID could not be read.
    }
    // Unverified fallback: the container ID stands in for the post ID.
    return { kind: 'published', externalPostId: containerId };
  }

  /** True when the account has used up today's allowance of API-published posts. */
  async function quotaFull(creds: Credentials): Promise<boolean> {
    const body = await graph.get(
      `${creds.instagramUserId}/content_publishing_limit`,
      { fields: 'config,quota_usage' },
      creds.token,
    );
    const entry =
      isRecord(body) && Array.isArray(body['data']) ? (body['data'] as unknown[])[0] : undefined;
    if (!isRecord(entry)) return false;
    const used = entry['quota_usage'];
    const config = entry['config'];
    const total = isRecord(config) ? config['quota_total'] : undefined;
    return typeof used === 'number' && typeof total === 'number' && used >= total;
  }

  async function waitUntilProcessed(
    creds: Credentials,
    containerId: string,
  ): Promise<Failure | 'ready'> {
    for (let attempt = 0; attempt < maxPolls; attempt += 1) {
      if (attempt > 0) await sleep(pollIntervalMs);
      let body: unknown;
      try {
        body = await graph.get(containerId, { fields: 'status_code,status' }, creds.token);
      } catch (error) {
        return failureFor(error, creds);
      }
      const code = text(body, 'status_code');
      if (code === 'FINISHED') return 'ready';
      if (code === 'ERROR') {
        const detail = text(body, 'status');
        return {
          kind: 'rejected',
          message: `Instagram could not process the image${detail === undefined ? '.' : `: ${detail}`}`,
        };
      }
      if (code === 'EXPIRED') {
        return {
          kind: 'retry',
          message: 'Instagram discarded the upload before it was published.',
        };
      }
    }
    return {
      kind: 'retry',
      message: 'Instagram is still processing the image. It will be tried again later.',
    };
  }

  return {
    platform: 'instagram',

    /**
     * Asks Instagram whether the post is still there: `GET /<media>?fields=id`. A deleted post is
     * expected to answer error 100, subcode 33, which Meta does not document (UNVERIFIED).
     * Instagram posts are not deleted from here: Meta documents `DELETE /<media>` only with the
     * `instagram_manage_contents` permission, which this app does not request, so there is no
     * `remove`.
     */
    async exists(request: PostReference): Promise<ExistsOutcome> {
      const creds = await credentials(request);
      if (isFailure(creds)) return { kind: 'unknown', message: creds.message };
      try {
        await graph.get(request.externalPostId, { fields: 'id' }, creds.token);
        return { kind: 'exists' };
      } catch (error) {
        if (isObjectGone(error)) return { kind: 'gone' };
        if (error instanceof GraphError && classifyGraphError(error) === 'token') {
          return {
            kind: 'unknown',
            message: needsReconnect(
              creds.connectionId,
              'Instagram no longer accepts this connection: it has expired or been revoked. Connect the account again.',
            ).message,
          };
        }
        const reason = error instanceof GraphError ? (error.userMessage ?? error.message) : '';
        return {
          kind: 'unknown',
          message: `Instagram could not be asked whether the post is still there. ${reason}`.trim(),
        };
      }
    },

    async publish(request: PublishRequest): Promise<PublishOutcome> {
      const creds = await credentials(request);
      if (isFailure(creds)) return creds;
      if (request.image === null) {
        return { kind: 'rejected', message: 'This post has no image, and Instagram needs one.' };
      }
      if (!request.image.publiclyReachable) {
        return {
          kind: 'rejected',
          message:
            'The site address (PUBLIC_ORIGIN) is not set to an https address, so Instagram cannot be told where to fetch the image.',
        };
      }

      try {
        if (await quotaFull(creds)) {
          return {
            kind: 'retry',
            message: `${formatAccountName(request.account.platform, request.account.handle)} has reached Instagram's limit of API-published posts for the last 24 hours. It will be tried again later.`,
          };
        }
      } catch (error) {
        const failure = failureFor(error, creds);
        // A failed limit check is not a reason to stop unless it says the login is bad.
        if (failure.kind === 'not_connected' || failure.kind === 'retry') return failure;
      }

      const startedAt = String(now().getTime());
      let containerId: string;
      try {
        await request.saveCheckpoint({ stage: 'creating', startedAt });
        const created = await graph.post(
          `${creds.instagramUserId}/media`,
          { image_url: request.image.url, caption: request.caption },
          creds.token,
        );
        const id = text(created, 'id');
        if (id === undefined) {
          return { kind: 'retry', message: 'Instagram did not return an upload ID.' };
        }
        containerId = id;
        await request.saveCheckpoint({ stage: 'container', startedAt, containerId });
      } catch (error) {
        return failureFor(error, creds);
      }

      const processed = await waitUntilProcessed(creds, containerId);
      if (processed !== 'ready') return processed;

      await request.saveCheckpoint({ stage: 'publishing', startedAt, containerId });
      let mediaId: string;
      try {
        const published = await graph.post(
          `${creds.instagramUserId}/media_publish`,
          { creation_id: containerId },
          creds.token,
        );
        const id = text(published, 'id');
        if (id === undefined)
          throw new GraphError('network', 'Instagram did not confirm the post.');
        mediaId = id;
      } catch (error) {
        const definite =
          error instanceof GraphError &&
          error.kind === 'api' &&
          classifyGraphError(error) !== 'transient';
        if (definite) return failureFor(error, creds);
        // The publish request may have gone through. Ask Instagram instead of guessing.
        logger.warn('Instagram publish result unclear, checking', { variantId: request.variantId });
        let verdict = await verify(creds, containerId, request.caption, Number(startedAt));
        if (verdict.kind === 'not_published') {
          // Instagram may still be finishing the request that got no answer. Look once more
          // before concluding it did not go out, because a retry sends a new upload.
          await sleep(pollIntervalMs);
          verdict = await verify(creds, containerId, request.caption, Number(startedAt));
        }
        if (verdict.kind === 'published') return verdict;
        if (verdict.kind === 'not_published') {
          return {
            kind: 'retry',
            message: 'Instagram did not publish the post. It will be tried again.',
          };
        }
        return {
          kind: 'uncertain',
          message:
            'Contact with Instagram was lost while publishing, and it could not be checked whether the post went out.',
        };
      }

      let permalink: string | undefined;
      try {
        permalink = text(
          await graph.get(mediaId, { fields: 'permalink' }, creds.token),
          'permalink',
        );
      } catch {
        // The post is live; its address is a convenience.
      }
      return { kind: 'published', externalPostId: mediaId, permalink };
    },

    async recover(request): Promise<RecoveryOutcome> {
      const checkpoint = request.checkpoint;
      // Nothing was recorded, or nothing had been sent to Instagram yet.
      if (checkpoint === null) return { kind: 'not_published' };
      const stage = checkpoint['stage'];
      if (stage === 'creating' || stage === 'container') return { kind: 'not_published' };
      const containerId = checkpoint['containerId'];
      const startedAt = Number(checkpoint['startedAt']);
      if (stage !== 'publishing' || containerId === undefined || !Number.isFinite(startedAt)) {
        return {
          kind: 'uncertain',
          message: 'The record of what was sent to Instagram is unreadable.',
        };
      }
      const creds = await credentials(request);
      if (isFailure(creds)) {
        return {
          kind: 'uncertain',
          message:
            'Instagram could not be asked what happened, because the connection is not usable.',
        };
      }
      const verdict = await verify(creds, containerId, request.caption, startedAt);
      if (verdict.kind === 'unknown') {
        return { kind: 'uncertain', message: 'Instagram could not be asked what happened.' };
      }
      return verdict;
    },
  };
}
