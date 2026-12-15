import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.js';
import { createDiscordClient } from '../src/discord/client.js';
import { encryptWebhook } from '../src/discord/webhook-crypto.js';
import { silentLogger } from '../src/logger.js';
import { createR2VideoStorage } from '../src/media/video-storage.js';
import { createDiscordProvider } from '../src/publishing/discord-provider.js';
import type { PublishOutcome, PublishVideo } from '../src/publishing/provider.js';
import { FakeDiscord, WEBHOOK_ID, WEBHOOK_URL } from './fake-discord.js';
import { createBrand, createOrganisation, createWorkspace, withDb } from './helpers.js';

const SECRET = 'discord-video-secret-not-real';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const MESSAGE = { id: '444444444444444444', channel_id: '222222222222222222' };
const MIB = 1024 * 1024;
const CAPTION = 'The new reel';

let workspaceId: string;
let brandId: string;
let discord: FakeDiscord;
let counter = 0;

beforeAll(async () => {
  const organisationId = await createOrganisation('Discord Video Org');
  workspaceId = await createWorkspace(organisationId, 'Discord Video Workspace');
  brandId = await createBrand(workspaceId, 'Discord Video Brand');
});

beforeEach(() => {
  discord = new FakeDiscord();
});

async function makeAccount() {
  counter += 1;
  const id = crypto.randomUUID();
  const ciphertext = await encryptWebhook(WEBHOOK_URL, SECRET, id);
  const handle = `Video Server ${counter}`;
  await withDb((db) => {
    db.insert(schema.socialAccounts)
      .values({
        id,
        workspaceId,
        brandId,
        platform: 'discord',
        handle,
        connectionStatus: 'connected',
        discordWebhookCiphertext: ciphertext,
        discordChannelId: '222222222222222222',
        discordGuildId: '333333333333333333',
      })
      .run();
  });
  return { id, handle };
}

function video(overrides: Partial<PublishVideo> = {}): PublishVideo {
  return {
    id: 'video-asset',
    url: 'https://app.test/media/ws/clip.mp4',
    publiclyReachable: true,
    storageKey: 'ws/missing.mp4',
    filename: 'My clip (final).mp4',
    mimeType: 'video/mp4',
    fileSize: 1000,
    width: 1080,
    height: 1920,
    durationMs: 20_000,
    cover: {
      id: 'cover-asset',
      url: 'https://app.test/media/ws/cover.jpg',
      publiclyReachable: true,
      width: 1080,
      height: 1920,
    },
    ...overrides,
  };
}

async function publish(
  account: { id: string; handle: string },
  stored: PublishVideo,
  caption = CAPTION,
): Promise<{ outcome: PublishOutcome; checkpoints: Array<Record<string, string>> }> {
  const checkpoints: Array<Record<string, string>> = [];
  const outcome = await withDb((db) =>
    createDiscordProvider({
      db,
      secret: SECRET,
      client: createDiscordClient({ fetch: discord.fetch }),
      logger: silentLogger,
      now: () => NOW,
      videoStorage: createR2VideoStorage(env.MEDIA),
    }).publish({
      variantId: 'variant-d',
      account: {
        id: account.id,
        platform: 'discord',
        handle: account.handle,
        connectionStatus: 'connected',
      },
      caption,
      image: null,
      images: [],
      video: stored,
      checkpoint: null,
      saveCheckpoint: (checkpoint) => {
        checkpoints.push({ ...checkpoint });
        return Promise.resolve();
      },
    }),
  );
  return { outcome, checkpoints };
}

/** The index of `needle` in `haystack`, or -1. */
function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let at = 0; at <= haystack.length - needle.length; at += 1) {
    for (let i = 0; i < needle.length; i += 1) {
      if (haystack[at + i] !== needle[i]) continue outer;
    }
    return at;
  }
  return -1;
}

