/**
 * Publishes a video to a TikTok account through Postiz, for a TikTok account linked to a TikTok
 * channel in Postiz. TikTok did not approve this app's own TikTok app, and an unapproved app can
 * post only private videos; Postiz's TikTok app is approved. See docs/setup/postiz.md.
 *
 * Steps:
 *   1. upload the stored video to Postiz (`POST /upload`, streamed). Nothing is public, so any
 *      failure here is safe to try again from the start
 *   2. save the checkpoint `creating`, then create the post (`POST /posts`, `type: "now"`,
 *      `content_posting_method: "DIRECT_POST"`, visible to everyone)
 *   3. save the checkpoint `created` with Postiz's post ID, the recovery key, and report
 *      `in_progress`: Postiz publishes in the background
 *   4. on each later tick, read the post's state from `GET /posts`: `QUEUE` waits, `PUBLISHED`
 *      is published (with TikTok's address when Postiz gives one), `ERROR` fails with Postiz's
 *      reason
 *
 * A create call that got no answer may have made a post, so that attempt is `uncertain` and never
 * sent again. Postiz cannot delete a TikTok post either (TikTok's API has no delete), so there is
 * no `remove` and no `exists`.
 */
import { isPlatformUrl, POSTIZ_NOT_CONFIGURED_MESSAGE } from '@sp/contracts';
import type { Database } from '../db/index.js';
import type { Logger } from '../logger.js';
import type { VideoStorage } from '../media/video-storage.js';
import type { PostizClient } from '../postiz/client.js';
import type { ConfiguredPostiz } from '../postiz/config.js';
import { explainPostizError, explainPostizFailure } from '../postiz/messages.js';
import type { Explained } from '../postiz/messages.js';
import {
  DIRECT_POST_OPTIONS,
  POSTIZ_MP4_ONLY_MESSAGE,
  POSTIZ_VIDEO_TYPE,
  TIKTOK_CAPTION_MAX,
  postizLinkOf,
  uploadVideo,
} from '../postiz/send.js';
import type {
  Checkpoint,
  PublishOutcome,
  PublishRequest,
  RecoveryOutcome,
  SocialProvider,
} from './provider.js';

export interface PostizProviderOptions {
  readonly db: Database;
  readonly client: PostizClient;
  /** The key and address, or undefined when POSTIZ_API_KEY is not set. Read at each call. */
  readonly postiz: () => ConfiguredPostiz | undefined;
  readonly videoStorage: Pick<VideoStorage, 'stream'>;
  readonly logger: Logger;
  readonly now?: () => Date;
  /** How long the engine is asked to wait between two looks at the post. */
  readonly pollWaitMs?: number;
}

/** What a checkpoint written by this provider says. Others never have `via: "postiz"`. */
export const POSTIZ_CHECKPOINT_VIA = 'postiz';

const DEFAULT_WAIT_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;

const asOutcome = (explained: Explained): PublishOutcome =>
  explained.disposition === 'retry'
    ? {
        kind: 'retry',
        message: explained.message,
        ...(explained.retryAfterMs === undefined ? {} : { retryAfterMs: explained.retryAfterMs }),
      }
    : explained.disposition === 'not_connected'
      ? { kind: 'not_connected', message: explained.message }
      : { kind: 'rejected', message: explained.message };

/** True when an attempt's checkpoint was written by this provider. */
export function isPostizCheckpoint(checkpoint: Checkpoint | null): boolean {
  return checkpoint?.['via'] === POSTIZ_CHECKPOINT_VIA;
}

