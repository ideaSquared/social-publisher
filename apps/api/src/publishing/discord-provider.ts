import { eq } from 'drizzle-orm';
import { discordSendsVideoAsLink, formatAccountName, parseDiscordWebhookUrl } from '@sp/contracts';
import type { DiscordWebhookAddress } from '@sp/contracts';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { Logger } from '../logger.js';
import { discordErrorCode, stringField } from '../discord/client.js';
import type { DiscordClient, DiscordReply, ExecutePayload } from '../discord/client.js';
import type { VideoStorage } from '../media/video-storage.js';
import { decryptWebhook } from '../discord/webhook-crypto.js';
import type {
  ExistsOutcome,
  PostReference,
  PublishOutcome,
  PublishRequest,
  PublishVideo,
  RecoveryOutcome,
  RemoveOutcome,
  SocialProvider,
} from './provider.js';

const { socialAccounts } = schema;

export interface DiscordProviderOptions {
  readonly db: Database;
  /** Undefined when no encryption secret is set. Publishing then fails as "not connected". */
  readonly secret: string | undefined;
  readonly client: DiscordClient;
  readonly logger: Logger;
  readonly now?: () => Date;
  /** Where a video is read from to attach it to a message. Without it, a video goes as a link. */
  readonly videoStorage?: Pick<VideoStorage, 'stream'>;
}

const CONTENT_MAX = 2000;
/** A message holds at most 10 embeds. https://docs.discord.com/developers/resources/message */
const EMBEDS_MAX = 10;
const REPLACE_HINT = 'Set a new webhook for this account in the workspace accounts section.';

/** Discord's own words for "the webhook is gone" or "this token is wrong". */
/** Discord's code for a message that does not exist (any more) on this webhook. UNVERIFIED for a deleted one: see docs/setup/discord-webhook.md. */
const UNKNOWN_MESSAGE = 10008;
const WEBHOOK_GONE_CODES: ReadonlySet<number> = new Set([10015, 50027]);
/** The request was understood and refused for what it contains. Sending it again changes nothing. */
const REFUSED_CODES: ReadonlySet<number> = new Set([50006, 50035, 40005]);

type Failure = Extract<PublishOutcome, { kind: 'retry' | 'rejected' | 'not_connected' }>;

interface Target {
  readonly address: DiscordWebhookAddress;
  readonly guildId: string | null;
}

/**
 * The external ID of a Discord message is `<webhookId>:<messageId>`. The webhook ID is not secret
 * (only the token is). It records which webhook sent the message, because a webhook can only
 * delete and read its own messages, and Discord answers Unknown Message for any other.
 */
const encodeMessageRef = (webhookId: string, messageId: string): string =>
  `${webhookId}:${messageId}`;

function decodeMessageRef(
  externalPostId: string,
): { readonly webhookId: string; readonly messageId: string } | undefined {
  const [webhookId, messageId, ...rest] = externalPostId.split(':');
  if (webhookId === undefined || messageId === undefined || rest.length > 0) return undefined;
  return webhookId === '' || messageId === '' ? undefined : { webhookId, messageId };
}

const NOT_THIS_WEBHOOK =
  'This message was sent by an earlier webhook, so the app cannot delete or check it. Delete it in Discord yourself, then use Mark as deleted.';

const isFailure = (value: unknown): value is Failure =>
  typeof value === 'object' && value !== null && 'kind' in value;

/**
 * Posts to a Discord channel through the account's stored incoming webhook.
 * https://docs.discord.com/developers/resources/webhook
 *
 * One request does it: `POST /webhooks/{id}/{token}?wait=true`, with the caption as `content`,
 * the image as an embed (Discord fetches it from its public https address), and
 * `allowed_mentions: { parse: [] }` always, so a caption cannot ping @everyone, a role or anyone.
 * `wait=true` makes Discord return the message, whose ID is the external ID.
 *
 * Safety: the checkpoint is written before the request. A webhook has no idempotency key, and
 * messages cannot be listed through a webhook, so after the request has been sent there is no
 * way to ask whether it arrived. A timeout, a dropped connection, or a server error without a
 * Discord error body is therefore `uncertain` and is never retried automatically.
 *
 * `remove` is `DELETE /webhooks/{id}/{token}/messages/{message}` and `exists` is `GET` on the
 * same path, both with the address that `targetFor` gives and the external ID this adapter
 * stores (the message ID). A webhook can only delete and read its own messages.
 */
