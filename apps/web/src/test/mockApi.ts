import { vi } from 'vitest';
import { accountPublishMode, variantRemoval } from '@sp/contracts';
import { DEFAULT_POSTING_TIMES } from '@sp/contracts';
import type {
  AccountListItemDto,
  ApprovalItemDto,
  AttentionDto,
  BrandDto,
  CalendarEntryDto,
  CampaignDetailDto,
  CampaignDto,
  DraftDto,
  ScheduleSettingsDto,
  MediaAssetDto,
  PlanDto,
  PlanRowDto,
  PostDto,
  PostListItemDto,
  ReadyToPostItemDto,
  RecommendedTimesDto,
  SearchResultsDto,
  SessionDto,
  SocialAccountDto,
  VariantDto,
  WorkspaceDto,
} from '@sp/contracts';

export interface RecordedCall {
  readonly method: string;
  readonly path: string;
  /** The parsed JSON body. Undefined for requests with no body or a binary one. */
  readonly body: unknown;
  /** The headers the app set, as it spelt them. */
  readonly headers: Readonly<Record<string, string>>;
  /** The body of an upload. */
  readonly blob: Blob | undefined;
}

type Reply = {
  status: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
};
type Handler = (call: RecordedCall) => Reply | Promise<Reply>;

/**
 * What every signed-in page asks for in the background: the list of ventures and what needs
 * attention. A test that does not give them gets the ventures it did describe one by one
 * (`GET /workspaces/<id>`) and nothing needing attention.
 */
function defaultRoutes(given: Readonly<Record<string, Reply | Handler>>): Record<string, Reply> {
  const ventures: unknown[] = [];
  for (const [key, route] of Object.entries(given)) {
    if (!/^GET \/workspaces\/[^/?]+$/.test(key) || typeof route === 'function') continue;
    const body = route.body;
    if (route.status === 200 && typeof body === 'object' && body !== null && 'workspace' in body) {
      ventures.push(body.workspace);
    }
  }
  return {
    'GET /workspaces': { status: 200, body: { workspaces: ventures } },
    'GET /attention': { status: 200, body: attentionDto() },
    'GET /drafts': { status: 200, body: { drafts: [] } },
    'GET /account-tests': { status: 200, body: { tests: [] } },
    'GET /campaign-suggestions': { status: 200, body: { suggestions: [] } },
  };
}

/**
 * Replaces `fetch` with a router keyed by "METHOD /path" (without the /api/v1 prefix).
 * Unmatched requests fail the test loudly.
 */
