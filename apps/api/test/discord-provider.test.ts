import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import { createDiscordClient } from '../src/discord/client.js';
import { encryptWebhook } from '../src/discord/webhook-crypto.js';
import type { LogFields, Logger } from '../src/logger.js';
import { createDiscordProvider } from '../src/publishing/discord-provider.js';
import type { ExistsOutcome, PublishOutcome, RemoveOutcome } from '../src/publishing/provider.js';
import {
  FakeDiscord,
  INVALID_WEBHOOK_TOKEN,
  UNKNOWN_WEBHOOK,
  WEBHOOK_ID,
  WEBHOOK_TOKEN,
  WEBHOOK_URL,
} from './fake-discord.js';
import { createBrand, createOrganisation, createWorkspace, withDb } from './helpers.js';
import { imagesOf } from './publish-request.js';
import type { RequestOverrides } from './publish-request.js';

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
  overrides: Pick<RequestOverrides, 'caption' | 'image' | 'images'> = {},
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
      checkpoint: null,
      saveCheckpoint: (checkpoint) => {
        checkpoints.push({ ...checkpoint });
        return Promise.resolve();
      },
      ...imagesOf(overrides, null),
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
      externalPostId: `${WEBHOOK_ID}:${MESSAGE.id}`,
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

  it('sends several images as one message with an embed for each, in order', async () => {
    const account = await makeAccount();
    discord.next({ status: 200, body: MESSAGE });
    const images = [1, 2, 3].map((n) => ({ ...IMAGE, id: `asset-${n}`, url: `${IMAGE.url}-${n}` }));
    const { outcome, checkpoints } = await publish(account, { images });
    expect(outcome.kind).toBe('published');
    expect(discord.calls).toHaveLength(1);
    expect(discord.calls[0]?.body).toEqual({
      content: 'Hello @everyone',
      embeds: images.map((image) => ({ image: { url: image.url } })),
      // Nobody can be mentioned by the caption, with one image or several.
      allowed_mentions: { parse: [] },
    });
    expect(discord.embedImages(discord.calls[0])).toEqual(images.map((image) => image.url));
    expect(checkpoints.map((c) => c['stage'])).toEqual(['publishing']);
  });

  it('sends ten images, refuses eleven or an unreachable one, before sending', async () => {
    const account = await makeAccount();
    const many = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        ...IMAGE,
        id: `a${i}`,
        url: `${IMAGE.url}-${i}`,
      }));
    discord.next({ status: 200, body: MESSAGE });
    expect((await publish(account, { images: many(10) })).outcome.kind).toBe('published');
    expect(discord.embedImages(discord.calls[0])).toHaveLength(10);
    const before = discord.calls.length;
    expect((await publish(account, { images: many(11) })).outcome.kind).toBe('rejected');
    expect(
      (await publish(account, { images: [IMAGE, { ...IMAGE, publiclyReachable: false }] })).outcome
        .kind,
    ).toBe('rejected');
    expect(discord.calls).toHaveLength(before);
  });

  it('is uncertain, and does not send again, when contact is lost while sending several images', async () => {
    const account = await makeAccount();
    discord.next({ throws: 'timeout' });
    const { outcome } = await publish(account, {
      images: [IMAGE, { ...IMAGE, url: 'https://app.test/media/b' }],
    });
    expect(outcome.kind).toBe('uncertain');
    expect(discord.calls).toHaveLength(1);
  });

  it('omits the link when the server is unknown', async () => {
    const account = await makeAccount({ guildId: null });
    discord.next({ status: 200, body: MESSAGE });
    const { outcome } = await publish(account);
    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: `${WEBHOOK_ID}:${MESSAGE.id}`,
    });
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
        images: [],
        video: null,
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

