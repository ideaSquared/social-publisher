/**
 * What the app needs to talk to Postiz. The API key is the Worker secret `POSTIZ_API_KEY`; the
 * address of the API is the Worker variable `POSTIZ_API_URL` (Postiz's cloud by default, or a
 * self-hosted Postiz). Without the key everything to do with Postiz is switched off: no channel
 * can be linked and nothing is sent. See docs/setup/postiz.md.
 */

/** Postiz's cloud API. https://docs.postiz.com/public-api ("Base URL"). */
export const DEFAULT_POSTIZ_API_URL = 'https://api.postiz.com/public/v1';

export interface PostizConfig {
  readonly apiKey: string | undefined;
  /** Empty or undefined means the default. */
  readonly apiUrl: string | undefined;
}

export interface ConfiguredPostiz {
  readonly apiKey: string;
  /** Without a trailing slash. */
  readonly apiUrl: string;
}

/** The key and address when the key is set and the address is https, otherwise undefined. */
export function configuredPostiz(config: PostizConfig): ConfiguredPostiz | undefined {
  const apiKey = config.apiKey?.trim();
  if (apiKey === undefined || apiKey === '') return undefined;
  const raw = config.apiUrl?.trim() || DEFAULT_POSTIZ_API_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:') return undefined;
  return { apiKey, apiUrl: url.href.replace(/\/+$/, '') };
}

/** The key the stand-in Postiz uses when MOCK_PUBLISHING is on and no real one is set. */
export const MOCK_POSTIZ_API_KEY = 'mock-postiz-api-key-not-real';
