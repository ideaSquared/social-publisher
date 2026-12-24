/**
 * Copies of published posts in Discord. The ideaSquared bot posts them to #media-announcements in
 * the venture's server; this app only tells the bot. The bot's address is the Worker variable
 * `MEDIA_ANNOUNCE_URL` and the shared secret is the Worker secret `MEDIA_ANNOUNCE_SECRET`. Without
 * both, nothing is recorded or sent. See "Copies in Discord" in docs/ARCHITECTURE.md.
 */
export interface AnnouncementConfig {
  readonly url: string | undefined;
  readonly secret: string | undefined;
}

export interface ConfiguredAnnouncements {
  readonly url: string;
  readonly secret: string;
}

/** The address and secret when both are set and the address is https, otherwise undefined. */
export function configuredAnnouncements(
  config: AnnouncementConfig,
): ConfiguredAnnouncements | undefined {
  const secret = config.secret?.trim();
  const url = config.url?.trim();
  if (!secret || !url || !URL.canParse(url)) return undefined;
  return new URL(url).protocol === 'https:' ? { url, secret } : undefined;
}

/** The bot's name for each venture that has a Discord server, by the letters of its slug. */
const VENTURES: ReadonlyMap<string, string> = new Map([
  ['ideasquared', 'ideasquared'],
  ['adoptdontshop', 'adoptdontshop'],
  ['creatrgrid', 'creatrgrid'],
  ['wellybootgames', 'wellyboot'],
]);
const WELLYBOOT = 'wellybootgames';

const letters = (slug: string): string => slug.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The bot's name for a brand, or undefined when its posts are not copied. A brand is copied only
 * when it is listed here by its own name, so a personal brand is left out whichever workspace it is
 * in. The one exception is Wellyboot Games, whose workspace has a brand for each game.
 */
export function announcedVenture(brandSlug: string, workspaceSlug: string): string | undefined {
  if (letters(workspaceSlug) === WELLYBOOT && letters(brandSlug) !== 'personal') {
    return VENTURES.get(WELLYBOOT);
  }
  return VENTURES.get(letters(brandSlug));
}
