import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  CAMPAIGN_STAGE_LABELS,
  CAMPAIGN_STATUS_LABELS,
  PLATFORM_RULES,
  POST_FORMAT_LABELS,
  formatAccountWithPlatform,
} from '@sp/contracts';
import type {
  CampaignDeletionPreviewDto,
  CampaignDetailDto,
  DeleteCampaignResponse,
  PostDto,
} from '@sp/contracts';
import {
  deleteCampaignKeepingPosts,
  deleteCampaignWithPosts,
  getCampaign,
  updateCampaign,
} from '../api/client.js';
import { ApprovalChip } from '../components/ApprovalChip.js';
import { CampaignForm } from '../components/CampaignForm.js';
import { CampaignPeriod } from '../components/CampaignPeriod.js';
import { CampaignRecommendations } from '../components/CampaignRecommendations.js';
import { CampaignTimeline } from '../components/CampaignTimeline.js';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { ConfirmDelete } from '../components/ConfirmDelete.js';
import { StatusChip } from '../components/StatusChip.js';
import { WorkspaceProvider, useWorkspace } from '../components/WorkspaceData.js';
import { outsidePeriodNotice } from '../campaignPeriodNotice.js';
import { UNTITLED_POST, formatInZone } from '../format.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { toApiError } from '../api/client.js';
import { CampaignCounts } from './CampaignsPage.js';

/** One campaign: what it is, the posts in it in the order they go out, and how to delete it. */
export function CampaignPage() {
  const { campaignId } = useParams();
  // Start clean when moving from one campaign to another.
  return <CampaignDetail key={campaignId} campaignId={campaignId ?? ''} />;
}

function CampaignDetail({ campaignId }: { readonly campaignId: string }) {
  const [version, setVersion] = useState(0);
  const { state } = useResource(
    useCallback(
      (signal: AbortSignal) => {
        // The version makes a new request after something changed.
        void version;
        return getCampaign(campaignId, signal);
      },
      [campaignId, version],
    ),
  );
  const base = '/campaigns';
  useDocumentTitle(state.status === 'ready' ? state.data.name : 'Campaign');

  if (state.status === 'loading') {
    return (
      <>
        <h1>Campaign</h1>
        <p role="status">Loading campaign.</p>
      </>
    );
  }
  if (state.status === 'error') {
    return (
      <>
        <h1>{state.error.code === 'not_found' ? 'Campaign not found' : 'Campaign'}</h1>
        {state.error.code === 'not_found' ? (
          <p>This campaign does not exist, it was deleted, or you do not have access to it.</p>
        ) : (
          <p className="form-error" role="alert">
            <span className="error-prefix">Error: </span>
            {state.error.message}
          </p>
        )}
        <p>
          <Link to={base}>Back to campaigns</Link>
        </p>
      </>
    );
  }
  return (
    <WorkspaceProvider workspaceId={state.data.workspaceId} heading="Campaign">
      <CampaignBody campaign={state.data} onChanged={() => setVersion((current) => current + 1)} />
    </WorkspaceProvider>
  );
}

function CampaignBody({
  campaign,
  onChanged,
}: {
  readonly campaign: CampaignDetailDto;
  readonly onChanged: () => void;
}) {
  const { workspace, brands } = useWorkspace();
  const [datesNotice, setDatesNotice] = useState<string | undefined>(undefined);
  const base = '/campaigns';
  useDocumentTitle(`${campaign.name} - ${workspace.name}`);
  return (
    <>
      <p className="back-link">
        <Link to={base}>Back to campaigns</Link>
      </p>
      <h1>{campaign.name}</h1>
      <p className="meta">
        Venture: {workspace.name} · Brand: {campaign.brandName} ·{' '}
        {CAMPAIGN_STATUS_LABELS[campaign.status]}
        {campaign.stage !== null && <> · {CAMPAIGN_STAGE_LABELS[campaign.stage]}</>}
        {campaign.type !== '' && <> · {campaign.type}</>}
      </p>
      <CampaignPeriod
        startDate={campaign.period?.startDate ?? null}
        endDate={campaign.period?.endDate ?? null}
        fromPosts={campaign.periodSource === 'from_posts'}
        stillToGo={campaign.stillToGo}
        timeZone={workspace.timezone}
      />
      {workspace.canManage &&
        campaign.periodSource === 'from_posts' &&
        campaign.period !== null && (
          <SetDatesFromPosts
            campaignId={campaign.id}
            period={campaign.period}
            onChanged={onChanged}
          />
        )}
      <CampaignCounts campaign={campaign} />

      <CampaignSummary campaign={campaign} />

      <CampaignTimeline
        campaign={campaign}
        workspaceId={workspace.id}
        timeZone={workspace.timezone}
      />

      <section aria-labelledby="campaign-posts-heading">
        <h2 id="campaign-posts-heading">Posts</h2>
        {campaign.posts.length === 0 ? (
          <p className="empty">This campaign has no posts. Choose it in a post's Details.</p>
        ) : (
          <ul className="post-list">
            {campaign.posts.map((post) => (
              <CampaignPost key={post.id} post={post} />
            ))}
          </ul>
        )}
      </section>

      <CampaignRecommendations
        campaign={campaign}
        workspaceId={workspace.id}
        canManage={workspace.canManage}
        onChanged={onChanged}
      />

      {workspace.canManage && (
        <section className="panel" aria-labelledby="edit-campaign-heading">
          <h2 id="edit-campaign-heading">Change campaign</h2>
          <CampaignForm
            campaign={campaign}
            brands={brands}
            timeZone={workspace.timezone}
            label="Change campaign"
            submitLabel="Save campaign"
            send={async (body) => {
              setDatesNotice(undefined);
              await updateCampaign(campaign.id, {
                name: body.name,
                stage: body.stage ?? null,
                type: body.type ?? '',
                startDate: body.startDate,
                endDate: body.endDate,
                pacing: body.pacing ?? campaign.pacing,
                ...(body.status !== undefined ? { status: body.status } : {}),
                goal: body.goal ?? '',
                audience: body.audience ?? '',
                callToAction: body.callToAction ?? '',
                watchFor: body.watchFor ?? '',
              });
              onChanged();
              if (body.startDate !== campaign.startDate || body.endDate !== campaign.endDate) {
                setDatesNotice(await outsidePeriodNotice(campaign.id, workspace.timezone));
              }
            }}
          />
          {datesNotice !== undefined && <p role="status">{datesNotice}</p>}
        </section>
      )}

      {workspace.canManage && (
        <DeleteCampaign campaign={campaign} listPath={base} onChanged={onChanged} />
      )}
    </>
  );
}

