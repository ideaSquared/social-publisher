/**
 * Encrypts LinkedIn access and refresh tokens before they are stored.
 *
 * The same method as the TikTok and Meta tokens (AES-GCM, key derived with HKDF, the row's ID
 * bound to the ciphertext as additional data), with its own HKDF salt and info, so the key for
 * LinkedIn tokens is never the key for any other secret, even if two secrets were ever equal. The
 * secret is the LinkedIn client secret: there is no second secret to manage. Changing the client
 * secret makes every stored LinkedIn token unreadable, and LinkedIn has to be connected again.
 *
 * Stored form: `v1.<iv>.<ciphertext>`, both base64url. Whether it is the access or the refresh
 * token is bound in too (`<connection id>:access` and `<connection id>:refresh`).
 */
import { fromBase64Url, toBase64Url } from '../meta/token-crypto.js';

const VERSION = 'v1';
const KEY_SALT = new TextEncoder().encode('social-publisher/linkedin-token-salt/v1');
const KEY_INFO = new TextEncoder().encode('social-publisher/linkedin-token-key/v1');
const IV_BYTES = 12;

export type TokenKind = 'access' | 'refresh';

const bindingOf = (connectionId: string, kind: TokenKind): string => `${connectionId}:${kind}`;

async function deriveKey(clientSecret: string): Promise<CryptoKey> {
  if (clientSecret === '') throw new Error('The LinkedIn client secret is empty.');
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(clientSecret),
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

export async function encryptLinkedinToken(
  token: string,
  clientSecret: string,
  connectionId: string,
  kind: TokenKind,
): Promise<string> {
  const key = await deriveKey(clientSecret);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: new TextEncoder().encode(bindingOf(connectionId, kind)),
    },
    key,
    new TextEncoder().encode(token),
  );
  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

/** Throws when the value is damaged, was bound to another row or kind, or the secret has changed. */
export async function decryptLinkedinToken(
  stored: string,
  clientSecret: string,
  connectionId: string,
  kind: TokenKind,
): Promise<string> {
  const [version, iv, ciphertext, ...rest] = stored.split('.');
  if (version !== VERSION || iv === undefined || ciphertext === undefined || rest.length > 0) {
    throw new Error('The stored token is not in a known format.');
  }
  const key = await deriveKey(clientSecret);
  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: fromBase64Url(iv),
      additionalData: new TextEncoder().encode(bindingOf(connectionId, kind)),
    },
    key,
    fromBase64Url(ciphertext),
  );
  return new TextDecoder().decode(plain);
}
