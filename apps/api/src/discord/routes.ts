import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  PLATFORM_RULES,
  parseDiscordWebhookUrl,
  setDiscordWebhookRequestSchema,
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
  invalid,
  notFound,
  parseBody,
  uuidParam,
} from '../http/errors.js';
import type { Logger } from '../logger.js';
import { AssignmentRefused, refuseWhileActive } from '../meta/assignment.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { discordErrorCode, numberField, stringField } from './client.js';
import type { DiscordClient } from './client.js';
import { encryptWebhook } from './webhook-crypto.js';

const { socialAccounts } = schema;

export interface DiscordRoutesDeps {
  readonly db: Database;
  readonly logger: Logger;
  readonly client: DiscordClient;
  /** The secret that encrypts webhooks. Undefined when the Worker has none: see `webhookSecret`. */
  readonly secret: string | undefined;
  readonly now?: () => Date;
}

/** What Discord reports about a webhook that works. The address is not part of it. */
interface WebhookFacts {
  readonly name: string;
  readonly channelId: string;
  readonly guildId: string | null;
}

/**
 * Mounted behind `requireUser`. Setting, replacing and removing the Discord webhook of an
 * account. The address is a secret: it is read from the request, checked, encrypted and
 * forgotten. It is never stored in plain text, returned, logged or put in an error.
 */
export function discordRoutes(deps: DiscordRoutesDeps): Hono<AppEnv> {
  const { db, logger } = deps;
  const router = new Hono<AppEnv>();
  const now = (): Date => deps.now?.() ?? new Date();

  /** The Discord account, for a manager. 404 when it is not visible, 403 when it cannot be managed. */
  function managedDiscordAccount(accountId: string, userId: string, verb: string): SocialAccount {
    const account = db.select().from(socialAccounts).where(eq(socialAccounts.id, accountId)).get();
    const access =
      account === undefined ? undefined : getWorkspaceAccess(db, userId, account.workspaceId);
    if (account === undefined || access === undefined) throw notFound('Account not found.');
    if (!access.canManage) throw forbidden(`You cannot ${verb} for this account.`);
    if (PLATFORM_RULES[account.platform].linkVia !== 'webhook') {
      throw conflict('Only Discord accounts have a webhook.');
    }
    return account;
  }

  const urlProblem = (message: string): HttpError => invalid([{ path: 'url', message }]);

  router.put('/accounts/:accountId/discord-webhook', async (c) => {
    const account = managedDiscordAccount(
      uuidParam(c, 'accountId'),
      currentUser(c).id,
      'set a webhook',
    );
    const body = await parseBody(setDiscordWebhookRequestSchema, c);
    const address = parseDiscordWebhookUrl(body.url);
    if (address === null) throw urlProblem('This is not a Discord webhook address.');
    if (deps.secret === undefined) {
      throw conflict(
        'The app has no encryption secret, so it cannot store a webhook. Set META_APP_SECRET or APP_ENCRYPTION_SECRET: see docs/setup/discord-webhook.md.',
      );
    }

    const reply = await deps.client.getWebhook(address);
    if (reply.kind === 'unreachable') {
      throw new HttpError(502, 'internal_error', 'Discord could not be reached. Try again.');
    }
    const code = discordErrorCode(reply.body);
    if (reply.status === 404 || reply.status === 401 || code === 10015 || code === 50027) {
      throw urlProblem('Discord does not recognise this webhook. It may have been deleted.');
    }
    if (reply.status < 200 || reply.status >= 300) {
      logger.warn('Discord refused to describe a webhook', { status: reply.status });
      throw new HttpError(
        502,
        'internal_error',
        'Discord could not check this webhook. Try again.',
      );
    }
    // A channel follower has no token and cannot be posted to.
    const channelId = stringField(reply.body, 'channel_id');
    if (
      channelId === undefined ||
      stringField(reply.body, 'id') !== address.id ||
      numberField(reply.body, 'type') === 2
    ) {
      throw urlProblem('This is not a webhook that can post messages to a channel.');
    }
    const facts: WebhookFacts = {
      name: stringField(reply.body, 'name') ?? 'Webhook',
      channelId,
      guildId: stringField(reply.body, 'guild_id') ?? null,
    };

    const ciphertext = await encryptWebhook(
      `https://discord.com/api/webhooks/${address.id}/${address.token}`,
      deps.secret,
      account.id,
    );
    db.update(socialAccounts)
      .set({
        discordWebhookCiphertext: ciphertext,
        discordWebhookName: facts.name,
        discordChannelId: facts.channelId,
        discordGuildId: facts.guildId,
        connectionStatus: 'connected',
        updatedAt: now(),
      })
      .where(eq(socialAccounts.id, account.id))
      .run();
    logger.info('Discord webhook saved', { accountId: account.id });
    const dto = getAccountDto(db, account.id);
    if (dto === undefined) throw notFound('Account not found.');
    return c.json({ account: dto });
  });

  router.delete('/accounts/:accountId/discord-webhook', (c) => {
    const account = managedDiscordAccount(
      uuidParam(c, 'accountId'),
      currentUser(c).id,
      'remove a webhook',
    );
    try {
      db.transaction((tx) => {
        if (account.discordWebhookCiphertext === null) return;
        // Removing it returns the account to being posted by hand, so posts waiting to be sent
        // by the app would change how they go out. The same rule as unassigning a Facebook Page.
        refuseWhileActive(tx, account, 'remove the webhook from');
        tx.update(socialAccounts)
          .set({
            discordWebhookCiphertext: null,
            discordWebhookName: null,
            discordChannelId: null,
            discordGuildId: null,
            connectionStatus: 'not_connected',
            updatedAt: now(),
          })
          .where(eq(socialAccounts.id, account.id))
          .run();
      });
    } catch (error) {
      if (error instanceof AssignmentRefused) throw conflict(error.message);
      throw error;
    }
    logger.info('Discord webhook removed', { accountId: account.id });
    const dto = getAccountDto(db, account.id);
    if (dto === undefined) throw notFound('Account not found.');
    return c.json({ account: dto });
  });

  return router;
}
