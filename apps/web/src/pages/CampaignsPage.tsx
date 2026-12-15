import { useCallback } from 'react';
import { Link } from 'react-router';
import { CAMPAIGN_STAGE_LABELS, CAMPAIGN_STATUS_LABELS } from '@sp/contracts';
import type { CampaignDto } from '@sp/contracts';
import { createCampaign, listCampaigns } from '../api/client.js';
import { CampaignForm } from '../components/CampaignForm.js';
import { CampaignPeriod } from '../components/CampaignPeriod.js';
import { useWorkspace } from '../components/WorkspaceLayout.js';
import { useDocumentTitle, useResource } from '../hooks.js';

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

/** The Campaigns tab: every campaign of the workspace, with how many posts are in each state. */
export function CampaignsPage() {
  const { workspace, brands } = useWorkspace();
  const { state, update } = useResource(
    useCallback((signal: AbortSignal) => listCampaigns(workspace.id, signal), [workspace.id]),
  );
  useDocumentTitle(`Campaigns - ${workspace.name}`);
  const base = `/workspaces/${encodeURIComponent(workspace.id)}/campaigns`;

  return (
    <>
      <div className="section-head">
        <h2>Campaigns</h2>
      </div>
      <p>
        A campaign is a group of posts for one brand. Open a campaign to see its posts in the order
        they go out.
      </p>
      {state.status === 'loading' && <p role="status">Loading campaigns.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' &&
        (state.data.length === 0 ? (
          <p className="empty">This workspace has no campaigns yet.</p>
        ) : (
          <ul className="item-list">
            {state.data.map((campaign) => (
              <li key={campaign.id}>
                <p className="item-name">
                  <Link to={`${base}/${encodeURIComponent(campaign.id)}`}>{campaign.name}</Link>
                </p>
                <p className="meta">
                  Brand: {campaign.brandName} · {CAMPAIGN_STATUS_LABELS[campaign.status]}
                  {campaign.stage !== null && <> · {CAMPAIGN_STAGE_LABELS[campaign.stage]}</>}
                  {campaign.type !== '' && <> · {campaign.type}</>}
                </p>
                <CampaignPeriod
                  startDate={campaign.startDate}
                  endDate={campaign.endDate}
                  timeZone={workspace.timezone}
                />
                <CampaignCounts campaign={campaign} />
              </li>
            ))}
          </ul>
        ))}
      {workspace.canManage &&
        (brands.length === 0 ? (
          <p>Add a brand on the Overview page before making a campaign.</p>
        ) : (
          <section className="panel" aria-labelledby="new-campaign-heading">
            <h3 id="new-campaign-heading">New campaign</h3>
            <CampaignForm
              campaign={undefined}
              brands={brands}
              timeZone={workspace.timezone}
              label="New campaign"
              submitLabel="Add campaign"
              send={async (body) => {
                const created = await createCampaign(workspace.id, body);
                update((current) =>
                  [...current, created].sort(
                    (a, b) =>
                      a.brandName.localeCompare(b.brandName) || a.name.localeCompare(b.name),
                  ),
                );
              }}
            />
          </section>
        ))}
    </>
  );
}
