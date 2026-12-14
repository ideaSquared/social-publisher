import type { FetchLike } from '../src/meta/graph.js';

export interface DiscordCall {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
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

  readonly fetch: FetchLike = (input, init) => {
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    this.calls.push({ method: init?.method ?? 'GET', url: input, body });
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
