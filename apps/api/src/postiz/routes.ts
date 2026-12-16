import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  POSTIZ_NOT_CONFIGURED_MESSAGE,
  formatAccountName,
  linkPostizRequestSchema,
} from '@sp/contracts';
import type {
  PostizChannelDto,
  PostizChannelsResponse,
  PostizStatusDto,
  SendToTiktokInboxResponse,
} from '@sp/contracts';
import { getAccountDto } from '../accounts/routes.js';
import { currentUser } from '../auth/middleware.js';
import type { AppEnv } from '../auth/middleware.js';
import type { Database, SocialAccount } from '../db/index.js';
import { schema } from '../db/index.js';
import {
  HttpError,
  conflict,
  forbidden,
  isUniqueViolation,
  notFound,
  parseBody,
  uuidParam,
} from '../http/errors.js';
import type { Logger } from '../logger.js';
import { loadPostContent } from '../media/post-media.js';
import type { VideoStorage } from '../media/video-storage.js';
import { AssignmentRefused, refuseWhileActive } from '../meta/assignment.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import type { PostizClient, PostizIntegration } from './client.js';
import type { ConfiguredPostiz } from './config.js';
import { explainPostizFailure } from './messages.js';
import type { Explained } from './messages.js';
import {
  INBOX_OPTIONS,
  POSTIZ_MP4_ONLY_MESSAGE,
  POSTIZ_VIDEO_TYPE,
  TIKTOK_CAPTION_MAX,
  uploadVideo,
} from './send.js';

const { socialAccounts, publicationVariants, posts } = schema;

export interface PostizRoutesDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly client: PostizClient;
  /** The key and address, or undefined when POSTIZ_API_KEY is not set. Read at each request. */
  readonly postiz: () => ConfiguredPostiz | undefined;
  readonly videoStorage: Pick<VideoStorage, 'stream'>;
  /** True when the stand-in Postiz is used. */
  readonly mock: boolean;
  readonly now?: () => Date;
}

/** A Postiz failure as an HTTP error: a temporary one is 502, anything else 409. */
function asHttpError(explained: Explained): HttpError {
  return explained.disposition === 'retry'
    ? new HttpError(502, 'internal_error', explained.message)
    : new HttpError(409, 'conflict', explained.message);
}

const toChannelDto = (integration: PostizIntegration): PostizChannelDto => ({
  id: integration.id,
  name: integration.name,
  profile: integration.profile,
  picture: integration.picture,
  disabled: integration.disabled,
});

/**
 * Mounted behind `requireUser`: whether Postiz is set up, its TikTok channels, linking a TikTok
 * account to one and unlinking it, and "Send to TikTok" for a trend.
 */
