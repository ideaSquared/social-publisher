import { describe, expect, it } from 'vitest';
import { GraphError, classifyGraphError, createGraphClient } from './graph.js';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status });

describe('graph client', () => {
  it('sends GET parameters in the query and POST parameters in the body', async () => {
    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const client = createGraphClient({
      fetch: (url, init) => {
        seen.push({ url, init });
        return Promise.resolve(json({ ok: true }));
      },
    });
    await client.get('me', { fields: 'id' }, 'tok');
    await client.post('1/media', { caption: 'hi' }, 'tok');
    expect(seen[0]?.url).toBe('https://graph.facebook.com/v27.0/me?fields=id&access_token=tok');
    expect(seen[1]?.url).toBe('https://graph.facebook.com/v27.0/1/media');
    expect(seen[1]?.init?.body).toBe('caption=hi&access_token=tok');
  });

  it('turns an error body into a GraphError without the token', async () => {
    const client = createGraphClient({
      fetch: () =>
        Promise.resolve(
          json(
            {
              error: { message: 'Bad access_token=SECRET123 here', code: 190, error_subcode: 463 },
            },
            400,
          ),
        ),
    });
    const error = await client.get('me', {}, 'SECRET123').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GraphError);
    expect((error as GraphError).code).toBe(190);
    expect((error as GraphError).subcode).toBe(463);
    expect((error as GraphError).message).not.toContain('SECRET123');
  });

  it('reports a timeout and a network failure', async () => {
    const timeout = createGraphClient({
      fetch: () => Promise.reject(Object.assign(new Error('x'), { name: 'TimeoutError' })),
    });
    const network = createGraphClient({ fetch: () => Promise.reject(new TypeError('x')) });
    expect(await timeout.get('me', {}).catch((e: GraphError) => e.kind)).toBe('timeout');
    expect(await network.get('me', {}).catch((e: GraphError) => e.kind)).toBe('network');
  });

  it('treats a non-JSON answer as a failure', async () => {
    const client = createGraphClient({
      fetch: () => Promise.resolve(new Response('<html>', { status: 502 })),
    });
    const error = (await client.get('me', {}).catch((e: unknown) => e)) as GraphError;
    expect(error.httpStatus).toBe(502);
    expect(classifyGraphError(error)).toBe('transient');
  });
});

describe('classifyGraphError', () => {
  const api = (code: number | undefined, httpStatus = 400, transient = false) =>
    new GraphError('api', 'm', httpStatus, code, undefined, transient);

  it.each([
    [190, 'token'],
    [102, 'token'],
    [4, 'rate_limit'],
    [17, 'rate_limit'],
    [613, 'rate_limit'],
    [10, 'permission'],
    [200, 'permission'],
    [1, 'transient'],
    [2, 'transient'],
    [9004, 'rejected'],
    [100, 'rejected'],
  ] as const)('code %i is %s', (code, expected) => {
    expect(classifyGraphError(api(code))).toBe(expected);
  });

  it('classifies by HTTP status and flags', () => {
    expect(classifyGraphError(api(undefined, 500))).toBe('transient');
    expect(classifyGraphError(api(undefined, 429))).toBe('rate_limit');
    expect(classifyGraphError(api(9999, 400, true))).toBe('transient');
    expect(classifyGraphError(new GraphError('timeout', 'm'))).toBe('transient');
    expect(classifyGraphError(new GraphError('network', 'm'))).toBe('transient');
  });
});
