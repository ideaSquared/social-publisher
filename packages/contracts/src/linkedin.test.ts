import { describe, expect, it } from 'vitest';
import {
  LINKEDIN_WARN_BEFORE_MS,
  PLATFORM_RULES,
  isLinkedinResult,
  linkedinLoginState,
  linkedinPageAddress,
  linkedinVanityFromUrl,
  variantPublishMode,
  variantRemoval,
  videoProblems,
} from './index.js';
import type { VideoFacts } from './index.js';

const VIDEO: VideoFacts = {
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

describe('LinkedIn rules', () => {
  it('posts automatically only once an account is linked to a page', () => {
    expect(PLATFORM_RULES.linkedin.publishMode).toBe('either');
    expect(PLATFORM_RULES.linkedin.linkVia).toBe('linkedin_login');
    expect(variantPublishMode('manual', null, 'linkedin', 0)).toBe('manual');
    expect(variantPublishMode('automatic', null, 'linkedin', 0)).toBe('automatic');
    expect(variantPublishMode('automatic', 'card', 'linkedin', 1)).toBe('automatic');
    // Several images go as one multi-image post, a video as a video post.
    expect(variantPublishMode('automatic', 'carousel', 'linkedin', 3)).toBe('automatic');
    expect(variantPublishMode('automatic', null, 'linkedin', 0, true)).toBe('automatic');
    // Recorded as handled outside the app: always by hand.
    expect(variantPublishMode('automatic', null, 'linkedin', 0, true, true)).toBe('manual');
    expect(variantRemoval('linkedin', 'automatic', 'urn:li:share:1')).toBe('api');
    expect(variantRemoval('linkedin', 'manual', 'urn:li:share:1')).toBe('by_hand');
  });

  it('checks a video against LinkedIn’s limits only for a page the app posts to', () => {
    expect(videoProblems('linkedin', VIDEO)).toEqual([]);
    expect(videoProblems('linkedin', { ...VIDEO, durationMs: 2000 })[0]).toContain(
      'at least 3 seconds',
    );
    expect(videoProblems('linkedin', { ...VIDEO, durationMs: 31 * 60_000 })[0]).toContain(
      'at most 30 minutes',
    );
    expect(videoProblems('linkedin', { ...VIDEO, fileSize: 1000 })[0]).toContain('at least 75 KB');
    expect(videoProblems('linkedin', { ...VIDEO, durationMs: 2000 }, 'manual')).toEqual([]);
  });

  it('reads the vanity name from a company or showcase page address', () => {
    expect(linkedinVanityFromUrl('https://www.linkedin.com/company/ideasquared/')).toBe(
      'ideasquared',
    );
    expect(linkedinVanityFromUrl('https://linkedin.com/showcase/CreatrGrid')).toBe('creatrgrid');
    expect(linkedinVanityFromUrl('https://www.linkedin.com/in/someone/')).toBeUndefined();
    expect(linkedinVanityFromUrl('https://evil.example/company/x')).toBeUndefined();
    expect(linkedinVanityFromUrl(null)).toBeUndefined();
    expect(linkedinPageAddress('showcase', 'wellybootgames')).toBe(
      'https://www.linkedin.com/showcase/wellybootgames/',
    );
  });

  it('warns seven days before the login ends', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const at = (ms: number) => new Date(now.getTime() + ms).toISOString();
    expect(linkedinLoginState(null, now)).toBe('ok');
    expect(linkedinLoginState(at(LINKEDIN_WARN_BEFORE_MS + 1000), now)).toBe('ok');
    expect(linkedinLoginState(at(LINKEDIN_WARN_BEFORE_MS), now)).toBe('soon');
    expect(linkedinLoginState(at(0), now)).toBe('expired');
  });

  it('knows its result words', () => {
    expect(isLinkedinResult('connected')).toBe(true);
    expect(isLinkedinResult('something')).toBe(false);
    expect(isLinkedinResult(null)).toBe(false);
  });
});
