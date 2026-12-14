/**
 * Encrypts Meta access tokens before they are stored.
 *
 * The key is derived with HKDF from the Meta app secret, so there is no second secret to
 * manage. The consequence is that changing the app secret makes every stored token
 * unreadable, and every account has to be connected again.
 *
 * Stored form: `v1.<iv>.<ciphertext>`, both base64url. The connection's ID is bound to the
 * ciphertext as additional data, so a token copied onto another row does not decrypt.
 */

const VERSION = 'v1';
const KEY_SALT = new TextEncoder().encode('social-publisher/meta-token-salt/v1');
const KEY_INFO = new TextEncoder().encode('social-publisher/meta-token-key/v1');
const IV_BYTES = 12;

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function deriveKey(appSecret: string): Promise<CryptoKey> {
  if (appSecret === '') throw new Error('The Meta app secret is empty.');
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(appSecret),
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

export async function encryptToken(
  token: string,
  appSecret: string,
  bindTo: string,
): Promise<string> {
  const key = await deriveKey(appSecret);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(bindTo) },
    key,
    new TextEncoder().encode(token),
  );
  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

/** Throws when the value is damaged, was bound to another row, or the app secret has changed. */
export async function decryptToken(
  stored: string,
  appSecret: string,
  bindTo: string,
): Promise<string> {
  const [version, iv, ciphertext, ...rest] = stored.split('.');
  if (version !== VERSION || iv === undefined || ciphertext === undefined || rest.length > 0) {
    throw new Error('The stored token is not in a known format.');
  }
  const key = await deriveKey(appSecret);
  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: fromBase64Url(iv),
      additionalData: new TextEncoder().encode(bindTo),
    },
    key,
    fromBase64Url(ciphertext),
  );
  return new TextDecoder().decode(plain);
}
