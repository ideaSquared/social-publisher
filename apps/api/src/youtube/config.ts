/**
 * What the app needs to talk to Google for YouTube. The client ID is public (it is in the
 * Worker's `vars`); the client secret is the Worker secret `YOUTUBE_CLIENT_SECRET`. Without both,
 * YouTube cannot be connected, and every YouTube account stays posted by hand.
 */
export interface YoutubeConfig {
  readonly clientId: string | undefined;
  readonly clientSecret: string | undefined;
}

export interface ConfiguredYoutube {
  readonly clientId: string;
  readonly clientSecret: string;
}

/** The ID and secret when both are set, otherwise undefined. */
export function configuredYoutube(config: YoutubeConfig): ConfiguredYoutube | undefined {
  const { clientId, clientSecret } = config;
  if (!clientId || !clientSecret) return undefined;
  return { clientId, clientSecret };
}

/**
 * The exact redirect address registered on the OAuth client in the Google Cloud console
 * ("Authorised redirect URIs"). https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps
 */
export const YOUTUBE_CALLBACK_PATH = '/api/v1/oauth/youtube/callback';
export const YOUTUBE_START_PATH = '/api/v1/oauth/youtube/start';

/** Where every login ends: the page that shows the result. */
export const YOUTUBE_RETURN_PATH = '/accounts';

/** The secret the mock YouTube uses when MOCK_PUBLISHING is on and no real one is set. */
export const MOCK_YOUTUBE_CLIENT_SECRET = 'mock-youtube-client-secret-not-real';
