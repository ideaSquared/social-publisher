import type { DiscordWebhookAddress } from '@sp/contracts';
import type { FetchLike } from '../meta/graph.js';

/**
 * A thin client for Discord's incoming webhook endpoints.
 * https://docs.discord.com/developers/resources/webhook
 *
 * It never logs, and never puts the address in an error. The address is the secret: the token
 * in it lets anyone post to the channel.
 */

const API_ORIGIN = 'https://discord.com/api';
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * What came back, or that nothing did. `unreachable` covers a network error and a timeout: the
 * request may or may not have been processed, so a caller that sent a message must not assume
 * either.
 */
export type DiscordReply =
  | {
      readonly kind: 'response';
      readonly status: number;
      /** The parsed JSON body, or undefined when there was none or it was not JSON. */
      readonly body: unknown;
      /** How long Discord asked to wait, from `retry_after` or `Retry-After`. */
      readonly retryAfterMs: number | undefined;
    }
  | { readonly kind: 'unreachable' };

export interface ExecutePayload {
  readonly content?: string;
  readonly embeds?: ReadonlyArray<{ readonly image: { readonly url: string } }>;
  /** Always `{ parse: [] }`, so a caption cannot mention anyone. */
  readonly allowed_mentions: { readonly parse: readonly never[] };
}

export interface DiscordClient {
  /** `GET /webhooks/{id}/{token}`: the webhook's name, channel and server. No sign-in needed. */
  getWebhook(address: DiscordWebhookAddress): Promise<DiscordReply>;
  /** `POST /webhooks/{id}/{token}?wait=true`: sends a message and returns it. */
  execute(address: DiscordWebhookAddress, payload: ExecutePayload): Promise<DiscordReply>;
  /** `DELETE /webhooks/{id}/{token}/messages/{message_id}`: answers 204 when it is deleted. */
  deleteMessage(address: DiscordWebhookAddress, messageId: string): Promise<DiscordReply>;
  /** `GET /webhooks/{id}/{token}/messages/{message_id}`: answers 200 with the message. */
  getMessage(address: DiscordWebhookAddress, messageId: string): Promise<DiscordReply>;
}

export interface DiscordClientOptions {
  readonly fetch: FetchLike;
  readonly timeoutMs?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function retryAfterMs(body: unknown, header: string | null): number | undefined {
  const fromBody = isRecord(body) ? body['retry_after'] : undefined;
  const seconds =
    typeof fromBody === 'number' ? fromBody : header === null ? Number.NaN : Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : undefined;
}

export function createDiscordClient(options: DiscordClientOptions): DiscordClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function call(
    method: 'GET' | 'POST' | 'DELETE',
    address: DiscordWebhookAddress,
    query: string,
    payload?: ExecutePayload,
  ): Promise<DiscordReply> {
    const url = `${API_ORIGIN}/webhooks/${address.id}/${address.token}${query}`;
    const init: RequestInit = { method, signal: AbortSignal.timeout(timeoutMs) };
    if (payload !== undefined) {
      init.headers = { 'Content-Type': 'application/json' };
      init.body = JSON.stringify(payload);
    }
    try {
      const response = await options.fetch(url, init);
      const text = await response.text();
      let body: unknown;
      try {
        body = text === '' ? undefined : (JSON.parse(text) as unknown);
      } catch {
        body = undefined;
      }
      return {
        kind: 'response',
        status: response.status,
        body,
        retryAfterMs: retryAfterMs(body, response.headers.get('Retry-After')),
      };
    } catch {
      return { kind: 'unreachable' };
    }
  }

  return {
    getWebhook: (address) => call('GET', address, ''),
    execute: (address, payload) => call('POST', address, '?wait=true', payload),
    deleteMessage: (address, messageId) =>
      call('DELETE', address, `/messages/${encodeURIComponent(messageId)}`),
    getMessage: (address, messageId) =>
      call('GET', address, `/messages/${encodeURIComponent(messageId)}`),
  };
}

/** The numeric `code` of a Discord error body, when there is one. */
export function discordErrorCode(body: unknown): number | undefined {
  const code = isRecord(body) ? body['code'] : undefined;
  return typeof code === 'number' ? code : undefined;
}

export function stringField(body: unknown, key: string): string | undefined {
  const value = isRecord(body) ? body[key] : undefined;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function numberField(body: unknown, key: string): number | undefined {
  const value = isRecord(body) ? body[key] : undefined;
  return typeof value === 'number' ? value : undefined;
}
