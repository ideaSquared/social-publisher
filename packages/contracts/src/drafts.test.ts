import { describe, expect, it } from 'vitest';
import {
  DRAFT_CONTENT_MAX_LENGTH,
  SHOTS_NEED_LOCAL_MESSAGE,
  claimDraftsRequestSchema,
  draftShotsOf,
  importDraftRequestSchema,
  parseShot,
  parseDraftContent,
  slideBody,
  updateDraftRequestSchema,
  validateDraftContent,
} from './drafts.js';
import type { DraftContentInput } from './drafts.js';

const rules = (input: DraftContentInput): string[] =>
  validateDraftContent(input).map((problem) => problem.rule);

const VIDEO = `Hook: Three things nobody tells you about moving in.
Beats:
- Show the empty room
- Quick cut to the keys
- End on the front door
Caption:
Moving in? Start here.`;

const CAROUSEL = `Slides:
1. Check the meter reading
2. Take photos of every room
3) Keep the inventory
Caption: Your first week, sorted.`;

describe('parseDraftContent', () => {
  it('splits headed sections and keeps the text before the first heading', () => {
    const parsed = parseDraftContent('Opening line\nHook: Look\nCaption: Hello\nmore caption');
    expect(parsed.preamble).toBe('Opening line');
    expect(parsed.sections.map((s) => [s.name, s.text])).toEqual([
      ['hook', 'Look'],
      ['caption', 'Hello\nmore caption'],
    ]);
  });

  it('reads Close as its own section, so it never runs into the caption', () => {
    const parsed = parseDraftContent(
      'Hook: Look\nBeats:\n- One\nCaption: Hello\nClose: Adopt, do not shop.',
    );
    expect(parsed.sections.map((s) => [s.name, s.text])).toEqual([
      ['hook', 'Look'],
      ['beats', '- One'],
      ['caption', 'Hello'],
      ['close', 'Adopt, do not shop.'],
    ]);
  });

  it('reads headings in any case, with or without a space after the colon', () => {
    const parsed = parseDraftContent('HOOK:Look\ncaption :   Hello');
    expect(parsed.sections.map((s) => s.name)).toEqual(['hook', 'caption']);
    expect(parsed.sections[1]?.text).toBe('Hello');
  });

  it('reads Caption for a platform as its own section', () => {
    const parsed = parseDraftContent('Caption: Main\nCaption for LinkedIn: Longer words');
    expect(parsed.sections.map((s) => [s.name, s.platform])).toEqual([
      ['caption', null],
      ['caption', 'LinkedIn'],
    ]);
  });

  it('treats "for" after any other heading as plain text', () => {
    const parsed = parseDraftContent('Hook for you: not a heading');
    expect(parsed.sections).toEqual([]);
    expect(parsed.preamble).toBe('Hook for you: not a heading');
  });

  it('collects list items with dashes, stars, bullets and numbers, and joins continuations', () => {
    const parsed = parseDraftContent(
      'Beats:\n- one\n* two\n• three\n4. four\n5) five\n  carried on\nnot a list line',
    );
    expect(parsed.sections[0]?.items).toEqual([
      'one',
      'two',
      'three',
      'four',
      'five\ncarried on\nnot a list line',
    ]);
  });

  it('copes with Windows line endings', () => {
    const parsed = parseDraftContent('Hook: a\r\nBeats:\r\n- b\r\nCaption: c');
    expect(parsed.sections.map((s) => s.name)).toEqual(['hook', 'beats', 'caption']);
    expect(parsed.sections[1]?.items).toEqual(['b']);
  });
});

describe('slideBody', () => {
  it.each([
    ['Slide 1: Check the meter', 'Check the meter'],
    ['slide 12 - Photos', 'Photos'],
    ['Slide 3:', ''],
    ['Slide:', ''],
    ['Check the meter', 'Check the meter'],
    ['Slideshow tips', 'Slideshow tips'],
  ])('reads %j as %j', (item, body) => {
    expect(slideBody(item)).toBe(body);
  });
});

