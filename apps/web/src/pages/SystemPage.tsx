import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { getPublishingSummary } from '../api/client.js';
import { fetchSystemStatus } from '../api/system.js';
import type { CheckStatus, SystemStatus } from '../api/system.js';
import { useDocumentTitle, useResource } from '../hooks.js';

const ROWS: ReadonlyArray<{ key: 'api' | 'database' | 'scheduler'; label: string }> = [
  { key: 'api', label: 'API' },
  { key: 'database', label: 'Database' },
  { key: 'scheduler', label: 'Scheduler' },
];

function StatusBadge({ status }: { status: CheckStatus | undefined }) {
  if (status === undefined) return <span className="badge badge-pending">Checking</span>;
  return status === 'ok' ? (
    <span className="badge badge-ok">OK</span>
  ) : (
    <span className="badge badge-failed">Failed</span>
  );
}

export function SystemPage() {
  useDocumentTitle('System');
  const [status, setStatus] = useState<SystemStatus | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSystemStatus(controller.signal).then((result) => {
      if (!controller.signal.aborted) setStatus(result);
    });
    return () => controller.abort();
  }, []);

  return (
    <>
      <h1>System status</h1>
      <table className="health-table">
        <tbody>
          {ROWS.map(({ key, label }) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td>
                <StatusBadge status={status?.[key]} />
              </td>
            </tr>
          ))}
          <tr>
            <th scope="row">Instagram connection</th>
            <td>
              {status === undefined ? (
                <span className="badge badge-pending">Checking</span>
              ) : status.metaConfigured ? (
                <span className="badge badge-ok">Configured</span>
              ) : (
                <span className="badge badge-failed">Not configured</span>
              )}
            </td>
          </tr>
        </tbody>
      </table>
      <PublishingSummary />
      <p>
        <Link to="/system/import-keys">Import keys</Link> let the post generator send posts to this
        app.
      </p>
    </>
  );
}

const SUMMARY_ROWS = [
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'readyToPost', label: 'Ready to post by hand' },
  { key: 'publishing', label: 'Publishing now' },
  { key: 'published', label: 'Published' },
  { key: 'failed', label: 'Failed' },
] as const;

function PublishingSummary() {
  const { state } = useResource(
    useCallback((signal: AbortSignal) => getPublishingSummary(signal), []),
  );
  return (
    <section className="panel" aria-labelledby="publishing-summary-heading">
      <h2 id="publishing-summary-heading">Publishing</h2>
      {state.status === 'loading' && <p role="status">Loading publishing summary.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' && (
        <>
          <dl className="details stat-grid">
            {SUMMARY_ROWS.map(({ key, label }) => (
              <div key={key} className="detail-row">
                <dt>{label}</dt>
                <dd>{state.data[key]}</dd>
              </div>
            ))}
          </dl>
          {state.data.failed > 0 && (
            <p>
              <Link to="/posts?filter=failed">Show failed posts</Link> to see what failed and why.
            </p>
          )}
        </>
      )}
    </section>
  );
}