export function createPostizTiktokProvider(options: PostizProviderOptions): SocialProvider {
  const { db, client, logger } = options;
  const wait = options.pollWaitMs ?? DEFAULT_WAIT_MS;
  const now = (): Date => options.now?.() ?? new Date();

  const waiting = (message: string): PublishOutcome => ({
    kind: 'in_progress',
    message,
    retryAfterMs: wait,
    // Postiz has the post and publishes it by itself.
    mayPublish: true,
  });

  type Looked =
    | { readonly kind: 'published'; readonly postId: string; readonly url: string | null }
    | { readonly kind: 'error'; readonly message: string }
    | { readonly kind: 'waiting'; readonly message: string }
    | { readonly kind: 'gone' };

  /** Where Postiz's post stands now. */
  async function look(checkpoint: Checkpoint, postId: string): Promise<Looked> {
    const postiz = options.postiz();
    if (postiz === undefined) {
      return {
        kind: 'waiting',
        message: `Postiz cannot be asked how the post is getting on. ${POSTIZ_NOT_CONFIGURED_MESSAGE}`,
      };
    }
    const sentAt = Date.parse(checkpoint['at'] ?? '');
    const from = Number.isNaN(sentAt) ? now().getTime() - DAY_MS : sentAt - DAY_MS;
    const reply = await client.listPosts(postiz, {
      start: new Date(from),
      end: new Date(now().getTime() + DAY_MS),
    });
    if (!reply.ok) {
      return {
        kind: 'waiting',
        message: `${explainPostizFailure(reply.failure, 'status').message} Asking again soon.`,
      };
    }
    const post = reply.data.find((item) => item.id === postId);
    if (post === undefined) return { kind: 'gone' };
    switch (post.state) {
      case 'PUBLISHED':
        return { kind: 'published', postId, url: post.releaseUrl };
      case 'ERROR':
        return { kind: 'error', message: explainPostizError(post.error) };
      case 'DRAFT':
        return {
          kind: 'error',
          message:
            'Postiz holds the post as a draft, so it was not published. Open Postiz to publish or delete it.',
        };
      case 'QUEUE':
      case 'other':
        return { kind: 'waiting', message: 'Postiz is publishing the video to TikTok.' };
    }
  }

  const GONE_MESSAGE =
    'Postiz no longer lists the post it was given. Check the TikTok account and Postiz to see whether the video is there before trying again.';

  function published(postId: string, url: string | null): PublishOutcome & RecoveryOutcome {
    const permalink = url !== null && isPlatformUrl('tiktok', url) ? url : undefined;
    return {
      kind: 'published',
      // Postiz's ID for the post. TikTok's own ID is in the address, when Postiz gives one.
      externalPostId: postId,
      ...(permalink === undefined ? {} : { permalink }),
      note: 'Published through Postiz.',
    };
  }

  async function poll(checkpoint: Checkpoint, postId: string): Promise<PublishOutcome> {
    const looked = await look(checkpoint, postId);
    switch (looked.kind) {
      case 'published':
        return published(looked.postId, looked.url);
      case 'error':
        return { kind: 'rejected', message: looked.message };
      case 'waiting':
        return waiting(looked.message);
      case 'gone':
        return { kind: 'uncertain', message: GONE_MESSAGE };
    }
  }

  async function publish(request: PublishRequest): Promise<PublishOutcome> {
    const checkpoint = request.checkpoint;
    const postId = checkpoint?.['postizPostId'];
    if (checkpoint !== null && isPostizCheckpoint(checkpoint) && postId !== undefined) {
      return poll(checkpoint, postId);
    }
    if (checkpoint?.['stage'] === 'creating' && isPostizCheckpoint(checkpoint)) {
      return {
        kind: 'uncertain',
        message:
          'The app asked Postiz to create the post but did not hear back. Check Postiz and the TikTok account to see whether the video is there before trying again.',
      };
    }

    const video = request.video;
    if (video === null) {
      return {
        kind: 'rejected',
        message: 'The app posts only videos to TikTok, and this post has none.',
      };
    }
    if (video.mimeType !== POSTIZ_VIDEO_TYPE) {
      return { kind: 'rejected', message: POSTIZ_MP4_ONLY_MESSAGE };
    }
    if (request.caption.length > TIKTOK_CAPTION_MAX) {
      return {
        kind: 'rejected',
        message: `The caption is ${request.caption.length} characters long counted the way TikTok counts them. TikTok allows ${TIKTOK_CAPTION_MAX}. Shorten it.`,
      };
    }
    const postiz = options.postiz();
    if (postiz === undefined) {
      return { kind: 'not_connected', message: POSTIZ_NOT_CONFIGURED_MESSAGE };
    }
    const link = postizLinkOf(db, request.account.id);
    if (link === undefined) {
      return {
        kind: 'not_connected',
        message: 'This TikTok account is not linked to a Postiz channel any more.',
      };
    }

    // 1. The video, to Postiz. Nothing is public yet.
    const uploaded = await uploadVideo(options, postiz, video);
    if (uploaded.kind === 'missing') {
      return {
        kind: 'rejected',
        message: 'The stored video could not be read, so nothing was sent to Postiz.',
      };
    }
    if (uploaded.kind === 'failed') {
      logger.warn('Postiz refused the video upload', {
        variantId: request.variantId,
        status:
          uploaded.failure.kind === 'api' ? uploaded.failure.httpStatus : uploaded.failure.kind,
      });
      const explained = explainPostizFailure(uploaded.failure, 'upload');
      // Nothing is public after a failed upload, whatever went wrong, so it is safe to try again.
      return explained.disposition === 'rejected' || explained.disposition === 'not_connected'
        ? asOutcome(explained)
        : asOutcome({ ...explained, disposition: 'retry' });
    }

    // 2. The post. From here a post may exist.
    const at = now().toISOString();
    const base = {
      via: POSTIZ_CHECKPOINT_VIA,
      mediaId: uploaded.media.id,
      mediaPath: uploaded.media.path,
      at,
    };
    await request.saveCheckpoint({ ...base, stage: 'creating' });
    const created = await client.createTiktokPost(postiz, {
      integrationId: link.integrationId,
      content: request.caption,
      media: uploaded.media,
      options: DIRECT_POST_OPTIONS,
      date: now(),
    });
    if (!created.ok) {
      const failure = created.failure;
      logger.warn('Postiz refused to create a post', {
        variantId: request.variantId,
        status: failure.kind === 'api' ? failure.httpStatus : failure.kind,
      });
      if (failure.kind === 'unreachable' || failure.kind === 'unexpected') {
        return {
          kind: 'uncertain',
          message:
            failure.kind === 'unreachable'
              ? 'Postiz did not answer when the app asked it to create the post. Check Postiz and the TikTok account to see whether the video is there before trying again.'
              : 'Postiz answered the request to create the post with something the app does not understand. Check Postiz and the TikTok account to see whether the video is there before trying again.',
        };
      }
      // Postiz answered with an error: no post was made.
      return asOutcome(explainPostizFailure(failure, 'post'));
    }

    // 3. The recovery key, before anything else.
    await request.saveCheckpoint({ ...base, stage: 'created', postizPostId: created.data.postId });
    return waiting('Postiz has the video and is publishing it to TikTok.');
  }

  async function recover(
    request: Omit<PublishRequest, 'saveCheckpoint'>,
  ): Promise<RecoveryOutcome> {
    const checkpoint = request.checkpoint;
    const postId = checkpoint?.['postizPostId'];
    if (checkpoint !== null && postId !== undefined) {
      const looked = await look(checkpoint, postId);
      if (looked.kind === 'published') return published(looked.postId, looked.url);
      if (looked.kind === 'gone') return { kind: 'uncertain', message: GONE_MESSAGE };
      // Still waiting, or failed: the next `publish`, which keeps the checkpoint, says which.
      return {
        kind: 'in_progress',
        message: 'Postiz is publishing the video to TikTok.',
        retryAfterMs: wait,
        mayPublish: true,
      };
    }
    if (checkpoint?.['stage'] === 'creating') {
      return {
        kind: 'uncertain',
        message: 'The app was asking Postiz to create the post when it stopped.',
      };
    }
    // Stopped before the post was asked for: only an upload to Postiz, which is not public.
    return { kind: 'not_published' };
  }

  return { platform: 'tiktok', publish, recover };
}

/**
 * TikTok's provider: a TikTok account linked to a Postiz channel is published through Postiz, any
 * other through the app's own TikTok app. An attempt already under way stays with the route it
 * started on, whatever the link says now.
 */
export function createTiktokRouter(options: {
  readonly direct: SocialProvider;
  readonly postiz: SocialProvider;
  /** True when the account is linked to a Postiz channel. */
  readonly linkedToPostiz: (accountId: string) => boolean;
}): SocialProvider {
  const choose = (request: Pick<PublishRequest, 'account' | 'checkpoint'>): SocialProvider => {
    if (isPostizCheckpoint(request.checkpoint)) return options.postiz;
    if (request.checkpoint?.['publishId'] !== undefined) return options.direct;
    return options.linkedToPostiz(request.account.id) ? options.postiz : options.direct;
  };
  return {
    platform: 'tiktok',
    publish: (request) => choose(request).publish(request),
    recover: (request) => choose(request).recover(request),
  };
}
