import { vi } from 'vitest';
import type { BrandDto, SessionDto, WorkspaceDto } from '@sp/contracts';

export interface RecordedCall {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

type Reply = { status: number; body?: unknown; text?: string };
type Handler = (call: RecordedCall) => Reply | Promise<Reply>;

/**
 * Replaces `fetch` with a router keyed by "METHOD /path" (without the /api/v1 prefix).
 * Unmatched requests fail the test loudly.
 */
export function mockApi(routes: Readonly<Record<string, Reply | Handler>>) {
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.replace(/^\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    const call: RecordedCall = {
      method,
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);
    const route = routes[`${method} ${path}`];
    if (route === undefined) throw new Error(`Unexpected request: ${method} ${path}`);
    const reply = typeof route === 'function' ? await route(call) : route;
    if (reply.status === 204) return new Response(null, { status: 204 });
    const text = reply.text ?? JSON.stringify(reply.body ?? {});
    return new Response(text, { status: reply.status });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

export function errorReply(status: number, code: string, message: string, fields?: unknown) {
  return {
    status,
    body: { error: { code, message, ...(fields !== undefined ? { fields } : {}) } },
  };
}

export function sessionDto(role: 'owner' | 'admin' | 'member' = 'owner'): SessionDto {
  return {
    user: { id: 'u1', email: 'sam@example.com', name: 'Sam Example' },
    organisations: [{ id: 'o1', name: 'Wellyboot Studios', slug: 'wellyboot', role }],
  };
}

export function workspaceDto(overrides: Partial<WorkspaceDto> = {}): WorkspaceDto {
  return {
    id: 'w1',
    organisationId: 'o1',
    name: 'Main workspace',
    slug: 'main-workspace',
    description: 'Everything for the main site.',
    timezone: 'Europe/London',
    status: 'active',
    canManage: true,
    ...overrides,
  };
}

export function brandDto(overrides: Partial<BrandDto> = {}): BrandDto {
  return {
    id: 'b1',
    workspaceId: 'w1',
    name: 'Alpha',
    slug: 'alpha',
    description: '',
    ...overrides,
  };
}
