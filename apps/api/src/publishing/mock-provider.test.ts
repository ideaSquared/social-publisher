import { describe, expect, it } from 'vitest';
import { createMockProvider } from './mock-provider.js';
import type { PublishRequest } from './provider.js';

function request(overrides: Partial<PublishRequest> = {}): PublishRequest {
  return {
    variantId: '11111111-1111-4111-8111-111111111111',
    account: { id: 'a', platform: 'instagram', handle: 'h', connectionStatus: 'connected' },
    caption: 'Hello',
    image: null,
    images: [],
    video: null,
    checkpoint: null,
    saveCheckpoint: async () => undefined,
    ...overrides,
  };
}

describe('the mock platform', () => {
  it('publishes by default and keeps what it published', async () => {
    const mock = createMockProvider();
    const outcome = await mock.publish(request());
    expect(outcome.kind).toBe('published');
    expect(mock.published).toEqual([
      {
        variantId: request().variantId,
        externalPostId: expect.stringMatching(/^mock_1_/),
        imageUrls: [],
        videoUrl: null,
        coverUrl: null,
      },
    ]);
    expect(mock.callCount(request().variantId)).toBe(1);
  });

  it.each([
    ['[reject]', 'rejected'],
    ['[retry]', 'retry'],
    ['[uncertain]', 'uncertain'],
  ])('lets a caption containing %s steer the outcome to %s', async (marker, kind) => {
    const mock = createMockProvider();
    const outcome = await mock.publish(request({ caption: `Test ${marker}` }));
    expect(outcome.kind).toBe(kind);
    expect(mock.published).toHaveLength(0);
  });

  it('follows a script, one step per call, then publishes', async () => {
    const mock = createMockProvider();
    mock.script(request().variantId, [{ kind: 'retry', message: 'Busy' }]);
    expect((await mock.publish(request())).kind).toBe('retry');
    expect((await mock.publish(request())).kind).toBe('published');
  });

  it('records a checkpoint before it sends, so an interruption can be told apart', async () => {
    const mock = createMockProvider();
    const saved: unknown[] = [];
    await mock.publish(
      request({
        saveCheckpoint: async (checkpoint) => {
          saved.push(checkpoint);
        },
      }),
    );
    expect(saved).toEqual([{ stage: 'sending' }]);
  });

  it('answers recovery from what it actually holds', async () => {
    const mock = createMockProvider();
    expect(await mock.recover(request())).toEqual({ kind: 'not_published' });
    expect((await mock.recover(request({ checkpoint: { stage: 'sending' } }))).kind).toBe(
      'uncertain',
    );
    mock.script(request().variantId, [{ kind: 'crash_after_publishing' }]);
    await expect(mock.publish(request())).rejects.toThrow();
    expect(await mock.recover(request({ checkpoint: { stage: 'sending' } }))).toEqual({
      kind: 'published',
      externalPostId: mock.published[0]?.externalPostId,
    });
  });

  it('deletes a post once, then reports it gone, and can be told a post was deleted elsewhere', async () => {
    const mock = createMockProvider();
    const reference = {
      variantId: request().variantId,
      account: request().account,
      externalPostId: 'mock_1',
    };
    expect(await mock.exists(reference)).toEqual({ kind: 'exists' });
    expect(await mock.remove(reference)).toEqual({ kind: 'removed' });
    expect(await mock.remove(reference)).toEqual({ kind: 'already_gone' });
    expect(await mock.exists(reference)).toEqual({ kind: 'gone' });
    mock.deleteExternally('mock_2');
    expect(await mock.exists({ ...reference, externalPostId: 'mock_2' })).toEqual({
      kind: 'gone',
    });
    expect(mock.removeCalls(reference.variantId)).toBe(2);
    expect(mock.existsCalls(reference.variantId)).toBe(3);
  });

  it('follows scripts for deleting and checking', async () => {
    const mock = createMockProvider();
    const reference = {
      variantId: request().variantId,
      account: request().account,
      externalPostId: 'mock_1',
    };
    mock.scriptRemove(reference.variantId, [{ kind: 'retry', message: 'Busy' }]);
    mock.scriptExists(reference.variantId, [{ kind: 'unknown', message: 'Busy' }]);
    expect((await mock.remove(reference)).kind).toBe('retry');
    expect((await mock.exists(reference)).kind).toBe('unknown');
    expect((await mock.remove(reference)).kind).toBe('removed');
  });

  it('serves a Discord account for publishing, checking and deleting', async () => {
    const mock = createMockProvider('instagram');
    const account = {
      id: 'd',
      platform: 'discord' as const,
      handle: 'Server',
      connectionStatus: 'connected' as const,
    };
    const outcome = await mock.publish(request({ account }));
    if (outcome.kind !== 'published') throw new Error('Expected the mock to publish');
    const reference = {
      variantId: request().variantId,
      account,
      externalPostId: outcome.externalPostId,
    };
    expect(await mock.exists(reference)).toEqual({ kind: 'exists' });
    expect(await mock.remove(reference)).toEqual({ kind: 'removed' });
    expect(await mock.exists(reference)).toEqual({ kind: 'gone' });
  });
});
