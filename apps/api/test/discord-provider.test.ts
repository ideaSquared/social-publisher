import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import { createDiscordClient } from '../src/discord/client.js';
import { encryptWebhook } from '../src/discord/webhook-crypto.js';
import type { LogFields, Logger } from '../src/logger.js';
import { createDiscordProvider } from '../src/publishing/discord-provider.js';
import type { PublishOutcome, PublishRequest } from '../src/publishing/provider.js';
import { FakeDiscord, WEBHOOK_TOKEN, WEBHOOK_URL } from './fake-discord.js';
import { createBrand, createOrganisation, createWorkspace, withDb } from './helpers.js';

const SECRET = 'discord-provider-secret-not-real';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const IMAGE = { url: 'https://app.test/media/abc', publiclyReachable: true, width: 1, height: 1 };
const MESSAGE = { id: '444444444444444444', channel_id: '222222222222222222' };

let workspaceId: string;
let brandId: string;
let discord: FakeDiscord;
let counter = 0;
let logged: string[] = [];

const capturingLogger: Logger = {
  info: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
  warn: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
  error: (message: string, fields?: LogFields) =>
    void logged.push(JSON.stringify({ message, fields })),
};

beforeAll(async () => {
  const organisationId = await createOrganisation('Discord Provider Org');
  workspaceId = await createWorkspace(organisationId, 'Discord Provider Workspace');
  brandId = await createBrand(workspaceId, 'Discord Provider Brand');
});

beforeEach(() => {
  discord = new FakeDiscord();
  logged = [];
});

interface AccountOptions {
  readonly webhook?: boolean;
  readonly status?: 'connected' | 'needs_attention' | 'not_connected';
  readonly encryptedWith?: string;
  readonly guildId?: string | null;
}

async function makeAccount(options: AccountOptions = {}) {
  counter += 1;
  const id = crypto.randomUUID();
  const handle = `Provider Server ${counter}`;
  const ciphertext =
    options.webhook === false
      ? null
      : await encryptWebhook(WEBHOOK_URL, options.encryptedWith ?? SECRET, id);
  await withDb((db) => {
    db.insert(schema.socialAccounts)
      .values({
        id,
        workspaceId,
        brandId,
        platform: 'discord',
        handle,
        connectionStatus: options.status ?? 'connected',
        discordWebhookCiphertext: ciphertext,
        discordChannelId: '222222222222222222',
        discordGuildId: options.guildId === undefined ? '333333333333333333' : options.guildId,
      })
      .run();
  });
  return { id, handle };
}

const status = (accountId: string) =>
  withDb(
    (db) =>
      db
        .select({ value: schema.socialAccounts.connectionStatus })
        .from(schema.socialAccounts)
        .where(eq(schema.socialAccounts.id, accountId))
        .get()?.value,
  );

interface Run {
  readonly outcome: PublishOutcome;
  readonly checkpoints: Array<Record<string, string>>;
}

async function publish(
  account: { id: string; handle: string },
  overrides: Partial<Pick<PublishRequest, 'caption' | 'image'>> = {},
  secret: string | null = SECRET,
): Promise<Run> {
  const checkpoints: Array<Record<string, string>> = [];
  const outcome = await withDb(async (db) => {
    const instance = createDiscordProvider({
      db,
      secret: secret ?? undefined,
      client: createDiscordClient({ fetch: discord.fetch }),
      logger: capturingLogger,
      now: () => NOW,
    });
    return instance.publish({
      variantId: crypto.randomUUID(),
      account: {
        id: account.id,
        platform: 'discord',
        handle: account.handle,
        connectionStatus: 'connected',
      },
      caption: 'Hello @everyone',
      image: null,
      checkpoint: null,
      saveCheckpoint: (checkpoint) => {
        checkpoints.push({ ...checkpoint });
        return Promise.resolve();
      },
      ...overrides,
    });
  });
  return { outcome, checkpoints };
}

