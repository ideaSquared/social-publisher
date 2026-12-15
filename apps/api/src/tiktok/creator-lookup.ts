import { eq } from 'drizzle-orm';
import type { TiktokCreatorFacts } from '@sp/contracts';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { TiktokAccess } from './access.js';
import type { TiktokClient } from './client.js';
import { factsFromCreator } from './dto.js';
import { explainFailure } from './messages.js';

/** What a connection test needs to know about the TikTok account before it posts. */
export type CreatorLookup = (
  accountId: string,
) => Promise<
  | { readonly kind: 'ok'; readonly facts: TiktokCreatorFacts }
  | { readonly kind: 'failed'; readonly message: string }
>;

/** Reads creator info from TikTok (the login kept fresh) and stores what it says. */
export function createCreatorLookup(options: {
  readonly db: Database;
  readonly client: TiktokClient;
  readonly access: TiktokAccess;
}): CreatorLookup {
  return async (accountId) => {
    const result = await options.access.withToken(accountId, (token) =>
      options.client.creatorInfo(token),
    );
    if (result.kind !== 'reply') return { kind: 'failed', message: result.message };
    if (!result.reply.ok) {
      return { kind: 'failed', message: explainFailure(result.reply.failure).message };
    }
    const facts = factsFromCreator(result.reply.data);
    options.db
      .update(schema.tiktokConnections)
      .set({ creatorFacts: facts, creatorCheckedAt: new Date() })
      .where(eq(schema.tiktokConnections.socialAccountId, accountId))
      .run();
    return { kind: 'ok', facts };
  };
}
