import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

/** One account's line in a result that covers several accounts. */
export interface BannerRow {
  readonly name: string;
  readonly text: string;
  readonly url?: string | null;
  readonly urlLabel?: string;
}

/** What happened, as the page shows it after an action. */
export interface Banner {
  /** Changes with every new result, so the banner takes focus again. */
  readonly id: number;
  readonly kind: 'success' | 'error';
  /** One sentence saying what happened. */
  readonly title: string;
  /** More sentences, or the reasons that follow `title`. */
  readonly lines?: readonly string[];
  /** The result for each account, when several were involved. */
  readonly rows?: readonly BannerRow[];
  readonly rowsLabel?: string;
  /** Links or other content after the lines. */
  readonly children?: ReactNode;
}

/**
 * The result of an action, at the top of the page: `role="status"` when it worked and
 * `role="alert"` when it did not. It takes focus when it appears, so the person is told and
 * keyboard focus is not left on a control that has gone.
 */
export function ResultBanner({
  banner,
  onDismiss,
  takeFocus = true,
}: {
  readonly banner: Banner | undefined;
  readonly onDismiss: () => void;
  /** False when the page moves focus somewhere else itself, such as the next row of a list. */
  readonly takeFocus?: boolean;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const id = banner?.id;
  useEffect(() => {
    if (id !== undefined && takeFocus) box.current?.focus();
  }, [id, takeFocus]);
  if (banner === undefined) return null;
  const lines = banner.lines ?? [];
  return (
    <div
      ref={box}
      tabIndex={-1}
      className={`result-banner result-${banner.kind}`}
      role={banner.kind === 'error' ? 'alert' : 'status'}
    >
      <p className="result-title">
        {banner.kind === 'error' && <span className="error-prefix">Error: </span>}
        {banner.title}
      </p>
      {lines.length === 1 && <p>{lines[0]}</p>}
      {lines.length > 1 && (
        <ul>
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {banner.rows !== undefined && banner.rows.length > 0 && (
        <div className="table-scroll">
          <table className="data-table result-table">
            <caption className="visually-hidden">
              {banner.rowsLabel ?? 'Result for each account'}
            </caption>
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {banner.rows.map((row) => (
                <tr key={`${row.name}-${row.text}`}>
                  <th scope="row">{row.name}</th>
                  <td>
                    {row.text}
                    {row.url !== undefined && row.url !== null && (
                      <>
                        {' '}
                        <a href={row.url} target="_blank" rel="noreferrer">
                          {row.urlLabel ?? 'Open the post'}
                        </a>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {banner.children}
      <div className="actions">
        <button type="button" className="sm" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
