import { describe, expect, it, vi } from 'vitest';
import { ApiError, listWorkspaces, uploadMedia } from './client.js';
import { errorReply, mockApi } from '../test/mockApi.js';

describe('ApiError parsing', () => {
  it('reads code, message and fields from a JSON error body', async () => {
    mockApi({
      'GET /workspaces': errorReply(400, 'validation_failed', 'Check the form.', [
        { path: 'name', message: 'Name is required.' },
        { nonsense: true },
      ]),
    });
    const error = await listWorkspaces().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: 'validation_failed',
      message: 'Check the form.',
      fields: [{ path: 'name', message: 'Name is required.' }],
    });
  });

  it('falls back to internal_error when the body is not JSON', async () => {
    mockApi({ 'GET /workspaces': { status: 502, text: '<html>Bad gateway</html>' } });
    const error = await listWorkspaces().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 502, code: 'internal_error', fields: [] });
    expect((error as ApiError).message).toContain('502');
  });

  it('treats an unknown error code as internal_error', async () => {
    mockApi({ 'GET /workspaces': errorReply(418, 'teapot', 'Short and stout.') });
    const error = await listWorkspaces().catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      status: 418,
      code: 'internal_error',
      message: 'Short and stout.',
    });
  });
});

describe('ApiError kind', () => {
  it('marks a failed request as a network failure, keeping the code', async () => {
    mockApi({
      'GET /workspaces': () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const error = await listWorkspaces().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ status: 0, code: 'internal_error', kind: 'network' });
  });

  it('marks a response that is not JSON as unreadable, whatever its status', async () => {
    mockApi({ 'GET /workspaces': { status: 200, text: '<html>Sign in</html>' } });
    expect(await listWorkspaces().catch((caught: unknown) => caught)).toMatchObject({
      status: 200,
      code: 'internal_error',
      kind: 'unreadable',
    });
    mockApi({ 'GET /workspaces': { status: 403, text: '<html>Forbidden</html>' } });
    expect(await listWorkspaces().catch((caught: unknown) => caught)).toMatchObject({
      status: 403,
      code: 'internal_error',
      kind: 'unreadable',
    });
  });

  it('marks a redirected response as a redirect', async () => {
    const redirected = new Response('<html>Sign in</html>', { status: 200 });
    Object.defineProperty(redirected, 'redirected', { value: true });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(redirected)),
    );
    const error = await listWorkspaces().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'internal_error', kind: 'redirect' });
  });

  it('marks an opaque redirect as a redirect', async () => {
    const response = new Response(null, { status: 200 });
    Object.defineProperty(response, 'type', { value: 'opaqueredirect' });
    Object.defineProperty(response, 'ok', { value: false });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(response)),
    );
    const error = await listWorkspaces().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ kind: 'redirect' });
  });

  it('leaves kind unset for an error the API itself reported', async () => {
    mockApi({ 'GET /workspaces': errorReply(500, 'internal_error', 'Broke.') });
    const error = await listWorkspaces().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'internal_error', message: 'Broke.' });
    expect((error as ApiError).kind).toBeUndefined();
  });

  it('sends an upload as image/jpeg with the encoded file name', async () => {
    const blob = new Blob(['x'], { type: 'image/jpeg' });
    const { calls } = mockApi({
      'POST /workspaces/w1/media': { status: 201, body: { media: { id: 'm' } } },
    });
    await uploadMedia('w1', blob, 'a b.png');
    expect(calls[0]?.headers['Content-Type']).toBe('image/jpeg');
    expect(calls[0]?.headers['X-Filename']).toBe('a%20b.png');
    expect(calls[0]?.blob).toBe(blob);
  });
});
