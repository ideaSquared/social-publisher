import { useCallback, useRef, useState } from 'react';
import type {
  ApproveCampaignSuggestionRequest,
  CampaignSuggestionDto,
  CreateCampaignRequest,
  WorkspaceDto,
} from '@sp/contracts';
import {
  approveCampaignSuggestion,
  dismissCampaignSuggestion,
  listCampaignSuggestions,
} from '../api/client.js';
import { useFormState } from '../forms.js';
import { useResource } from '../hooks.js';
import { CampaignForm } from './CampaignForm.js';
import { formatDateRange } from './CampaignPeriod.js';
import { ConfirmAction } from './ConfirmAction.js';
import { FormError } from './fields.js';

interface Props {
  /** The ventures the page is showing. Suggestions for other ventures are left out. */
  readonly ventures: readonly WorkspaceDto[];
  /** Called after a campaign was created or a suggestion dismissed, with a sentence to announce. */
  readonly onChanged: (notice: string) => void;
}

/**
 * Campaigns the weekly drafting task has suggested. Nothing here is a campaign: the owner either
 * reviews one in the usual campaign form, which makes the campaign when saved, or dismisses it.
 * The section is not drawn while loading or when there is nothing to decide.
 */
export function SuggestedCampaigns({ ventures, onChanged }: Props) {
  const { state } = useResource(
    useCallback((signal: AbortSignal) => listCampaignSuggestions('suggested', signal), []),
  );
  if (state.status === 'loading') return null;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        Suggested campaigns could not be loaded. {state.error.message}
      </p>
    );
  }
  const shown = state.data.filter((item) =>
    ventures.some((venture) => venture.id === item.workspaceId),
  );
  if (shown.length === 0) return null;
  return (
    <section aria-labelledby="suggested-campaigns-heading" className="suggested-campaigns">
      <h2 id="suggested-campaigns-heading">Suggested campaigns</h2>
      <p>
        These come from the weekly drafting task. Nothing is created until you choose &quot;Review
        and create&quot;.
      </p>
      <ul className="item-list">
        {shown.map((suggestion) => (
          <SuggestionItem
            key={suggestion.id}
            suggestion={suggestion}
            venture={ventures.find((venture) => venture.id === suggestion.workspaceId)}
            onChanged={onChanged}
          />
        ))}
      </ul>
    </section>
  );
}

/** The campaign fields without the brand, which an approval never changes. */
function withoutBrand(body: CreateCampaignRequest): ApproveCampaignSuggestionRequest {
  return Object.fromEntries(
    Object.entries(body).filter(([field]) => field !== 'brandId'),
  ) as ApproveCampaignSuggestionRequest;
}

function SuggestionItem({
  suggestion,
  venture,
  onChanged,
}: {
  readonly suggestion: CampaignSuggestionDto;
  readonly venture: WorkspaceDto | undefined;
  readonly onChanged: (notice: string) => void;
}) {
  const [mode, setMode] = useState<'closed' | 'review' | 'dismiss'>('closed');
  const dismissal = useFormState([]);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const headingId = `suggestion-${suggestion.id}`;

  const rows: ReadonlyArray<readonly [string, string]> = [
    ['Brand', suggestion.brandName],
    ['Goal', suggestion.goal === '' ? 'Not suggested' : suggestion.goal],
    ['Who it is for', suggestion.audience === '' ? 'Not suggested' : suggestion.audience],
    ['Call to action', suggestion.callToAction === '' ? 'Not suggested' : suggestion.callToAction],
    [
      'Proposed period',
      suggestion.startDate !== null && suggestion.endDate !== null
        ? formatDateRange(suggestion.startDate, suggestion.endDate)
        : 'No dates suggested. Enter them when you review it.',
    ],
    ['Reason', suggestion.reason],
  ];

  async function dismiss() {
    const done = await dismissal.submit({
      validate: () => ({ data: undefined }),
      send: async () => {
        await dismissCampaignSuggestion(suggestion.id);
      },
    });
    if (done) onChanged(`Dismissed the suggestion "${suggestion.name}". No campaign was created.`);
  }

  return (
    <li aria-labelledby={headingId}>
      <h3 id={headingId} className="item-name">
        {suggestion.name}
      </h3>
      <dl className="details caption-details">
        {rows.map(([term, value]) => (
          <div key={term} className="detail-row">
            <dt>{term}</dt>
            <dd className="caption-text">{value}</dd>
          </div>
        ))}
      </dl>
      {suggestion.sources.length === 0 ? (
        <p className="meta">No sources were given.</p>
      ) : (
        <div
          className="table-scroll"
          role="region"
          aria-label={`Sources for ${suggestion.name}`}
          tabIndex={0}
        >
          <table className="data-table sources-table">
            <caption className="visually-hidden">Sources for {suggestion.name}</caption>
            <thead>
              <tr>
                <th scope="col">Claim</th>
                <th scope="col">Source</th>
              </tr>
            </thead>
            <tbody>
              {suggestion.sources.map((source, index) => (
                <tr key={`${index}-${source.claim}`}>
                  <td>{source.claim}</td>
                  <td>{source.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {suggestion.canManage && mode === 'closed' && (
        <div className="actions">
          <button
            type="button"
            className="secondary"
            aria-label={`Review and create ${suggestion.name}`}
            onClick={() => setMode('review')}
          >
            Review and create
          </button>
          <button
            type="button"
            aria-label={`Dismiss ${suggestion.name}`}
            onClick={() => {
              dismissal.clearErrors();
              setMode('dismiss');
              // Cancel is the safe choice, so it gets the focus.
              setTimeout(() => cancelRef.current?.focus(), 0);
            }}
          >
            Dismiss
          </button>
        </div>
      )}
      {suggestion.canManage && mode === 'dismiss' && (
        <ConfirmAction
          groupLabel={`Confirm dismissing ${suggestion.name}`}
          question={`Dismiss the suggestion "${suggestion.name}"? No campaign is created, and the weekly drafting task will not suggest this name again for ${suggestion.brandName}.`}
          confirmLabel="Confirm dismiss"
          pending={dismissal.pending}
          cancelRef={cancelRef}
          onConfirm={() => {
            void dismiss();
          }}
          onCancel={() => {
            dismissal.clearErrors();
            setMode('closed');
          }}
        >
          <FormError errors={dismissal.errors} />
        </ConfirmAction>
      )}
      {suggestion.canManage && mode === 'review' && (
        <div className="panel">
          <h3>Create a campaign from this suggestion</h3>
          <p>
            Change anything you like. The campaign is created when you save, and a campaign needs
            both dates.
          </p>
          <CampaignForm
            campaign={undefined}
            prefill={{
              brandId: suggestion.brandId,
              brandName: suggestion.brandName,
              name: suggestion.name,
              goal: suggestion.goal,
              audience: suggestion.audience,
              callToAction: suggestion.callToAction,
              startDate: suggestion.startDate,
              endDate: suggestion.endDate,
            }}
            brands={[]}
            timeZone={venture?.timezone ?? 'Europe/London'}
            label={`Create campaign from ${suggestion.name}`}
            submitLabel="Create campaign"
            send={async (body: CreateCampaignRequest) => {
              // The brand is the suggestion's own and is not sent.
              await approveCampaignSuggestion(suggestion.id, withoutBrand(body));
              onChanged(`Created the campaign "${body.name}" from the suggestion.`);
            }}
          />
          <div className="actions">
            <button type="button" onClick={() => setMode('closed')}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </li>
  );
}
