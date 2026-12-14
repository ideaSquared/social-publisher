import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SocialAccountDto } from '@sp/contracts';
import { schema } from '../src/db/index.js';
import { decryptWebhook } from '../src/discord/webhook-crypto.js';
import { silentLogger } from '../src/logger.js';
import { findDueVariantIds, markManualVariantsReady, runTick } from '../src/publishing/engine.js';
import type { EngineDeps } from '../src/publishing/engine.js';
import { createMockProvider } from '../src/publishing/mock-provider.js';
import {
  FakeDiscord,
  WEBHOOK_ID,
  WEBHOOK_TOKEN,
  WEBHOOK_URL,
  webhookObject,
} from './fake-discord.js';
import {
  Client,
  addWorkspaceMember,
  createBrand,
  createOrganisation,
  createUser,
  createWorkspace,
  inApp,
  withDb,
} from './helpers.js';

/**
 * Discord accounts are decided per account: an account with a stored webhook publishes
 * automatically, and one without stays posted by hand. The webhook is set, replaced and removed
 * through the API, and its address is never returned or logged.
 */
// The secret set in vitest.config.ts, which is where webhooks get their key in the tests.
const META_SECRET = 'test-meta-app-secret-not-real';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const HOUR = 60 * 60_000;

let workspaceId = '';
let brandId = '';
let owner: Client;
let viewer: Client;
let outsider: Client;
let discord: FakeDiscord;
let counter = 0;
const logLines: string[] = [];

async function newAccount(platform: 'discord' | 'facebook' = 'discord'): Promise<string> {
  counter += 1;
  return withDb(
    (db) =>
      db
        .insert(schema.socialAccounts)
        .values({ workspaceId, brandId, platform, handle: `Hook Server ${counter}` })
        .returning({ id: schema.socialAccounts.id })
        .get().id,
  );
}

const row = (id: string) =>
  withDb((db) =>
    db.select().from(schema.socialAccounts).where(eq(schema.socialAccounts.id, id)).get(),
  );

const putWebhook = (client: Client, id: string, url: string) =>
  client.put(`/api/v1/accounts/${id}/discord-webhook`, { url });

async function addVariant(accountId: string, status: 'scheduled' | 'draft' = 'scheduled') {
  return withDb((db) => {
    const postId = db
      .insert(schema.posts)
      .values({ workspaceId, brandId, title: 'Hook post' })
      .returning({ id: schema.posts.id })
      .get().id;
    return db
      .insert(schema.publicationVariants)
      .values({
        workspaceId,
        postId,
        socialAccountId: accountId,
        caption: 'Caption',
        status,
        scheduledAt: new Date(NOW.getTime() - HOUR),
      })
      .returning({ id: schema.publicationVariants.id })
      .get().id;
  });
}

beforeAll(async () => {
  const organisationId = await createOrganisation('Hook Org');
  const alice = await createUser('hook_alice', { organisationId, role: 'owner' });
  const bob = await createUser('hook_bob', { organisationId, role: 'member' });
  workspaceId = await createWorkspace(organisationId, 'Hook Workspace');
  brandId = await createBrand(workspaceId, 'Hook Brand');
  await addWorkspaceMember(workspaceId, bob.id, 'viewer');
  const otherOrganisation = await createOrganisation('Hook Other Org');
  const carol = await createUser('hook_carol', {
    organisationId: otherOrganisation,
    role: 'owner',
  });
  owner = await new Client().signIn(alice.email);
  viewer = await new Client().signIn(bob.email);
  outsider = await new Client().signIn(carol.email);
});

