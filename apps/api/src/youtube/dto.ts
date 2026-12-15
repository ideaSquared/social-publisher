import type { YoutubeAccountDto } from '@sp/contracts';
import type { YoutubeConnection } from '../db/index.js';

/** How an account's YouTube connection is shown. No token is in it. */
export function toYoutubeDto(connection: YoutubeConnection | undefined): YoutubeAccountDto | null {
  if (connection === undefined) return null;
  return {
    state: connection.status === 'connected' ? 'connected' : 'needs_attention',
    channelTitle: connection.channelTitle,
    channelHandle: connection.channelHandle,
    channelId: connection.channelId,
    message: connection.status === 'connected' ? null : connection.statusMessage,
  };
}