describe('a video under the limit for one file', () => {
  it('is attached to the message, streamed, and the message says nothing that can ping anyone', async () => {
    const account = await makeAccount();
    const bytes = new Uint8Array(3000).map((_, index) => (index * 7) % 251);
    const key = `${workspaceId}/${crypto.randomUUID()}.mp4`;
    await env.MEDIA.put(key, bytes);
    discord.next({ status: 200, body: MESSAGE });
    const { outcome, checkpoints } = await publish(
      account,
      video({ storageKey: key, fileSize: bytes.length }),
    );

    expect(outcome).toEqual({
      kind: 'published',
      externalPostId: `${WEBHOOK_ID}:${MESSAGE.id}`,
      permalink: `https://discord.com/channels/333333333333333333/222222222222222222/${MESSAGE.id}`,
    });
    // One request, saved as a checkpoint first, as for an image.
    expect(checkpoints.map((c) => c['stage'])).toEqual(['publishing']);
    expect(discord.calls).toHaveLength(1);
    const call = discord.calls[0];
    expect(call?.method).toBe('POST');
    expect(call?.url).toContain('?wait=true');
    const contentType = call?.headers?.get('Content-Type') ?? '';
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
    const raw = call?.raw ?? new Uint8Array();
    expect(Number(call?.headers?.get('Content-Length'))).toBe(raw.length);
    const text = new TextDecoder().decode(raw.subarray(0, 600));
    expect(text).toContain('name="payload_json"');
    expect(text).toContain('"content":"The new reel"');
    expect(text).toContain('"allowed_mentions":{"parse":[]}');
    // The file name is made safe for a form header.
    expect(text).toContain('"attachments":[{"id":0,"filename":"My_clip_final_.mp4"}]');
    expect(text).toContain('name="files[0]"; filename="My_clip_final_.mp4"');
    expect(text).toContain('Content-Type: video/mp4');
    // The file's own bytes, exactly, and the closing boundary after them.
    const at = indexOfBytes(raw, bytes);
    expect(at).toBeGreaterThan(0);
    const boundary = contentType.split('boundary=')[1] ?? '';
    expect(new TextDecoder().decode(raw.subarray(at + bytes.length))).toBe(
      `\r\n--${boundary}--\r\n`,
    );
  });

  it('is rejected, with nothing sent, when the file is no longer in storage', async () => {
    const account = await makeAccount();
    const { outcome } = await publish(account, video({ storageKey: `${workspaceId}/gone.mp4` }));
    expect(outcome).toMatchObject({ kind: 'rejected' });
    expect(JSON.stringify(outcome)).toContain('missing from storage');
    expect(discord.calls).toHaveLength(0);
  });

  it('is uncertain, never retried, when contact is lost while the file is being sent', async () => {
    const account = await makeAccount();
    const key = `${workspaceId}/${crypto.randomUUID()}.mp4`;
    await env.MEDIA.put(key, new Uint8Array(100));
    discord.next({ throws: 'timeout' });
    const { outcome } = await publish(account, video({ storageKey: key, fileSize: 100 }));
    expect(outcome.kind).toBe('uncertain');
    expect(discord.calls).toHaveLength(1);
  });

  it('is rejected when Discord refuses the file as too large, and retried when it is limiting requests', async () => {
    const account = await makeAccount();
    const key = `${workspaceId}/${crypto.randomUUID()}.mp4`;
    await env.MEDIA.put(key, new Uint8Array(100));
    discord.next({ status: 413, body: { code: 40005, message: 'Request entity too large' } });
    expect((await publish(account, video({ storageKey: key, fileSize: 100 }))).outcome.kind).toBe(
      'rejected',
    );
    discord.next({ status: 429, body: { retry_after: 2 } });
    expect(
      (await publish(account, video({ storageKey: key, fileSize: 100 }))).outcome,
    ).toMatchObject({ kind: 'retry', retryAfterMs: 2000 });
  });
});

describe('a video at or over the limit for one file', () => {
  it.each([20 * MIB, 30 * MIB])(
    'goes as its public link, with the cover as the picture (%i bytes)',
    async (size) => {
      const account = await makeAccount();
      discord.next({ status: 200, body: MESSAGE });
      const { outcome, checkpoints } = await publish(account, video({ fileSize: size }));
      expect(outcome.kind).toBe('published');
      expect(checkpoints).toHaveLength(1);
      const call = discord.calls[0];
      expect(call?.headers).toBeUndefined();
      expect(call?.body).toEqual({
        content: `${CAPTION}\n\nhttps://app.test/media/ws/clip.mp4`,
        embeds: [{ image: { url: 'https://app.test/media/ws/cover.jpg' } }],
        allowed_mentions: { parse: [] },
      });
    },
  );

  it('goes as the link alone when there is no caption and no cover', async () => {
    const account = await makeAccount();
    discord.next({ status: 200, body: MESSAGE });
    await publish(account, video({ fileSize: 25 * MIB, cover: null }), '');
    expect(discord.calls[0]?.body).toEqual({
      content: 'https://app.test/media/ws/clip.mp4',
      allowed_mentions: { parse: [] },
    });
  });

  it('is rejected, with nothing sent, when the caption and the link would be too long, or the address is not public', async () => {
    const account = await makeAccount();
    const long = await publish(account, video({ fileSize: 25 * MIB }), 'x'.repeat(1990));
    expect(long.outcome).toMatchObject({ kind: 'rejected' });
    expect(JSON.stringify(long.outcome)).toContain('Shorten the caption');
    const private_ = await publish(
      account,
      video({ fileSize: 25 * MIB, publiclyReachable: false }),
    );
    expect(JSON.stringify(private_.outcome)).toContain('PUBLIC_ORIGIN');
    expect(discord.calls).toHaveLength(0);
  });

  it('is uncertain when the answer is lost, as for any other message', async () => {
    const account = await makeAccount();
    discord.next({ throws: 'network' });
    expect((await publish(account, video({ fileSize: 25 * MIB }))).outcome.kind).toBe('uncertain');
  });
});
