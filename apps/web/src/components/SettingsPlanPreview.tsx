import { useState } from 'react';
import type { PlanDto } from '@sp/contracts';
import { previewWorkspacePlan, toApiError } from '../api/client.js';
import { PlanReview } from './PlanReview.js';

interface Props {
  readonly workspaceId: string;
  readonly canManage: boolean;
}

/**
 * After the schedule settings were saved: shows which calculated times the new settings would
 * change, for the owner to accept, adjust or discard. It changes nothing by itself.
 */
export function SettingsPlanPreview({ workspaceId, canManage }: Props) {
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [plan, setPlan] = useState<{ readonly run: number; readonly data: PlanDto } | undefined>(
    undefined,
  );
  const [runs, setRuns] = useState(0);

  async function preview(): Promise<void> {
    setLoading(true);
    setProblem(undefined);
    setPlan(undefined);
    try {
      const data = await previewWorkspacePlan(workspaceId, { recalculate: true });
      setPlan({ run: runs + 1, data: { ...data, rows: data.rows.filter((row) => row.changed) } });
      setRuns(runs + 1);
    } catch (error) {
      setProblem(toApiError(error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="settings-plan">
      <button type="button" disabled={loading} onClick={() => void preview()}>
        See what the new settings would change
      </button>
      {loading && <p role="status">Working out the changes.</p>}
      {problem !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}
      {plan !== undefined &&
        (plan.data.rows.length === 0 ? (
          <p role="status">No calculated time would change.</p>
        ) : (
          <PlanReview
            key={plan.run}
            plan={plan.data}
            workspaceId={workspaceId}
            canManage={canManage}
            onApplied={() => undefined}
            onDiscard={() => setPlan(undefined)}
          />
        ))}
    </div>
  );
}
