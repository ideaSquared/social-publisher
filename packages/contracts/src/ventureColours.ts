import { z } from 'zod';

/**
 * Venture colours. Each venture (workspace) has one colour that marks its posts on the calendar
 * and sits as a swatch beside its name. It is stored on the workspace (`workspaces.colour`), as
 * `#rrggbb` in lower case. A venture without one gets a colour from `FALLBACK_VENTURE_COLOURS`.
 */

/** `#rrggbb`. Upper-case letters are accepted and stored in lower case. */
export const ventureColourSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour written as # and six hexadecimal digits, like #e8911a.')
  .transform((value) => value.toLowerCase());

export interface KnownVentureColour {
  /** The workspace name, matched exactly. */
  readonly name: string;
  readonly colour: string;
  /** True when the venture has no brand colour yet and this one was picked to stand in. */
  readonly placeholder: boolean;
}

/**
 * The brand colours of the four ventures. ideaSquared is signal orange from the ideaSquared
 * Design System. AdoptDontShop and CreatrGrid are the accents the owner's social-generator uses
 * for each brand (`motion.py`, `ACCENTS`). Wellyboot Games has no brand colour yet: the green is
 * a placeholder until the owner chooses one.
 */
export const KNOWN_VENTURE_COLOURS: readonly KnownVentureColour[] = [
  { name: 'ideaSquared', colour: '#e8911a', placeholder: false },
  { name: 'AdoptDontShop', colour: '#dc1a45', placeholder: false },
  { name: 'CreatrGrid', colour: '#7c3aed', placeholder: false },
  { name: 'Wellyboot Games', colour: '#2f7d32', placeholder: true },
];

/** The colour a new workspace with this exact name starts with, or null. */
export function knownVentureColour(name: string): string | null {
  return KNOWN_VENTURE_COLOURS.find((known) => known.name === name)?.colour ?? null;
}

/** True when the workspace still has the stand-in colour picked for it, not a brand colour. */
export function isPlaceholderVentureColour(name: string, colour: string | null): boolean {
  return KNOWN_VENTURE_COLOURS.some(
    (known) => known.placeholder && known.name === name && known.colour === colour,
  );
}

/** Colours for ventures without one of their own, chosen to differ from the four above. */
export const FALLBACK_VENTURE_COLOURS = [
  '#0f766e',
  '#1d4ed8',
  '#b45309',
  '#be185d',
  '#0369a1',
  '#4d7c0f',
] as const;

/** A fallback colour that depends only on the workspace id, so it never changes on rename. */
export function fallbackVentureColour(workspaceId: string): string {
  let hash = 0;
  for (const character of workspaceId) {
    hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
  }
  return FALLBACK_VENTURE_COLOURS[hash % FALLBACK_VENTURE_COLOURS.length] ?? '#0f766e';
}

/** The colour to draw for a venture: its own, or the fallback. */
export function ventureColourOf(venture: {
  readonly id: string;
  readonly colour: string | null;
}): string {
  return venture.colour ?? fallbackVentureColour(venture.id);
}

/**
 * Short letters for a venture, written beside its colour where its name does not fit:
 * the first letter of each word and of each capital inside a word. "AdoptDontShop" is ADS,
 * "Wellyboot Games" is WG, "ideaSquared" is IS. At most three letters.
 */
export function ventureInitials(name: string): string {
  const letters: string[] = [];
  for (const word of name.trim().split(/\s+/)) {
    const first = word.match(/[\p{L}\p{N}]/u)?.[0];
    if (first === undefined) continue;
    letters.push(first);
    for (const capital of word.slice(word.indexOf(first) + 1).match(/\p{Lu}/gu) ?? []) {
      letters.push(capital);
    }
  }
  return letters.slice(0, 3).join('').toUpperCase();
}
