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
/** Sending up to 20 MiB takes longer than a short message. */
const FILE_TIMEOUT_MS = 90_000;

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
  /** Names the files sent with the message, by their position in the form (`files[n]`). */
  readonly attachments?: ReadonlyArray<{ readonly id: number; readonly filename: string }>;
  /** Always `{ parse: [] }`, so a caption cannot mention anyone. */
  readonly allowed_mentions: { readonly parse: readonly never[] };
}

/** A file sent with a message. It is streamed: it is never held in memory whole. */
export interface ExecuteFile {
  readonly filename: string;
  readonly contentType: string;
  /** The exact length in bytes. The request needs it before the first byte is sent. */
  readonly size: number;
  /** Opens the file's bytes. Null when the file is gone. Called once. */
  open(): Promise<ReadableStream<Uint8Array> | null>;
}

export interface DiscordClient {
  /** `GET /webhooks/{id}/{token}`: the webhook's name, channel and server. No sign-in needed. */
  getWebhook(address: DiscordWebhookAddress): Promise<DiscordReply>;
  /** `POST /webhooks/{id}/{token}?wait=true`: sends a message and returns it. */
  execute(address: DiscordWebhookAddress, payload: ExecutePayload): Promise<DiscordReply>;
  /**
   * `POST /webhooks/{id}/{token}?wait=true` as `multipart/form-data`: `payload_json` and one
   * file, streamed. Answers `unreachable` when the file is missing, before anything is sent.
   */
  executeWithFile(
    address: DiscordWebhookAddress,
    payload: ExecutePayload,
    file: ExecuteFile,
  ): Promise<DiscordReply>;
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
    prepared?: { readonly init: RequestInit },
  ): Promise<DiscordReply> {
    const url = `${API_ORIGIN}/webhooks/${address.id}/${address.token}${query}`;
    const init: RequestInit = prepared?.init ?? { method, signal: AbortSignal.timeout(timeoutMs) };
    if (payload !== undefined && prepared === undefined) {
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
    async executeWithFile(address, payload, file) {
      const bytes = await file.open().catch(() => null);
      if (bytes === null) return { kind: 'unreachable' };
      // The body is the form written by hand around the file: the part before it, the file's own
      // bytes, then the closing line. Its length is known, so the request can be sent as it is
      // read, and the file is never in memory whole.
      const boundary = `----sp${crypto.randomUUID().replaceAll('-', '')}`;
      const encoder = new TextEncoder();
      const head = encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(payload)}\r\n--${boundary}\r\nContent-Disposition: form-data; name="files[0]"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      );
      const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
      const total = head.length + file.size + tail.length;
      const reader = bytes.getReader();
      let stage: 'head' | 'file' | 'tail' | 'done' = 'head';
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (stage === 'head') {
            controller.enqueue(head);
            stage = 'file';
          } else if (stage === 'file') {
            const next = await reader.read();
            if (next.done) stage = 'tail';
            else controller.enqueue(next.value);
          }
          if (stage === 'tail') {
            controller.enqueue(tail);
            stage = 'done';
          } else if (stage === 'done') {
            controller.close();
          }
        },
        cancel: () => reader.cancel(),
      });
      // A request body of known length: fixed, so the request is not sent chunked.
      const fixed = new FixedLengthStream(total);
      void body.pipeTo(fixed.writable).catch(() => undefined);
      return call('POST', address, '?wait=true', undefined, {
        init: {
          method: 'POST',
          signal: AbortSignal.timeout(FILE_TIMEOUT_MS),
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': String(total),
          },
          body: fixed.readable,
        },
      });
    },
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