describe('deleting and checking a published message', () => {
  const MESSAGE_ID = MESSAGE.id;

  function makeProvider(
    db: Parameters<typeof createDiscordProvider>[0]['db'],
    secret: string | null,
  ) {
    return createDiscordProvider({
      db,
      secret: secret ?? undefined,
      client: createDiscordClient({ fetch: discord.fetch }),
      logger: capturingLogger,
      now: () => NOW,
    });
  }

  const referenceFor = (account: { id: string; handle: string }) => ({
    variantId: crypto.randomUUID(),
    account: {
      id: account.id,
      platform: 'discord' as const,
      handle: account.handle,
      connectionStatus: 'connected' as const,
    },
    externalPostId: sentBy ?? MESSAGE_ID,
  });

  let sentBy: string | null = `${WEBHOOK_ID}:${MESSAGE_ID}`;
  beforeEach(() => {
    sentBy = `${WEBHOOK_ID}:${MESSAGE_ID}`;
  });

  const remove = (account: { id: string; handle: string }, secret: string | null = SECRET) =>
    withDb(async (db): Promise<RemoveOutcome> => {
      const run = makeProvider(db, secret).remove;
      if (run === undefined) throw new Error('Discord has no remove');
      return run(referenceFor(account));
    });
  const exists = (account: { id: string; handle: string }, secret: string | null = SECRET) =>
    withDb(async (db): Promise<ExistsOutcome> => {
      const run = makeProvider(db, secret).exists;
      if (run === undefined) throw new Error('Discord has no exists');
      return run(referenceFor(account));
    });

  it('offers both', async () => {
    const provider = await withDb((db) =>
      createDiscordProvider({
        db,
        secret: SECRET,
        client: createDiscordClient({ fetch: discord.fetch }),
        logger: capturingLogger,
      }),
    );
    expect(provider.remove).toBeDefined();
    expect(provider.exists).toBeDefined();
  });

  describe('a message sent by another webhook, or by an unknown one', () => {
    it.each([
      ['an earlier webhook', '999999999999999999:444444444444444444'],
      ['an unknown webhook (no webhook ID recorded)', '444444444444444444'],
      ['a malformed reference', ':44:4'],
    ])('never calls Discord and never answers gone or removed for %s', async (_name, ref) => {
      const account = await makeAccount();
      sentBy = ref;
      const removal = await remove(account);
      expect(removal.kind).toBe('delete_by_hand');
      expect(JSON.stringify(removal)).toContain('earlier webhook');
      const seen = await exists(account);
      expect(seen.kind).toBe('unknown');
      expect(discord.calls).toHaveLength(0);
      expect(await status(account.id)).toBe('connected');
    });

    it('still works for a message sent by the stored webhook', async () => {
      const account = await makeAccount();
      discord.nextDeleted().nextMessage(MESSAGE_ID);
      expect(await remove(account)).toEqual({ kind: 'removed' });
      expect((await exists(account)).kind).toBe('exists');
      expect(discord.calls[0]?.url).toBe(`${WEBHOOK_URL}/messages/${MESSAGE_ID}`);
    });
  });

  describe('remove', () => {
    it('deletes the message through the webhook: 204 is removed', async () => {
      const account = await makeAccount();
      discord.nextDeleted();
      expect(await remove(account)).toEqual({ kind: 'removed' });
      expect(discord.calls).toHaveLength(1);
      expect(discord.calls[0]?.method).toBe('DELETE');
      expect(discord.calls[0]?.url).toBe(`${WEBHOOK_URL}/messages/${MESSAGE_ID}`);
    });

    it('treats Unknown Message (404, 10008) as already gone, and does not touch the account', async () => {
      const account = await makeAccount();
      discord.nextUnknownMessage();
      expect(await remove(account)).toEqual({ kind: 'already_gone' });
      expect(await status(account.id)).toBe('connected');
    });

    it.each([
      ['404 Unknown Webhook', 404, UNKNOWN_WEBHOOK],
      ['401 Invalid Webhook Token', 401, INVALID_WEBHOOK_TOKEN],
      ['401 without a body', 401, undefined],
    ])(
      'is not connected for %s, and marks the account as needing a new webhook',
      async (_n, code, body) => {
        const account = await makeAccount();
        discord.next({ status: code, body });
        const outcome = await remove(account);
        expect(outcome.kind).toBe('not_connected');
        expect(await status(account.id)).toBe('needs_attention');
      },
    );

    it('is not connected, without a call, for an account with no webhook, one needing a new one, or no secret', async () => {
      const none = await makeAccount({ webhook: false, status: 'not_connected' });
      expect((await remove(none)).kind).toBe('not_connected');
      const attention = await makeAccount({ status: 'needs_attention' });
      expect((await remove(attention)).kind).toBe('not_connected');
      const ok = await makeAccount();
      expect((await remove(ok, null)).kind).toBe('not_connected');
      const changed = await makeAccount({ encryptedWith: 'another-secret' });
      expect((await remove(changed)).kind).toBe('not_connected');
      expect(discord.calls).toHaveLength(0);
    });

    it('is not connected when Discord refuses the webhook (403), without marking it', async () => {
      const account = await makeAccount();
      discord.next({ status: 403, body: { code: 50013, message: 'Missing Permissions' } });
      expect((await remove(account)).kind).toBe('not_connected');
      expect(await status(account.id)).toBe('connected');
    });

    it('retries later when Discord limits the webhook (429) or has a temporary problem (5xx)', async () => {
      const account = await makeAccount();
      discord.next({ status: 429, body: { message: 'Rate limited', retry_after: 2 } });
      expect((await remove(account)).kind).toBe('retry');
      discord.next({ status: 503 });
      expect((await remove(account)).kind).toBe('retry');
      expect(await status(account.id)).toBe('connected');
    });

    it('fails for a 404 that does not say Unknown Message, and for other refusals', async () => {
      const account = await makeAccount();
      discord.next({ status: 404 });
      expect((await remove(account)).kind).toBe('failed');
      discord.next({ status: 400, body: { code: 50035, message: 'Invalid Form Body' } });
      expect((await remove(account)).kind).toBe('failed');
      expect(await status(account.id)).toBe('connected');
    });

    it.each(['network', 'timeout'] as const)(
      'asks whether the message is still there after %s, and reports removed if it is gone',
      async (throws) => {
        const account = await makeAccount();
        discord.next({ throws }).nextUnknownMessage();
        expect(await remove(account)).toEqual({ kind: 'removed' });
        expect(discord.calls.map((call) => call.method)).toEqual(['DELETE', 'GET']);
      },
    );

    it('asks after a timeout and says to retry when the message is still there, or cannot be checked', async () => {
      const account = await makeAccount();
      discord.next({ throws: 'timeout' }).nextMessage(MESSAGE_ID);
      const still = await remove(account);
      expect(still.kind).toBe('retry');
      discord.next({ throws: 'network' }).next({ throws: 'network' });
      expect((await remove(account)).kind).toBe('retry');
    });

    it('never logs or returns the webhook address or token', async () => {
      const account = await makeAccount();
      discord.next({ throws: 'network' }).next({ status: 500 });
      const first = await remove(account);
      discord.nextUnknownWebhook();
      const second = await remove(account);
      for (const outcome of [first, second]) {
        expect(JSON.stringify(outcome)).not.toContain(WEBHOOK_TOKEN);
      }
      for (const line of logged) expect(line).not.toContain(WEBHOOK_TOKEN);
    });
  });

  describe('exists', () => {
    it('is exists for 200', async () => {
      const account = await makeAccount();
      discord.nextMessage(MESSAGE_ID);
      expect(await exists(account)).toEqual({ kind: 'exists' });
      expect(discord.calls[0]?.method).toBe('GET');
      expect(discord.calls[0]?.url).toBe(`${WEBHOOK_URL}/messages/${MESSAGE_ID}`);
    });

    it('is gone only for 404 with Unknown Message (10008)', async () => {
      const account = await makeAccount();
      discord.nextUnknownMessage();
      expect(await exists(account)).toEqual({ kind: 'gone' });
    });

    it.each([
      ['404 without a code', 404, undefined],
      ['404 Unknown Webhook', 404, UNKNOWN_WEBHOOK],
      ['401', 401, INVALID_WEBHOOK_TOKEN],
      ['403', 403, { code: 50013 }],
      ['429', 429, { retry_after: 1 }],
      ['500', 500, undefined],
    ])('is unknown, never gone, for %s', async (_name, code, body) => {
      const account = await makeAccount();
      discord.next({ status: code, body });
      const answer = await exists(account);
      expect(answer.kind).toBe('unknown');
      expect(await status(account.id)).toBe('connected');
    });

    it('is unknown when Discord cannot be reached', async () => {
      const account = await makeAccount();
      discord.next({ throws: 'network' });
      expect((await exists(account)).kind).toBe('unknown');
      discord.next({ throws: 'timeout' });
      expect((await exists(account)).kind).toBe('unknown');
    });

    it('is unknown, without a call, when there is no usable webhook', async () => {
      const none = await makeAccount({ webhook: false, status: 'not_connected' });
      expect((await exists(none)).kind).toBe('unknown');
      const attention = await makeAccount({ status: 'needs_attention' });
      expect((await exists(attention)).kind).toBe('unknown');
      const ok = await makeAccount();
      expect((await exists(ok, null)).kind).toBe('unknown');
      expect(discord.calls).toHaveLength(0);
    });
  });
});
