import { and, eq } from 'drizzle-orm';
import { inList } from '../db/in-list.js';
import {
  IMPORT_CONTEXT_RECENT_DAYS,
  addDays,
  plannedDateOf,
  plannedSlotOf,
  utcToZonedDate,
} from '@sp/contracts';
import type {
  ImportContextBrand,
  ImportContextDto,
  ImportContextItem,
  Platform,
  PlanCalendar,
} from '@sp/contracts';
import type { Database } from '../db/index.js';
import { schema } from '../db/index.js';
import { brandsOf } from './matching.js';
import { campaignStates } from '../campaigns/service.js';

const {
  campaigns,
  campaignSuggestions,
  drafts,
  externalPosts,
  posts,
  publicationVariants,
  socialAccounts,
  scheduleSettings,
} = schema;

/** The date a planned slot falls on, or null when there is no slot or no week 1 to count from. */
function plannedOn(
  slot: ReturnType<typeof plannedSlotOf>,
  calendar: PlanCalendar | undefined,
): string | null {
  if (slot === null) return null;
  if (slot.kind === 'date') return slot.date;
  return calendar === undefined ? null : plannedDateOf(slot, calendar);
}

/**
 * What the generator needs to write a draft that fits: for each brand its accounts, the
 * campaigns still open, the pillars in use, what was made or planned lately, and every code in
 * use. It holds nothing secret, and nothing about another organisation.
 *
 * "Recent" is an item created in the last 28 days, or planned for a date no earlier than 28 days
 * ago (so anything planned for the future too). A campaign whose dates have passed is finished
 * and left out.
 */
