import { describe, expect, it } from 'vitest';
import {
  MANUAL_PLATFORMS,
  PLATFORM_RULES,
  createSocialAccountRequestSchema,
  createWorkspaceRequestSchema,
  formatAccountName,
  formatAccountWithPlatform,
  formatPlatformAccount,
  isPlatformUrl,
  loginRequestSchema,
  platformOpenUrl,
  platformUrlProblem,
  schedulingProblems,
  slugSchema,
  slugify,
  variantRemoval,
  updateBrandRequestSchema,
} from './index.js';
import type { Platform } from './index.js';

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
    expect(schedulingProblems('instagram', { caption: 'ok' }, [square])).toEqual([]);
    expect(
      schedulingProblems('instagram', { caption: 'ok' }, [{ width: 1080, height: 566 }]),
    ).toEqual([]);
    expect(
      schedulingProblems('instagram', { caption: 'ok' }, [{ width: 1080, height: 1350 }]),
    ).toEqual([]);
    expect(schedulingProblems('instagram', { caption: 'ok' }, [])).toHaveLength(1);
    expect(
      schedulingProblems('instagram', { caption: 'ok' }, [{ width: 1080, height: 1920 }]),
    ).toHaveLength(1);
    expect(schedulingProblems('instagram', { caption: 'x'.repeat(2201) }, [square])).toHaveLength(
      1,
    );
    expect(
      schedulingProblems(
        'instagram',
        { caption: Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' ') },
        [square],
      ),
    ).toHaveLength(1);
  });

  it('counts an emoji as one character of the caption limit', async () => {
    const { schedulingProblems } = await import('./index.js');
    expect(
      schedulingProblems('instagram', { caption: '🐶'.repeat(2200) }, [{ width: 1, height: 1 }]),
    ).toEqual([]);
  });
});

