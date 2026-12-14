import { describe, expect, it } from 'vitest';
import { ApiError, listWorkspaces } from './client.js';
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