export function createDiscordProvider(options: DiscordProviderOptions): SocialProvider {
  const { db, client, logger } = options;
  const now = (): Date => options.now?.() ?? new Date();

  /** The webhook is gone or its token is wrong: only a new webhook fixes it. */
  function needsNewWebhook(accountId: string, name: string): Failure {
    db.update(socialAccounts)
      .set({ connectionStatus: 'needs_attention', updatedAt: now() })
      .where(eq(socialAccounts.id, accountId))
      .run();
    return {
      kind: 'not_connected',
      message: `Discord no longer accepts the webhook for ${name}. It may have been deleted. ${REPLACE_HINT}`,
    };
  }

  async function targetFor(request: Pick<PublishRequest, 'account'>): Promise<Target | Failure> {
    const row = db
      .select({
        ciphertext: socialAccounts.discordWebhookCiphertext,
        guildId: socialAccounts.discordGuildId,
        status: socialAccounts.connectionStatus,
      })
      .from(socialAccounts)
      .where(eq(socialAccounts.id, request.account.id))
      .get();
    const name = formatAccountName(request.account.platform, request.account.handle);
    if (row === undefined || row.ciphertext === null || row.status === 'not_connected') {
      return {
        kind: 'not_connected',
        message: `${name} has no Discord webhook. Set one in the workspace accounts section.`,
      };
    }
    if (options.secret === undefined || options.secret === '') {
      return {
        kind: 'not_connected',
        message:
          'The app has no encryption secret, so the Discord webhook cannot be read. See docs/setup/discord-webhook.md.',
      };
    }
    if (row.status === 'needs_attention') {
      return {
        kind: 'not_connected',
        message: `The Discord webhook for ${name} needs to be replaced. ${REPLACE_HINT}`,
      };
    }
    try {
      const address = parseDiscordWebhookUrl(
        await decryptWebhook(row.ciphertext, options.secret, request.account.id),
      );
      if (address === null) throw new Error('unreadable');
      return { address, guildId: row.guildId };
    } catch {
      return {
        kind: 'not_connected',
        message: `The stored Discord webhook for ${name} could not be read. This happens after the encryption secret changes. ${REPLACE_HINT}`,
      };
    }
  }

  /** Turns what `targetFor` could not give into a reason for a removal call. */
  const asRemoval = (failure: Failure): RemoveOutcome =>
    failure.kind === 'not_connected'
      ? { kind: 'not_connected', message: failure.message }
      : { kind: 'failed', message: failure.message };

  /** The message ID, when this account's current webhook is the one that sent the message. */
  function ownMessage(target: Target, externalPostId: string): string | undefined {
    const ref = decodeMessageRef(externalPostId);
    return ref !== undefined && ref.webhookId === target.address.id ? ref.messageId : undefined;
  }

  /** `exists` and `remove` share this look. Only 200, and 404 with Unknown Message, are answers. */
  async function lookUp(target: Target, messageId: string): Promise<ExistsOutcome> {
    const reply = await client.getMessage(target.address, messageId);
    if (reply.kind === 'unreachable') {
      return { kind: 'unknown', message: 'Discord could not be reached to ask about the message.' };
    }
    if (reply.status >= 200 && reply.status < 300) return { kind: 'exists' };
    if (reply.status === 404 && discordErrorCode(reply.body) === UNKNOWN_MESSAGE) {
      return { kind: 'gone' };
    }
    return {
      kind: 'unknown',
      message: `Discord could not say whether the message is still there (status ${reply.status}).`,
    };
  }

  /**
   * A video is attached when it is under Discord's limit for one file (20 MiB, "the default limit
   * for all users"), so it plays in the channel. A bigger one goes as its public address in the
   * message, with the cover as the picture. Both are one message and one request, so the
   * "uncertain" rules are the same as for an image. See docs/setup/discord-webhook.md.
   */
  async function sendVideo(
    request: PublishRequest,
    video: PublishVideo,
    target: Target,
  ): Promise<{ readonly reply: DiscordReply } | { readonly failure: Failure }> {
    const attach = !discordSendsVideoAsLink(video.fileSize) && options.videoStorage !== undefined;
    const caption = request.caption.trim();
    if (attach) {
      const storage = options.videoStorage;
      const extension = video.mimeType === 'video/quicktime' ? 'mov' : 'mp4';
      const base = video.filename.replace(/\.[A-Za-z0-9]{1,5}$/, '');
      // The name goes into a form header: letters, digits and a few marks only.
      const filename = `${base.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'video'}.${extension}`;
      await request.saveCheckpoint({ stage: 'publishing', startedAt: String(now().getTime()) });
      let missing = false;
      const reply = await client.executeWithFile(
        target.address,
        {
          ...(caption === '' ? {} : { content: request.caption }),
          attachments: [{ id: 0, filename }],
          allowed_mentions: { parse: [] },
        },
        {
          filename,
          contentType: video.mimeType,
          size: video.fileSize,
          open: async () => {
            const stream = storage === undefined ? null : await storage.stream(video.storageKey);
            missing = stream === null;
            return stream;
          },
        },
      );
      // The file was not there, so nothing was sent.
      if (missing) {
        return {
          failure: {
            kind: 'rejected',
            message: 'The video file is missing from storage, so it cannot be sent to Discord.',
          },
        };
      }
      return { reply };
    }
    if (!video.publiclyReachable) {
      return {
        failure: {
          kind: 'rejected',
          message:
            'The site address (PUBLIC_ORIGIN) is not set to an https address, so the message cannot link to the video.',
        },
      };
    }
    const content = caption === '' ? video.url : `${request.caption}\n\n${video.url}`;
    if (content.length > CONTENT_MAX) {
      return {
        failure: {
          kind: 'rejected',
          message: `The caption and the link to the video are longer than Discord's limit of ${CONTENT_MAX} characters. Shorten the caption.`,
        },
      };
    }
    await request.saveCheckpoint({ stage: 'publishing', startedAt: String(now().getTime()) });
    return {
      reply: await client.execute(target.address, {
        content,
        ...(video.cover !== null && video.cover.publiclyReachable
          ? { embeds: [{ image: { url: video.cover.url } }] }
          : {}),
        allowed_mentions: { parse: [] },
      }),
    };
  }

  function payloadFor(request: PublishRequest): ExecutePayload {
    const caption = request.caption.trim();
    return {
      ...(caption === '' ? {} : { content: request.caption }),
      // One embed for each image: Discord shows them one under another, up to 10 in a message.
      // Embeds that share a `url` are not combined into a gallery here (UNVERIFIED either way).
      ...(request.images.length === 0
        ? {}
        : { embeds: request.images.map((image) => ({ image: { url: image.url } })) }),
      allowed_mentions: { parse: [] },
    };
  }

  /** Turns Discord's reply to the send into an outcome. */
  function outcomeOf(reply: DiscordReply, request: PublishRequest, target: Target): PublishOutcome {
    const name = formatAccountName(request.account.platform, request.account.handle);
    if (reply.kind === 'unreachable') {
      return {
        kind: 'uncertain',
        message:
          'Contact with Discord was lost while sending. Discord cannot be asked whether the message arrived: check the channel before posting again.',
      };
    }
    const { status, body } = reply;
    const code = discordErrorCode(body);
    if (status >= 200 && status < 300) {
      const messageId = stringField(body, 'id');
      const channelId = stringField(body, 'channel_id');
      if (messageId === undefined || channelId === undefined) {
        return {
          kind: 'uncertain',
          message:
            'Discord accepted the message but did not say which one it is. Check the channel before posting again.',
        };
      }
      const guild = stringField(body, 'guild_id') ?? target.guildId;
      return {
        kind: 'published',
        // The webhook that sent it is part of the ID: only that webhook can delete or read it.
        externalPostId: encodeMessageRef(target.address.id, messageId),
        ...(guild === null
          ? {}
          : { permalink: `https://discord.com/channels/${guild}/${channelId}/${messageId}` }),
      };
    }
    if (status === 429) {
      return {
        kind: 'retry',
        message: 'Discord is limiting this webhook. It will be tried again later.',
        retryAfterMs: reply.retryAfterMs,
      };
    }
    if (status === 404 || status === 401 || (code !== undefined && WEBHOOK_GONE_CODES.has(code))) {
      return needsNewWebhook(request.account.id, name);
    }
    if (status === 403) {
      return {
        kind: 'not_connected',
        message: `Discord refused the webhook for ${name}. ${REPLACE_HINT}`,
      };
    }
    if ((code !== undefined && REFUSED_CODES.has(code)) || status === 400 || status === 413) {
      return { kind: 'rejected', message: `Discord refused this post: ${discordMessage(body)}` };
    }
    if (status >= 500) {
      // A server error with one of Discord's own error bodies is a definite refusal. Without
      // one, it may have come from something in front of Discord after the message was made.
      return code === undefined
        ? {
            kind: 'uncertain',
            message: `Discord answered with an error (${status}) that does not say whether the message was sent. Check the channel before posting again.`,
          }
        : {
            kind: 'retry',
            message: 'Discord had a temporary problem. It will be tried again later.',
          };
    }
    return { kind: 'rejected', message: `Discord refused this post (status ${status}).` };
  }

  return {
    platform: 'discord',

    async publish(request: PublishRequest): Promise<PublishOutcome> {
      const target = await targetFor(request);
      if (isFailure(target)) return target;
      if (request.video !== null) {
        if (request.caption.length > CONTENT_MAX) {
          return {
            kind: 'rejected',
            message: `The caption is longer than Discord's limit of ${CONTENT_MAX} characters.`,
          };
        }
        const sent = await sendVideo(request, request.video, target);
        if ('failure' in sent) return sent.failure;
        const outcome = outcomeOf(sent.reply, request, target);
        if (outcome.kind === 'uncertain') {
          logger.warn('Discord publish result unclear', { variantId: request.variantId });
        }
        return outcome;
      }
      if (request.images.length === 0 && request.caption.trim() === '') {
        return { kind: 'rejected', message: 'This post has no text and no image.' };
      }
      if (request.caption.length > CONTENT_MAX) {
        return {
          kind: 'rejected',
          message: `The caption is longer than Discord's limit of ${CONTENT_MAX} characters.`,
        };
      }
      if (request.images.length > EMBEDS_MAX) {
        return {
          kind: 'rejected',
          message: `This post has ${request.images.length} images. A Discord message holds ${EMBEDS_MAX}.`,
        };
      }
      if (request.images.some((image) => !image.publiclyReachable)) {
        return {
          kind: 'rejected',
          message:
            'The site address (PUBLIC_ORIGIN) is not set to an https address, so Discord cannot be told where to fetch the image.',
        };
      }
      // After this checkpoint, the next call may put the message in the channel.
      await request.saveCheckpoint({ stage: 'publishing', startedAt: String(now().getTime()) });
      const reply = await client.execute(target.address, payloadFor(request));
      const outcome = outcomeOf(reply, request, target);
      if (outcome.kind === 'uncertain') {
        logger.warn('Discord publish result unclear', { variantId: request.variantId });
      }
      return outcome;
    },

    async exists(request: PostReference): Promise<ExistsOutcome> {
      const target = await targetFor(request);
      if (isFailure(target)) return { kind: 'unknown', message: target.message };
      const messageId = ownMessage(target, request.externalPostId);
      if (messageId === undefined) return { kind: 'unknown', message: NOT_THIS_WEBHOOK };
      return lookUp(target, messageId);
    },

    async remove(request: PostReference): Promise<RemoveOutcome> {
      const target = await targetFor(request);
      if (isFailure(target)) return asRemoval(target);
      const name = formatAccountName(request.account.platform, request.account.handle);
      const messageId = ownMessage(target, request.externalPostId);
      if (messageId === undefined) return { kind: 'delete_by_hand', message: NOT_THIS_WEBHOOK };
      const reply = await client.deleteMessage(target.address, messageId);
      if (reply.kind === 'unreachable') {
        // No answer. The delete may have gone through, so ask before saying anything.
        const seen = await lookUp(target, messageId);
        if (seen.kind === 'gone') return { kind: 'removed' };
        return {
          kind: 'retry',
          message:
            'Contact with Discord was lost while deleting. Check whether the message is still in the channel, then try again.',
        };
      }
      const { status, body } = reply;
      const code = discordErrorCode(body);
      if (status >= 200 && status < 300) return { kind: 'removed' };
      if (status === 404 && code === UNKNOWN_MESSAGE) return { kind: 'already_gone' };
      if (status === 401 || (code !== undefined && WEBHOOK_GONE_CODES.has(code))) {
        return asRemoval(needsNewWebhook(request.account.id, name));
      }
      if (status === 429) {
        return {
          kind: 'retry',
          message: 'Discord is limiting this webhook. Try again later.',
        };
      }
      if (status === 403) {
        return {
          kind: 'not_connected',
          message: `Discord refused the webhook for ${name}. ${REPLACE_HINT}`,
        };
      }
      if (status >= 500) {
        return { kind: 'retry', message: 'Discord had a temporary problem. Try again later.' };
      }
      return {
        kind: 'failed',
        message: `Discord would not delete the message (status ${status}): ${discordMessage(body)}`,
      };
    },

    async recover(request): Promise<RecoveryOutcome> {
      // Nothing was recorded: nothing had been sent.
      if (request.checkpoint === null) return { kind: 'not_published' };
      // Sent, with no answer recorded. A webhook cannot list its messages, so there is no way to look.
      return {
        kind: 'uncertain',
        message:
          'The attempt was interrupted after the message may have been sent, and Discord cannot be asked. Check the channel before posting again.',
      };
    },
  };
}

function discordMessage(body: unknown): string {
  return stringField(body, 'message') ?? 'no reason given';
}