export function mockApi(given: Readonly<Record<string, Reply | Handler>>) {
  const routes = { ...defaultRoutes(given), ...given };
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.replace(/^\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    const call: RecordedCall = {
      method,
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      headers: { ...(init?.headers as Record<string, string> | undefined) },
      blob: init?.body instanceof Blob ? init.body : undefined,
    };
    calls.push(call);
    // A route written without a query string matches the path whatever its query.
    const route = routes[`${method} ${path}`] ?? routes[`${method} ${path.split('?')[0] ?? path}`];
    if (route === undefined) throw new Error(`Unexpected request: ${method} ${path}`);
    const reply = typeof route === 'function' ? await route(call) : route;
    if (reply.status === 204) return new Response(null, { status: 204 });
    const text = reply.text ?? JSON.stringify(reply.body ?? {});
    return new Response(text, {
      status: reply.status,
      ...(reply.headers === undefined ? {} : { headers: reply.headers }),
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

export function errorReply(status: number, code: string, message: string, fields?: unknown) {
  return {
    status,
    body: { error: { code, message, ...(fields !== undefined ? { fields } : {}) } },
  };
}

export function sessionDto(role: 'owner' | 'admin' | 'member' = 'owner'): SessionDto {
  return {
    user: { id: 'u1', email: 'sam@example.com', name: 'Sam Example' },
    organisations: [{ id: 'o1', name: 'Wellyboot Studios', slug: 'wellyboot', role }],
  };
}

export function workspaceDto(overrides: Partial<WorkspaceDto> = {}): WorkspaceDto {
  return {
    id: 'w1',
    organisationId: 'o1',
    name: 'Main workspace',
    slug: 'main-workspace',
    description: 'Everything for the main site.',
    timezone: 'Europe/London',
    status: 'active',
    colour: null,
    canManage: true,
    ...overrides,
  };
}

export function brandDto(overrides: Partial<BrandDto> = {}): BrandDto {
  return {
    id: 'b1',
    workspaceId: 'w1',
    name: 'Alpha',
    slug: 'alpha',
    description: '',
    ...overrides,
  };
}

/** The default mode of an account that is not linked to Meta. Pass `publishMode` to say otherwise. */
export function accountDto(overrides: Partial<SocialAccountDto> = {}): SocialAccountDto {
  return {
    publishMode: accountPublishMode(overrides.platform ?? 'instagram', false),
    id: 'a1',
    workspaceId: 'w1',
    brandId: 'b1',
    brandName: 'Alpha',
    platform: 'instagram',
    handle: 'alpha_ig',
    displayName: '',
    profileUrl: null,
    connectionStatus: 'not_connected',
    connectionExpiresAt: null,
    discordWebhook: null,
    tiktok: null,
    youtube: null,
    linkedin: null,
    postiz: null,
    appDeletion: 'app',
    lastTest: null,
    ...overrides,
  };
}

export function mediaDto(overrides: Partial<MediaAssetDto> = {}): MediaAssetDto {
  return {
    id: '5b1d2c3e-1111-4222-8333-444455556666',
    workspaceId: 'w1',
    filename: 'photo.png',
    url: '/media/photo.jpg',
    fileSize: 1000,
    width: 1080,
    height: 1350,
    ...overrides,
  };
}

export function variantDto(overrides: Partial<VariantDto> = {}): VariantDto {
  const platform = overrides.platform ?? 'instagram';
  const publishMode = overrides.publishMode ?? accountPublishMode(platform, false);
  return {
    publishMode,
    removal: variantRemoval(platform, publishMode, overrides.externalPostId ?? null),
    id: 'v1',
    socialAccountId: '9a1d2c3e-1111-4222-8333-444455556601',
    platform: 'instagram',
    handle: 'alpha_ig',
    caption: '',
    status: 'draft',
    scheduledAt: null,
    plannedAt: null,
    plannedAtSource: null,
    publishedAt: null,
    deletedAt: null,
    externalPostId: null,
    externalUrl: null,
    failureReason: null,
    failureKind: null,
    tiktok: null,
    handledOutside: false,
    youtube: null,
    publishNote: null,
    ...overrides,
  };
}

export function calendarEntryDto(overrides: Partial<CalendarEntryDto> = {}): CalendarEntryDto {
  return {
    variantId: 'v1',
    postId: 'p1',
    workspaceId: 'w1',
    workspaceName: 'Main workspace',
    brandId: '7c1d2c3e-1111-4222-8333-444455556601',
    brandName: 'Alpha',
    platform: 'instagram',
    handle: 'alpha_ig',
    title: 'Launch post',
    captionPreview: '',
    status: 'scheduled',
    at: '2026-12-14T09:30:00.000Z',
    imageUrl: null,
    imageCount: 0,
    hasVideo: false,
    campaignName: null,
    postCode: null,
    format: 'text',
    approvalState: 'not_needed',
    handledOutside: false,
    ...overrides,
  };
}

export function postDto(overrides: Partial<PostDto> = {}): PostDto {
  return {
    id: 'p1',
    workspaceId: 'w1',
    brandId: '7c1d2c3e-1111-4222-8333-444455556601',
    brandName: 'Alpha',
    title: '',
    media: [],
    video: null,
    variants: [variantDto()],
    campaignId: null,
    campaignName: null,
    postCode: null,
    pillar: '',
    format: null,
    effectiveFormat: 'text',
    checkNotes: '',
    link: null,
    plannedWeek: null,
    plannedWeekday: null,
    plannedDate: null,
    plannedOn: null,
    approvalState: 'not_needed',
    approvalDecidedByName: null,
    approvalDecidedAt: null,
    approvalNote: null,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function readyItemDto(overrides: Partial<ReadyToPostItemDto> = {}): ReadyToPostItemDto {
  return {
    variantId: 'v1',
    postId: 'p1',
    workspaceId: 'w1',
    workspaceName: 'Main workspace',
    workspaceTimezone: 'Europe/London',
    brandId: '7c1d2c3e-1111-4222-8333-444455556601',
    brandName: 'Alpha',
    platform: 'x',
    handle: 'alpha_x',
    profileUrl: null,
    title: 'Launch post',
    postCode: null,
    postFormat: 'text',
    caption: 'Launch day & a #tag',
    scheduledAt: '2026-12-14T09:30:00.000Z',
    image: { url: '/media/photo.jpg', filename: 'summer photo.png', width: 1080, height: 1350 },
    images: [{ url: '/media/photo.jpg', filename: 'summer photo.png', width: 1080, height: 1350 }],
    video: null,
    ...overrides,
  };
}

export function campaignDto(overrides: Partial<CampaignDto> = {}): CampaignDto {
  const startDate = 'startDate' in overrides ? (overrides.startDate ?? null) : '2099-03-01';
  const endDate = 'endDate' in overrides ? (overrides.endDate ?? null) : '2099-03-21';
  const own = startDate !== null && endDate !== null;
  return {
    periodSource: own ? 'set' : 'none',
    period: own ? { startDate, endDate } : null,
    stillToGo: 0,
    id: 'c1',
    workspaceId: 'w1',
    brandId: '7c1d2c3e-1111-4222-8333-444455556601',
    brandName: 'Alpha',
    name: 'Spring launch',
    stage: null,
    type: '',
    status: 'planned',
    statusSource: 'dates',
    paused: false,
    startDate: '2099-03-01',
    endDate: '2099-03-21',
    pacing: 'even',
    goal: '',
    audience: '',
    callToAction: '',
    watchFor: '',
    counts: { total: 0, awaitingApproval: 0, scheduled: 0, published: 0 },
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function campaignDetailDto(overrides: Partial<CampaignDetailDto> = {}): CampaignDetailDto {
  return {
    ...campaignDto(),
    posts: [],
    deletion: { posts: 0, publishedPosts: 0, publishedOn: [] },
    ...overrides,
  };
}

export function scheduleSettingsDto(
  overrides: Partial<ScheduleSettingsDto> = {},
): ScheduleSettingsDto {
  return {
    workspaceId: 'w1',
    week1Start: '2099-01-05',
    breakStart: null,
    breakWeeks: 0,
    times: DEFAULT_POSTING_TIMES,
    timesSource: 'saved',
    saved: true,
    ...overrides,
  };
}

/** A post waiting for approval, as the approval page receives it. */
export function approvalItemDto(
  overrides: Partial<Omit<ApprovalItemDto, 'post'>> & { post?: Partial<PostDto> } = {},
): ApprovalItemDto {
  const { post, ...rest } = overrides;
  return {
    post: postDto({
      approvalState: 'awaiting_approval',
      title: 'Launch post',
      plannedOn: '2099-01-06',
      variants: [
        variantDto({
          id: 'v1',
          status: 'draft',
          caption: 'Launch day',
          plannedAt: '2099-01-06T09:00:00.000Z',
          plannedAtSource: 'calculated',
        }),
      ],
      ...post,
    }),
    workspaceName: 'Main workspace',
    workspaceTimezone: 'Europe/London',
    canManage: true,
    ...rest,
  };
}

export function attentionDto(overrides: Partial<AttentionDto> = {}): AttentionDto {
  return {
    counts: {
      failed: 0,
      unknownResult: 0,
      accountsNeedingReconnection: 0,
      readyToPost: 0,
      awaitingApproval: 0,
      testPostsLeftLive: 0,
    },
    failed: [],
    unknownResult: [],
    accountsNeedingReconnection: [],
    testPostsLeftLive: [],
    oldestReadyToPostAt: null,
    linkedinLoginEndsAt: null,
    ...overrides,
  };
}

/** A reply for `GET /attention` with these counts and nothing listed. */
export function attentionReply(counts: Partial<AttentionDto['counts']>) {
  const base = attentionDto();
  return {
    status: 200,
    body: attentionDto({ counts: { ...base.counts, ...counts } }),
  };
}

export function searchResultsDto(overrides: Partial<SearchResultsDto> = {}): SearchResultsDto {
  return { posts: [], campaigns: [], accounts: [], ...overrides };
}

/** A post as the all-ventures list gives it: the post with its venture's name and time zone. */
export function postListItemDto(overrides: Partial<PostListItemDto> = {}): PostListItemDto {
  return {
    ...postDto(),
    workspaceName: 'Main workspace',
    workspaceTimezone: 'Europe/London',
    ...overrides,
  };
}

/** A post as the all-ventures list gives it, from a post the test already has. */
export function listItem(post: PostDto): PostListItemDto {
  return { ...post, workspaceName: 'Main workspace', workspaceTimezone: 'Europe/London' };
}

/** An account as the all-ventures list gives it. */
export function accountListItemDto(
  overrides: Partial<AccountListItemDto> = {},
): AccountListItemDto {
  return { ...accountDto(), workspaceName: 'Main workspace', ...overrides };
}

/** One row of a plan: a held post's LinkedIn account with a proposed time. */
export function planRowDto(overrides: Partial<PlanRowDto> = {}): PlanRowDto {
  return {
    postId: 'p1',
    postTitle: 'Launch post',
    postCode: null,
    variantId: 'v1',
    socialAccountId: '9a1d2c3e-1111-4222-8333-444455556601',
    platform: 'linkedin',
    accountLabel: 'alpha-li',
    approvalState: 'awaiting_approval',
    onAccept: 'set_planned_time',
    currentAt: null,
    currentSource: null,
    proposedAt: '2099-03-03T12:00:00.000Z',
    reason: 'Tuesday 3 March 12:00: recommended window for LinkedIn',
    alternatives: [],
    inWindow: true,
    phase: null,
    conflicts: [],
    changed: true,
    ...overrides,
  };
}

export function planDto(overrides: Partial<PlanDto> = {}): PlanDto {
  return {
    rows: [planRowDto()],
    timeZone: 'Europe/London',
    leftAlone: { manual: 0, scheduled: 0, published: 0 },
    ...overrides,
  };
}

export function recommendedTimesDto(
  overrides: Partial<RecommendedTimesDto> = {},
): RecommendedTimesDto {
  return {
    accounts: [
      {
        socialAccountId: '9a1d2c3e-1111-4222-8333-444455556601',
        platform: 'instagram',
        slots: [
          {
            at: '2099-03-03T12:00:00.000Z',
            reason: 'Tuesday 3 March 12:00: recommended window for Facebook and Instagram',
            inWindow: true,
            warnings: [],
          },
        ],
        noFit: null,
      },
    ],
    period: { startDate: '2099-03-01', endDate: '2099-03-21' },
    ...overrides,
  };
}

export function draftDto(overrides: Partial<DraftDto> = {}): DraftDto {
  return {
    id: 'd1',
    key: 'AL-001',
    state: 'queued',
    revision: 1,
    workspaceId: 'w1',
    workspaceName: 'Main workspace',
    brandId: '7c1d2c3e-1111-4222-8333-444455556601',
    brandName: 'Alpha',
    title: 'Move-in day checklist',
    format: 'card',
    platform: 'linkedin',
    alsoPostTo: [],
    campaignId: null,
    campaignName: null,
    pillar: 'Education',
    content: 'Check the meter reading.\n\nCaption: Your first week, sorted.',
    checkNotes: '',
    link: null,
    plannedWeek: 3,
    plannedWeekday: 2,
    plannedDate: null,
    music: '',
    sources: [],
    kind: 'standard',
    trendSound: null,
    trendUseBy: null,
    buildOn: 'any',
    resultMessages: [],
    rejectedNote: null,
    postId: null,
    postApprovalState: null,
    claimedBy: null,
    leaseExpiresAt: null,
    createdByKeyName: 'Drafting task',
    canManage: true,
    createdAt: '2026-12-10T09:00:00.000Z',
    updatedAt: '2026-12-10T09:00:00.000Z',
    ...overrides,
  };
}