describe('publishing to a Discord webhook', () => {
  it('sends text with wait=true and no mentions, and reports the message and its link', async () => {
    const account = await makeAccount();
    discord.next({ status: 200, body: MESSAGE });
    const { outcome, checkpoints } = await publish(account);
    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: MESSAGE.id,
      permalink: `https://discord.com/channels/333333333333333333/${MESSAGE.channel_id}/${MESSAGE.id}`,
    });
    expect(checkpoints).toHaveLength(1);
    const [call] = discord.calls;
    expect(call?.method).toBe('POST');
    expect(call?.url).toBe(`${WEBHOOK_URL}?wait=true`);
    expect(call?.body).toEqual({ content: 'Hello @everyone', allowed_mentions: { parse: [] } });
  });

  it('sends the image as an embed, with the caption', async () => {
    const account = await makeAccount();
    discord.next({ status: 200, body: MESSAGE });
    await publish(account, { image: IMAGE });
    expect(discord.calls[0]?.body).toEqual({
      content: 'Hello @everyone',
      embeds: [{ image: { url: IMAGE.url } }],
      allowed_mentions: { parse: [] },
    });
  });

  it('sends an image alone, without empty content', async () => {
    const account = await makeAccount();
    discord.next({ status: 200, body: MESSAGE });
    await publish(account, { image: IMAGE, caption: '   ' });
    expect(discord.calls[0]?.body).toEqual({
      embeds: [{ image: { url: IMAGE.url } }],
      allowed_mentions: { parse: [] },
    });
  });

  it('omits the link when the server is unknown', async () => {
    const account = await makeAccount({ guildId: null });
    discord.next({ status: 200, body: MESSAGE });
    const { outcome } = await publish(account);
    expect(outcome).toEqual({ kind: 'published', externalPostId: MESSAGE.id });
  });

  it('rejects a post with neither text nor image, and an unreachable image, before sending', async () => {
    const account = await makeAccount();
    expect((await publish(account, { caption: ' ' })).outcome.kind).toBe('rejected');
    const unreachable = await publish(account, { image: { ...IMAGE, publiclyReachable: false } });
    expect(unreachable.outcome.kind).toBe('rejected');
    expect((await publish(account, { caption: 'x'.repeat(2001) })).outcome.kind).toBe('rejected');
    expect(discord.calls).toHaveLength(0);
  });

  it('is not connected without a webhook, with the account not connected, or without a secret', async () => {
    const none = await makeAccount({ webhook: false, status: 'not_connected' });
    expect((await publish(none)).outcome.kind).toBe('not_connected');
    const attention = await makeAccount({ status: 'needs_attention' });
    expect((await publish(attention)).outcome.kind).toBe('not_connected');
    const ok = await makeAccount();
    expect((await publish(ok, {}, null)).outcome.kind).toBe('not_connected');
    expect(discord.calls).toHaveLength(0);
  });

  it('is not connected when the secret has changed', async () => {
    const account = await makeAccount({ encryptedWith: 'another-secret' });
    const { outcome } = await publish(account);
    expect(outcome.kind).toBe('not_connected');
    expect(discord.calls).toHaveLength(0);
  });

  it.each([
    [404, { code: 10015, message: 'Unknown Webhook' }],
    [401, { code: 50027, message: 'Invalid Webhook Token' }],
    [404, undefined],
  ])(
    'treats %s as a deleted webhook: not connected, needs a new one, never retried',
    async (code, body) => {
      const account = await makeAccount();
      discord.next({ status: code, body });
      const { outcome } = await publish(account);
      expect(outcome.kind).toBe('not_connected');
      expect(await status(account.id)).toBe('needs_attention');
      expect(discord.calls).toHaveLength(1);
    },
  );

  it.each([
    [400, 50006],
    [400, 50035],
    [413, 40005],
    [400, undefined],
  ])('rejects status %s code %s', async (code, errorCode) => {
    const account = await makeAccount();
    discord.next({ status: code, body: { code: errorCode, message: 'No.' } });
    const { outcome } = await publish(account);
    expect(outcome.kind).toBe('rejected');
    expect(await status(account.id)).toBe('connected');
  });

  it('retries a rate limit later, honouring retry_after', async () => {
    const account = await makeAccount();
    discord.next({
      status: 429,
      body: { message: 'You are being rate limited.', retry_after: 12.4, global: false },
    });
    const { outcome } = await publish(account);
    expect(outcome).toMatchObject({ kind: 'retry', retryAfterMs: 12_400 });
  });

  it('falls back to the Retry-After header', async () => {
    const account = await makeAccount();
    discord.next({ status: 429, body: {}, headers: { 'Retry-After': '3' } });
    expect((await publish(account)).outcome).toMatchObject({ kind: 'retry', retryAfterMs: 3000 });
  });

  it('is uncertain, never retry, when the request got no answer', async () => {
    for (const throws of ['network', 'timeout'] as const) {
      const account = await makeAccount();
      discord.next({ throws });
      const { outcome, checkpoints } = await publish(account);
      expect(outcome.kind).toBe('uncertain');
      expect(checkpoints).toHaveLength(1);
    }
  });

  it('is uncertain for a server error without a Discord error body, and a retry with one', async () => {
    const account = await makeAccount();
    discord.next({ status: 502 });
    expect((await publish(account)).outcome.kind).toBe('uncertain');
    discord.next({ status: 500, body: { code: 0, message: '500: Internal Server Error' } });
    expect((await publish(account)).outcome.kind).toBe('retry');
  });

  it('is uncertain when Discord accepts the message but names none', async () => {
    const account = await makeAccount();
    discord.next({ status: 200, body: {} });
    expect((await publish(account)).outcome.kind).toBe('uncertain');
  });

  it('never logs the webhook address or token', async () => {
    const account = await makeAccount();
    discord.next({ throws: 'network' });
    discord.next({ status: 404, body: { code: 10015 } });
    await publish(account);
    await publish(account);
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) expect(line).not.toContain(WEBHOOK_TOKEN);
  });
});

describe('recovering an interrupted attempt', () => {
  async function recover(checkpoint: Record<string, string> | null) {
    const account = await makeAccount();
    return withDb((db) =>
      createDiscordProvider({
        db,
        secret: SECRET,
        client: createDiscordClient({ fetch: discord.fetch }),
        logger: capturingLogger,
      }).recover({
        variantId: crypto.randomUUID(),
        account: {
          id: account.id,
          platform: 'discord',
          handle: account.handle,
          connectionStatus: 'connected',
        },
        caption: 'Hello',
        image: null,
        checkpoint,
      }),
    );
  }

  it('says nothing was sent when no checkpoint was written', async () => {
    expect(await recover(null)).toEqual({ kind: 'not_published' });
  });

  it('is uncertain after the checkpoint, and sends nothing', async () => {
    const result = await recover({ stage: 'publishing', startedAt: '1' });
    expect(result.kind).toBe('uncertain');
    expect(discord.calls).toHaveLength(0);
  });
});
