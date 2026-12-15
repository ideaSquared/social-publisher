import { describe, expect, it } from 'vitest';
import {
  PLATFORMS,
  PLATFORM_RULES,
  accountPublishMode,
  byHandFormatNotice,
  effectivePostFormat,
  formatIsByHand,
  savePostRequestSchema,
  schedulingProblems,
  variantPublishMode,
  videoByHandNotice,
} from './index.js';
import type { Platform, PostFormat } from './index.js';
import {
  DISCORD_ATTACHMENT_MAX_BYTES,
  discordSendsVideoAsLink,
  formatVideoDuration,
  formatVideoSize,
  videoNotes,
  videoProblems,
} from './video.js';
import type { VideoFacts } from './video.js';

const GOOD: VideoFacts = {
  durationMs: 20_000,
  fileSize: 5_000_000,
  width: 1080,
  height: 1920,
  videoCodec: 'avc1',
  hasAudio: true,
  audioCodec: 'mp4a',
  frameRate: 30,
  fastStart: true,
};
const video = (extra: Partial<VideoFacts>): VideoFacts => ({ ...GOOD, ...extra });
const MIB = 1024 * 1024;

describe('which platforms the app sends a video to', () => {
  it('is Instagram, Facebook, LinkedIn, TikTok, YouTube and Discord, and only those', () => {
    expect(PLATFORMS.filter((platform) => PLATFORM_RULES[platform].videoPublishing)).toEqual([
      'instagram',
      'facebook',
      'linkedin',
      'tiktok',
      'youtube',
      'discord',
    ]);
  });

  it('sends only videos to TikTok and YouTube, and nothing else sends only videos', () => {
    expect(PLATFORMS.filter((platform) => PLATFORM_RULES[platform].videoOnly)).toEqual([
      'tiktok',
      'youtube',
    ]);
  });
});

describe('the one predicate, for every platform, format and kind of content', () => {
  const FORMATS: ReadonlyArray<PostFormat | null> = [null, 'text', 'card', 'carousel', 'video'];
  const contents = [
    { name: 'nothing', images: 0, video: false },
    { name: 'one image', images: 1, video: false },
    { name: 'three images', images: 3, video: false },
    { name: 'a video', images: 0, video: true },
  ] as const;

  /** The rules, stated again as plainly as possible, to check the function against. */
  function expected(
    platform: Platform,
    linked: boolean,
    format: PostFormat | null,
    images: number,
    hasVideo: boolean,
  ): 'automatic' | 'manual' {
    const rules = PLATFORM_RULES[platform];
    const account = accountPublishMode(platform, linked);
    if (hasVideo) return rules.videoPublishing ? account : 'manual';
    if (rules.videoOnly) return 'manual';
    if (format === 'video') return 'manual';
    if (format === 'carousel' && images < 2) return 'manual';
    if (images >= 2 && !rules.multiImagePublishing) return 'manual';
    return account;
  }

  for (const platform of PLATFORMS) {
    for (const linked of [true, false]) {
      it(`${platform}, ${linked ? 'linked' : 'not linked'}: every format with every content`, () => {
        for (const format of FORMATS) {
          for (const content of contents) {
            expect(
              variantPublishMode(
                accountPublishMode(platform, linked),
                format,
                platform,
                content.images,
                content.video,
              ),
              `${format} / ${content.name}`,
            ).toBe(expected(platform, linked, format, content.images, content.video));
          }
        }
      });
    }
  }

  it('says a video makes the post a video, and a video format with no video stays by hand', () => {
    expect(effectivePostFormat(null, 0, true)).toBe('video');
    expect(effectivePostFormat('card', 0, true)).toBe('video');
    expect(effectivePostFormat('text', 2, true)).toBe('video');
    expect(effectivePostFormat('video', 0)).toBe('video');
    expect(effectivePostFormat(null, 0)).toBe('text');
    expect(formatIsByHand('video', 0)).toBe(true);
    expect(byHandFormatNotice('video')).toContain('no video is stored here');
    expect(videoByHandNotice('tiktok')).toContain('does not post videos to TikTok');
  });
});

