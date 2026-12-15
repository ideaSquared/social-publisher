import { describe, expect, it } from 'vitest';
import { variantPublishMode } from './index.js';
import {
  EMPTY_YOUTUBE_DRAFT,
  YOUTUBE_SETTINGS_MISSING_MESSAGE,
  defaultYoutubeTitle,
  parseYoutubeTags,
  youtubeDraftFromSettings,
  youtubeFormatNote,
  youtubeFormatOf,
  youtubeForcedPrivateMessage,
  youtubePostSettingsSchema,
  youtubeScheduleProblems,
  youtubeSettingsFromDraft,
  youtubeSettingsProblems,
} from './youtube.js';
import type { YoutubePostSettings } from './youtube.js';

const SETTINGS: YoutubePostSettings = {
  title: 'A title',
  visibility: 'public',
  madeForKids: false,
  categoryId: '22',
  tags: ['a', 'b'],
  notifySubscribers: true,
};

describe('YouTube post settings', () => {
  it('accepts good settings and trims the title', () => {
    expect(youtubePostSettingsSchema.parse({ ...SETTINGS, title: '  A title ' }).title).toBe(
      'A title',
    );
  });

  it('refuses what YouTube refuses: an empty or long title, < or >, an unknown visibility or category', () => {
    for (const bad of [
      { title: '' },
      { title: 'x'.repeat(101) },
      { title: 'a<b' },
      { visibility: 'friends' },
      { categoryId: '9999' },
      { madeForKids: null },
      { madeForKids: undefined },
    ]) {
      expect(
        youtubePostSettingsSchema.safeParse({ ...SETTINGS, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });

  it('allows a title of exactly 100 characters', () => {
    expect(
      youtubePostSettingsSchema.safeParse({ ...SETTINGS, title: 'x'.repeat(100) }).success,
    ).toBe(true);
  });
});

describe('the composer draft', () => {
  it('starts with made for kids unanswered, public and notifying subscribers', () => {
    expect(EMPTY_YOUTUBE_DRAFT).toMatchObject({
      madeForKids: null,
      visibility: 'public',
      notifySubscribers: true,
    });
    expect(youtubeSettingsFromDraft(EMPTY_YOUTUBE_DRAFT, 'Fallback')).toBeNull();
  });

  it('turns a complete draft into settings, taking the default title when none is typed', () => {
    const draft = { ...EMPTY_YOUTUBE_DRAFT, madeForKids: false, tagsText: 'one, two, one, ' };
    expect(youtubeSettingsFromDraft(draft, 'Fallback')).toEqual({
      title: 'Fallback',
      visibility: 'public',
      madeForKids: false,
      categoryId: '22',
      tags: ['one', 'two'],
      notifySubscribers: true,
    });
    expect(youtubeSettingsFromDraft(draft, '  ')).toBeNull();
  });

  it('round-trips settings through a draft', () => {
    expect(youtubeSettingsFromDraft(youtubeDraftFromSettings(SETTINGS), 'x')).toEqual(SETTINGS);
    expect(youtubeDraftFromSettings(null)).toEqual(EMPTY_YOUTUBE_DRAFT);
  });

  it('makes the default title from the post title, else the first caption line, within 100', () => {
    expect(defaultYoutubeTitle('Trailer', 'Caption')).toBe('Trailer');
    expect(defaultYoutubeTitle('', '\n  First line\nSecond')).toBe('First line');
    expect(defaultYoutubeTitle('', 'a <b> c')).toBe('a b c');
    expect(defaultYoutubeTitle('', 'x'.repeat(300)).length).toBe(100);
  });

  it('splits tags on commas without empties or repeats', () => {
    expect(parseYoutubeTags('A, b,,a , c')).toEqual(['A', 'b', 'c']);
  });
});

describe('what stops a video being scheduled', () => {
  it('asks for the settings when there are none', () => {
    expect(youtubeScheduleProblems({ settings: null, caption: 'c' })).toEqual([
      YOUTUBE_SETTINGS_MISSING_MESSAGE,
    ]);
  });

  it('checks the description, the tags and < or > in the caption', () => {
    expect(youtubeSettingsProblems(SETTINGS, 'fine')).toEqual([]);
    expect(youtubeSettingsProblems(SETTINGS, 'x'.repeat(5001))[0]).toContain('5000');
    expect(youtubeSettingsProblems(SETTINGS, 'a > b')[0]).toContain('< or >');
    const tags = Array.from({ length: 30 }, () => 'x'.repeat(30));
    expect(youtubeSettingsProblems({ ...SETTINGS, tags }, 'c')[0]).toContain('tags add up');
  });

  it('says plainly that YouTube reports the video private, without guessing why', () => {
    const message = youtubeForcedPrivateMessage('public');
    expect(message).toContain(
      'YouTube reports this video as private, although the app asked for public',
    );
    expect(message).toContain('YouTube did not say why');
    expect(message).toContain('https://support.google.com/youtube/contact/yt_api_form');
  });
});

describe('Short or video', () => {
  it('is a Short when vertical or square and up to 3 minutes', () => {
    expect(youtubeFormatOf({ width: 1080, height: 1920, durationMs: 30_000 })).toBe('short');
    expect(youtubeFormatOf({ width: 1080, height: 1080, durationMs: 180_000 })).toBe('short');
    expect(youtubeFormatOf({ width: 1920, height: 1080, durationMs: 30_000 })).toBe('video');
    expect(youtubeFormatOf({ width: 1080, height: 1920, durationMs: 181_000 })).toBe('video');
    expect(youtubeFormatNote({ width: 1920, height: 1080, durationMs: 1000 })).toContain('wider');
    expect(youtubeFormatNote({ width: 1080, height: 1920, durationMs: 200_000 })).toContain(
      '3 minutes',
    );
  });
});

describe('who posts', () => {
  it('sends YouTube videos only, once the account is connected', () => {
    expect(variantPublishMode('automatic', 'video', 'youtube', 0, true)).toBe('automatic');
    expect(variantPublishMode('manual', 'video', 'youtube', 0, true)).toBe('manual');
    expect(variantPublishMode('automatic', 'text', 'youtube', 0, false)).toBe('manual');
    expect(variantPublishMode('automatic', 'card', 'youtube', 1, false)).toBe('manual');
  });
});
