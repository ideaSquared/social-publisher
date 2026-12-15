import { and, eq, ne } from 'drizzle-orm';
import { YOUTUBE_SCOPE } from '@sp/contracts';
import type { YoutubeResult } from '@sp/contracts';
import type { Database, SocialAccount } from '../db/index.js';
import { schema } from '../db/index.js';
import { isUniqueViolation } from '../http/errors.js';
import type { Logger } from '../logger.js';
import type { ChannelInfo, YoutubeClient } from './client.js';
import type { ConfiguredYoutube } from './config.js';
import { encryptYoutubeToken } from './token-crypto.js';

const { youtubeConnections, socialAccounts } = schema;

export interface ConnectRequest {
  readonly db: Database;
  readonly client: YoutubeClient;
  readonly youtube: ConfiguredYoutube;
  readonly logger: Logger;
  readonly now: Date;
  readonly account: SocialAccount;
  readonly userId: string;
  /** The code from the callback. Already URL-decoded by the router. */
  readonly code: string;
  readonly redirectUri: string;
}

/**
 * Which channel the login is for. `channels.list?mine=true` lists the channels of the identity
 * that was chosen in Google's own chooser, so a Brand Account login lists the Brand Account's
 * channel (UNVERIFIED: the page does not say how `mine` behaves with several channels, so the
 * app does not guess). One channel is used. Several are narrowed to the one whose @handle is the
 * account's own, and refused when that does not single one out.
 */
export function pickChannel(
  channels: readonly ChannelInfo[],
  accountHandle: string,
): ChannelInfo | 'none' | 'several' {
  if (channels.length === 0) return 'none';
  const [only] = channels;
  if (channels.length === 1 && only !== undefined) return only;
  const matching = channels.filter(
    (channel) =>
      channel.handle !== null && channel.handle.toLowerCase() === accountHandle.toLowerCase(),
  );
  const [match] = matching;
  return matching.length === 1 && match !== undefined ? match : 'several';
}

/**
 * Exchanges the login code for tokens, reads which channel the login is for, encrypts and stores
 * the tokens, and links the account. Connecting an account that already has a login replaces it,
 * so "Reconnect" is the same call.
 */
export async function createdConnection(request: ConnectRequest): Promise<YoutubeResult> {
  const { db, client, youtube, logger, now, account } = request;
  const exchanged = await client.exchangeCode(youtube, request.code, request.redirectUri);
  if (!exchanged.ok) {
    logger.warn('Google did not exchange the YouTube login code', {
      accountId: account.id,
      failure: exchanged.failure.kind === 'api' ? exchanged.failure.code : 'unreachable',
    });
    return 'exchange_failed';
  }
  const tokens = exchanged.data;
  const revokeQuietly = async (): Promise<void> => {
    await client.revoke(tokens.refreshToken ?? tokens.accessToken);
  };
  if (!tokens.scope.split(' ').includes(YOUTUBE_SCOPE)) {
    // Without the YouTube permission nothing can be posted. The login is not kept.
    await revokeQuietly();
    return 'scope_missing';
  }
  if (tokens.refreshToken === null) {
    // Without a refresh token the login would stop working within the hour.
    await revokeQuietly();
    return 'no_refresh_token';
  }
  const channels = await client.channels(tokens.accessToken);
  if (!channels.ok) {
    logger.warn('YouTube did not list the channel of a login', { accountId: account.id });
    await revokeQuietly();
    return 'exchange_failed';
  }
  const channel = pickChannel(channels.data, account.handle);
  if (channel === 'none' || channel === 'several') {
    await revokeQuietly();
    return channel === 'none' ? 'no_channel' : 'several_channels';
  }

  const taken = db
    .select({ id: youtubeConnections.id })
    .from(youtubeConnections)
    .where(
      and(
        eq(youtubeConnections.channelId, channel.id),
        ne(youtubeConnections.socialAccountId, account.id),
      ),
    )
    .get();
  if (taken !== undefined) {
    await revokeQuietly();
    return 'already_used';
  }

  const existing = db
    .select()
    .from(youtubeConnections)
    .where(eq(youtubeConnections.socialAccountId, account.id))
    .get();
  const connectionId = existing?.id ?? crypto.randomUUID();
  const [access, refresh] = await Promise.all([
    encryptYoutubeToken(tokens.accessToken, youtube.clientSecret, connectionId, 'access'),
    encryptYoutubeToken(tokens.refreshToken, youtube.clientSecret, connectionId, 'refresh'),
  ]);
  try {
    db.transaction((tx) => {
      const values = {
        channelId: channel.id,
        channelTitle: channel.title === '' ? null : channel.title,
        channelHandle: channel.handle,
        scopes: tokens.scope,
        accessTokenCiphertext: access,
        refreshTokenCiphertext: refresh,
        accessExpiresAt: tokens.accessExpiresAt,
        status: 'connected' as const,
        statusMessage: null,
        updatedAt: now,
      };
      if (existing === undefined) {
        tx.insert(youtubeConnections)
          .values({
            id: connectionId,
            socialAccountId: account.id,
            createdBy: request.userId,
            ...values,
            createdAt: now,
          })
          .run();
      } else {
        tx.update(youtubeConnections)
          .set(values)
          .where(eq(youtubeConnections.id, connectionId))
          .run();
      }
      tx.update(socialAccounts)
        .set({
          youtubeConnectionId: connectionId,
          connectionStatus: 'connected',
          // Filled in only when the person left them empty.
          ...(account.profileUrl === null && channel.handle !== null
            ? { profileUrl: `https://www.youtube.com/@${channel.handle}` }
            : {}),
          ...(account.displayName === '' && channel.title !== ''
            ? { displayName: channel.title }
            : {}),
          updatedAt: now,
        })
        .where(eq(socialAccounts.id, account.id))
        .run();
    });
  } catch (error) {
    if (isUniqueViolation(error)) return 'already_used';
    throw error;
  }
  logger.info('YouTube login completed', {
    accountId: account.id,
    namedByYoutube: channel.handle !== null,
  });
  return 'connected';
}
