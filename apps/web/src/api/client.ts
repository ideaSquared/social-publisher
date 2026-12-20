import { ERROR_CODES, MEDIA_MIME_TYPE } from '@sp/contracts';
import type {
  AccountListItemDto,
  AccountTestDto,
  AccountTestResponse,
  StartAccountTestsRequest,
  StartAccountTestsResponse,
  ApplyPlanRequest,
  ApplyPlanResponse,
  ApprovalFilter,
  AttentionDto,
  ApprovalListDto,
  ApproveManyRequest,
  ApproveManyResponse,
  ApprovePostRequest,
  ApprovePostResponse,
  ApproveCampaignSuggestionRequest,
  ApproveCampaignSuggestionResponse,
  CampaignDetailDto,
  CampaignSuggestionDto,
  CampaignSuggestionState,
  DismissCampaignSuggestionResponse,
  CampaignDto,
  CampaignPlanRequest,
  CreateCampaignRequest,
  CreateImportKeyRequest,
  CreatedImportKeyDto,
  ImportKeyDto,
  DeleteCampaignKeepPostsResponse,
  DeleteCampaignResponse,
  PlanDto,
  RecommendedTimesDto,
  RecommendedTimesRequest,
  RejectPostRequest,
  ScheduleSettingsDto,
  ScheduleSettingsRequest,
  UpdateCampaignRequest,
  SetDiscordWebhookRequest,
  TiktokCreatorInfoDto,
  TiktokStatusDto,
  PostizChannelDto,
  PostizChannelsResponse,
  PostizStatusDto,
  SendToTiktokInboxResponse,
  YoutubeStatusDto,
  LinkedinOverviewDto,
  AssignMetaAccountRequest,
  BulkAccountsRequest,
  BulkAccountsResponse,
  BrandDto,
  CalendarEntryDto,
  CalendarQuery,
  CheckPresenceResponse,
  CreateBrandRequest,
  CreateWorkspaceRequest,
  DraftDto,
  DraftListDto,
  DraftState,
  RejectDraftRequest,
  UpdateDraftRequest,
  UpdateDraftResponse,
  CreateSocialAccountRequest,
  DeletionDecisionRequest,
  DeletionDecisionResponse,
  DeleteFromAccountsResponse,
  DeleteFromPlatformResponse,
  ErrorCode,
  FacebookPageDto,
  InstagramAccountDto,
  LoginRequest,
  MarkDeletedResponse,
  MarkPostedRequest,
  MediaAssetDto,
  MetaOverviewDto,
  PostDto,
  PostListItemDto,
  PostListQuery,
  PublishNowRequest,
  PublishPostNowRequest,
  PublishPostNowResponse,
  PublishingSummaryDto,
  ReadyToPostDto,
  TrendListDto,
  SavePostRequest,
  SearchResultsDto,
  SessionDto,
  SocialAccountDto,
  UpdateBrandRequest,
  UpdateSocialAccountRequest,
  UpdateWorkspaceRequest,
  WorkspaceDto,
  WorkspacePlanRequest,
} from '@sp/contracts';

const API_BASE = '/api/v1';

export interface FieldError {
  readonly path: string;
  readonly message: string;
}

/**
 * Why a request failed before the app's own API gave a normal answer. It is only set for
 * failures that have no API error body, and it never changes `code`.
 *
 * - `network`: the request itself failed, so there was no response at all. This is also what
 *   a browser reports when a redirect to another site (such as a sign-in page) is blocked.
 * - `redirect`: the response came from a redirect, which is what a sign-in page in front of
 *   the app looks like.
 * - `unreadable`: there was a response, but it was not the JSON the API sends.
 */
export type ApiErrorKind = 'network' | 'redirect' | 'unreadable';

/** Thrown for every failed request: HTTP errors, unreadable bodies and network failures. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly fields: readonly FieldError[];
  readonly kind: ApiErrorKind | undefined;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    fields: readonly FieldError[] = [],
    kind?: ApiErrorKind,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.kind = kind;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}

/** Reads an `ErrorBody` without trusting it. Anything unexpected becomes `internal_error`. */
export function parseErrorResponse(status: number, text: string): ApiError {
  const fallbackMessage = `The server returned an unexpected response (status ${status}).`;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new ApiError(status, 'internal_error', fallbackMessage, [], 'unreadable');
  }
  const error = isRecord(body) ? body['error'] : undefined;
  if (!isRecord(error)) {
    return new ApiError(status, 'internal_error', fallbackMessage, [], 'unreadable');
  }
  const message = error['message'];
  const rawFields = error['fields'];
  const fields: FieldError[] = [];
  if (Array.isArray(rawFields)) {
    for (const entry of rawFields as unknown[]) {
      if (isRecord(entry) && typeof entry['path'] === 'string') {
        const fieldMessage = entry['message'];
        fields.push({
          path: entry['path'],
          message: typeof fieldMessage === 'string' ? fieldMessage : 'Not valid.',
        });
      }
    }
  }
  return new ApiError(
    status,
    isErrorCode(error['code']) ? error['code'] : 'internal_error',
    typeof message === 'string' && message !== '' ? message : fallbackMessage,
    fields,
  );
}

