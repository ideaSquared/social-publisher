import { describe, expect, it } from 'vitest';
import {
  FALLBACK_VENTURE_COLOURS,
  fallbackVentureColour,
  isPlaceholderVentureColour,
  knownVentureColour,
  updateWorkspaceRequestSchema,
  ventureColourOf,
  ventureColourSchema,
  ventureInitials,
} from './index.js';

describe('venture colours', () => {
  it('accepts #rrggbb, stores it in lower case and refuses anything else', () => {
    expect(ventureColourSchema.parse('#E8911A')).toBe('#e8911a');
    for (const bad of ['e8911a', '#e8911', '#e8911a0', '#ggg000', 'red', '#fff', '']) {
      expect(ventureColourSchema.safeParse(bad).success).toBe(false);
    }
    expect(updateWorkspaceRequestSchema.parse({ colour: '#7C3AED' })).toEqual({
      colour: '#7c3aed',
    });
  });

  it('knows the four ventures by their exact names, and marks Wellyboot Games as a placeholder', () => {
    expect(knownVentureColour('ideaSquared')).toBe('#e8911a');
    expect(knownVentureColour('AdoptDontShop')).toBe('#dc1a45');
    expect(knownVentureColour('CreatrGrid')).toBe('#7c3aed');
    expect(knownVentureColour('Wellyboot Games')).toBe('#2f7d32');
    expect(knownVentureColour('ideasquared')).toBeNull();
    expect(isPlaceholderVentureColour('Wellyboot Games', '#2f7d32')).toBe(true);
    expect(isPlaceholderVentureColour('Wellyboot Games', '#123456')).toBe(false);
    expect(isPlaceholderVentureColour('CreatrGrid', '#7c3aed')).toBe(false);
  });

  it('falls back to a palette colour that depends only on the id', () => {
    const id = '3e1d2c3e-1111-4222-8333-444455556601';
    expect(fallbackVentureColour(id)).toBe(fallbackVentureColour(id));
    expect(FALLBACK_VENTURE_COLOURS).toContain(fallbackVentureColour(id));
    expect(ventureColourOf({ id, colour: null })).toBe(fallbackVentureColour(id));
    expect(ventureColourOf({ id, colour: '#dc1a45' })).toBe('#dc1a45');
  });

  it('writes short letters for a venture', () => {
    expect(ventureInitials('ideaSquared')).toBe('IS');
    expect(ventureInitials('AdoptDontShop')).toBe('ADS');
    expect(ventureInitials('CreatrGrid')).toBe('CG');
    expect(ventureInitials('Wellyboot Games')).toBe('WG');
    expect(ventureInitials('Main workspace')).toBe('MW');
  });
});