describe('platform video rules', () => {
  it('has nothing to say about a video that meets every rule', () => {
    for (const platform of PLATFORMS) expect(videoProblems(platform, GOOD)).toEqual([]);
    expect(videoNotes('instagram', GOOD)).toEqual([]);
  });

  describe('Instagram reels', () => {
    it.each([
      [{ videoCodec: 'vp09' }, 'need H.264 or H.265 (HEVC) video. This video is VP9'],
      [{ audioCodec: 'ac-3' }, "need AAC audio. This video's sound is ac-3"],
      [{ durationMs: 2900 }, 'must be at least 3 seconds'],
      [{ durationMs: 16 * 60 * 1000 }, 'at most 15 minutes'],
      [{ fileSize: 301 * MIB }, 'at most 300 MB'],
      [{ width: 2160 }, 'at most 1920 pixels wide'],
      [{ frameRate: 20 }, 'need 23 to 60'],
      [{ frameRate: 120 }, 'need 23 to 60'],
    ] as const)('refuses %j', (extra, text) => {
      const problems = videoProblems('instagram', video(extra));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(text);
    });

    it('says what to do about an index at the end of the file, with the ffmpeg flag', () => {
      const problems = videoProblems('instagram', video({ fastStart: false }));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('"moov" atom');
      expect(problems[0]).toContain('at the end of the file');
      expect(problems[0]).toContain('Export the video again with fast start switched on');
      expect(problems[0]).toContain('-movflags +faststart');
    });

    it('takes HEVC, 15 minutes exactly, 300 MB exactly, 1920 wide and 23 and 60 fps', () => {
      expect(videoProblems('instagram', video({ videoCodec: 'hvc1' }))).toEqual([]);
      expect(videoProblems('instagram', video({ durationMs: 15 * 60 * 1000 }))).toEqual([]);
      expect(videoProblems('instagram', video({ durationMs: 3000 }))).toEqual([]);
      expect(videoProblems('instagram', video({ fileSize: 300 * MIB }))).toEqual([]);
      expect(videoProblems('instagram', video({ width: 1920 }))).toEqual([]);
      expect(videoProblems('instagram', video({ frameRate: 23 }))).toEqual([]);
      expect(videoProblems('instagram', video({ frameRate: 60 }))).toEqual([]);
    });

    it('does not block on what it could not read: frame rate, sound format, no sound, no codec', () => {
      expect(videoProblems('instagram', video({ frameRate: null }))).toEqual([]);
      expect(videoProblems('instagram', video({ audioCodec: null }))).toEqual([]);
      expect(videoProblems('instagram', video({ hasAudio: false, audioCodec: 'ac-3' }))).toEqual(
        [],
      );
      expect(videoProblems('instagram', video({ videoCodec: '' }))).toEqual([]);
    });

    it('only recommends 9:16, as a note and never a problem', () => {
      const square = video({ width: 1080, height: 1080 });
      expect(videoProblems('instagram', square)).toEqual([]);
      expect(videoNotes('instagram', square)[0]).toContain('recommends 9:16');
      expect(videoNotes('instagram', video({ width: 1080, height: 1900 }))).toEqual([]);
    });
  });

  describe('Facebook reels', () => {
    it.each([
      [{ durationMs: 2000 }, 'must be at least 3 seconds'],
      [{ durationMs: 91_000 }, 'at most 90 seconds'],
      [{ width: 1920, height: 1080 }, 'must be tall (9:16)'],
      [{ width: 1080, height: 1080 }, 'must be tall (9:16)'],
      [{ width: 360, height: 640 }, 'at least 540 x 960'],
      [{ frameRate: 15 }, 'need 24 to 60'],
      [{ audioCodec: 'opus' }, 'need AAC audio'],
      [{ videoCodec: 'mp4v' }, 'need H.264 or H.265'],
    ] as const)('refuses %j', (extra, text) => {
      const problems = videoProblems('facebook', video(extra));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(text);
    });

    it('takes 90 seconds exactly, 540 x 960, 23.976 fps, VP9 and AV1, and an index at the end', () => {
      expect(videoProblems('facebook', video({ durationMs: 90_000 }))).toEqual([]);
      expect(videoProblems('facebook', video({ width: 540, height: 960 }))).toEqual([]);
      expect(videoProblems('facebook', video({ frameRate: 23.976 }))).toEqual([]);
      expect(videoProblems('facebook', video({ videoCodec: 'vp09' }))).toEqual([]);
      expect(videoProblems('facebook', video({ videoCodec: 'av01' }))).toEqual([]);
      // Only Instagram needs the index at the front.
      expect(videoProblems('facebook', video({ fastStart: false }))).toEqual([]);
    });

    it('does not block on a frame rate it could not read, and notes a tall shape that is not 9:16', () => {
      expect(videoProblems('facebook', video({ frameRate: null }))).toEqual([]);
      const odd = video({ width: 1080, height: 1500 });
      expect(videoProblems('facebook', odd)).toEqual([]);
      expect(videoNotes('facebook', odd)[0]).toContain('9:16');
    });
  });

  describe('where the app does not post, the person decides', () => {
    const bad = video({ fastStart: false, durationMs: 200 * 60 * 1000, frameRate: 10 });
    it('applies the Instagram and Facebook rules only to an account the app posts to', () => {
      expect(videoProblems('instagram', bad, 'manual')).toEqual([]);
      expect(videoProblems('facebook', bad, 'manual')).toEqual([]);
      expect(videoNotes('instagram', video({ width: 1080, height: 1080 }), 'manual')).toEqual([]);
    });
    it('checks TikTok length however it is posted, and nothing for X, LinkedIn and YouTube', () => {
      expect(videoProblems('tiktok', video({ durationMs: 11 * 60 * 1000 }), 'manual')).toEqual([
        'The video is 11 minutes long. TikTok allows up to 10 minutes.',
      ]);
      for (const platform of ['x', 'linkedin', 'youtube'] as const) {
        expect(videoProblems(platform, bad, 'manual')).toEqual([]);
      }
    });
  });

  describe('Discord', () => {
    it('attaches under 20 MiB and links at 20 MiB and over', () => {
      expect(discordSendsVideoAsLink(DISCORD_ATTACHMENT_MAX_BYTES - 1)).toBe(false);
      expect(discordSendsVideoAsLink(DISCORD_ATTACHMENT_MAX_BYTES)).toBe(true);
      expect(videoNotes('discord', video({ fileSize: 25 * MIB }))[0]).toContain(
        'link to the video',
      );
      expect(videoNotes('discord', video({ fileSize: 5 * MIB }))).toEqual([]);
    });
  });

  it('writes lengths and sizes plainly', () => {
    expect(formatVideoDuration(7500)).toBe('7.5 seconds');
    expect(formatVideoDuration(60_000)).toBe('1 minute');
    expect(formatVideoDuration(125_000)).toBe('2 minutes 5 seconds');
    expect(formatVideoSize(5 * MIB)).toBe('5 MB');
    expect(formatVideoSize(250 * MIB)).toBe('250 MB');
  });
});