describe('validateDraftContent: video', () => {
  it('accepts a hook, beats and a caption', () => {
    expect(rules({ format: 'video', content: VIDEO, platforms: ['instagram'] })).toEqual([]);
  });

  it('asks for each missing part, all at once', () => {
    expect(rules({ format: 'video', content: 'Just some words', platforms: ['tiktok'] })).toEqual([
      'hook_missing',
      'beats_missing',
      'caption_missing',
    ]);
  });

  it('wants beats as a list, not a paragraph', () => {
    const content = 'Hook: Hi\nBeats: one, two\nCaption: Bye';
    expect(rules({ format: 'video', content, platforms: ['tiktok'] })).toEqual(['beats_missing']);
  });

  it('refuses an empty hook or caption', () => {
    const content = 'Hook:\nBeats:\n- a\nCaption:   ';
    expect(rules({ format: 'video', content, platforms: ['tiktok'] })).toEqual([
      'hook_missing',
      'caption_missing',
    ]);
  });

  it('does not count a caption for one platform as the caption', () => {
    const content = 'Hook: Hi\nBeats:\n- a\nCaption for TikTok: Only this';
    expect(rules({ format: 'video', content, platforms: ['tiktok'] })).toEqual(['caption_missing']);
  });

  it('accepts a Visuals: list as its own section, not part of the close', () => {
    const content =
      'Hook: Hi\nBeats:\n- a\nClose: Bye\nVisuals:\n- stock: dog on a beach\n- brand\nCaption: c';
    expect(rules({ format: 'video', content, platforms: ['tiktok'] })).toEqual([]);
    const parsed = parseDraftContent(content);
    expect(parsed.sections.find((s) => s.name === 'close')?.text).toBe('Bye');
    expect(parsed.sections.find((s) => s.name === 'visuals')?.items).toEqual([
      'stock: dog on a beach',
      'brand',
    ]);
  });

  it('refuses Visuals: on anything but a video', () => {
    expect(
      rules({ format: 'card', content: 'Text.\nVisuals:\n- brand\nCaption: c', platforms: ['x'] }),
    ).toEqual(['visuals_not_video']);
  });
});

describe('validateDraftContent: carousel', () => {
  it('accepts numbered slides and a caption', () => {
    expect(rules({ format: 'carousel', content: CAROUSEL, platforms: ['linkedin'] })).toEqual([]);
  });

  it('needs at least one slide', () => {
    expect(
      rules({ format: 'carousel', content: 'Slides:\nCaption: Hi', platforms: ['linkedin'] }),
    ).toEqual(['slides_missing']);
    expect(rules({ format: 'carousel', content: 'Caption: Hi', platforms: ['linkedin'] })).toEqual([
      'slides_missing',
    ]);
  });

  it('names each slide with nothing to say', () => {
    const content = 'Slides:\n- Real text\n- Slide 2:\n- \n- Slide 4: Fine\nCaption: Hi';
    const problems = validateDraftContent({ format: 'carousel', content, platforms: ['linkedin'] });
    expect(problems.map((p) => p.rule)).toEqual(['slide_empty', 'slide_empty']);
    expect(problems[0]?.message).toContain('Slide 2');
    expect(problems[1]?.message).toContain('Slide 3');
  });

  it('counts a slide whose text is on the next line', () => {
    const content = 'Slides:\n1. Slide 1:\n   The text is here\nCaption: Hi';
    expect(rules({ format: 'carousel', content, platforms: ['linkedin'] })).toEqual([]);
  });

  it('needs a caption', () => {
    expect(
      rules({ format: 'carousel', content: 'Slides:\n- One', platforms: ['linkedin'] }),
    ).toEqual(['caption_missing']);
  });
});

