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
