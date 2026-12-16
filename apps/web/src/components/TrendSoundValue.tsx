import { trendSoundParts } from '@sp/contracts';

/**
 * A trend's sound: a link to the sound's own page when the sound gives one, so it opens in the
 * TikTok or Instagram app on a phone. A sound that is only a name gets a TikTok search for it.
 */
export function TrendSoundValue({ sound }: { readonly sound: string | null }) {
  const parts = trendSoundParts(sound);
  if (parts === null) return <span className="meta">Not given. Use the trend’s own sound.</span>;
  if (parts.link !== null) {
    return (
      <a href={parts.link} target="_blank" rel="noreferrer noopener">
        {parts.name === '' ? parts.link : parts.name}
      </a>
    );
  }
  return (
    <>
      <strong>{parts.name}</strong>
      {parts.searchLink !== null && (
        <>
          {' '}
          <a
            href={parts.searchLink}
            target="_blank"
            rel="noreferrer noopener"
            aria-label={`Find ${parts.name} on TikTok`}
          >
            Find it on TikTok
          </a>
        </>
      )}
    </>
  );
}