describe('validateDraftContent: card', () => {
  it('accepts text before the caption', () => {
    const content = 'Your deposit is protected.\nCaption: Know your rights.';
    expect(rules({ format: 'card', content, platforms: ['instagram'] })).toEqual([]);
  });

  it('accepts a quote', () => {
    const content = 'Quote: Best move we ever made.\nCaption: Thank you.';
    expect(rules({ format: 'card', content, platforms: ['instagram'] })).toEqual([]);
  });

  it('accepts a stat with a label', () => {
    const content = 'Stat: 73%\nLabel: of renters want pets\nCaption: Pets matter.';
    expect(rules({ format: 'card', content, platforms: ['instagram'] })).toEqual([]);
  });

  it('refuses a stat without a label, and a label without a stat', () => {
    expect(
      rules({ format: 'card', content: 'Stat: 73%\nCaption: Hi', platforms: ['instagram'] }),
    ).toEqual(['card_text_missing']);
    expect(
      rules({ format: 'card', content: 'Label: renters\nCaption: Hi', platforms: ['instagram'] }),
    ).toEqual(['card_text_missing']);
  });

  it('refuses a card that is only a caption, and one with no caption', () => {
    expect(rules({ format: 'card', content: 'Caption: Hi', platforms: ['instagram'] })).toEqual([
      'card_text_missing',
    ]);
    expect(rules({ format: 'card', content: 'Card text only', platforms: ['instagram'] })).toEqual([
      'caption_missing',
    ]);
  });
});

describe('validateDraftContent: text', () => {
  it('accepts plain text with no headings', () => {
    expect(rules({ format: 'text', content: 'A short thought.', platforms: ['x'] })).toEqual([]);
  });

  it('accepts text that is all in a caption', () => {
    expect(
      rules({ format: 'text', content: 'Caption: A short thought.', platforms: ['x'] }),
    ).toEqual([]);
  });

  it('refuses a script with only empty headings', () => {
    expect(rules({ format: 'text', content: 'Caption:\n', platforms: ['x'] })).toEqual([
      'text_missing',
    ]);
  });
});

describe('validateDraftContent: general', () => {
  it.each(['', '   ', '\n\n\t'])('refuses empty content %j', (content) => {
    expect(rules({ format: 'text', content, platforms: ['x'] })).toEqual(['empty']);
  });

  it('refuses content over the limit', () => {
    const content = `Hook: Hi\nBeats:\n- a\nCaption: ${'x'.repeat(DRAFT_CONTENT_MAX_LENGTH)}`;
    expect(rules({ format: 'video', content, platforms: ['x'] })).toEqual(['too_long']);
  });

  it('refuses a text post for Instagram, as the main platform or an extra one', () => {
    expect(rules({ format: 'text', content: 'Words', platforms: ['instagram'] })).toEqual([
      'instagram_text',
    ]);
    expect(rules({ format: 'text', content: 'Words', platforms: ['x', 'instagram'] })).toEqual([
      'instagram_text',
    ]);
    expect(rules({ format: 'text', content: 'Words', platforms: ['x', 'linkedin'] })).toEqual([]);
  });

  it('writes problems in plain sentences that end with a full stop', () => {
    const problems = validateDraftContent({ format: 'video', content: 'x', platforms: [] });
    for (const problem of problems) expect(problem.message).toMatch(/\.$/);
  });
});

