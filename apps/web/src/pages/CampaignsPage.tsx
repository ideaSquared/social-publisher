import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import { CAMPAIGN_STAGE_LABELS, CAMPAIGN_STATUS_LABELS } from '@sp/contracts';
import type { CampaignDto, WorkspaceDto } from '@sp/contracts';
import { createCampaign, listBrands, listCampaigns } from '../api/client.js';
import { CampaignForm } from '../components/CampaignForm.js';
import { SelectField } from '../components/fields.js';
import { SuggestedCampaigns } from '../components/SuggestedCampaigns.js';
import { VentureNote } from '../components/VentureNote.js';
import { CampaignPeriod } from '../components/CampaignPeriod.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useVenture } from '../venture.js';

/** The numbers under a campaign: total, awaiting approval, scheduled and published. */
export function CampaignCounts({ campaign }: { readonly campaign: CampaignDto }) {
  const { counts } = campaign;
  return (
    <ul className="campaign-counts" aria-label="Posts in this campaign">
      <li>
        {counts.total} {counts.total === 1 ? 'post' : 'posts'}
      </li>
      <li>{counts.awaitingApproval} awaiting approval</li>
      <li>{counts.scheduled} scheduled</li>
      <li>{counts.published} published</li>
    </ul>
  );
}

/**
 * The campaigns of every venture, grouped under the venture's name, or of the chosen venture.
 * Each campaign shows how many posts are in each state.
 */
export function CampaignsPage() {
  useDocumentTitle('Campaigns');
  const { venture, ventures } = useVenture();
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const inScope = venture === undefined ? ventures : [venture];

  return (
    <>
      <h1>Campaigns</h1>
      <VentureNote />
      <p>
        A campaign is a group of posts for one brand. Open a campaign to see its posts in the order
        they go out.
      </p>
      {notice !== undefined && <p role="status">{notice}</p>}
      <SuggestedCampaigns
        key={`suggested-${version}|${inScope.map((item) => item.id).join(',')}`}
        ventures={inScope}
        onChanged={(message) => {
          setNotice(message);
          setVersion((current) => current + 1);
        }}
      />
      <CampaignLists
        key={`${version}|${inScope.map((item) => item.id).join(',')}`}
        ventures={inScope}
        grouped={venture === undefined}
      />
      <NewCampaign
        key={venture?.id ?? 'all'}
        ventures={ventures}
        chosen={venture}
        onCreated={() => setVersion((current) => current + 1)}
      />
    </>
  );
}

interface VentureCampaigns {
  readonly venture: WorkspaceDto;
  readonly campaigns: readonly CampaignDto[];
}

function CampaignLists({
  ventures,
  grouped,
}: {
  readonly ventures: readonly WorkspaceDto[];
  readonly grouped: boolean;
}) {
  const { state } = useResource(
    useCallback(
      async (signal: AbortSignal): Promise<readonly VentureCampaigns[]> =>
        Promise.all(
          ventures.map(async (venture) => ({
            venture,
            campaigns: await listCampaigns(venture.id, signal),
          })),
        ),
      [ventures],
    ),
  );
  if (state.status === 'loading') return <p role="status">Loading campaigns.</p>;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        {state.error.message}
      </p>
    );
  }
  if (ventures.length === 0)
    return <p className="empty">You do not have access to any ventures yet.</p>;
  return (
    <>
      {state.data.map(({ venture, campaigns }) => (
        <section key={venture.id} aria-labelledby={grouped ? `campaigns-${venture.id}` : undefined}>
          {grouped && <h2 id={`campaigns-${venture.id}`}>{venture.name}</h2>}
          {campaigns.length === 0 ? (
            <p className="empty">{venture.name} has no campaigns yet.</p>
          ) : (
            <ul className="item-list">
              {campaigns.map((campaign) => (
                <li key={campaign.id}>
                  <p className="item-name">
                    <Link to={`/campaigns/${encodeURIComponent(campaign.id)}`}>
                      {campaign.name}
                    </Link>
                  </p>
                  <p className="meta">
                    Brand: {campaign.brandName} · {CAMPAIGN_STATUS_LABELS[campaign.status]}
                    {campaign.stage !== null && <> · {CAMPAIGN_STAGE_LABELS[campaign.stage]}</>}
                    {campaign.type !== '' && <> · {campaign.type}</>}
                  </p>
                  <CampaignPeriod
                    startDate={campaign.period?.startDate ?? null}
                    endDate={campaign.period?.endDate ?? null}
                    fromPosts={campaign.periodSource === 'from_posts'}
                    stillToGo={campaign.stillToGo}
                    timeZone={venture.timezone}
                  />
                  <CampaignCounts campaign={campaign} />
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </>
  );
}

/**
 * The form for a new campaign. A campaign belongs to one venture: the chosen one, the only one
 * the user can see, or one picked here. With several to pick from, none is chosen for them.
 */
function NewCampaign({
  ventures,
  chosen,
  onCreated,
}: {
  readonly ventures: readonly WorkspaceDto[];
  readonly chosen: WorkspaceDto | undefined;
  readonly onCreated: () => void;
}) {
  const manageable = ventures.filter((item) => item.canManage);
  const only = manageable.length === 1 ? manageable[0] : undefined;
  const [pickedId, setPickedId] = useState('');
  const target = chosen ?? only ?? manageable.find((item) => item.id === pickedId);
  if (chosen !== undefined && !chosen.canManage) return null;
  if (manageable.length === 0) return null;

  return (
    <section className="panel" aria-labelledby="new-campaign-heading">
      <h2 id="new-campaign-heading">New campaign</h2>
      {chosen === undefined && only === undefined && (
        <SelectField
          label="Venture"
          value={pickedId}
          onChange={setPickedId}
          placeholder="Choose a venture"
          options={manageable.map((item) => ({ value: item.id, label: item.name }))}
        />
      )}
      {target === undefined ? (
        <p className="meta">Choose a venture to see the campaign form.</p>
      ) : (
        <NewCampaignForm key={target.id} venture={target} onCreated={onCreated} />
      )}
    </section>
  );
}

function NewCampaignForm({
  venture,
  onCreated,
}: {
  readonly venture: WorkspaceDto;
  readonly onCreated: () => void;
}) {
  const { state } = useResource(
    useCallback((signal: AbortSignal) => listBrands(venture.id, signal), [venture.id]),
  );
  if (state.status === 'loading') return <p role="status">Loading brands.</p>;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        {state.error.message}
      </p>
    );
  }
  if (state.data.length === 0) {
    return (
      <p>
        Add a brand on the{' '}
        <Link to={`/ventures/${encodeURIComponent(venture.id)}`}>page of {venture.name}</Link>{' '}
        before making a campaign.
      </p>
    );
  }
  return (
    <CampaignForm
      campaign={undefined}
      brands={state.data}
      timeZone={venture.timezone}
      label="New campaign"
      submitLabel="Add campaign"
      send={async (body) => {
        await createCampaign(venture.id, body);
        onCreated();
      }}
    />
  );
}
