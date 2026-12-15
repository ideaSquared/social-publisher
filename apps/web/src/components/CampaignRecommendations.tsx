import { useId, useRef, useState } from 'react';
import {
  CAMPAIGN_PACINGS,
  CAMPAIGN_PACING_DESCRIPTIONS,
  CAMPAIGN_PACING_LABELS,
} from '@sp/contracts';
import type { CampaignDetailDto, CampaignPacing, PlanDto } from '@sp/contracts';
import { previewCampaignPlan, toApiError, updateCampaign } from '../api/client.js';
import { SelectField } from './fields.js';
import { PlanReview } from './PlanReview.js';

interface Props {
  readonly campaign: CampaignDetailDto;
  readonly workspaceId: string;
  readonly canManage: boolean;
  /** Called after the pacing was saved or a plan was applied, so the page loads what changed. */
  readonly onChanged: () => void;
}

const PACING_OPTIONS = CAMPAIGN_PACINGS.map((value) => ({
  value,
  label: CAMPAIGN_PACING_LABELS[value],
}));

/** The "Recommended times" section of a campaign: pacing, and a plan the owner can accept. */
export function CampaignRecommendations({ campaign, workspaceId, canManage, onChanged }: Props) {
  const id = useId();
  const [pacing, setPacing] = useState<CampaignPacing>(campaign.pacing);
  const [recalculate, setRecalculate] = useState(false);
  const [savingPacing, setSavingPacing] = useState(false);
  const [pacingMessage, setPacingMessage] = useState<
    { readonly kind: 'saved' | 'error'; readonly text: string } | undefined
  >(undefined);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [plan, setPlan] = useState<{ readonly run: number; readonly data: PlanDto } | undefined>(
    undefined,
  );
  const runs = useRef(0);
  // The pacing may also be changed in the form further down the page.
  const [seenPacing, setSeenPacing] = useState(campaign.pacing);
  if (seenPacing !== campaign.pacing) {
    setSeenPacing(campaign.pacing);
    setPacing(campaign.pacing);
  }
  const dated = campaign.startDate !== null && campaign.endDate !== null;

  async function choosePacing(value: string): Promise<void> {
    const next = CAMPAIGN_PACINGS.find((item) => item === value);
    if (next === undefined) return;
    const before = pacing;
    setPacing(next);
    setSavingPacing(true);
    setPacingMessage(undefined);
    try {
      await updateCampaign(campaign.id, { pacing: next });
      setPacingMessage({
        kind: 'saved',
        text: `Pacing saved: ${CAMPAIGN_PACING_LABELS[next]}. No time was changed.`,
      });
      // Any plan on show was made with the earlier pacing.
      setPlan(undefined);
      onChanged();
    } catch (error) {
      setPacing(before);
      setPacingMessage({ kind: 'error', text: toApiError(error).message });
    } finally {
      setSavingPacing(false);
    }
  }

  async function recommend(): Promise<void> {
    setLoading(true);
    setProblem(undefined);
    setPlan(undefined);
    try {
      const data = await previewCampaignPlan(campaign.id, recalculate ? { recalculate } : {});
      runs.current += 1;
      setPlan({ run: runs.current, data });
    } catch (error) {
      setProblem(toApiError(error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="recommended-section" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Recommended times</h2>
      {!dated && (
        <p>
          This campaign has no dates. Add a start and end date under Change campaign. Until then
          only posts with a planned week or date get a proposal.
        </p>
      )}
      {canManage ? (
        <SelectField
          label="Pacing"
          value={pacing}
          options={PACING_OPTIONS}
          hint={CAMPAIGN_PACING_DESCRIPTIONS[pacing]}
          onChange={(value) => void choosePacing(value)}
        />
      ) : (
        <p>
          Pacing: {CAMPAIGN_PACING_LABELS[pacing]}. {CAMPAIGN_PACING_DESCRIPTIONS[pacing]}
        </p>
      )}
      {pacingMessage?.kind === 'saved' && <p role="status">{pacingMessage.text}</p>}
      {pacingMessage?.kind === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {pacingMessage.text}
        </p>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={recalculate}
          onChange={(event) => setRecalculate(event.target.checked)}
        />
        <span>
          Also propose new times for times the app calculated earlier (times typed by hand, approved
          or scheduled are never changed)
        </span>
      </label>
      <div className="actions">
        <button type="button" disabled={loading || savingPacing} onClick={() => void recommend()}>
          Recommend times for this campaign&apos;s posts
        </button>
      </div>
      {loading && <p role="status">Working out recommended times.</p>}
      {problem !== undefined && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}
      {plan !== undefined && (
        <PlanReview
          key={plan.run}
          plan={plan.data}
          workspaceId={workspaceId}
          canManage={canManage}
          onApplied={onChanged}
          onDiscard={() => setPlan(undefined)}
        />
      )}
    </section>
  );
}
