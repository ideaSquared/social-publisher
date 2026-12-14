import { describe, expect, it } from 'vitest';
import { isCreatedStatus, matchKey, matchPlatform, parseAccountRows } from './index.js';

const SHEET = [
  'Brand\tPlatform\tHandle\tProfile URL\tAccount status',
  'Alpha Brand\tTikTok\talphabrand\thttps://www.tiktok.com/@alphabrand\tCreated',
  'Alpha Brand\tLinkedIn\talphabrand\thttps://www.linkedin.com/showcase/alphabrand\tCreated',
  'Beta Shop\tTikTok\tbetashopapp\thttps://www.tiktok.com/@betashopapp\tNot created',
  'Beta Shop\tX\tBetaShopApp\thttps://x.com/BetaShopApp\tCreated',
  'Beta Shop\tFacebook\tBeta Shop\thttps://www.facebook.com/profile.php?id=61558200470900\tCreated',
  'Gamma Games\tDiscord\tGamma Games\thttps://discord.gg/abcd1234\tCreated',
].join('\n');

describe('parseAccountRows', () => {
  it('reads tab-separated rows and skips the header', () => {
    const { rows, headerSkipped } = parseAccountRows(SHEET);
    expect(headerSkipped).toBe(true);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toEqual({
      line: 2,
      brand: 'Alpha Brand',
      platform: 'TikTok',
      handle: 'alphabrand',
      profileUrl: 'https://www.tiktok.com/@alphabrand',
      status: 'Created',
    });
    expect(rows[2]?.status).toBe('Not created');
    expect(rows[4]?.handle).toBe('Beta Shop');
  });

  it('reads comma-separated rows with quoted fields', () => {
    const { rows } = parseAccountRows(
      'Brand,Platform,Handle\n"Alpha, Inc",TikTok,"@alpha ""one"""\n',
    );
    expect(rows).toEqual([
      {
        line: 2,
        brand: 'Alpha, Inc',
        platform: 'TikTok',
        handle: 'alpha "one"',
        profileUrl: '',
        status: null,
      },
    ]);
  });

  it('works without a header, ignores blank lines and trims cells', () => {
    const { rows, headerSkipped } = parseAccountRows(
      '\n  Alpha ,  x , @AlphaX \r\n\r\n\t\t\nAlpha,Discord,Alpha Server\n',
    );
    expect(headerSkipped).toBe(false);
    expect(rows.map((row) => [row.line, row.brand, row.platform, row.handle])).toEqual([
      [2, 'Alpha', 'x', 'AlphaX'],
      [5, 'Alpha', 'Discord', 'Alpha Server'],
    ]);
  });

  it('keeps short rows so the server can say what is missing', () => {
    const { rows } = parseAccountRows('Alpha\tTikTok');
    expect(rows).toEqual([
      { line: 1, brand: 'Alpha', platform: 'TikTok', handle: '', profileUrl: '', status: null },
    ]);
  });

  it('counts lines past a quoted line break', () => {
    const { rows } = parseAccountRows('"A\nB",x,one\nC,x,two');
    expect(rows.map((row) => row.line)).toEqual([1, 3]);
  });

  it('returns nothing for empty text', () => {
    expect(parseAccountRows('  \n\n').rows).toEqual([]);
  });
});

describe('matchPlatform', () => {
  it('matches labels and ids in any case, and Twitter as X', () => {
    expect(matchPlatform('TikTok')).toBe('tiktok');
    expect(matchPlatform('linkedin')).toBe('linkedin');
    expect(matchPlatform(' YOUTUBE ')).toBe('youtube');
    expect(matchPlatform('X')).toBe('x');
    expect(matchPlatform('Twitter')).toBe('x');
    expect(matchPlatform('Instagram')).toBe('instagram');
    expect(matchPlatform('Myspace')).toBeNull();
    expect(matchPlatform('')).toBeNull();
  });
});

describe('matchKey and isCreatedStatus', () => {
  it('ignores case, spaces and punctuation', () => {
    expect(matchKey('Adopt Dont-Shop!')).toBe('adoptdontshop');
  });

  it('treats only "Created" and no status as created', () => {
    expect(isCreatedStatus(null)).toBe(true);
    expect(isCreatedStatus('created')).toBe(true);
    expect(isCreatedStatus('Not created')).toBe(false);
    expect(isCreatedStatus('Pending')).toBe(false);
  });
});
