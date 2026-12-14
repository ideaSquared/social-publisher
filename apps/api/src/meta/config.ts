/** What the app needs to talk to Meta. The ID and configuration ID are public; the secret is not. */
export interface MetaConfig {
  readonly appId: string | undefined;
  readonly configId: string | undefined;
  readonly appSecret: string | undefined;
}

export interface ConfiguredMeta {
  readonly appId: string;
  readonly configId: string;
  readonly appSecret: string;
}

/** The three values when all are set, otherwise undefined. */
export function configuredMeta(config: MetaConfig): ConfiguredMeta | undefined {
  const { appId, configId, appSecret } = config;
  if (!appId || !configId || !appSecret) return undefined;
  return { appId, configId, appSecret };
}

export const META_CALLBACK_PATH = '/api/v1/oauth/meta/callback';
export const META_START_PATH = '/api/v1/oauth/meta/start';