describe('scheduling problems with a video', () => {
  const caption = { caption: 'A caption' };
  it('asks a video post for no image, and checks the caption as before', () => {
    expect(schedulingProblems('instagram', caption, [], 'video', { video: GOOD })).toEqual([]);
    expect(
      schedulingProblems('instagram', { caption: 'x'.repeat(2300) }, [], null, { video: GOOD }),
    ).toEqual(['The caption is 2300 characters. Instagram allows 2200.']);
    // Without a stored video an Instagram post still needs an image, as before.
    expect(schedulingProblems('instagram', caption, [], null)).toEqual([
      'Instagram posts need an image.',
    ]);
  });

  it('applies the rules for an automatic account and leaves a by-hand one alone', () => {
    const bad = video({ fastStart: false });
    expect(schedulingProblems('instagram', caption, [], null, { video: bad })).toHaveLength(1);
    expect(
      schedulingProblems('instagram', caption, [], null, { video: bad, publishMode: 'manual' }),
    ).toEqual([]);
  });

  it('takes a video in a save request without images, and refuses both together', () => {
    const base = {
      brandId: '7c1d2c3e-1111-4222-8333-444455556601',
      title: '',
      variants: [],
    };
    const id = '7c1d2c3e-1111-4222-8333-444455556602';
    expect(savePostRequestSchema.safeParse({ ...base, videoAssetId: id }).success).toBe(true);
    expect(
      savePostRequestSchema.safeParse({ ...base, videoAssetId: id, coverMediaAssetId: id }).success,
    ).toBe(true);
    expect(
      savePostRequestSchema.safeParse({ ...base, videoAssetId: id, mediaAssetIds: [id] }).success,
    ).toBe(false);
    expect(
      savePostRequestSchema.safeParse({ ...base, videoAssetId: id, mediaAssetIds: [] }).success,
    ).toBe(true);
    expect(savePostRequestSchema.safeParse({ ...base, coverMediaAssetId: id }).success).toBe(false);
    expect(savePostRequestSchema.safeParse(base).success).toBe(false);
  });
});
