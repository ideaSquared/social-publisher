import type { FetchLike } from '../src/meta/graph.js';

export interface DiscordCall {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
  /** A multipart request: the headers sent, and the whole body as bytes. */
  readonly headers?: Headers;
  readonly raw?: Uint8Array;
}

export type DiscordFakeReply =
  | { readonly status: number; readonly body?: unknown; readonly headers?: Record<string, string> }
  | { readonly throws: 'network' | 'timeout' };

/** A stand-in for Discord's webhook endpoints. Requests with no reply queued fail the test. */
export class FakeDiscord {
  readonly calls: DiscordCall[] = [];
  private readonly replies: DiscordFakeReply[] = [];

  /** Queues the answer to the next request. */
  next(reply: DiscordFakeReply): this {
    this.replies.push(reply);
    return this;
  }

  /** Queues what Discord answers to deleting a message: 204 with no body. */
  nextDeleted(): this {
    return this.next({ status: 204 });
  }

  /** Queues what Discord answers for a message it does not have: 404, code 10008. UNVERIFIED. */
  nextUnknownMessage(): this {
    return this.next({ status: 404, body: UNKNOWN_MESSAGE });
  }

  /** Queues what Discord answers for a webhook that was deleted: 404, code 10015. */
  nextUnknownWebhook(): this {
    return this.next({ status: 404, body: UNKNOWN_WEBHOOK });
  }

  /** Queues the message `GET .../messages/{id}` returns. */
  nextMessage(messageId: string): this {
    return this.next({
      status: 200,
      body: { id: messageId, channel_id: webhookObject.channel_id, content: 'Hello' },
    });
  }

  /** The image addresses in the embeds of the message a call sent, in order. */
  embedImages(call: DiscordCall | undefined): string[] {
    const body = call?.body;
    const embeds =
      typeof body === 'object' && body !== null && 'embeds' in body && Array.isArray(body.embeds)
        ? (body.embeds as unknown[])
        : [];
    return embeds.flatMap((embed) => {
      const image =
        typeof embed === 'object' && embed !== null && 'image' in embed ? embed.image : undefined;
      const url =
        typeof image === 'object' && image !== null && 'url' in image ? image.url : undefined;
      return typeof url === 'string' ? [url] : [];
    });
  }

  /** The requests made to one message, by method. */
  callsToMessage(method: string, messageId: string): DiscordCall[] {
    return this.calls.filter(
      (call) => call.method === method && call.url.endsWith(`/messages/${messageId}`),
    );
  }

  readonly fetch: FetchLike = async (input, init) => {
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const streamed = init?.body instanceof ReadableStream;
    this.calls.push({
      method: init?.method ?? 'GET',
      url: input,
      body,
      ...(streamed
        ? {
            headers: new Headers(init.headers),
            raw: new Uint8Array(await new Response(init.body).arrayBuffer()),
          }
        : {}),
    });
    const reply = this.replies.shift();
    if (reply === undefined) return Promise.reject(new Error(`Unexpected request: ${input}`));
    if ('throws' in reply) {
      return Promise.reject(
        Object.assign(new Error('failed'), {
          name: reply.throws === 'timeout' ? 'TimeoutError' : 'TypeError',
        }),
      );
    }
    return Promise.resolve(
      new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'Content-Type': 'application/json', ...reply.headers },
      }),
    );
  };
}

export const WEBHOOK_ID = '123456789012345678';
export const WEBHOOK_TOKEN = 'SECRETtoken_0123456789-abcdefghijklmnop';
export const WEBHOOK_URL = `https://discord.com/api/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOKEN}`;

/** The webhook object `GET /webhooks/{id}/{token}` returns. */
export const webhookObject = {
  id: WEBHOOK_ID,
  type: 1,
  name: 'Social Publisher',
  channel_id: '222222222222222222',
  guild_id: '333333333333333333',
};

/**
 * What Discord answers for a message that is not there. The error code for a message deleted
 * through its own webhook is UNVERIFIED: Discord documents 10008 "Unknown Message" in its error
 * list, but this has not been seen against the real service. See docs/setup/discord-webhook.md.
 */
export const UNKNOWN_MESSAGE = { code: 10008, message: 'Unknown Message' };
export const UNKNOWN_WEBHOOK = { code: 10015, message: 'Unknown Webhook' };
export const INVALID_WEBHOOK_TOKEN = { code: 50027, message: 'Invalid Webhook Token' };