beforeEach(async () => {
  discord = new FakeDiscord();
  await inApp((app) => {
    app.discordFetch = discord.fetch;
  });
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logLines.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('setting a webhook', () => {
  it('checks it with Discord, stores it encrypted, and returns only its name and channel', async () => {
    const id = await newAccount();
    discord.next({ status: 200, body: webhookObject });
    const response = await putWebhook(owner, id, `${WEBHOOK_URL}?wait=true`);
    expect(response.status).toBe(200);
    const account = (response.body as { account: SocialAccountDto }).account;
    expect(account.discordWebhook).toEqual({
      name: 'Social Publisher',
      channelId: webhookObject.channel_id,
    });
    expect(account.publishMode).toBe('automatic');
    expect(account.connectionStatus).toBe('connected');
    expect(JSON.stringify(response.body)).not.toContain(WEBHOOK_TOKEN);
    expect(discord.calls).toEqual([{ method: 'GET', url: WEBHOOK_URL, body: undefined }]);

    const stored = await row(id);
    expect(stored?.discordWebhookCiphertext).not.toContain(WEBHOOK_TOKEN);
    expect(stored?.discordGuildId).toBe(webhookObject.guild_id);
    expect(await decryptWebhook(stored?.discordWebhookCiphertext ?? '', META_SECRET, id)).toBe(
      WEBHOOK_URL,
    );

    const list = await owner.get(`/api/v1/workspaces/${workspaceId}/accounts`);
    expect(JSON.stringify(list.body)).not.toContain(WEBHOOK_TOKEN);
    expect(logLines.join('\n')).not.toContain(WEBHOOK_TOKEN);
  });

  it('accepts the other Discord address forms', async () => {
    const id = await newAccount();
    discord.next({ status: 200, body: webhookObject });
    const url = `https://canary.discord.com/api/v10/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`;
    expect((await putWebhook(owner, id, url)).status).toBe(200);
    expect(discord.calls[0]?.url).toBe(WEBHOOK_URL);
  });

  it('replaces a stored webhook', async () => {
    const id = await newAccount();
    discord.next({ status: 200, body: webhookObject });
    await putWebhook(owner, id, WEBHOOK_URL);
    const before = (await row(id))?.discordWebhookCiphertext;
    discord.next({ status: 200, body: { ...webhookObject, name: 'Renamed' } });
    const response = await putWebhook(owner, id, WEBHOOK_URL);
    expect(response.status).toBe(200);
    expect((response.body as { account: SocialAccountDto }).account.discordWebhook?.name).toBe(
      'Renamed',
    );
    expect((await row(id))?.discordWebhookCiphertext).not.toBe(before);
  });

  it('puts an account that needed a new webhook back to connected', async () => {
    const id = await newAccount();
    discord.next({ status: 200, body: webhookObject });
    await putWebhook(owner, id, WEBHOOK_URL);
    await withDb((db) => {
      db.update(schema.socialAccounts)
        .set({ connectionStatus: 'needs_attention' })
        .where(eq(schema.socialAccounts.id, id))
        .run();
    });
    discord.next({ status: 200, body: webhookObject });
    await putWebhook(owner, id, WEBHOOK_URL);
    expect((await row(id))?.connectionStatus).toBe('connected');
  });

  it('is for managers only', async () => {
    const id = await newAccount();
    expect((await putWebhook(viewer, id, WEBHOOK_URL)).status).toBe(403);
    expect((await putWebhook(outsider, id, WEBHOOK_URL)).status).toBe(404);
    expect((await viewer.delete(`/api/v1/accounts/${id}/discord-webhook`)).status).toBe(403);
    expect((await outsider.delete(`/api/v1/accounts/${id}/discord-webhook`)).status).toBe(404);
    expect(discord.calls).toHaveLength(0);
    expect((await row(id))?.discordWebhookCiphertext).toBeNull();
  });

  it('is for Discord accounts only', async () => {
    const id = await newAccount('facebook');
    expect((await putWebhook(owner, id, WEBHOOK_URL)).status).toBe(409);
    expect(discord.calls).toHaveLength(0);
  });

  it('refuses an address of the wrong shape without calling Discord or echoing it', async () => {
    const id = await newAccount();
    const bad = `https://example.com/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`;
    const response = await putWebhook(owner, id, bad);
    expect(response.status).toBe(400);
    expect(response.body.error.fields[0].path).toBe('url');
    expect(JSON.stringify(response.body)).not.toContain(WEBHOOK_TOKEN);
    expect(discord.calls).toHaveLength(0);
  });

  it.each([
    ['a deleted webhook', { status: 404, body: { code: 10015, message: 'Unknown Webhook' } }, 400],
    ['a channel follower', { status: 200, body: { ...webhookObject, type: 2 } }, 400],
    ['another webhook ID', { status: 200, body: { ...webhookObject, id: '1' } }, 400],
    ['Discord being down', { status: 503 }, 502],
    ['no answer', { throws: 'network' as const }, 502],
  ])('stores nothing for %s', async (_name, reply, expected) => {
    const id = await newAccount();
    discord.next(reply);
    const response = await putWebhook(owner, id, WEBHOOK_URL);
    expect(response.status).toBe(expected);
    expect(JSON.stringify(response.body)).not.toContain(WEBHOOK_TOKEN);
    expect((await row(id))?.discordWebhookCiphertext).toBeNull();
  });
});

describe('removing a webhook', () => {
  it('returns the account to being posted by hand', async () => {
    const id = await newAccount();
    discord.next({ status: 200, body: webhookObject });
    await putWebhook(owner, id, WEBHOOK_URL);
    const response = await owner.delete(`/api/v1/accounts/${id}/discord-webhook`);
    expect(response.status).toBe(200);
    const account = (response.body as { account: SocialAccountDto }).account;
    expect(account.discordWebhook).toBeNull();
    expect(account.publishMode).toBe('manual');
    expect(account.connectionStatus).toBe('not_connected');
    const stored = await row(id);
    expect(stored?.discordWebhookCiphertext).toBeNull();
    expect(stored?.discordChannelId).toBeNull();
    expect(stored?.discordGuildId).toBeNull();
  });

  it('is refused while posts are scheduled for the account, and allowed once they are not', async () => {
    const id = await newAccount();
    discord.next({ status: 200, body: webhookObject });
    await putWebhook(owner, id, WEBHOOK_URL);
    const variantId = await addVariant(id);
    const refused = await owner.delete(`/api/v1/accounts/${id}/discord-webhook`);
    expect(refused.status).toBe(409);
    expect((await row(id))?.discordWebhookCiphertext).not.toBeNull();
    await withDb((db) => {
      db.update(schema.publicationVariants)
        .set({ status: 'cancelled' })
        .where(eq(schema.publicationVariants.id, variantId))
        .run();
    });
    expect((await owner.delete(`/api/v1/accounts/${id}/discord-webhook`)).status).toBe(200);
  });

  it('does nothing for an account with no webhook', async () => {
    const id = await newAccount();
    await addVariant(id);
    expect((await owner.delete(`/api/v1/accounts/${id}/discord-webhook`)).status).toBe(200);
  });
});

describe('the engine decides per account', () => {
  it('hands a webhook account to the provider and leaves one without for a person', async () => {
    const mock = createMockProvider('discord');
    const run = <T>(call: (deps: EngineDeps) => T | Promise<T>): Promise<T> =>
      withDb((db) =>
        call({
          db,
          providers: new Map([['discord', mock]]),
          logger: silentLogger,
          media: { publicUrl: (key) => `https://media.test/${key}`, publiclyReachable: true },
          now: () => NOW,
        }),
      );

    const linked = await newAccount();
    discord.next({ status: 200, body: webhookObject });
    await putWebhook(owner, linked, WEBHOOK_URL);
    const unlinked = await newAccount();
    const linkedVariant = await addVariant(linked);
    const unlinkedVariant = await addVariant(unlinked);

    const due = await run((deps) => findDueVariantIds(deps.db, NOW));
    expect(due).toContain(linkedVariant);
    expect(due).not.toContain(unlinkedVariant);

    const ready = await run((deps) => markManualVariantsReady(deps));
    expect(ready).toBeGreaterThanOrEqual(1);
    const statusOf = (variantId: string) =>
      withDb(
        (db) =>
          db
            .select({ value: schema.publicationVariants.status })
            .from(schema.publicationVariants)
            .where(eq(schema.publicationVariants.id, variantId))
            .get()?.value,
      );
    expect(await statusOf(unlinkedVariant)).toBe('ready_to_post');
    expect(await statusOf(linkedVariant)).toBe('scheduled');

    await run((deps) => runTick(deps));
    expect(await statusOf(linkedVariant)).toBe('published');
    expect(mock.published.map((post) => post.variantId)).toEqual([linkedVariant]);
  });
});
