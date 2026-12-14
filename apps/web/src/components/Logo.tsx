/**
 * The ideaSquared mark: a stem with a dot, and a squared tile with a 2. The fills follow the
 * theme through CSS, so the same element is right on paper and on navy.
 */
export function Logo({ title = 'ideaSquared' }: { readonly title?: string }) {
  return (
    <svg className="logo" viewBox="0 0 64 64" role="img" aria-label={title} focusable="false">
      <title>{title}</title>
      <rect x="20" y="10" width="14" height="14" rx="2" style={{ fill: 'var(--logo-stem)' }} />
      <rect x="20" y="28" width="14" height="28" rx="2" style={{ fill: 'var(--logo-stem)' }} />
      <rect x="38" y="10" width="14" height="14" rx="2" style={{ fill: 'var(--logo-tile)' }} />
      <text
        x="45"
        y="22"
        textAnchor="middle"
        style={{
          fill: 'var(--logo-numeral)',
          fontFamily: 'var(--font-sans)',
          fontWeight: 900,
          fontSize: 12,
        }}
      >
        2
      </text>
    </svg>
  );
}
