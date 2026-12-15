import { describe, expect, it } from 'vitest';
import {
  MEDIA_MAX_PER_POST,
  PLATFORMS,
  PLATFORM_RULES,
  accountPublishMode,
  carouselShapeNote,
  effectivePostFormat,
  formatIsByHand,
  requestedMediaIds,
  savePostRequestSchema,
  schedulingProblems,
  variantPublishMode,
} from './index.js';
import type { PostFormat } from './index.js';

const square = { width: 1080, height: 1080 };
const MULTI = ['instagram', 'facebook', 'linkedin', 'discord'] as const;

describe('effective format', () => {
  it('is a carousel for two or more images whatever was chosen, except a video', () => {
    expect(effectivePostFormat(null, 2)).toBe('carousel');
    expect(effectivePostFormat('card', 3)).toBe('carousel');
    expect(effectivePostFormat('text', 2)).toBe('carousel');
    expect(effectivePostFormat('video', 4)).toBe('video');
  });
  it('is as before for none or one image', () => {
    expect(effectivePostFormat(null, 0)).toBe('text');
    expect(effectivePostFormat(null, 1)).toBe('card');
    expect(effectivePostFormat('carousel', 0)).toBe('carousel');
    expect(effectivePostFormat('text', 1)).toBe('text');
  });
});

describe('variant publish mode, every platform and format, with and without images', () => {
  const formats: Array<PostFormat | null> = [null, 'text', 'card', 'carousel', 'video'];
  for (const platform of PLATFORMS) {
    for (const format of formats) {
      for (const count of [0, 1, 2, 5]) {
        it(`${platform} / ${format ?? 'default'} / ${count} images`, () => {
          const account = accountPublishMode(platform, true);
          const mode = variantPublishMode(account, format, platform, count);
          let expected = account;
          if (format === 'video' || PLATFORM_RULES[platform].videoOnly) expected = 'manual';
          else if (count >= 2) {
            expected = PLATFORM_RULES[platform].multiImagePublishing ? account : 'manual';
          } else if (format === 'carousel') expected = 'manual';
          expect(mode).toBe(expected);
        });
      }
    }
  }

  it('makes a carousel with images automatic on Instagram, Facebook, LinkedIn and Discord only', () => {
    for (const platform of PLATFORMS) {
      const mode = variantPublishMode(accountPublishMode(platform, true), 'carousel', platform, 3);
      expect(mode === 'automatic', platform).toBe((MULTI as readonly string[]).includes(platform));
    }
  });

  it('keeps an unlinked Facebook or Discord account by hand', () => {
    expect(
      variantPublishMode(accountPublishMode('facebook', false), 'carousel', 'facebook', 3),
    ).toBe('manual');
  });

  it('leaves a single image exactly as it was', () => {
    expect(variantPublishMode('automatic', 'card', 'instagram', 1)).toBe('automatic');
    expect(formatIsByHand('carousel', 1)).toBe(true);
    expect(formatIsByHand('card', 1)).toBe(false);
  });
});

describe('scheduling problems for several images', () => {
  it('names the image that is the wrong shape for Instagram', () => {
    const problems = schedulingProblems(
      'instagram',
      { caption: 'ok' },
      [square, { width: 1080, height: 1920 }, square],
      'carousel',
    );
    expect(problems).toEqual([
      'Image 2 is 1080 x 1920. Instagram needs a shape between 4:5 (tall) and 1.91:1 (wide).',
    ]);
  });

  it('keeps the single-image message for one image', () => {
    expect(
      schedulingProblems('instagram', { caption: 'ok' }, [{ width: 1080, height: 1920 }]),
    ).toEqual([
      'The image is 1080 x 1920. Instagram needs a shape between 4:5 (tall) and 1.91:1 (wide).',
    ]);
  });

  it('limits X to four images and checks nothing for a carousel with one image', () => {
    const six = Array.from({ length: 6 }, () => square);
    expect(schedulingProblems('x', { caption: 'ok' }, six)).toEqual([
      'The post has 6 images. X allows 4 in one post.',
    ]);
    expect(schedulingProblems('x', { caption: 'ok' }, six.slice(0, 4))).toEqual([]);
    expect(
      schedulingProblems(
        'instagram',
        { caption: 'ok' },
        [{ width: 1080, height: 1920 }],
        'carousel',
      ),
    ).toEqual([]);
  });

  it('allows the post limit on every platform that takes it', () => {
    const max = Array.from({ length: MEDIA_MAX_PER_POST }, () => square);
    for (const platform of ['instagram', 'facebook', 'discord', 'linkedin', 'tiktok'] as const) {
      expect(schedulingProblems(platform, { caption: 'ok' }, max), platform).toEqual([]);
    }
  });

  it('notes images of different shapes on Instagram only', () => {
    const mixed = [square, { width: 1080, height: 1350 }];
    expect(carouselShapeNote('instagram', mixed)).toMatch(/crops every image/);
    expect(carouselShapeNote('instagram', [square, square])).toBeNull();
    expect(carouselShapeNote('facebook', mixed)).toBeNull();
    expect(carouselShapeNote('instagram', [square])).toBeNull();
  });
});

describe('the save request', () => {
  const uuid = (n: number) => `7c1d2c3e-1111-4222-8333-4444555566${String(n).padStart(2, '0')}`;
  const base = { brandId: uuid(1), title: '', variants: [] };
  const a = uuid(2);
  const b = uuid(3);
  it('accepts a list, or the single id, and needs one of them', () => {
    expect(savePostRequestSchema.safeParse({ ...base, mediaAssetIds: [a, b] }).success).toBe(true);
    expect(savePostRequestSchema.safeParse({ ...base, mediaAssetId: a }).success).toBe(true);
    expect(savePostRequestSchema.safeParse({ ...base, mediaAssetId: null }).success).toBe(true);
    expect(savePostRequestSchema.safeParse(base).success).toBe(false);
    const eleven = Array.from({ length: MEDIA_MAX_PER_POST + 1 }, (_, index) => uuid(10 + index));
    expect(savePostRequestSchema.safeParse({ ...base, mediaAssetIds: eleven }).success).toBe(false);
  });
  it('reads the list in order, preferring the list', () => {
    expect(requestedMediaIds({ mediaAssetIds: [b, a] })).toEqual([b, a]);
    expect(requestedMediaIds({ mediaAssetId: a })).toEqual([a]);
    expect(requestedMediaIds({ mediaAssetId: null })).toEqual([]);
    expect(requestedMediaIds({ mediaAssetIds: [], mediaAssetId: a })).toEqual([]);
  });
});
