export type PublicAccessStatus = 'public' | 'not_public' | 'not_found' | 'failed' | 'unexpected';

export interface PublicAccessResult {
  readonly status: PublicAccessStatus;
  /** Plain text for the person using the app. Starts with "Public" or "Not public" where it applies. */
  readonly message: string;
}

/**
 * Asks for an image the way a platform would: with no cookies and without following
 * redirects. A sign-in page in front of the address answers with a redirect, which a
 * browser that follows redirects would hide.
 */
export async function checkPublicAccess(
  url: string,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<PublicAccessResult> {
  let response: Response;
  try {
    response = await fetchImpl(url, { credentials: 'omit', redirect: 'manual', cache: 'no-store' });
  } catch {
    return { status: 'failed', message: 'Could not check. The request failed.' };
  }

  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    return {
      status: 'not_public',
      message:
        'Not public. The address redirects, which usually means a sign-in page is in front of it (Cloudflare Access without a Bypass rule for /media/*). Instagram will not be able to fetch this image.',
    };
  }
  const contentType = response.headers.get('content-type')?.trim().toLowerCase() ?? '';
  if (response.status === 200 && contentType.startsWith('image/')) {
    return {
      status: 'public',
      message: 'Public. The address answers without signing in, so a platform can fetch the image.',
    };
  }
  if (response.status === 404) {
    return { status: 'not_found', message: 'Not found at its address.' };
  }
  return { status: 'unexpected', message: `Unexpected answer (status ${response.status}).` };
}