export function readImportContext(
  db: Database,
  organisationId: string,
  now: Date,
): ImportContextDto {
  const entries = brandsOf(db, organisationId);
  const workspaceIds = [...new Set(entries.map((entry) => entry.workspace.id))];
  const brandIds = entries.map((entry) => entry.brand.id);
  if (brandIds.length === 0) return { ventures: [], brands: [] };

  const settings = new Map<string, PlanCalendar>(
    db
      .select()
      .from(scheduleSettings)
      .where(inList(scheduleSettings.workspaceId, workspaceIds))
      .all()
      .map((row) => [
        row.workspaceId,
        { week1Start: row.week1Start, breakStart: row.breakStart, breakWeeks: row.breakWeeks },
      ]),
  );
  const accounts = db
    .select()
    .from(socialAccounts)
    .where(inList(socialAccounts.brandId, brandIds))
    .orderBy(socialAccounts.platform, socialAccounts.handle)
    .all();
  const campaignRows = db
    .select()
    .from(campaigns)
    .where(inList(campaigns.brandId, brandIds))
    .orderBy(campaigns.name)
    .all();
  const campaignNames = new Map(campaignRows.map((campaign) => [campaign.id, campaign.name]));
  const statuses = campaignStates(db, campaignRows, now);
  const postRows = db.select().from(posts).where(inList(posts.brandId, brandIds)).all();
  const variantRows =
    postRows.length === 0
      ? []
      : db
          .select({
            postId: publicationVariants.postId,
            platform: socialAccounts.platform,
          })
          .from(publicationVariants)
          .innerJoin(socialAccounts, eq(socialAccounts.id, publicationVariants.socialAccountId))
          .where(
            inList(
              publicationVariants.postId,
              postRows.map((post) => post.id),
            ),
          )
          .all();
  const draftRows = db
    .select()
    .from(drafts)
    .where(and(eq(drafts.organisationId, organisationId), inList(drafts.brandId, brandIds)))
    .all();

  const externalRows = db
    .select()
    .from(externalPosts)
    .where(
      and(
        eq(externalPosts.organisationId, organisationId),
        inList(externalPosts.brandId, brandIds),
      ),
    )
    .all();

  const suggestionRows = db
    .select()
    .from(campaignSuggestions)
    .where(
      and(
        eq(campaignSuggestions.organisationId, organisationId),
        inList(campaignSuggestions.state, ['suggested', 'dismissed']),
      ),
    )
    .orderBy(campaignSuggestions.name)
    .all();

  const since = new Date(now.getTime() - IMPORT_CONTEXT_RECENT_DAYS * 86_400_000);
  const brandsOut: ImportContextBrand[] = entries.map(({ brand, workspace }) => {
    const calendar = settings.get(workspace.id);
    const today = utcToZonedDate(now, workspace.timezone);
    const earliest = addDays(today, -IMPORT_CONTEXT_RECENT_DAYS);
    const brandPosts = postRows.filter((post) => post.brandId === brand.id);
    const brandDrafts = draftRows.filter((draft) => draft.brandId === brand.id);
    const brandExternal = externalRows.filter((row) => row.brandId === brand.id);

    const items: ImportContextItem[] = [];
    for (const post of brandPosts) {
      const plannedDate = plannedOn(plannedSlotOf(post), calendar);
      if (post.createdAt < since && (plannedDate === null || plannedDate < earliest)) continue;
      const platforms = [
        ...new Set(
          variantRows.filter((variant) => variant.postId === post.id).map((v) => v.platform),
        ),
      ];
      items.push({
        code: post.postCode ?? post.importRef,
        title: post.title,
        pillar: post.pillar,
        format: post.format,
        campaign: post.campaignId === null ? null : (campaignNames.get(post.campaignId) ?? null),
        platforms,
        plannedDate,
        kind: 'post',
        state: post.approvalState,
        postKind: post.kind,
        trendSound: post.trendSound,
        trendUseBy: post.trendUseBy,
        buildOn: 'any',
      });
    }
    for (const draft of brandDrafts) {
      const plannedDate = plannedOn(plannedSlotOf(draft), calendar);
      if (draft.createdAt < since && (plannedDate === null || plannedDate < earliest)) continue;
      items.push({
        code: draft.key,
        title: draft.title,
        pillar: draft.pillar,
        format: draft.format,
        campaign: draft.campaignId === null ? null : (campaignNames.get(draft.campaignId) ?? null),
        platforms: [draft.platform, ...draft.alsoPostTo],
        plannedDate,
        kind: 'draft',
        state: draft.state,
        postKind: draft.kind,
        trendSound: draft.trendSound,
        trendUseBy: draft.trendUseBy,
        buildOn: draft.buildOn,
      });
    }
    for (const external of brandExternal) {
      // With a date, that date decides. Without one, only when it was recorded lately.
      const plannedDate = external.plannedDate;
      if (plannedDate === null ? external.createdAt < since : plannedDate < earliest) continue;
      items.push({
        code: external.key,
        title: external.title,
        pillar: external.pillar,
        format: external.format,
        campaign:
          external.campaignId === null ? null : (campaignNames.get(external.campaignId) ?? null),
        platforms: external.platforms,
        plannedDate,
        kind: 'external',
        state: 'external',
        postKind: 'standard',
        trendSound: null,
        trendUseBy: null,
        buildOn: 'any',
      });
    }
    // Planned later first would hide what was done lately: order by date, undated last.
    items.sort(
      (a, b) =>
        (a.plannedDate ?? '9999-99-99').localeCompare(b.plannedDate ?? '9999-99-99') ||
        (a.code ?? '').localeCompare(b.code ?? ''),
    );

    const codes = new Set<string>();
    for (const post of brandPosts) {
      if (post.postCode !== null) codes.add(post.postCode);
      if (post.importRef !== null) codes.add(post.importRef);
    }
    for (const draft of brandDrafts) codes.add(draft.key);
    for (const external of brandExternal) codes.add(external.key);
    const pillars = new Set<string>();
    for (const row of [...brandPosts, ...brandDrafts, ...brandExternal]) {
      if (row.pillar !== '') pillars.add(row.pillar);
    }

    return {
      id: brand.id,
      name: brand.name,
      venture: workspace.name,
      ventureId: workspace.id,
      timezone: workspace.timezone,
      accounts: accounts
        .filter((account) => account.brandId === brand.id)
        .map((account) => ({
          platform: account.platform as Platform,
          name: account.handle,
        })),
      campaigns: campaignRows
        .filter((campaign) => campaign.brandId === brand.id)
        .map((campaign) => ({
          campaign,
          status: statuses.get(campaign.id)?.state.status ?? campaign.status,
        }))
        .filter(({ status }) => status !== 'finished')
        .map(({ campaign, status }) => ({
          name: campaign.name,
          stage: campaign.stage,
          type: campaign.type,
          status,
          startDate: campaign.startDate,
          endDate: campaign.endDate,
          goal: campaign.goal,
          audience: campaign.audience,
          callToAction: campaign.callToAction,
          watchFor: campaign.watchFor,
        })),
      campaignSuggestions: suggestionRows
        .filter((suggestion) => suggestion.brandId === brand.id)
        .map((suggestion) => ({
          key: suggestion.key,
          name: suggestion.name,
          state: suggestion.state === 'dismissed' ? ('dismissed' as const) : ('suggested' as const),
        })),
      pillars: [...pillars].sort((a, b) => a.localeCompare(b)),
      recent: items,
      codes: [...codes].sort((a, b) => a.localeCompare(b)),
    };
  });

  return {
    ventures: workspaceIds.map((id) => {
      const workspace = entries.find((entry) => entry.workspace.id === id)?.workspace;
      return {
        id,
        name: workspace?.name ?? '',
        timezone: workspace?.timezone ?? '',
        scheduleWeek1Start: settings.get(id)?.week1Start ?? null,
      };
    }),
    brands: brandsOut,
  };
}
