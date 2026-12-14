import { describe, expect, it } from 'vitest';
import {
  createWorkspaceRequestSchema,
  loginRequestSchema,
  slugSchema,
  slugify,
  updateBrandRequestSchema,
} from './index.js';

describe('slugify', () => {
  it.each([
    ['Wellyboot Games!', 'wellyboot-games'],
    ['  AdoptDontShop  ', 'adoptdontshop'],
    ['Café  Olé', 'cafe-ole'],
    ['---', ''],
  ])('turns %j into %j', (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });

  it('produces a valid slug even when cut at the length limit', () => {
    const slug = slugify(`${'a'.repeat(59)} b`);
    expect(slugSchema.safeParse(slug).success).toBe(true);
  });
});

describe('request schemas', () => {
  it('lowercases and trims the login email', () => {
    const parsed = loginRequestSchema.parse({ email: '  Admin@Example.COM ', password: 'x' });
    expect(parsed.email).toBe('admin@example.com');
  });

  it('rejects an unknown time zone', () => {
    const result = createWorkspaceRequestSchema.safeParse({ name: 'A', timezone: 'Mars/Olympus' });
    expect(result.success).toBe(false);
  });

  it('accepts Europe/London', () => {
    const result = createWorkspaceRequestSchema.safeParse({ name: 'A', timezone: 'Europe/London' });
    expect(result.success).toBe(true);
  });

  it('rejects an update with nothing to change', () => {
    expect(updateBrandRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('posts', () => {
  const account = '11111111-1111-4111-8111-111111111111';
  const base = { brandId: account, title: '', mediaAssetId: null };

  it('rejects the same account twice in one post', async () => {
    const { savePostRequestSchema } = await import('./index.js');
    const variant = { socialAccountId: account, caption: 'x', scheduledAt: null };
    expect(savePostRequestSchema.safeParse({ ...base, variants: [variant, variant] }).success).toBe(
      false,
    );
  });

  it('accepts a post with no variants, and at most 20', async () => {
    const { savePostRequestSchema } = await import('./index.js');
    expect(savePostRequestSchema.safeParse({ ...base, variants: [] }).success).toBe(true);
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        socialAccountId: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`,
        caption: '',
        scheduledAt: null,
      }));
    expect(savePostRequestSchema.safeParse({ ...base, variants: many(20) }).success).toBe(true);
    expect(savePostRequestSchema.safeParse({ ...base, variants: many(21) }).success).toBe(false);
  });

  it('strips the @ from a handle and rejects invalid ones', async () => {
    const { createSocialAccountRequestSchema } = await import('./index.js');
    expect(
      createSocialAccountRequestSchema.parse({
        platform: 'instagram',
        handle: ' @wellyboot.games ',
      }).handle,
    ).toBe('wellyboot.games');
    expect(
      createSocialAccountRequestSchema.safeParse({ platform: 'instagram', handle: 'has spaces' })
        .success,
    ).toBe(false);
  });

  it('counts hashtags, ignoring a # inside a word or an HTML entity', async () => {
    const { countHashtags } = await import('./index.js');
    expect(countHashtags('#one two #three_3 a#b &#39; # alone #café')).toBe(3);
  });

  it('reports why an Instagram variant cannot be scheduled', async () => {
    const { schedulingProblems } = await import('./index.js');
    const square = { width: 1080, height: 1080 };
    expect(schedulingProblems('instagram', { caption: 'ok' }, square)).toEqual([]);
    expect(
      schedulingProblems('instagram', { caption: 'ok' }, { width: 1080, height: 566 }),
    ).toEqual([]);
    expect(
      schedulingProblems('instagram', { caption: 'ok' }, { width: 1080, height: 1350 }),
    ).toEqual([]);
    expect(schedulingProblems('instagram', { caption: 'ok' }, null)).toHaveLength(1);
    expect(
      schedulingProblems('instagram', { caption: 'ok' }, { width: 1080, height: 1920 }),
    ).toHaveLength(1);
    expect(schedulingProblems('instagram', { caption: 'x'.repeat(2201) }, square)).toHaveLength(1);
    expect(
      schedulingProblems(
        'instagram',
        { caption: Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' ') },
        square,
      ),
    ).toHaveLength(1);
  });

  it('counts an emoji as one character of the caption limit', async () => {
    const { schedulingProblems } = await import('./index.js');
    expect(
      schedulingProblems('instagram', { caption: '🐶'.repeat(2200) }, { width: 1, height: 1 }),
    ).toEqual([]);
  });
});

describe('X (posted by hand)', () => {
  it('is a manual platform, and Instagram is automatic', async () => {
    const { AUTOMATIC_PLATFORMS, MANUAL_PLATFORMS, PLATFORMS, PLATFORM_RULES, isManualPlatform } =
      await import('./index.js');
    expect(PLATFORMS).toContain('x');
    expect(PLATFORM_RULES.x.label).toBe('X');
    expect(isManualPlatform('x')).toBe(true);
    expect(isManualPlatform('instagram')).toBe(false);
    expect(MANUAL_PLATFORMS).toEqual(['x']);
    expect(AUTOMATIC_PLATFORMS).toEqual(['instagram']);
  });

  it('has a ready_to_post status', async () => {
    const { VARIANT_STATUSES, LOCKED_VARIANT_STATUSES } = await import('./index.js');
    expect(VARIANT_STATUSES).toContain('ready_to_post');
    expect(LOCKED_VARIANT_STATUSES).not.toContain('ready_to_post');
  });

  it('accepts X handles up to 15 letters, digits and underscores, and rejects others', async () => {
    const { createSocialAccountRequestSchema } = await import('./index.js');
    const parse = (handle: string) =>
      createSocialAccountRequestSchema.safeParse({ platform: 'x', handle });
    expect(parse('@Some_Name1').success).toBe(true);
    expect(parse('a'.repeat(15)).success).toBe(true);
    expect(parse('a'.repeat(16)).success).toBe(false);
    expect(parse('has.dot').success).toBe(false);
    expect(parse('has space').success).toBe(false);
  });

  it('allows 280 characters, counting an emoji as one, and needs no image', async () => {
    const { schedulingProblems } = await import('./index.js');
    expect(schedulingProblems('x', { caption: 'x'.repeat(280) }, null)).toEqual([]);
    expect(schedulingProblems('x', { caption: '🐶'.repeat(280) }, null)).toEqual([]);
    const over = schedulingProblems('x', { caption: 'x'.repeat(281) }, null);
    expect(over).toEqual(['The caption is 281 characters. X allows 280.']);
  });

  it('sets no hashtag or image shape limit, but still accepts an image', async () => {
    const { schedulingProblems } = await import('./index.js');
    const tags = Array.from({ length: 40 }, (_, i) => `#t${i}`).join(' ');
    expect(schedulingProblems('x', { caption: tags }, { width: 1080, height: 1920 })).toEqual([]);
    expect(schedulingProblems('x', { caption: 'ok' }, { width: 3000, height: 100 })).toEqual([]);
  });

  it('recognises only https addresses on x.com or twitter.com as post addresses', async () => {
    const { isXPostUrl } = await import('./index.js');
    for (const good of [
      'https://x.com/a/status/1',
      'https://twitter.com/a/status/1',
      'https://www.x.com/a/status/1',
      'https://mobile.twitter.com/a/status/1',
      'https://X.com/a/status/1',
    ]) {
      expect(isXPostUrl(good), good).toBe(true);
    }
    for (const bad of [
      'http://x.com/a/status/1',
      'https://example.com/a',
      'https://x.com.evil.test/a',
      'https://evilx.com/a',
      'https://user@x.com/a',
      'https://user:pw@twitter.com/a',
      'ftp://x.com/a',
      'x.com/a',
      '',
    ]) {
      expect(isXPostUrl(bad), bad).toBe(false);
    }
  });

  it('validates the mark-as-posted request: optional, trimmed, empty means none', async () => {
    const { markPostedRequestSchema } = await import('./index.js');
    expect(markPostedRequestSchema.parse({}).postUrl).toBeUndefined();
    expect(markPostedRequestSchema.parse({ postUrl: '  ' }).postUrl).toBeNull();
    expect(markPostedRequestSchema.parse({ postUrl: null }).postUrl).toBeNull();
    expect(markPostedRequestSchema.parse({ postUrl: ' https://x.com/a/status/1 ' }).postUrl).toBe(
      'https://x.com/a/status/1',
    );
    expect(markPostedRequestSchema.safeParse({ postUrl: 'https://example.com/a' }).success).toBe(
      false,
    );
  });

  it('builds the X composer address with the caption encoded', async () => {
    const { xIntentUrl } = await import('./index.js');
    expect(xIntentUrl('Hello & goodbye #tag\nNew line')).toBe(
      'https://x.com/intent/post?text=Hello%20%26%20goodbye%20%23tag%0ANew%20line',
    );
  });
});