/** Converts anything thrown into an `ApiError` so the UI has one shape to handle. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError(0, 'internal_error', 'Something went wrong. Try again.');
}

let unauthenticatedHandler: (() => void) | undefined;

/** Called when a request that needs a session comes back 401. */
export function setUnauthenticatedHandler(handler: (() => void) | undefined): void {
  unauthenticatedHandler = handler;
}

interface RequestOptions {
  /** Sent as JSON. */
  readonly body?: unknown;
  /** Sent as it is (for uploads). Use `headers` to say what it is. */
  readonly blob?: Blob;
  /** Extra headers, added after the defaults. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal | undefined;
  /** For requests where a 401 is an expected answer (login, the first session check). */
  readonly ignoreUnauthenticated?: boolean;
}

/** True for an answer that came from a redirect, or is one. */
function isRedirect(response: Response): boolean {
  return (
    response.redirected ||
    response.type === 'opaqueredirect' ||
    (response.status >= 300 && response.status < 400)
  );
}

async function request(
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = { method, headers, credentials: 'same-origin' };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  } else if (options.blob !== undefined) {
    init.body = options.blob;
  }
  Object.assign(headers, options.headers);
  if (options.signal !== undefined) init.signal = options.signal;

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, init);
  } catch (error) {
    if (options.signal?.aborted === true) throw error;
    throw new ApiError(
      0,
      'internal_error',
      'Could not reach the server. Check your connection and try again.',
      [],
      'network',
    );
  }

  if (!response.ok) {
    const parsed = parseErrorResponse(response.status, await response.text().catch(() => ''));
    const apiError =
      parsed.kind === 'unreadable' && isRedirect(response)
        ? new ApiError(response.status, parsed.code, parsed.message, parsed.fields, 'redirect')
        : parsed;
    if (
      response.status === 401 &&
      options.ignoreUnauthenticated !== true &&
      apiError.code !== 'invalid_credentials'
    ) {
      unauthenticatedHandler?.();
    }
    throw apiError;
  }

  if (response.status === 204) return undefined;
  try {
    return await response.json();
  } catch {
    throw new ApiError(
      response.status,
      'internal_error',
      'The server returned a response that could not be read.',
      [],
      response.redirected ? 'redirect' : 'unreadable',
    );
  }
}

/** Picks one property out of a response body, failing clearly when it is missing. */
function pick<T>(body: unknown, key: string): T {
  if (isRecord(body) && key in body) return body[key] as T;
  throw new ApiError(
    200,
    'internal_error',
    'The server returned an unexpected response.',
    [],
    'unreadable',
  );
}

function id(value: string): string {
  return encodeURIComponent(value);
}

// ---------- Auth ----------

export async function login(body: LoginRequest): Promise<SessionDto> {
  return (await request('POST', '/auth/login', {
    body,
    ignoreUnauthenticated: true,
  })) as SessionDto;
}

export async function logout(): Promise<void> {
  await request('POST', '/auth/logout', { ignoreUnauthenticated: true });
}

export async function getSession(signal?: AbortSignal): Promise<SessionDto> {
  return (await request('GET', '/auth/session', {
    signal,
    ignoreUnauthenticated: true,
  })) as SessionDto;
}

// ---------- Workspaces ----------

export async function listWorkspaces(signal?: AbortSignal): Promise<readonly WorkspaceDto[]> {
  return pick(await request('GET', '/workspaces', { signal }), 'workspaces');
}

export async function createWorkspace(
  organisationId: string,
  body: CreateWorkspaceRequest,
): Promise<WorkspaceDto> {
  const result = await request('POST', `/organisations/${id(organisationId)}/workspaces`, { body });
  return pick(result, 'workspace');
}

