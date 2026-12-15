/**
 * What the app needs to talk to LinkedIn. The client ID is public (it is in the Worker's `vars`,
 * empty until the owner creates the LinkedIn app); the client secret is the Worker secret
 * `LINKEDIN_CLIENT_SECRET`. Without both, LinkedIn cannot be connected and every LinkedIn account
 * stays posted by hand.
 */
export interface LinkedinConfig {
  readonly clientId: string | undefined;
  readonly clientSecret: string | undefined;
}

export interface ConfiguredLinkedin {
  readonly clientId: string;
  readonly clientSecret: string;
}

/** The ID and secret when both are set, otherwise undefined. */
export function configuredLinkedin(config: LinkedinConfig): ConfiguredLinkedin | undefined {
  const { clientId, clientSecret } = config;
  if (!clientId || !clientSecret) return undefined;
  return { clientId, clientSecret };
}

/**
 * The exact redirect address registered on the LinkedIn app's Auth tab. It must be HTTPS and
 * absolute, cannot contain `#`, and LinkedIn ignores query parameters on it
 * (https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow).
 * Cloudflare Access already lets `/api/v1/oauth/*` through.
 */
export const LINKEDIN_CALLBACK_PATH = '/api/v1/oauth/linkedin/callback';
export const LINKEDIN_START_PATH = '/api/v1/oauth/linkedin/start';

/** Where every login ends: the page that shows the result. */
export const LINKEDIN_RETURN_PATH = '/accounts/linkedin';

/** The secret the mock LinkedIn uses when MOCK_PUBLISHING is on and no real one is set. */
export const MOCK_LINKEDIN_CLIENT_SECRET = 'mock-linkedin-client-secret-not-real';