describe('X (posted by hand)', () => {
  it('is a manual platform, Instagram is automatic and Facebook, LinkedIn, TikTok, YouTube and Discord are decided per account', async () => {
    const {
      ALWAYS_AUTOMATIC_PLATFORMS,
      ALWAYS_MANUAL_PLATFORMS,
      AUTOMATIC_PLATFORMS,
      EITHER_PLATFORMS,
      MANUAL_PLATFORMS,
      PLATFORMS,
      PLATFORM_RULES,
      accountPublishMode,
      canPostByHand,
      canPublishAutomatically,
    } = await import('./index.js');
    expect(PLATFORMS).toContain('x');
    expect(PLATFORM_RULES.x.label).toBe('X');
    expect(accountPublishMode('x', false)).toBe('manual');
    expect(accountPublishMode('x', true)).toBe('manual');
    expect(accountPublishMode('instagram', false)).toBe('automatic');
    expect(accountPublishMode('instagram', true)).toBe('automatic');
    expect(accountPublishMode('facebook', false)).toBe('manual');
    expect(accountPublishMode('facebook', true)).toBe('automatic');
    expect(canPostByHand('facebook')).toBe(true);
    expect(canPublishAutomatically('facebook')).toBe(true);
    expect(canPostByHand('instagram')).toBe(false);
    expect(canPublishAutomatically('x')).toBe(false);
    expect(MANUAL_PLATFORMS).toEqual(['x', 'facebook', 'linkedin', 'tiktok', 'youtube', 'discord']);
    expect(AUTOMATIC_PLATFORMS).toEqual([
      'instagram',
      'facebook',
      'linkedin',
      'tiktok',
      'youtube',
      'discord',
    ]);
    expect(ALWAYS_AUTOMATIC_PLATFORMS).toEqual(['instagram']);
    expect(ALWAYS_MANUAL_PLATFORMS).toEqual(['x']);
    expect(EITHER_PLATFORMS).toEqual(['facebook', 'linkedin', 'tiktok', 'youtube', 'discord']);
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
    expect(schedulingProblems('x', { caption: 'x'.repeat(280) }, [])).toEqual([]);
    expect(schedulingProblems('x', { caption: '🐶'.repeat(280) }, [])).toEqual([]);
    const over = schedulingProblems('x', { caption: 'x'.repeat(281) }, []);
    expect(over).toEqual(['The caption is 281 characters. X allows 280.']);
  });

  it('sets no hashtag or image shape limit, but still accepts an image', async () => {
    const { schedulingProblems } = await import('./index.js');
    const tags = Array.from({ length: 40 }, (_, i) => `#t${i}`).join(' ');
    expect(schedulingProblems('x', { caption: tags }, [{ width: 1080, height: 1920 }])).toEqual([]);
    expect(schedulingProblems('x', { caption: 'ok' }, [{ width: 3000, height: 100 }])).toEqual([]);
  });

  it('recognises only https addresses on x.com or twitter.com as post addresses', async () => {
    const { isPlatformUrl } = await import('./index.js');
    for (const good of [
      'https://x.com/a/status/1',
      'https://twitter.com/a/status/1',
      'https://www.x.com/a/status/1',
      'https://mobile.twitter.com/a/status/1',
      'https://X.com/a/status/1',
    ]) {
      expect(isPlatformUrl('x', good), good).toBe(true);
    }
    for (const bad of [
      'http://x.com/a/status/1',
      'https://example.com/a',
      'https://x.com.evil.test/a',
      'https://evilx.com/a',
      'https://user@x.com/a',
      'https://user:pw@twitter.com/a',
      'https://x.com:8443/a',
      'ftp://x.com/a',
      'x.com/a',
      '',
    ]) {
      expect(isPlatformUrl('x', bad), bad).toBe(false);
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
    // The platform is not known here: the server checks the address against it.
    expect(markPostedRequestSchema.safeParse({ postUrl: 'https://example.com/a' }).success).toBe(
      true,
    );
  });

  it('opens the X composer with the caption encoded, whatever the profile address', async () => {
    const { platformOpenUrl } = await import('./index.js');
    expect(platformOpenUrl('x', 'Hello & goodbye #tag\nNew line', 'https://x.com/a')).toBe(
      'https://x.com/intent/post?text=Hello%20%26%20goodbye%20%23tag%0ANew%20line',
    );
  });
});

const REAL_ACCOUNTS: ReadonlyArray<readonly [Platform, string]> = [
  ['facebook', 'ideasquared'],
  ['facebook', 'creatrgrid'],
  ['facebook', 'Adopt Dont Shop'],
  ['facebook', 'wellybootgames'],
  ['linkedin', 'ideasquared'],
  ['linkedin', 'creatrgrid'],
  ['linkedin', 'AdoptDontShop'],
  ['linkedin', 'wellybootgames'],
  ['tiktok', 'ideasquared2'],
  ['tiktok', 'creatrgrid'],
  ['tiktok', 'adoptdontshopapp'],
  ['tiktok', 'wellybootgames'],
  ['youtube', 'wellybootgames'],
  ['discord', 'Wellyboot Games'],
];

describe('platforms posted by hand', () => {
  it('has the documented caption limits and no image requirement', () => {
    expect(
      Object.fromEntries(
        (['facebook', 'linkedin', 'tiktok', 'youtube', 'discord'] as const).map((platform) => [
          platform,
          PLATFORM_RULES[platform].captionMaxLength,
        ]),
      ),
    ).toEqual({ facebook: 63206, linkedin: 3000, tiktok: 2200, youtube: 5000, discord: 2000 });
    for (const platform of MANUAL_PLATFORMS) {
      expect(PLATFORM_RULES[platform].imageRequired, platform).toBe(false);
      expect(PLATFORM_RULES[platform].maxHashtags, platform).toBeNull();
      expect(schedulingProblems(platform, { caption: 'ok' }, []), platform).toEqual([]);
    }
    expect(schedulingProblems('discord', { caption: 'x'.repeat(2001) }, [])[0]).toBe(
      'The caption is 2001 characters. Discord allows 2000.',
    );
  });

  it.each(REAL_ACCOUNTS)('accepts the %s account %j', (platform, handle) => {
    const parsed = createSocialAccountRequestSchema.safeParse({ platform, handle });
    expect(parsed.success).toBe(true);
  });

  it('keeps names with spaces and capitals as written for Facebook and Discord', () => {
    const facebook = createSocialAccountRequestSchema.parse({
      platform: 'facebook',
      handle: '  Adopt   Dont Shop ',
    });
    expect(facebook.handle).toBe('Adopt Dont Shop');
    expect(
      createSocialAccountRequestSchema.parse({ platform: 'discord', handle: 'Wellyboot Games' })
        .handle,
    ).toBe('Wellyboot Games');
  });

  it('lowercases handles and drops a leading @ on handle platforms only', () => {
    expect(
      createSocialAccountRequestSchema.parse({ platform: 'youtube', handle: '@WellybootGames' })
        .handle,
    ).toBe('wellybootgames');
    expect(
      createSocialAccountRequestSchema.parse({ platform: 'linkedin', handle: 'AdoptDontShop' })
        .handle,
    ).toBe('adoptdontshop');
    expect(
      createSocialAccountRequestSchema.parse({ platform: 'discord', handle: '@Home' }).handle,
    ).toBe('@Home');
  });

  it('rejects names the platform would not accept', () => {
    const rejected: ReadonlyArray<readonly [Platform, string]> = [
      ['tiktok', 'has space'],
      ['tiktok', 'a'],
      ['tiktok', 'a'.repeat(25)],
      ['linkedin', 'has space'],
      ['linkedin', 'ab'],
      ['youtube', 'a'.repeat(31)],
      ['facebook', 'x'.repeat(101)],
      ['facebook', 'Line\nbreak'],
      ['facebook', 'Tab\tbed'],
      ['discord', '   '],
      ['discord', ''],
    ];
    for (const [platform, handle] of rejected) {
      expect(
        createSocialAccountRequestSchema.safeParse({ platform, handle }).success,
        `${platform} ${JSON.stringify(handle)}`,
      ).toBe(false);
    }
    const result = createSocialAccountRequestSchema.safeParse({
      platform: 'tiktok',
      handle: 'has space',
    });
    expect(result.error?.issues[0]?.message).toContain('not a valid TikTok handle');
  });

  it('formats an account name with an @ only for handle platforms', () => {
    expect(formatAccountName('instagram', 'alpha')).toBe('@alpha');
    expect(formatAccountName('tiktok', 'creatrgrid')).toBe('@creatrgrid');
    expect(formatAccountName('facebook', 'Adopt Dont Shop')).toBe('Adopt Dont Shop');
    expect(formatAccountName('discord', 'Wellyboot Games')).toBe('Wellyboot Games');
    expect(formatPlatformAccount('x', 'a')).toBe('X @a');
    expect(formatPlatformAccount('discord', 'Wellyboot Games')).toBe('Discord Wellyboot Games');
    expect(formatAccountWithPlatform('facebook', 'Adopt Dont Shop')).toBe(
      'Adopt Dont Shop (Facebook)',
    );
    expect(formatAccountWithPlatform('linkedin', 'a')).toBe('@a (LinkedIn)');
  });

  const PROFILES: ReadonlyArray<readonly [Platform, string]> = [
    ['facebook', 'https://www.facebook.com/ideasquared'],
    ['facebook', 'https://www.facebook.com/profile.php?id=61558200470900'],
    ['facebook', 'https://m.facebook.com/creatrgrid'],
    ['linkedin', 'https://www.linkedin.com/company/ideasquared'],
    ['linkedin', 'https://www.linkedin.com/showcase/creatrgrid'],
    ['tiktok', 'https://www.tiktok.com/@creatrgrid'],
    ['youtube', 'https://www.youtube.com/@WellybootGames'],
    ['youtube', 'https://youtu.be/abc123'],
    ['discord', 'https://discord.gg/abcdef'],
    ['discord', 'https://discord.com/invite/abcdef'],
    ['x', 'https://twitter.com/creatrgrid'],
    ['instagram', 'https://www.instagram.com/creatrgrid/'],
  ];

  it.each(PROFILES)('accepts the %s address %s', (platform, profileUrl) => {
    expect(isPlatformUrl(platform, profileUrl)).toBe(true);
    expect(
      createSocialAccountRequestSchema.safeParse({ platform, handle: 'creatrgrid', profileUrl })
        .success,
    ).toBe(true);
  });

  it('rejects an address on another platform or another site', () => {
    expect(isPlatformUrl('facebook', 'https://www.linkedin.com/company/a')).toBe(false);
    expect(isPlatformUrl('tiktok', 'https://www.youtube.com/@a')).toBe(false);
    expect(isPlatformUrl('discord', 'https://discord.gg.evil.test/a')).toBe(false);
    expect(isPlatformUrl('youtube', 'https://notyoutube.com/a')).toBe(false);
    expect(isPlatformUrl('facebook', 'http://www.facebook.com/a')).toBe(false);
    expect(isPlatformUrl('facebook', 'https://me@www.facebook.com/a')).toBe(false);
    const result = createSocialAccountRequestSchema.safeParse({
      platform: 'youtube',
      handle: 'wellybootgames',
      profileUrl: 'https://www.facebook.com/a',
    });
    expect(result.error?.issues[0]).toMatchObject({
      path: ['profileUrl'],
      message: 'Enter an https address on youtube.com or youtu.be, or leave this empty.',
    });
  });

  it('treats an empty profile address as none', () => {
    const parsed = createSocialAccountRequestSchema.parse({
      platform: 'tiktok',
      handle: 'creatrgrid',
      profileUrl: '  ',
    });
    expect(parsed.profileUrl).toBeUndefined();
  });

  it('names the allowed sites in the post address message', () => {
    expect(platformUrlProblem('facebook', 'https://x.com/a')).toBe(
      'Enter an https address on facebook.com, fb.com or fb.me, or leave this empty.',
    );
    expect(platformUrlProblem('tiktok', 'https://example.com')).toContain('tiktok.com');
    expect(platformUrlProblem('tiktok', '')).toBeNull();
    expect(platformUrlProblem('tiktok', 'https://vm.tiktok.com/x')).not.toBeNull();
  });

  it('chooses where Open <platform> goes', () => {
    expect(platformOpenUrl('facebook', 'Hi', 'https://www.facebook.com/a')).toBe(
      'https://www.facebook.com/a',
    );
    expect(platformOpenUrl('facebook', 'Hi', null)).toBe(PLATFORM_RULES.facebook.homeUrl);
    for (const platform of MANUAL_PLATFORMS) {
      expect(platformOpenUrl(platform, 'Hi', null).startsWith('https://'), platform).toBe(true);
    }
  });
});

describe('variantRemoval', () => {
  it('lets the app delete from Facebook and Discord, but only for linked accounts with a post ID', () => {
    expect(variantRemoval('facebook', 'automatic', 'id')).toBe('api');
    expect(variantRemoval('discord', 'automatic', '444')).toBe('api');
    expect(variantRemoval('discord', 'manual', '444')).toBe('by_hand');
    expect(variantRemoval('discord', 'automatic', null)).toBe('by_hand');
    expect(variantRemoval('facebook', 'manual', 'id')).toBe('by_hand');
  });

  it('tries to delete from Instagram, and leaves every other platform to the owner', () => {
    expect(variantRemoval('instagram', 'automatic', 'id')).toBe('api');
    expect(variantRemoval('instagram', 'manual', 'id')).toBe('by_hand');
    expect(variantRemoval('x', 'manual', 'id')).toBe('by_hand');
  });
});
