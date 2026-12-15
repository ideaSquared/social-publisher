import { describe, expect, it } from 'vitest';
import type { VariantStatus } from '@sp/contracts';
import { variantDto } from '../test/mockApi.js';
import { summarisePost } from './summary.js';

const TZ = 'Europe/London';
const post = (
  statuses: ReadonlyArray<VariantStatus | [VariantStatus, string]>,
  approvalState: 'not_needed' | 'awaiting_approval' | 'rejected' | 'approved' = 'not_needed',
) => ({
  approvalState,
  variants: statuses.map((item, index) => {
    const [status, at] = Array.isArray(item) ? item : [item, undefined];
    return variantDto({
      id: `v${index}`,
      socialAccountId: `a${index}`,
      status,
      scheduledAt: at ?? null,
    });
  }),
});

describe('the sentence that says what the whole post is doing', () => {
  it('says all scheduled accounts share one time', () => {
    const at = '2026-12-16T09:00:00.000Z';
    expect(
      summarisePost(
        post([
          ['scheduled', at],
          ['scheduled', at],
          ['scheduled', at],
          ['scheduled', at],
        ]),
        TZ,
      ),
    ).toBe('Scheduled for Wed 16 Dec 2026, 09:00 on 4 accounts.');
  });

  it('gives the range when the times differ', () => {
    expect(
      summarisePost(
        post([
          ['scheduled', '2026-12-16T09:00:00.000Z'],
          ['scheduled', '2026-12-17T10:00:00.000Z'],
        ]),
        TZ,
      ),
    ).toBe('Scheduled on 2 accounts, from Wed 16 Dec 2026, 09:00 to Thu 17 Dec 2026, 10:00.');
  });

  it('says what is published, failed and waiting for the person', () => {
    expect(summarisePost(post(['published', 'published', 'failed', 'ready_to_post']), TZ)).toBe(
      'Published on 2 of 4 accounts. 1 failed. 1 ready to post by hand.',
    );
  });

  it('says a post that is all published is published on all accounts', () => {
    expect(summarisePost(post(['published', 'published']), TZ)).toBe(
      'Published on all 2 accounts.',
    );
  });

  it('says a draft has no time', () => {
    expect(summarisePost(post(['draft', 'draft']), TZ)).toBe('Draft. No account has a time.');
    expect(summarisePost(post([]), TZ)).toBe('No accounts yet. This post is a draft.');
  });

  it('says a mix of scheduled and draft accounts', () => {
    expect(summarisePost(post([['scheduled', '2026-12-16T09:00:00.000Z'], 'draft']), TZ)).toBe(
      'Scheduled for Wed 16 Dec 2026, 09:00 on 1 account. 1 account has no time (draft).',
    );
  });

  it('says a held post has nothing scheduled', () => {
    expect(summarisePost(post(['draft'], 'awaiting_approval'), TZ)).toBe(
      'Waiting for approval. Nothing is scheduled.',
    );
    expect(summarisePost(post(['draft'], 'rejected'), TZ)).toBe('Rejected. Nothing is scheduled.');
  });

  it('counts publishing, cancelled and deleted accounts', () => {
    expect(summarisePost(post(['publishing', 'cancelled', 'deleted']), TZ)).toBe(
      '1 account publishing now. 1 cancelled. 1 deleted from the platform.',
    );
  });
});
