import { isPrivateOnly, knownPrivacyOptions } from '@sp/contracts';
import type { TiktokAccountDto, TiktokCreatorFacts } from '@sp/contracts';
import type { TiktokConnection } from '../db/index.js';
import type { CreatorInfo } from './client.js';

/** What the scheduling checks keep from creator info. Privacy values this app does not know are dropped. */
export function factsFromCreator(info: CreatorInfo): TiktokCreatorFacts {
  return {
    privacyOptions: knownPrivacyOptions(info.privacyLevelOptions),
    commentDisabled: info.commentDisabled,
    duetDisabled: info.duetDisabled,
    stitchDisabled: info.stitchDisabled,
    maxVideoDurationSec: info.maxVideoPostDurationSec,
  };
}

/** How an account's TikTok login is shown. No token and no ID of TikTok's is in it. */
export function toTiktokDto(connection: TiktokConnection | undefined): TiktokAccountDto | null {
  if (connection === undefined) return null;
  const facts = connection.creatorFacts;
  return {
    state: connection.status === 'connected' ? 'connected' : 'needs_attention',
    username: connection.username,
    nickname: connection.nickname,
    message: connection.status === 'connected' ? null : connection.statusMessage,
    privateOnly: facts === null ? null : isPrivateOnly(facts.privacyOptions),
  };
}
