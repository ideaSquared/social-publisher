import { useEffect, useState } from 'react';
import { fetchSystemStatus } from '../api/system.js';
import type { CheckStatus, SystemStatus } from '../api/system.js';
import { useDocumentTitle } from '../hooks.js';

const ROWS: ReadonlyArray<{ key: keyof SystemStatus; label: string }> = [
  { key: 'api', label: 'API' },
  { key: 'database', label: 'Database' },
  { key: 'redis', label: 'Queue (Redis)' },
  { key: 'worker', label: 'Worker' },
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
      <table>
        <tbody>
          {ROWS.map(({ key, label }) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              <td>
                <StatusBadge status={status?.[key]} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
