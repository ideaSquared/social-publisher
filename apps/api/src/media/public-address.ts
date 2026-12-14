/**
 * Builds the full address a platform fetches an image from.
 *
 * The app serves images at `/media/<key>`, which is enough for a browser on the same site.
 * A platform such as Instagram fetches the image from outside, so it needs the whole address,
 * and it needs it to be https. The scheduler runs without a request, so the site's address
 * comes from the `PUBLIC_ORIGIN` setting rather than from whoever is asking.
 */
export interface PublicMedia {
  readonly publicUrl: (storageKey: string) => string;
  readonly publiclyReachable: boolean;
}

export function publicMedia(
  publicOrigin: string | undefined,
  pathFor: (storageKey: string) => string,
): PublicMedia {
  let origin: string | undefined;
  try {
    const parsed = publicOrigin === undefined ? undefined : new URL(publicOrigin);
    if (parsed?.protocol === 'https:') origin = parsed.origin;
  } catch {
    origin = undefined;
  }
  if (origin === undefined) {
    return { publicUrl: pathFor, publiclyReachable: false };
  }
  const base = origin;
  return {
    publicUrl: (storageKey) => new URL(pathFor(storageKey), base).href,
    publiclyReachable: true,
  };
}