describe('importDraftRequestSchema', () => {
  const valid = {
    brand: 'Example Brand',
    title: 'A title',
    format: 'text',
    platform: 'X',
    content: 'Words',
  };

  it('accepts the smallest draft and reads platform names as the sheet writes them', () => {
    const parsed = importDraftRequestSchema.parse({
      ...valid,
      alsoPostTo: ['LinkedIn', 'twitter'],
    });
    expect(parsed.platform).toBe('x');
    expect(parsed.alsoPostTo).toEqual(['linkedin', 'x']);
  });

  it.each([
    ['an unknown field', { ...valid, state: 'built' }],
    ['no brand', { ...valid, brand: undefined }],
    ['brand and brandId', { ...valid, brandId: '6f1c0b6e-0000-4000-8000-000000000002' }],
    ['an unknown format', { ...valid, format: 'reel' }],
    ['an unknown platform', { ...valid, platform: 'Myspace' }],
    ['an empty title', { ...valid, title: '  ' }],
    ['a long title', { ...valid, title: 'x'.repeat(121) }],
    ['empty content', { ...valid, content: '' }],
    ['long content', { ...valid, content: 'x'.repeat(DRAFT_CONTENT_MAX_LENGTH + 1) }],
    ['a link that is not https', { ...valid, link: 'http://example.com' }],
    ['a week without a weekday', { ...valid, plannedWeek: 2 }],
    [
      'a week and a date',
      { ...valid, plannedWeek: 2, plannedWeekday: 3, plannedDate: '2027-01-04' },
    ],
    ['a bad date', { ...valid, plannedDate: '2027-02-30' }],
    ['long music', { ...valid, music: 'x'.repeat(201) }],
    [
      '31 sources',
      { ...valid, sources: Array.from({ length: 31 }, () => ({ claim: 'a', source: 'b' })) },
    ],
    [
      'a source with a long claim',
      { ...valid, sources: [{ claim: 'x'.repeat(501), source: 'b' }] },
    ],
    [
      'a source with an unknown field',
      { ...valid, sources: [{ claim: 'a', source: 'b', url: 'c' }] },
    ],
  ])('refuses %s', (_label, body) => {
    expect(importDraftRequestSchema.safeParse(body).success).toBe(false);
  });

  it('accepts every optional field', () => {
    const parsed = importDraftRequestSchema.safeParse({
      ...valid,
      campaign: 'Spring',
      pillar: 'Tips',
      checkNotes: 'Check the figure.',
      link: 'https://example.com/page',
      plannedWeek: 3,
      plannedWeekday: 5,
      music: 'Upbeat',
      sources: [{ claim: 'Seven in ten', source: 'Example survey 2026' }],
    });
    expect(parsed.success).toBe(true);
  });
});

describe('updateDraftRequestSchema', () => {
  it('needs at least one field, and refuses unknown ones', () => {
    expect(updateDraftRequestSchema.safeParse({}).success).toBe(false);
    expect(updateDraftRequestSchema.safeParse({ state: 'queued' }).success).toBe(false);
    expect(updateDraftRequestSchema.safeParse({ title: 'New' }).success).toBe(true);
  });

  it('lets a campaign be cleared with null', () => {
    expect(updateDraftRequestSchema.parse({ campaign: null }).campaign).toBeNull();
  });

  it('applies the same value rules as the import body', () => {
    expect(updateDraftRequestSchema.safeParse({ platform: 'Myspace' }).success).toBe(false);
    expect(updateDraftRequestSchema.safeParse({ link: 'http://example.com' }).success).toBe(false);
  });
});

describe('trend drafts', () => {
  const base = {
    brand: 'Example Brand',
    title: 'Only staying for one drink',
    format: 'video',
    platform: 'Instagram',
    content: VIDEO,
  };

  it('takes kind, sound and use-by, with no planned day', () => {
    const parsed = importDraftRequestSchema.parse({
      ...base,
      kind: 'trend',
      trendSound: '  https://www.tiktok.com/music/original-sound-123 ',
      trendUseBy: '2027-01-31',
    });
    expect(parsed).toMatchObject({
      kind: 'trend',
      trendSound: 'https://www.tiktok.com/music/original-sound-123',
      trendUseBy: '2027-01-31',
    });
    expect(parsed.plannedDate).toBeUndefined();
  });

  it('leaves them out when they are not sent, and makes an empty sound none', () => {
    const parsed = importDraftRequestSchema.parse(base);
    expect(parsed.kind).toBeUndefined();
    expect(parsed.trendSound).toBeUndefined();
    expect(importDraftRequestSchema.parse({ ...base, trendSound: '' }).trendSound).toBeNull();
  });

  it('refuses what the import post fields refuse', () => {
    for (const bad of [
      { kind: 'viral' },
      { trendUseBy: '2027-02-30' },
      { trendUseBy: 'next week' },
      { trendSound: 'x'.repeat(501) },
    ]) {
      expect(importDraftRequestSchema.safeParse({ ...base, ...bad }).success).toBe(false);
    }
  });

  it('can be changed by the owner, one at a time', () => {
    expect(updateDraftRequestSchema.parse({ kind: 'trend' })).toEqual({ kind: 'trend' });
    expect(updateDraftRequestSchema.parse({ trendSound: null })).toEqual({ trendSound: null });
    expect(updateDraftRequestSchema.safeParse({ trendUseBy: 'soon' }).success).toBe(false);
  });
});