/**
 * Saves the period worked out from the posts as the campaign's own dates, which then no longer
 * move with its posts and are used for recommended times.
 */
function SetDatesFromPosts({
  campaignId,
  period,
  onChanged,
}: {
  readonly campaignId: string;
  readonly period: { readonly startDate: string; readonly endDate: string };
  readonly onChanged: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  async function save(): Promise<void> {
    setPending(true);
    setProblem(undefined);
    try {
      await updateCampaign(campaignId, { startDate: period.startDate, endDate: period.endDate });
      onChanged();
    } catch (error) {
      const apiError = toApiError(error);
      setProblem(apiError.fields[0]?.message ?? apiError.message);
      setPending(false);
    }
  }

  return (
    <div className="set-dates">
      <p className="meta">
        This campaign has no dates of its own, so these are the dates of its first and last post.
        Setting them makes them the campaign&apos;s own: they stop following its posts.
      </p>
      <button type="button" className="secondary" disabled={pending} onClick={() => void save()}>
        Set these dates
      </button>
      {problem !== undefined && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}
    </div>
  );
}

function CampaignSummary({ campaign }: { readonly campaign: CampaignDetailDto }) {
  const rows: ReadonlyArray<readonly [string, string]> = [
    ['Goal', campaign.goal],
    ['Who it is for', campaign.audience],
    ['Main call to action', campaign.callToAction],
    ['What to watch', campaign.watchFor],
  ];
  const filled = rows.filter(([, value]) => value !== '');
  if (filled.length === 0) return null;
  return (
    <dl className="details">
      {filled.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd className="caption-text">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function CampaignPost({ post }: { readonly post: PostDto }) {
  const { workspace } = useWorkspace();
  const label = post.title === '' ? UNTITLED_POST : post.title;
  return (
    <li className="post-item">
      <div className="post-body">
        <p className="item-name">
          <Link to={`/posts/${encodeURIComponent(post.id)}`}>{label}</Link>
        </p>
        <p className="meta">
          {post.postCode !== null && <>Code: {post.postCode} · </>}
          Format: {POST_FORMAT_LABELS[post.effectiveFormat]}
        </p>
        {post.approvalState !== 'not_needed' && (
          <p className="post-approval">
            <ApprovalChip state={post.approvalState} />
          </p>
        )}
        <ul className="plain-list post-variants">
          {post.variants.map((variant) => {
            const instant = variant.publishedAt ?? variant.scheduledAt ?? variant.plannedAt;
            return (
              <li key={variant.id}>
                <span className="variant-line">
                  <StatusChip status={variant.status} />
                  <span className="variant-account">
                    {formatAccountWithPlatform(variant.platform, variant.handle)}
                  </span>
                  <span className="variant-time">
                    {instant === null ? '' : formatInZone(instant, workspace.timezone)}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </li>
  );
}

function platformList(preview: CampaignDeletionPreviewDto): string {
  return preview.publishedOn
    .map((item) => `${PLATFORM_RULES[item.platform].label} (${item.accounts})`)
    .join(', ');
}

type Choosing = 'none' | 'with-posts' | 'keep-posts';

function DeleteCampaign({
  campaign,
  listPath,
  onChanged,
}: {
  readonly campaign: CampaignDetailDto;
  readonly listPath: string;
  readonly onChanged: () => void;
}) {
  const navigate = useNavigate();
  const [choosing, setChoosing] = useState<Choosing>('none');
  const [result, setResult] = useState<DeleteCampaignResponse | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const withButton = useRef<HTMLButtonElement | null>(null);
  const keepButton = useRef<HTMLButtonElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const previous = useRef<Choosing>('none');
  /** What the last delete answered, read after it finishes (state would be one render behind). */
  const outcome = useRef<DeleteCampaignResponse | undefined>(undefined);
  const { deletion } = campaign;
  const gone = result?.campaignDeleted === true;

  useEffect(() => {
    if (previous.current === choosing) return;
    if (choosing !== 'none') cancel.current?.focus();
    else if (previous.current === 'with-posts') withButton.current?.focus();
    else keepButton.current?.focus();
    previous.current = choosing;
  }, [choosing]);

  async function keepPosts(): Promise<void> {
    setPending(true);
    setProblem(undefined);
    try {
      await deleteCampaignKeepingPosts(campaign.id);
      void navigate(listPath);
    } catch (error) {
      setProblem(toApiError(error).message);
      setPending(false);
    }
  }

  return (
    <section className="danger-zone" aria-labelledby="delete-campaign-heading">
      <p className="danger-zone-label">Danger area</p>
      <h2 id="delete-campaign-heading">Delete campaign</h2>
      <p>
        This campaign has {deletion.posts} {deletion.posts === 1 ? 'post' : 'posts'}.{' '}
        {deletion.publishedPosts === 0
          ? 'None has been published.'
          : `${deletion.publishedPosts} ${
              deletion.publishedPosts === 1 ? 'has' : 'have'
            } been published${
              deletion.publishedOn.length > 0 ? `, on ${platformList(deletion)}` : ''
            }.`}
      </p>

      {!gone && (
        <>
          <h3>Delete campaign but keep its posts</h3>
          <p>
            Removes the campaign only. Its posts stay, with their captions and schedules, and belong
            to no campaign.
          </p>
          {choosing === 'keep-posts' ? (
            <ConfirmAction
              groupLabel="Confirm deleting the campaign and keeping its posts"
              question={`Delete the campaign "${campaign.name}" and keep its ${deletion.posts} ${
                deletion.posts === 1 ? 'post' : 'posts'
              }?`}
              confirmLabel="Delete campaign, keep posts"
              pending={pending}
              cancelRef={cancel}
              onConfirm={() => void keepPosts()}
              onCancel={() => setChoosing('none')}
            />
          ) : (
            <button
              type="button"
              className="danger"
              ref={keepButton}
              disabled={choosing !== 'none'}
              onClick={() => setChoosing('keep-posts')}
            >
              Delete campaign but keep its posts
            </button>
          )}

          <h3>Delete campaign and all its posts</h3>
          <p>
            Deletes every post in the campaign, from the platforms first where the app can, then
            from this app, and then the campaign. This cannot be undone. A post that cannot be
            deleted is kept, and then the campaign is kept with it.
          </p>
          {choosing === 'with-posts' ? (
            <ConfirmDelete
              groupLabel="Confirm deleting the campaign and all its posts"
              question={`Delete the campaign "${campaign.name}" and all ${deletion.posts} of its ${
                deletion.posts === 1 ? 'post' : 'posts'
              }? This cannot be undone.`}
              requireWord={campaign.name}
              wordHint="Type the name exactly as shown, with the same capitals."
              confirmLabel="Delete campaign and all its posts"
              cancelRef={cancel}
              remove={async () => {
                const answer = await deleteCampaignWithPosts(campaign.id, campaign.name);
                outcome.current = answer;
                setResult(answer);
              }}
              onCancel={() => setChoosing('none')}
              onDeleted={() => {
                setChoosing('none');
                // A campaign that is gone cannot be read again. One that was kept shows what is left.
                if (outcome.current?.campaignDeleted !== true) onChanged();
              }}
            />
          ) : (
            <button
              type="button"
              className="danger"
              ref={withButton}
              disabled={choosing !== 'none'}
              onClick={() => setChoosing('with-posts')}
            >
              Delete campaign and all its posts…
            </button>
          )}
        </>
      )}

      {problem !== undefined && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}
      {result !== undefined && <DeleteResult result={result} listPath={listPath} />}
    </section>
  );
}

function DeleteResult({
  result,
  listPath,
}: {
  readonly result: DeleteCampaignResponse;
  readonly listPath: string;
}) {
  const deleted = result.results.filter((item) => item.outcome === 'deleted');
  const kept = result.results.filter((item) => item.outcome === 'kept');
  return (
    <div role="status">
      <h3>Result</h3>
      {result.campaignDeleted ? (
        <p>
          The campaign and all {deleted.length} of its {deleted.length === 1 ? 'post' : 'posts'}{' '}
          were deleted. <Link to={listPath}>Back to campaigns</Link>
        </p>
      ) : (
        <p>
          The campaign was kept, because {kept.length}{' '}
          {kept.length === 1 ? 'post was' : 'posts were'} not deleted. {deleted.length}{' '}
          {deleted.length === 1 ? 'post was' : 'posts were'} deleted.
        </p>
      )}
      {kept.length > 0 && (
        <>
          <p>Not deleted:</p>
          <ul>
            {kept.map((item) => (
              <li key={item.postId}>
                {item.title === '' ? UNTITLED_POST : item.title}
                {item.postCode !== null && ` (${item.postCode})`}: {item.message}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