export function postizRoutes(deps: PostizRoutesDeps): Hono<AppEnv> {
  const { db, logger } = deps;
  const router = new Hono<AppEnv>();
  const now = (): Date => deps.now?.() ?? new Date();

  function configured(): ConfiguredPostiz {
    const postiz = deps.postiz();
    if (postiz === undefined) throw conflict(POSTIZ_NOT_CONFIGURED_MESSAGE);
    return postiz;
  }

  async function tiktokChannels(postiz: ConfiguredPostiz): Promise<PostizIntegration[]> {
    const reply = await deps.client.listIntegrations(postiz);
    if (!reply.ok) throw asHttpError(explainPostizFailure(reply.failure, 'channels'));
    return reply.data.filter((integration) => integration.identifier === 'tiktok');
  }

  function tiktokAccount(accountId: string, userId: string): SocialAccount {
    const account = db.select().from(socialAccounts).where(eq(socialAccounts.id, accountId)).get();
    const access =
      account === undefined ? undefined : getWorkspaceAccess(db, userId, account.workspaceId);
    if (account === undefined || access === undefined) throw notFound('Account not found.');
    if (!access.canManage) throw forbidden('You cannot change this account.');
    if (account.platform !== 'tiktok') {
      throw conflict('Only TikTok accounts can be linked to a Postiz channel.');
    }
    return account;
  }

  router.get('/postiz', (c) => {
    const body: PostizStatusDto = { configured: deps.postiz() !== undefined, mock: deps.mock };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  /** The TikTok channels connected in Postiz. Other platforms are left out. */
  router.get('/postiz/channels', async (c) => {
    const postiz = configured();
    const channels = await tiktokChannels(postiz);
    const body: PostizChannelsResponse = { channels: channels.map(toChannelDto) };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  router.put('/accounts/:accountId/postiz', async (c) => {
    const account = tiktokAccount(uuidParam(c, 'accountId'), currentUser(c).id);
    const body = await parseBody(linkPostizRequestSchema, c);
    const postiz = configured();
    if (account.postizIntegrationId === body.integrationId) {
      return c.json({ account: getAccountDto(db, account.id) });
    }
    try {
      refuseWhileActive(db, account, 'change how you publish to');
    } catch (error) {
      if (error instanceof AssignmentRefused) throw conflict(error.message);
      throw error;
    }
    const channel = (await tiktokChannels(postiz)).find(
      (integration) => integration.id === body.integrationId,
    );
    if (channel === undefined) {
      throw conflict('Postiz has no TikTok channel with that ID. Choose one from the list.');
    }
    if (channel.disabled) {
      throw conflict(
        `The channel ${channel.name} is switched off in Postiz. Switch it on in Postiz first.`,
      );
    }
    try {
      db.update(socialAccounts)
        .set({
          postizIntegrationId: channel.id,
          postizChannelName: channel.name,
          connectionStatus: 'connected',
          updatedAt: now(),
        })
        .where(eq(socialAccounts.id, account.id))
        .run();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflict(
          `The Postiz channel ${channel.name} is already linked to another account. Unlink it there first.`,
        );
      }
      throw error;
    }
    logger.info('TikTok account linked to Postiz', {
      account: formatAccountName(account.platform, account.handle),
    });
    return c.json({ account: getAccountDto(db, account.id) });
  });

  /** Works without the key, so a link can always be removed. */
  router.delete('/accounts/:accountId/postiz', (c) => {
    const account = tiktokAccount(uuidParam(c, 'accountId'), currentUser(c).id);
    if (account.postizIntegrationId === null) {
      return c.json({ account: getAccountDto(db, account.id) });
    }
    try {
      refuseWhileActive(db, account, 'unlink');
    } catch (error) {
      if (error instanceof AssignmentRefused) throw conflict(error.message);
      throw error;
    }
    db.update(socialAccounts)
      .set({
        postizIntegrationId: null,
        postizChannelName: null,
        // With its own TikTok login the account keeps that login's state.
        ...(account.tiktokConnectionId === null ? { connectionStatus: 'not_connected' } : {}),
        updatedAt: now(),
      })
      .where(eq(socialAccounts.id, account.id))
      .run();
    logger.info('TikTok account unlinked from Postiz', {
      account: formatAccountName(account.platform, account.handle),
    });
    return c.json({ account: getAccountDto(db, account.id) });
  });

  /**
   * "Send to TikTok" on the Trends page: the trend's video goes to the account's TikTok inbox as a
   * draft (`content_posting_method: "UPLOAD"`), with the account's caption. The person adds the
   * trending sound and posts it in the TikTok app, then marks the account as posted here. Nothing
   * is published and the variant's status does not change; only the time it was sent is kept.
   */
  router.post('/variants/:variantId/send-to-tiktok', async (c) => {
    const variantId = uuidParam(c, 'variantId');
    const row = db
      .select({ variant: publicationVariants, post: posts, account: socialAccounts })
      .from(publicationVariants)
      .innerJoin(posts, eq(posts.id, publicationVariants.postId))
      .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
      .where(eq(publicationVariants.id, variantId))
      .get();
    const access =
      row === undefined
        ? undefined
        : getWorkspaceAccess(db, currentUser(c).id, row.post.workspaceId);
    if (row === undefined || access === undefined) throw notFound('Post not found.');
    if (!access.canManage) throw forbidden('You cannot send this post.');
    const { variant, post, account } = row;
    if (post.kind !== 'trend') {
      throw conflict('Only trend posts are sent to the TikTok inbox. Other posts are scheduled.');
    }
    if (account.platform !== 'tiktok' || account.postizIntegrationId === null) {
      throw conflict(
        'This account is not linked to a Postiz channel. Link it on the Accounts page first.',
      );
    }
    if (variant.status === 'published' || variant.status === 'deleted') {
      throw conflict('This account is already marked as posted.');
    }
    const postiz = configured();
    const video = loadPostContent(db, [post.id]).get(post.id)?.video ?? null;
    if (video === null) {
      throw conflict('This trend has no video. Only videos can be sent to the TikTok inbox.');
    }
    if (video.video.mimeType !== POSTIZ_VIDEO_TYPE) throw conflict(POSTIZ_MP4_ONLY_MESSAGE);
    if (variant.caption.length > TIKTOK_CAPTION_MAX) {
      throw conflict(
        `The caption is ${variant.caption.length} characters long. TikTok allows ${TIKTOK_CAPTION_MAX}. Shorten it on the post's page.`,
      );
    }

    const uploaded = await uploadVideo(deps, postiz, video.video);
    if (uploaded.kind === 'missing') {
      throw conflict('The stored video could not be read, so nothing was sent.');
    }
    if (uploaded.kind === 'failed') {
      throw asHttpError(explainPostizFailure(uploaded.failure, 'upload'));
    }
    const sentAt = now();
    const created = await deps.client.createTiktokPost(postiz, {
      integrationId: account.postizIntegrationId,
      content: variant.caption,
      media: uploaded.media,
      options: INBOX_OPTIONS,
      date: sentAt,
    });
    if (!created.ok) {
      const failure = created.failure;
      logger.warn('Postiz refused to send a trend to the TikTok inbox', {
        variantId,
        status: failure.kind === 'api' ? failure.httpStatus : failure.kind,
      });
      if (failure.kind === 'unreachable' || failure.kind === 'unexpected') {
        throw new HttpError(
          502,
          'internal_error',
          'Postiz did not confirm the request. The video may or may not be in the TikTok inbox. Check the inbox in the TikTok app before sending it again.',
        );
      }
      throw asHttpError(explainPostizFailure(failure, 'post'));
    }
    db.update(publicationVariants)
      .set({ inboxSentAt: sentAt, inboxPostizPostId: created.data.postId, updatedAt: sentAt })
      .where(eq(publicationVariants.id, variant.id))
      .run();
    logger.info('Trend sent to the TikTok inbox through Postiz', { variantId });
    const body: SendToTiktokInboxResponse = { sentAt: sentAt.toISOString() };
    return c.json(body);
  });

  return router;
}
