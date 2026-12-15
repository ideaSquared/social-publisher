/**
 * What the app needs to talk to TikTok. The client key is public (it is in the Worker's `vars`);
 * the client secret is the Worker secret `TIKTOK_CLIENT_SECRET`. Without the secret TikTok cannot
 * be connected, and every TikTok account stays posted by hand.
 */
export interface TiktokConfig {
  readonly clientKey: string | undefined;
  readonly clientSecret: string | undefined;
}

export interface ConfiguredTiktok {
  readonly clientKey: string;
  readonly clientSecret: string;
}

/** The key and secret when both are set, otherwise undefined. */
export function configuredTiktok(config: TiktokConfig): ConfiguredTiktok | undefined {
  const { clientKey, clientSecret } = config;
  if (!clientKey || !clientSecret) return undefined;
  return { clientKey, clientSecret };
}

/**
 * The exact redirect address registered in the TikTok developer portal under Login Kit.
 * https://developers.tiktok.com/doc/login-kit-web: absolute, https, static, no query, no fragment.
 */
export const TIKTOK_CALLBACK_PATH = '/api/v1/oauth/tiktok/callback';
export const TIKTOK_START_PATH = '/api/v1/oauth/tiktok/start';

/** Where every login ends: the page that shows the result. */
export const TIKTOK_RETURN_PATH = '/accounts';

/** The secret the mock TikTok uses when MOCK_PUBLISHING is on and no real one is set. */
export const MOCK_TIKTOK_CLIENT_SECRET = 'mock-tiktok-client-secret-not-real';