describe('shots (a video that needs game footage)', () => {
  const SHOTS = `${VIDEO.replace('Caption:', 'Shots:\n- 0–3 s: paddocks — the pig runs from the farmer\n- 3-4.5 s: yard - the farmer\n  falls in the mud\nCaption:')}`;
  const input = (overrides: Partial<DraftContentInput> = {}): DraftContentInput => ({
    format: 'video',
    content: SHOTS,
    platforms: ['tiktok'],
    buildOn: 'local',
    ...overrides,
  });

  it('reads each shot, with any dash, and keeps them apart from the beats', () => {
    expect(draftShotsOf(SHOTS)).toEqual([
      { start: 0, end: 3, name: 'paddocks', description: 'the pig runs from the farmer' },
      { start: 3, end: 4.5, name: 'yard', description: 'the farmer falls in the mud' },
    ]);
    expect(parseDraftContent(SHOTS).sections.find((s) => s.name === 'beats')?.items).toHaveLength(
      3,
    );
    expect(parseShot('0 s — 2 s: shop–a pass')).toEqual({
      start: 0,
      end: 2,
      name: 'shop',
      description: 'a pass',
    });
    // Any name the game might know: the list lives in the game.
    expect(parseShot('1-2.5 s: barn_2')).toEqual({
      start: 1,
      end: 2.5,
      name: 'barn_2',
      description: '',
    });
    for (const bad of [
      'the pig runs',
      '3-3 s: yard',
      '5-2 s: yard',
      '0-61 s: yard',
      '0-2 s:',
      '0-2 s: the pig runs',
      '0-2 s: yard: the pig',
    ]) {
      expect(parseShot(bad)).toBeNull();
    }
  });

  it('is fine on a local video, and every problem is named otherwise', () => {
    expect(rules(input())).toEqual([]);
    expect(rules(input({ buildOn: undefined }))).toEqual(['shots_need_local']);
    expect(rules(input({ buildOn: 'any' }))).toEqual(['shots_need_local']);
    expect(validateDraftContent(input({ buildOn: 'any' }))[0]?.message).toBe(
      SHOTS_NEED_LOCAL_MESSAGE,
    );
    expect(rules(input({ content: SHOTS.replace('- 0–3 s:', '- around 3 s:') }))).toEqual([
      'shot_invalid',
    ]);
    expect(rules(input({ content: SHOTS.replace('paddocks —', 'the pig pen —') }))).toEqual([
      'shot_invalid',
    ]);
    expect(rules(input({ content: `${VIDEO}\nShots:\nnone yet` }))).toEqual(['shots_missing']);
    expect(
      rules(input({ format: 'card', content: 'Text.\nShots:\n- 0-2 s: x\nCaption: c' })),
    ).toEqual(['shots_not_video']);
    // A video with no shots needs nothing of the kind, wherever it is built.
    expect(rules(input({ content: VIDEO, buildOn: 'any' }))).toEqual([]);
    expect(rules(input({ content: VIDEO, buildOn: 'local' }))).toEqual([]);
  });

  it('buildOn is any or local on a draft, and a claim asks for any unless it says local', () => {
    expect(updateDraftRequestSchema.parse({ buildOn: 'local' })).toEqual({ buildOn: 'local' });
    expect(updateDraftRequestSchema.safeParse({ buildOn: 'pc' }).success).toBe(false);
    expect(claimDraftsRequestSchema.parse({})).toEqual({ limit: 10, buildOn: 'any' });
    expect(claimDraftsRequestSchema.parse({ buildOn: 'local' }).buildOn).toBe('local');
    expect(claimDraftsRequestSchema.safeParse({ buildOn: 'cloud' }).success).toBe(false);
  });
});