export async function getWorkspace(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<WorkspaceDto> {
  return pick(await request('GET', `/workspaces/${id(workspaceId)}`, { signal }), 'workspace');
}

export async function updateWorkspace(
  workspaceId: string,
  body: UpdateWorkspaceRequest,
): Promise<WorkspaceDto> {
  return pick(await request('PATCH', `/workspaces/${id(workspaceId)}`, { body }), 'workspace');
}

// ---------- Brands ----------

export async function listBrands(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<readonly BrandDto[]> {
  return pick(await request('GET', `/workspaces/${id(workspaceId)}/brands`, { signal }), 'brands');
}

export async function createBrand(
  workspaceId: string,
  body: CreateBrandRequest,
): Promise<BrandDto> {
  const result = await request('POST', `/workspaces/${id(workspaceId)}/brands`, { body });
  return pick(result, 'brand');
}

export async function updateBrand(brandId: string, body: UpdateBrandRequest): Promise<BrandDto> {
  return pick(await request('PATCH', `/brands/${id(brandId)}`, { body }), 'brand');
}

export async function deleteBrand(brandId: string): Promise<void> {
  await request('DELETE', `/brands/${id(brandId)}`);
}

// ---------- Social accounts ----------

export async function listAccounts(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<readonly SocialAccountDto[]> {
  return pick(
    await request('GET', `/workspaces/${id(workspaceId)}/accounts`, { signal }),
    'accounts',
  );
}

export async function createAccount(
  brandId: string,
  body: CreateSocialAccountRequest,
): Promise<SocialAccountDto> {
  const result = await request('POST', `/brands/${id(brandId)}/accounts`, { body });
  return pick(result, 'account');
}

/** Checks pasted rows (dry run) or adds them all in one go. */
export async function bulkAccounts(body: BulkAccountsRequest): Promise<BulkAccountsResponse> {
  return (await request('POST', '/accounts/bulk', { body })) as BulkAccountsResponse;
}

/** Changes an account's profile address. An empty address clears it. */
export async function updateAccount(
  accountId: string,
  body: UpdateSocialAccountRequest,
): Promise<SocialAccountDto> {
  return pick(await request('PATCH', `/accounts/${id(accountId)}`, { body }), 'account');
}

export async function deleteAccount(accountId: string): Promise<void> {
  await request('DELETE', `/accounts/${id(accountId)}`);
}

/** Stores or replaces the Discord webhook of an account. The address is never returned. */
export async function setDiscordWebhook(
  accountId: string,
  body: SetDiscordWebhookRequest,
): Promise<SocialAccountDto> {
  return pick(
    await request('PUT', `/accounts/${id(accountId)}/discord-webhook`, { body }),
    'account',
  );
}

/** Removes the Discord webhook, which returns the account to being posted by hand. */
export async function removeDiscordWebhook(accountId: string): Promise<SocialAccountDto> {
  return pick(await request('DELETE', `/accounts/${id(accountId)}/discord-webhook`), 'account');
}

// ---------- Meta connection (Instagram and Facebook) ----------

/** What the server can say about TikTok before any account is asked: whether it can be connected. */
export async function getTiktokStatus(signal?: AbortSignal): Promise<TiktokStatusDto> {
  return (await request('GET', '/tiktok', { signal })) as TiktokStatusDto;
}

/**
 * Where the browser goes to connect one TikTok account. A page load, not a request from the app,
 * because the login leaves the app and comes back to it.
 */
export function tiktokStartUrl(accountId: string): string {
  return `${API_BASE}/oauth/tiktok/start?accountId=${id(accountId)}`;
}

/** What the server can say about YouTube before any account is asked: whether it can be connected. */
export async function getYoutubeStatus(signal?: AbortSignal): Promise<YoutubeStatusDto> {
  return (await request('GET', '/youtube', { signal })) as YoutubeStatusDto;
}

/**
 * Where the browser goes to connect one YouTube account. A page load, not a request from the app,
 * because the login happens on Google's own page and comes back to the accounts page.
 */
export function youtubeStartUrl(accountId: string): string {
  return `${API_BASE}/oauth/youtube/start?accountId=${id(accountId)}`;
}

/** Forgets the account's YouTube login. The account goes back to being posted by hand. */
export async function disconnectYoutube(accountId: string): Promise<SocialAccountDto> {
  return pick(await request('DELETE', `/accounts/${id(accountId)}/youtube`), 'account');
}

/** Forgets the account's TikTok login. The account goes back to being posted by hand. */
export async function disconnectTiktok(accountId: string): Promise<SocialAccountDto> {
  return pick(await request('DELETE', `/accounts/${id(accountId)}/tiktok`), 'account');
}

/** What TikTok says about the account now: who it is, who can see a post, its limits. */
export async function getTiktokCreatorInfo(
  accountId: string,
  signal?: AbortSignal,
): Promise<TiktokCreatorInfoDto> {
  return pick(
    await request('GET', `/accounts/${id(accountId)}/tiktok/creator-info`, { signal }),
    'creator',
  );
}

// ---------- Postiz (publishes to TikTok for a linked TikTok account) ----------

/** Whether the server has a Postiz API key. Without one nothing to do with Postiz is offered. */
export async function getPostizStatus(signal?: AbortSignal): Promise<PostizStatusDto> {
  return (await request('GET', '/postiz', { signal })) as PostizStatusDto;
}

/** The TikTok channels connected in Postiz. */
export async function listPostizChannels(signal?: AbortSignal): Promise<PostizChannelDto[]> {
  const body = (await request('GET', '/postiz/channels', { signal })) as PostizChannelsResponse;
  return [...body.channels];
}

/** Links a TikTok account to a Postiz channel: its videos are then published through Postiz. */
export async function linkPostiz(
  accountId: string,
  integrationId: string,
): Promise<SocialAccountDto> {
  return pick(
    await request('PUT', `/accounts/${id(accountId)}/postiz`, { body: { integrationId } }),
    'account',
  );
}

/** Unlinks a TikTok account from Postiz. */
export async function unlinkPostiz(accountId: string): Promise<SocialAccountDto> {
  return pick(await request('DELETE', `/accounts/${id(accountId)}/postiz`), 'account');
}

/** Sends a trend's video to the account's TikTok inbox as a draft, through Postiz. */
export async function sendToTiktokInbox(variantId: string): Promise<SendToTiktokInboxResponse> {
  return (await request('POST', `/variants/${id(variantId)}/send-to-tiktok`, {
    body: {},
  })) as SendToTiktokInboxResponse;
}

// ---------- LinkedIn connection (company and showcase pages) ----------

/**
 * Where the browser goes to start the organisation's LinkedIn login. A page load, not a request
 * from the app, because the login happens on LinkedIn's own page and comes back to the app.
 */
export function linkedinStartUrl(organisationId: string): string {
  return `${API_BASE}/oauth/linkedin/start?organisationId=${id(organisationId)}`;
}

const linkedinBase = (organisationId: string): string =>
  `/organisations/${id(organisationId)}/linkedin`;

/** The organisation's LinkedIn login, its pages, and which LinkedIn account uses each. */
export async function getLinkedinOverview(
  organisationId: string,
  signal?: AbortSignal,
): Promise<LinkedinOverviewDto> {
  return pick(await request('GET', linkedinBase(organisationId), { signal }), 'overview');
}

/** Reads the pages from LinkedIn again, with the stored login. */
export async function refreshLinkedinPages(organisationId: string): Promise<LinkedinOverviewDto> {
  return pick(
    await request('POST', `${linkedinBase(organisationId)}/refresh`, { body: {} }),
    'overview',
  );
}

/** Links a page to a LinkedIn account, or unlinks it (null). */
export async function linkLinkedinPage(
  organisationId: string,
  pageId: string,
  accountId: string | null,
): Promise<LinkedinOverviewDto> {
  return pick(
    await request('PUT', `${linkedinBase(organisationId)}/pages/${id(pageId)}`, {
      body: { accountId },
    }),
    'overview',
  );
}

/** Forgets the LinkedIn login. Every linked account goes back to being posted by hand. */
export async function disconnectLinkedin(organisationId: string): Promise<LinkedinOverviewDto> {
  return pick(await request('DELETE', linkedinBase(organisationId)), 'overview');
}

/**
 * Where the browser goes to start the organisation's Meta login. It is a page load, not a
 * request from the app, because the login leaves the app and comes back to it.
 */
export function metaStartUrl(organisationId: string): string {
  return `${API_BASE}/oauth/meta/start?organisationId=${id(organisationId)}`;
}

// The overview, refresh and disconnect paths kept the name "instagram" when Facebook Pages
// were added. They cover the whole Meta login.
const instagramBase = (organisationId: string): string =>
  `/organisations/${id(organisationId)}/instagram`;

const facebookBase = (organisationId: string): string =>
  `/organisations/${id(organisationId)}/facebook`;

/** The login's state, every Instagram account and Facebook Page Meta returned, with their assignments. */
export async function getMetaOverview(
  organisationId: string,
  signal?: AbortSignal,
): Promise<MetaOverviewDto> {
  return pick(await request('GET', instagramBase(organisationId), { signal }), 'overview');
}

/** Reads the accounts and Pages from Meta again, with the stored login. */
export async function refreshMetaAccounts(organisationId: string): Promise<MetaOverviewDto> {
  return pick(
    await request('POST', `${instagramBase(organisationId)}/refresh`, { body: {} }),
    'overview',
  );
}

/** Deletes the stored login. Accounts keep their assignments. */
export async function disconnectMeta(organisationId: string): Promise<MetaOverviewDto> {
  return pick(await request('DELETE', `${instagramBase(organisationId)}/connection`), 'overview');
}

export async function assignInstagramAccount(
  organisationId: string,
  accountId: string,
  body: AssignMetaAccountRequest,
): Promise<InstagramAccountDto> {
  const path = `${instagramBase(organisationId)}/accounts/${id(accountId)}/assignment`;
  return pick(await request('PUT', path, { body }), 'account');
}

export async function unassignInstagramAccount(
  organisationId: string,
  accountId: string,
): Promise<InstagramAccountDto> {
  const path = `${instagramBase(organisationId)}/accounts/${id(accountId)}/assignment`;
  return pick(await request('DELETE', path), 'account');
}

export async function assignFacebookPage(
  organisationId: string,
  pageId: string,
  body: AssignMetaAccountRequest,
): Promise<FacebookPageDto> {
  const path = `${facebookBase(organisationId)}/pages/${id(pageId)}/assignment`;
  return pick(await request('PUT', path, { body }), 'page');
}

export async function unassignFacebookPage(
  organisationId: string,
  pageId: string,
): Promise<FacebookPageDto> {
  const path = `${facebookBase(organisationId)}/pages/${id(pageId)}/assignment`;
  return pick(await request('DELETE', path), 'page');
}

// ---------- Media ----------

/** Uploads JPEG bytes. The file name is sent encoded in the `X-Filename` header. */
export async function uploadMedia(
  workspaceId: string,
  image: Blob,
  filename: string,
  signal?: AbortSignal,
): Promise<MediaAssetDto> {
  const result = await request('POST', `/workspaces/${id(workspaceId)}/media`, {
    blob: image,
    headers: { 'Content-Type': MEDIA_MIME_TYPE, 'X-Filename': encodeURIComponent(filename) },
    signal,
  });
  return pick(result, 'media');
}

// ---------- Posts ----------

export async function listPosts(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<readonly PostDto[]> {
  return pick(await request('GET', `/workspaces/${id(workspaceId)}/posts`, { signal }), 'posts');
}

export async function createPost(workspaceId: string, body: SavePostRequest): Promise<PostDto> {
  const result = await request('POST', `/workspaces/${id(workspaceId)}/posts`, { body });
  return pick(result, 'post');
}

export async function getPost(postId: string, signal?: AbortSignal): Promise<PostDto> {
  return pick(await request('GET', `/posts/${id(postId)}`, { signal }), 'post');
}

export async function updatePost(postId: string, body: SavePostRequest): Promise<PostDto> {
  return pick(await request('PUT', `/posts/${id(postId)}`, { body }), 'post');
}

export async function deletePost(postId: string): Promise<void> {
  await request('DELETE', `/posts/${id(postId)}`);
}

// ---------- Publishing ----------

/** Sends a saved variant for publishing now. The returned post shows it as scheduled for this moment. */
export async function publishVariantNow(
  variantId: string,
  body: PublishNowRequest,
): Promise<PostDto> {
  return pick(await request('POST', `/variants/${id(variantId)}/publish-now`, { body }), 'post');
}

/** Posts to every account of a saved post that can be posted now, in one request. */
export async function publishPostNow(
  postId: string,
  body: PublishPostNowRequest,
): Promise<PublishPostNowResponse> {
  const result = await request('POST', `/posts/${id(postId)}/publish-now`, { body });
  return { post: pick(result, 'post'), results: pick(result, 'results') };
}

/** Cancels a scheduled variant. */
export async function cancelVariant(variantId: string): Promise<PostDto> {
  return pick(await request('POST', `/variants/${id(variantId)}/cancel`), 'post');
}

/** Posts to be made by hand whose time has come, oldest first. */
export async function getReadyToPost(
  signal?: AbortSignal,
  workspaceId?: string,
): Promise<ReadyToPostDto> {
  const query = workspaceId === undefined ? '' : `?workspaceId=${id(workspaceId)}`;
  const body = await request('GET', `/ready-to-post${query}`, { signal });
  return { items: pick(body, 'items'), count: pick(body, 'count') };
}

/** The trend posts of one venture, or every venture: the Trends page. */
export async function getTrends(signal?: AbortSignal, workspaceId?: string): Promise<TrendListDto> {
  const query = workspaceId === undefined ? '' : `?workspaceId=${id(workspaceId)}`;
  const body = await request('GET', `/trends${query}`, { signal });
  return { items: pick(body, 'items'), openCount: pick(body, 'openCount') };
}

/** Records that a ready-to-post variant, or an account of a trend, has been posted by hand. */
export async function markVariantPosted(
  variantId: string,
  body: MarkPostedRequest,
): Promise<PostDto> {
  return pick(await request('POST', `/variants/${id(variantId)}/mark-posted`, { body }), 'post');
}

/** Puts a variant marked as posted by mistake back on the ready-to-post list. */
export async function undoVariantPosted(variantId: string): Promise<PostDto> {
  return pick(
    await request('POST', `/variants/${id(variantId)}/undo-posted`, { body: {} }),
    'post',
  );
}

/** Asks the platform whether a published post is still there. Changes nothing. */
export async function checkVariantPresence(variantId: string): Promise<CheckPresenceResponse> {
  const result = await request('POST', `/variants/${id(variantId)}/check`, { body: {} });
  return {
    post: pick(result, 'post'),
    presence: pick(result, 'presence'),
    message: pick(result, 'message'),
  };
}

/**
 * Deletes the post from the chosen accounts' platforms (variant IDs), keeping the post. One
 * request. Without `variantIds` every published account is included.
 */
export async function deletePostFromAccounts(
  postId: string,
  variantIds?: readonly string[],
): Promise<DeleteFromAccountsResponse> {
  const result = await request('POST', `/posts/${id(postId)}/delete-from-accounts`, {
    body: variantIds === undefined ? {} : { variantIds },
  });
  return { post: pick(result, 'post'), results: pick(result, 'results') };
}

/** Deletes a published post on its platform. Repeating it is safe. */
export async function deleteVariantFromPlatform(
  variantId: string,
): Promise<DeleteFromPlatformResponse> {
  const result = await request('POST', `/variants/${id(variantId)}/delete-from-platform`, {
    body: {},
  });
  return { post: pick(result, 'post'), outcome: pick(result, 'outcome') };
}

/** Records that a published post has been deleted on its platform. The server checks where it can. */
export async function markVariantDeleted(variantId: string): Promise<MarkDeletedResponse> {
  const result = await request('POST', `/variants/${id(variantId)}/mark-deleted`, { body: {} });
  return { post: pick(result, 'post'), checked: pick(result, 'checked') };
}

/** Counts of variants by publishing state, across every workspace the user can see. */
export async function getPublishingSummary(signal?: AbortSignal): Promise<PublishingSummaryDto> {
  return pick(await request('GET', '/publishing/summary', { signal }), 'summary');
}

// ---------- Calendar ----------

/** The variants with a time in the range, soonest first, across the workspaces the user can see. */
export async function listCalendar(
  query: CalendarQuery,
  signal?: AbortSignal,
): Promise<readonly CalendarEntryDto[]> {
  const params = new URLSearchParams({ from: query.from, to: query.to });
  if (query.workspaceId !== undefined) params.set('workspaceId', query.workspaceId);
  if (query.brandId !== undefined) params.set('brandId', query.brandId);
  return pick(await request('GET', `/calendar?${params.toString()}`, { signal }), 'entries');
}

// ---------- Campaigns ----------

export async function listCampaigns(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<readonly CampaignDto[]> {
  return pick(
    await request('GET', `/workspaces/${id(workspaceId)}/campaigns`, { signal }),
    'campaigns',
  );
}

export async function createCampaign(
  workspaceId: string,
  body: CreateCampaignRequest,
): Promise<CampaignDto> {
  const result = await request('POST', `/workspaces/${id(workspaceId)}/campaigns`, { body });
  return pick(result, 'campaign');
}

export async function getCampaign(
  campaignId: string,
  signal?: AbortSignal,
): Promise<CampaignDetailDto> {
  return pick(await request('GET', `/campaigns/${id(campaignId)}`, { signal }), 'campaign');
}

export async function updateCampaign(
  campaignId: string,
  body: UpdateCampaignRequest,
): Promise<CampaignDto> {
  return pick(await request('PATCH', `/campaigns/${id(campaignId)}`, { body }), 'campaign');
}

/** Campaigns the weekly drafting task has suggested, in every venture the user can see. */
export async function listCampaignSuggestions(
  state: CampaignSuggestionState,
  signal?: AbortSignal,
): Promise<readonly CampaignSuggestionDto[]> {
  return pick(
    await request('GET', `/campaign-suggestions?state=${encodeURIComponent(state)}`, { signal }),
    'suggestions',
  );
}

/** Makes a campaign from a suggestion. The fields sent replace the suggested ones. */
export async function approveCampaignSuggestion(
  suggestionId: string,
  body: ApproveCampaignSuggestionRequest,
): Promise<ApproveCampaignSuggestionResponse> {
  return (await request('POST', `/campaign-suggestions/${id(suggestionId)}/approve`, {
    body,
  })) as ApproveCampaignSuggestionResponse;
}

export async function dismissCampaignSuggestion(
  suggestionId: string,
): Promise<DismissCampaignSuggestionResponse> {
  return (await request(
    'POST',
    `/campaign-suggestions/${id(suggestionId)}/dismiss`,
  )) as DismissCampaignSuggestionResponse;
}

/** Deletes the campaign and, post by post, its posts. A post that cannot be deleted is kept. */
export async function deleteCampaignWithPosts(
  campaignId: string,
  confirmName: string,
): Promise<DeleteCampaignResponse> {
  return (await request('POST', `/campaigns/${id(campaignId)}/delete`, {
    body: { confirmName },
  })) as DeleteCampaignResponse;
}

/** Deletes the campaign only. Its posts stay, outside any campaign. */
export async function deleteCampaignKeepingPosts(
  campaignId: string,
): Promise<DeleteCampaignKeepPostsResponse> {
  return (await request('POST', `/campaigns/${id(campaignId)}/delete-keep-posts`, {
    body: {},
  })) as DeleteCampaignKeepPostsResponse;
}

// ---------- Schedule settings ----------

export async function getScheduleSettings(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<ScheduleSettingsDto> {
  return pick(
    await request('GET', `/workspaces/${id(workspaceId)}/schedule-settings`, { signal }),
    'settings',
  );
}

export async function saveScheduleSettings(
  workspaceId: string,
  body: ScheduleSettingsRequest,
): Promise<ScheduleSettingsDto> {
  return pick(
    await request('PUT', `/workspaces/${id(workspaceId)}/schedule-settings`, { body }),
    'settings',
  );
}

// ---------- Approval ----------

/** Posts that need a decision (or were rejected), in every workspace the user can see. */
export async function listApprovals(
  state: ApprovalFilter,
  signal?: AbortSignal,
): Promise<ApprovalListDto> {
  const result = await request('GET', `/approvals?state=${state}`, { signal });
  return { items: pick(result, 'items') };
}

export async function approvePost(
  postId: string,
  body: ApprovePostRequest,
): Promise<ApprovePostResponse> {
  return (await request('POST', `/posts/${id(postId)}/approve`, { body })) as ApprovePostResponse;
}

export async function rejectPost(postId: string, body: RejectPostRequest): Promise<PostDto> {
  return pick(await request('POST', `/posts/${id(postId)}/reject`, { body }), 'post');
}

export async function reopenPost(postId: string): Promise<PostDto> {
  return pick(await request('POST', `/posts/${id(postId)}/reopen`, { body: {} }), 'post');
}

/** Takes back an approval: the post waits for approval again. Refused once anything has gone out. */
export async function unapprovePost(postId: string): Promise<PostDto> {
  return pick(await request('POST', `/posts/${id(postId)}/unapprove`, { body: {} }), 'post');
}

export async function approveMany(body: ApproveManyRequest): Promise<ApproveManyResponse> {
  return (await request('POST', '/approvals/approve-many', { body })) as ApproveManyResponse;
}

/** Confirms or drops deletions the generator asked for. */
export async function decideDeletions(
  body: DeletionDecisionRequest,
): Promise<DeletionDecisionResponse> {
  return (await request('POST', '/approvals/deletion-requests', {
    body,
  })) as DeletionDecisionResponse;
}

// ---------- Drafts ----------

/** Drafts in every workspace the user can see, newest change first. */
export async function listDrafts(
  query: { readonly state?: DraftState; readonly brandId?: string } = {},
  signal?: AbortSignal,
): Promise<DraftListDto> {
  const params = new URLSearchParams();
  if (query.state !== undefined) params.set('state', query.state);
  if (query.brandId !== undefined) params.set('brandId', query.brandId);
  const text = params.toString();
  const result = await request('GET', `/drafts${text === '' ? '' : `?${text}`}`, { signal });
  return { drafts: pick(result, 'drafts') };
}

export async function updateDraft(
  draftId: string,
  body: UpdateDraftRequest,
): Promise<UpdateDraftResponse> {
  return (await request('PATCH', `/drafts/${id(draftId)}`, { body })) as UpdateDraftResponse;
}

export async function rejectDraft(draftId: string, body: RejectDraftRequest): Promise<DraftDto> {
  return pick(await request('POST', `/drafts/${id(draftId)}/reject`, { body }), 'draft');
}

export async function reopenDraft(draftId: string): Promise<DraftDto> {
  return pick(await request('POST', `/drafts/${id(draftId)}/reopen`, { body: {} }), 'draft');
}

export async function requeueDraft(draftId: string): Promise<DraftDto> {
  return pick(await request('POST', `/drafts/${id(draftId)}/requeue`, { body: {} }), 'draft');
}

export async function deleteDraft(draftId: string): Promise<void> {
  await request('DELETE', `/drafts/${id(draftId)}`);
}

// ---------- Across workspaces: attention, search, lists ----------

/** What needs the person, in every workspace they can see or in one. */
export async function getAttention(
  workspaceId: string | undefined,
  signal?: AbortSignal,
): Promise<AttentionDto> {
  const query = workspaceId === undefined ? '' : `?workspaceId=${id(workspaceId)}`;
  return (await request('GET', `/attention${query}`, { signal })) as AttentionDto;
}

/** Posts, campaigns and accounts whose text contains `text`, in every workspace. */
export async function searchEverything(
  text: string,
  signal?: AbortSignal,
): Promise<SearchResultsDto> {
  const params = new URLSearchParams({ q: text });
  return (await request('GET', `/search?${params.toString()}`, { signal })) as SearchResultsDto;
}

/** Posts in every workspace the user can see, or one, optionally with an account in one state. */
export async function listAllPosts(
  query: PostListQuery,
  signal?: AbortSignal,
): Promise<readonly PostListItemDto[]> {
  const params = new URLSearchParams();
  if (query.workspaceId !== undefined) params.set('workspaceId', query.workspaceId);
  if (query.filter !== undefined) params.set('filter', query.filter);
  if (query.includePast !== undefined) params.set('includePast', query.includePast);
  const text = params.toString();
  return pick(await request('GET', `/posts${text === '' ? '' : `?${text}`}`, { signal }), 'posts');
}

/** How many past posts the list leaves out unless asked, with the posts as `listAllPosts` gives them. */
export async function listAllPostsWithPast(
  query: PostListQuery,
  signal?: AbortSignal,
): Promise<{ readonly posts: readonly PostListItemDto[]; readonly hiddenPast: number }> {
  const params = new URLSearchParams();
  if (query.workspaceId !== undefined) params.set('workspaceId', query.workspaceId);
  if (query.filter !== undefined) params.set('filter', query.filter);
  if (query.includePast !== undefined) params.set('includePast', query.includePast);
  const text = params.toString();
  const body = await request('GET', `/posts${text === '' ? '' : `?${text}`}`, { signal });
  const hidden = isRecord(body) ? body['hiddenPast'] : undefined;
  return { posts: pick(body, 'posts'), hiddenPast: typeof hidden === 'number' ? hidden : 0 };
}

/** Social accounts in every workspace the user can see, or one. */
export async function listAllAccounts(
  workspaceId: string | undefined,
  signal?: AbortSignal,
): Promise<readonly AccountListItemDto[]> {
  const query = workspaceId === undefined ? '' : `?workspaceId=${id(workspaceId)}`;
  return pick(await request('GET', `/accounts${query}`, { signal }), 'accounts');
}

// ---------- Plans and recommended times ----------

/** A preview of the times proposed for a campaign's posts. Nothing is saved. */
export async function previewCampaignPlan(
  campaignId: string,
  body: CampaignPlanRequest,
  signal?: AbortSignal,
): Promise<PlanDto> {
  return (await request('POST', `/campaigns/${id(campaignId)}/plan`, { body, signal })) as PlanDto;
}

/** A preview of the times proposed for every post in the workspace. Nothing is saved. */
export async function previewWorkspacePlan(
  workspaceId: string,
  body: WorkspacePlanRequest,
  signal?: AbortSignal,
): Promise<PlanDto> {
  return (await request('POST', `/workspaces/${id(workspaceId)}/plan`, {
    body,
    signal,
  })) as PlanDto;
}

/** Applies the rows of a plan the owner accepted. Each row succeeds or is refused on its own. */
export async function applyPlan(
  workspaceId: string,
  body: ApplyPlanRequest,
): Promise<ApplyPlanResponse> {
  return (await request('POST', `/workspaces/${id(workspaceId)}/plan/apply`, {
    body,
  })) as ApplyPlanResponse;
}

/** The recommended times for the accounts of a post, saved or not. */
export async function getRecommendedTimes(
  workspaceId: string,
  body: RecommendedTimesRequest,
  signal?: AbortSignal,
): Promise<RecommendedTimesDto> {
  return (await request('POST', `/workspaces/${id(workspaceId)}/recommended-times`, {
    body,
    signal,
  })) as RecommendedTimesDto;
}

// ---------- Import keys ----------

export async function listImportKeys(
  organisationId: string,
  signal?: AbortSignal,
): Promise<readonly ImportKeyDto[]> {
  return pick(
    await request('GET', `/organisations/${id(organisationId)}/import-keys`, { signal }),
    'keys',
  );
}

/** The whole key is in the answer, once. It cannot be read again. */
export async function createImportKey(
  organisationId: string,
  body: CreateImportKeyRequest,
): Promise<CreatedImportKeyDto> {
  return (await request('POST', `/organisations/${id(organisationId)}/import-keys`, {
    body,
  })) as CreatedImportKeyDto;
}

export async function revokeImportKey(keyId: string): Promise<ImportKeyDto> {
  return pick(await request('POST', `/import-keys/${id(keyId)}/revoke`, { body: {} }), 'key');
}

// ---------- Connection tests ("Test this account") ----------

/** The address of the picture a test posts, for the preview in the confirmation. */
export const ACCOUNT_TEST_IMAGE_URL = `${API_BASE}/account-tests/image`;
export const ACCOUNT_TEST_VIDEO_URL = `${API_BASE}/account-tests/video`;

/** Tests that are queued or running, that need dealing with, or that started in the last day. */
export async function listAccountTests(
  workspaceId: string | undefined,
  signal?: AbortSignal,
): Promise<readonly AccountTestDto[]> {
  const query = workspaceId === undefined ? '' : `?workspaceId=${id(workspaceId)}`;
  return pick(await request('GET', `/account-tests${query}`, { signal }), 'tests');
}

/** Queues a test for each account. The server runs them one after another. */
export async function startAccountTests(
  body: StartAccountTestsRequest,
): Promise<StartAccountTestsResponse> {
  return (await request('POST', '/account-tests', { body })) as StartAccountTestsResponse;
}

/** Asks the server to delete a test post again. */
export async function retryTestDelete(testId: string): Promise<AccountTestDto> {
  const result = (await request('POST', `/account-tests/${id(testId)}/retry-delete`, {
    body: {},
  })) as AccountTestResponse;
  return result.test;
}

/** Says the test post was deleted by hand. The server checks where it can. */
export async function resolveAccountTest(testId: string): Promise<AccountTestDto> {
  const result = (await request('POST', `/account-tests/${id(testId)}/resolve`, {
    body: {},
  })) as AccountTestResponse;
  return result.test;
}
