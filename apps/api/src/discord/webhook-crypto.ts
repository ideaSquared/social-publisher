/**
 * Encrypts a Discord webhook address before it is stored.
 *
 * Same method as the Meta tokens (AES-GCM, key from HKDF, row ID bound as additional data), with
 * its own HKDF salt and info, so the key for webhooks is never the key for Meta tokens even when
 * both come from the same secret.
 *
 * The secret is `webhookSecret(env)`: `APP_ENCRYPTION_SECRET` when set, otherwise
 * `META_APP_SECRET`. The reason is in docs/DECISIONS.md. Changing the secret makes every stored
 * webhook unreadable, and each has to be pasted again.
 *
 * Stored form: `v1.<iv>.<ciphertext>`, both base64url. The account's ID is bound to it, so a
 * value copied onto another account does not decrypt.
 */
import { fromBase64Url, toBase64Url } from '../meta/token-crypto.js';

const VERSION = 'v1';
const KEY_SALT = new TextEncoder().encode('social-publisher/discord-webhook-salt/v1');
const KEY_INFO = new TextEncoder().encode('social-publisher/discord-webhook-key/v1');
const IV_BYTES = 12;

/** The secrets the key can come from. Both are optional in the Worker's settings. */
export interface WebhookSecretSources {
  readonly appEncryptionSecret?: string | undefined;
  readonly metaAppSecret?: string | undefined;
}

/** The secret that encrypts webhooks, or undefined when neither is configured. */
export function webhookSecret(sources: WebhookSecretSources): string | undefined {
  for (const candidate of [sources.appEncryptionSecret, sources.metaAppSecret]) {
    if (candidate !== undefined && candidate !== '') return candidate;
  }
  return undefined;
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  if (secret === '') throw new Error('The encryption secret is empty.');
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'HKDF',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: KEY_SALT, info: KEY_INFO },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptWebhook(
  address: string,
  secret: string,
  accountId: string,
): Promise<string> {
  const key = await deriveKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(accountId) },
    key,
    new TextEncoder().encode(address),
  );
  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

/** Throws when the value is damaged, belongs to another account, or the secret has changed. */
export async function decryptWebhook(
  stored: string,
  secret: string,
  accountId: string,
): Promise<string> {
  const [version, iv, ciphertext, ...rest] = stored.split('.');
  if (version !== VERSION || iv === undefined || ciphertext === undefined || rest.length > 0) {
    throw new Error('The stored webhook is not in a known format.');
  }
  const key = await deriveKey(secret);
  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: fromBase64Url(iv),
      additionalData: new TextEncoder().encode(accountId),
    },
    key,
    fromBase64Url(ciphertext),
  );
  return new TextDecoder().decode(plain);
}
