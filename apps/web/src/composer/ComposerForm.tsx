import { restoreFocus } from '../components/focus.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  InvalidLocalTimeError,
  CAROUSEL_MIN_IMAGES,
  PLATFORM_RULES,
  byHandFormatNotice,
  carouselShapeNote,
  formatAccountName,
  formatAccountWithPlatform,
  formatIsByHand,
  formatPlatformAccount,
  isHeldForApproval,
  multiImageByHandNotice,
  videoByHandNotice,
  savePostRequestSchema,
  schedulingProblems,
  utcToZonedInput,
  videoNotes,
  variantPublishMode,
  zonedInputToUtc,
  LOCKED_VARIANT_STATUSES,
  TIKTOK_VIDEO_ONLY_MESSAGE,
  YOUTUBE_VIDEO_ONLY_MESSAGE,
  EMPTY_YOUTUBE_DRAFT,
  YOUTUBE_SETTINGS_MISSING_MESSAGE,
  defaultYoutubeTitle,
  youtubeDraftFromSettings,
  youtubeScheduleProblems,
  youtubeSettingsFromDraft,
  draftFromSettings,
  settingsFromDraft,
  TIKTOK_SETTINGS_MISSING_MESSAGE,
  EMPTY_TIKTOK_DRAFT,
  tiktokScheduleProblems,
  trendSwitchProblem,
} from '@sp/contracts';
import type {
  AccountPublishMode,
  CampaignDto,
  MediaAssetDto,
  PostDto,
  PostFormat,
  PublishNowRequest,
  PublishPostNowAccountDto,
  SavePostRequest,
  SocialAccountDto,
  TiktokCreatorFacts,
  VariantDto,
  VideoAssetDto,
} from '@sp/contracts';
import type { ApiError } from '../api/client.js';
import {
  cancelVariant,
  checkVariantPresence,
  createPost,
  deletePostFromAccounts,
  deleteVariantFromPlatform,
  getPost,
  listCampaigns,
  markVariantDeleted,
  publishPostNow,
  publishVariantNow,
  toApiError,
  undoVariantPosted,
  updatePost,
} from '../api/client.js';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { SelectField, TextField } from '../components/fields.js';
import { DETAILS_ERROR_KEYS, PostDetailsSection } from '../components/PostDetailsSection.js';
import { PostPreview } from '../components/PostPreview.js';
import { RecommendedSlots } from '../components/RecommendedSlots.js';
import { ResultBanner } from '../components/ResultBanner.js';
import type { Banner, BannerRow } from '../components/ResultBanner.js';
import { useWorkspace } from '../components/WorkspaceData.js';
import { UNTITLED_POST } from '../format.js';
import { FORM_KEY, describeIssue, useFormState } from '../forms.js';
import type { FieldErrors } from '../forms.js';
import { useDocumentTitle } from '../hooks.js';
import { detailsFromPost, detailsKey, detailsToRequest } from '../postDetails.js';
import type { PostDetailsState } from '../postDetails.js';
import {
  describeDeleteFromAccounts,
  distinctAccountNames,
  isAwaitingResult,
  isDirty,
  isPostNowResults,
  planPostNow,
  postNowQuestion,
} from '../publishing.js';
import type { FormSnapshot, PostNowPlan } from '../publishing.js';
import { planFieldsOf, slotAccountsOf } from '../recommendedSlotsInput.js';
import { AccountOverrides } from './AccountOverrides.js';
import { AccountPicker } from './AccountPicker.js';
import { DeleteSection } from './DeleteSection.js';
import { ErrorSummary } from './ErrorSummary.js';
import type { SummaryItem } from './ErrorSummary.js';
import { ImageDownloads } from '../components/ImageDownloads.js';
import { VideoDownloads } from '../components/VideoDownloads.js';
import { MediaSection } from './MediaSection.js';
import type { MediaKind } from './MediaSection.js';
import { LINKEDIN_PDF_LINE } from '../pages/ReadyToPostPage.js';
import {
  buildVariantInputs,
  captionCounts,
  captionOf,
  deriveShared,
  isEditable,
  mainAction,
  overridesFor,
  scheduleOf,
} from './model.js';
import type { AccountForm } from './model.js';
import { SharedCaption } from './SharedCaption.js';
import { SharedTime } from './SharedTime.js';
import type { TimeMode } from './SharedTime.js';
import { StatusSection } from './StatusSection.js';
import { TrendSection } from './TrendSection.js';
import { TiktokSection } from './TiktokSection.js';
import { YoutubeSection } from './YoutubeSection.js';
import { summarisePost } from './summary.js';
import { useImageSlots } from './useImageSlots.js';

export { UPLOAD_NOT_REACHED_MESSAGE } from './useImageSlots.js';

/** While the worker should be acting on a variant, ask for the post this often, up to this many times. */
const POLL_INTERVAL_MS = 3000;
const POLL_LIMIT = 20;

function isLocked(variant: VariantDto): boolean {
  return LOCKED_VARIANT_STATUSES.includes(variant.status);
}

/** The "date and time" input value a saved variant starts the form with. */
function scheduleInputOf(variant: VariantDto, timeZone: string, held: boolean): string {
  const shown = held ? variant.plannedAt : variant.scheduledAt;
  // Only a variant that is still scheduled, or ready to be posted by hand, keeps its time in
  // the form. A failed or cancelled one had its time in the past, which could not be saved
  // again as it is. A post waiting for approval shows the time planned for each account.
  if (
    shown === null ||
    (!held && variant.status !== 'scheduled' && variant.status !== 'ready_to_post') ||
    (held && variant.status !== 'draft')
  ) {
    return '';
  }
  return utcToZonedInput(shown, timeZone);
}

interface FormValues {
  readonly accounts: readonly AccountForm[];
  readonly sharedCaption: string;
  readonly sharedSchedule: string;
}

/** The form's accounts, shared caption and shared time, worked out from a saved post. */
function valuesFromPost(
  post: PostDto | undefined,
  timeZone: string,
  modeOf: (variant: VariantDto) => AccountPublishMode,
): FormValues {
  if (post === undefined) return { accounts: [], sharedCaption: '', sharedSchedule: '' };
  const held = isHeldForApproval(post.approvalState);
  const rows = post.variants.map((variant) => ({
    variant,
    saved: { caption: variant.caption, schedule: scheduleInputOf(variant, timeZone, held) },
    fixed: isLocked(variant) || variant.status === 'deleted',
  }));
  const shared = deriveShared(rows.filter((row) => !row.fixed).map((row) => row.saved));
  return {
    sharedCaption: shared.caption,
    sharedSchedule: shared.schedule,
    accounts: rows.map(({ variant, saved, fixed }) => ({
      accountId: variant.socialAccountId,
      platform: variant.platform,
      handle: variant.handle,
      publishMode: modeOf(variant),
      ...(fixed ? { ownCaption: null, ownSchedule: null } : overridesFor(saved, shared)),
      locked: isLocked(variant) ? variant : undefined,
      deleted: variant.status === 'deleted' ? variant : undefined,
      ...(variant.platform === 'tiktok' ? { tiktok: draftFromSettings(variant.tiktok) } : {}),
      ...(variant.platform === 'youtube'
        ? { youtube: youtubeDraftFromSettings(variant.youtube) }
        : {}),
    })),
  };
}

function snapshotOf(
  brandId: string,
  title: string,
  media: readonly MediaAssetDto[],
  video: VideoAssetDto | null,
  accounts: readonly AccountForm[],
  sharedCaption: string,
  sharedSchedule: string,
  details: PostDetailsState,
): FormSnapshot {
  return {
    brandId,
    title,
    mediaIds: media.map((item) => item.id),
    ...(video === null ? {} : { video: `${video.id}:${video.cover?.id ?? ''}` }),
    details: detailsKey(details),
    variants: accounts.map((account) => ({
      accountId: account.accountId,
      caption: captionOf(account, sharedCaption),
      schedule: scheduleOf(account, sharedSchedule),
      ...(account.platform === 'tiktok' ? { tiktok: JSON.stringify(account.tiktok ?? null) } : {}),
      ...(account.platform === 'youtube'
        ? { youtube: JSON.stringify(account.youtube ?? null) }
        : {}),
    })),
  };
}

function knownKeys(count: number): string[] {
  const keys = [
    'title',
    'brandId',
    'mediaAssetId',
    'mediaAssetIds',
    'videoAssetId',
    'coverMediaAssetId',
    'trendSound',
    'trendUseBy',
    ...DETAILS_ERROR_KEYS,
  ];
  for (let index = 0; index < count; index += 1) {
    keys.push(`variants.${index}.caption`, `variants.${index}.scheduledAt`);
  }
  return keys;
}

function labelFor(key: string): string {
  if (key === 'title') return 'Internal title';
  if (key.endsWith('.caption')) return 'Caption';
  return 'This field';
}

const DETAIL_LABELS: Readonly<Record<string, string>> = {
  campaignId: 'Campaign',
  postCode: 'Post code',
  pillar: 'Pillar',
  format: 'Format',
  checkNotes: 'Check before posting',
  link: 'Link',
  plannedWeek: 'Week number',
  plannedWeekday: 'Weekday',
  plannedDate: 'Date',
};

/** The time now, in milliseconds. */
const clock = (): number => Date.now();

let bannerCounter = 0;
const nextId = (): number => {
  bannerCounter += 1;
  return bannerCounter;
};

const success = (
  title: string,
  rest: Partial<Omit<Banner, 'id' | 'kind' | 'title'>> = {},
): Banner => ({
  id: nextId(),
  kind: 'success',
  title,
  ...rest,
});
const failure = (
  title: string,
  rest: Partial<Omit<Banner, 'id' | 'kind' | 'title'>> = {},
): Banner => ({
  id: nextId(),
  kind: 'error',
  title,
  ...rest,
});

/** What "Save and post now" reported, as a banner. Used on this page and on the page a new post goes to. */
function postNowBanner(
  results: readonly PublishPostNowAccountDto[] | undefined,
  problem: string | undefined,
): Banner {
  if (problem !== undefined) return failure(problem);
  const list = results ?? [];
  if (list.length === 0) {
    return success('Post saved.', { lines: ['This post has no accounts, so nothing was posted.'] });
  }
  const names = distinctAccountNames(
    list.map((item) => ({
      accountId: item.socialAccountId,
      platform: item.platform,
      handle: item.handle,
    })),
  );
  const rows: BannerRow[] = list.map((item) => ({
    name: names.get(item.socialAccountId) ?? formatPlatformAccount(item.platform, item.handle),
    text:
      item.outcome === 'publishing'
        ? 'Publishing now. Its status above updates by itself.'
        : item.outcome === 'ready_to_post'
          ? 'Ready to post by hand. Post it yourself, then mark it as posted on the Ready to post page.'
          : `Not posted. ${item.reasons.join(' ')}`,
  }));
  return success('Post saved and posted now.', {
    rows,
    rowsLabel: 'Result of save and post now',
    children: list.some((item) => item.outcome === 'ready_to_post') ? (
      <p>
        <Link to="/ready-to-post">Go to Ready to post</Link>
      </p>
    ) : undefined,
  });
}

function postNowFromState(state: unknown): {
  readonly results: readonly PublishPostNowAccountDto[] | undefined;
  readonly error: string | undefined;
} {
  if (typeof state !== 'object' || state === null) return { results: undefined, error: undefined };
  const results = 'postNow' in state && isPostNowResults(state.postNow) ? state.postNow : undefined;
  const error =
    'postNowError' in state && typeof state.postNowError === 'string'
      ? state.postNowError
      : undefined;
  return { results, error };
}

/**
 * A LinkedIn account not linked to a page. The app posts several images and videos to a linked
 * page, so the "posted by hand" notes stay only for these.
 */
function unlinkedLinkedin(account: {
  readonly platform: string;
  readonly publishMode: 'automatic' | 'manual';
}): boolean {
  return account.platform === 'linkedin' && account.publishMode !== 'automatic';
}

export function ComposerForm({
  post,
  onChangeVenture,
}: {
  readonly post: PostDto | undefined;
  readonly onChangeVenture: (() => void) | undefined;
}) {
  const { workspace, brands, accounts: workspaceAccounts } = useWorkspace();
  const navigate = useNavigate();
  const location = useLocation();
  const timeZone = workspace.timezone;
  const onlyBrandId = brands.length === 1 ? (brands[0]?.id ?? '') : '';
  /** True for a TikTok account linked to Postiz: Postiz publishes it, with no TikTok settings. */
  const viaPostiz = (accountId: string): boolean =>
    workspaceAccounts.find((account) => account.id === accountId)?.postiz != null;
  const modeOfVariant = (variant: VariantDto): AccountPublishMode =>
    workspaceAccounts.find((account) => account.id === variant.socialAccountId)?.publishMode ??
    variant.publishMode;

  const [initial] = useState(() => valuesFromPost(post, timeZone, modeOfVariant));
  const [brandId, setBrandId] = useState(post?.brandId ?? onlyBrandId);
  const [title, setTitle] = useState(post?.title ?? '');
  const images = useImageSlots(workspace.id, post?.media ?? []);
  const media = images.media;
  // A post has images or one video. `mediaKind` is what the person has chosen to add.
  const [video, setVideo] = useState<VideoAssetDto | null>(post?.video ?? null);
  const [mediaKind, setMediaKind] = useState<MediaKind>(post?.video != null ? 'video' : 'images');
  const [videoBusy, setVideoBusy] = useState(false);
  const addInput = useRef<HTMLInputElement | null>(null);
  const [details, setDetails] = useState<PostDetailsState>(() => detailsFromPost(post));
  const [initialDetails, setInitialDetails] = useState<PostDetailsState>(() =>
    detailsFromPost(post),
  );
  const [accounts, setAccounts] = useState<readonly AccountForm[]>(initial.accounts);
  // What TikTok last said about each TikTok account shown in the form, to check the post against.
  const [tiktokCreators, setTiktokCreators] = useState<
    Readonly<Record<string, TiktokCreatorFacts>>
  >({});
  const reportTiktokCreator = useCallback(
    (accountId: string, creator: TiktokCreatorFacts | undefined) => {
      setTiktokCreators((current) => {
        if (creator === undefined) {
          if (!(accountId in current)) return current;
          return Object.fromEntries(Object.entries(current).filter(([key]) => key !== accountId));
        }
        return current[accountId] === creator ? current : { ...current, [accountId]: creator };
      });
    },
    [],
  );
  const [sharedCaption, setSharedCaption] = useState(initial.sharedCaption);
  const [timeMode, setTimeMode] = useState<TimeMode>(
    initial.sharedSchedule === '' ? 'none' : 'set',
  );
  const [sharedTime, setSharedTime] = useState(initial.sharedSchedule);
  const [serverPost, setServerPost] = useState<PostDto | undefined>(post);
  const [baseline, setBaseline] = useState<FormSnapshot>(() =>
    snapshotOf(
      post?.brandId ?? onlyBrandId,
      post?.title ?? '',
      post?.media ?? [],
      post?.video ?? null,
      initial.accounts,
      initial.sharedCaption,
      initial.sharedSchedule,
      detailsFromPost(post),
    ),
  );
  const campaignsState = useResourceCampaigns(workspace.id);
  const brandCampaigns: readonly CampaignDto[] = campaignsState.filter(
    (campaign) => campaign.brandId === brandId,
  );

  const carried = postNowFromState(location.state);
  // Opened with "Edit post" from the approval page: saving goes back to the same post there.
  const returnTo = approvalReturnFromState(location.state);
  const justCreated =
    typeof location.state === 'object' &&
    location.state !== null &&
    'saved' in location.state &&
    location.state.saved === true;
  const [banner, setBanner] = useState<Banner | undefined>(() => {
    if (carried.results !== undefined || carried.error !== undefined) {
      return postNowBanner(carried.results, carried.error);
    }
    return justCreated && post !== undefined
      ? success('Post saved.', { lines: [summarisePost(post, timeZone)] })
      : undefined;
  });
  const [busy, setBusy] = useState(false);
  const [watching, setWatching] = useState<readonly string[]>([]);
  const [pollRun, setPollRun] = useState(0);
  const [gaveUp, setGaveUp] = useState(false);
  const [confirmingNow, setConfirmingNow] = useState<PostNowPlan | undefined>(undefined);
  const [postingNow, setPostingNow] = useState(false);
  const postNowButton = useRef<HTMLButtonElement | null>(null);
  const postNowCancel = useRef<HTMLButtonElement | null>(null);
  const postNowWasOpen = useRef(false);
  const [activeAccountId, setActiveAccountId] = useState<string | undefined>(undefined);
  const h1 = useRef<HTMLHeadingElement | null>(null);

  const form = useFormState(knownKeys(accounts.length));
  const formRef = useRef<HTMLFormElement | null>(null);

  const trend = details.trend;
  const held = details.hold && !trend;
  // Set when a switch to or from a trend is confirmed: the form is saved once it shows the switch.
  const [switchSaves, setSwitchSaves] = useState(0);
  const savedSwitches = useRef(0);
  useEffect(() => {
    if (switchSaves === savedSwitches.current) return;
    savedSwitches.current = switchSaves;
    formRef.current?.requestSubmit();
  }, [switchSaves]);
  const sharedSchedule = timeMode === 'set' ? sharedTime : '';
  const format: PostFormat | null = details.format === '' ? null : details.format;
  const brandAccounts = workspaceAccounts.filter((account) => account.brandId === brandId);
  const editable = accounts
    .map((account, index) => ({ account, index }))
    .filter(({ account }) => isEditable(account));
  const everyFixed = accounts.length > 0 && editable.length === 0;

  function applySaved(updated: PostDto) {
    const next = valuesFromPost(updated, timeZone, modeOfVariant);
    const nextDetails = detailsFromPost(updated);
    setBrandId(updated.brandId);
    setTitle(updated.title);
    images.reset(updated.media);
    setVideo(updated.video);
    setMediaKind(updated.video === null ? 'images' : 'video');
    setAccounts(next.accounts);
    setSharedCaption(next.sharedCaption);
    setSharedTime(next.sharedSchedule);
    setTimeMode(next.sharedSchedule === '' ? 'none' : 'set');
    setDetails(nextDetails);
    setInitialDetails(nextDetails);
    setServerPost(updated);
    setBaseline(
      snapshotOf(
        updated.brandId,
        updated.title,
        updated.media,
        updated.video,
        next.accounts,
        next.sharedCaption,
        next.sharedSchedule,
        nextDetails,
      ),
    );
  }

  const dirty = isDirty(
    snapshotOf(brandId, title, media, video, accounts, sharedCaption, sharedSchedule, details),
    baseline,
  );
  const latest = useRef({ dirty, applySaved });
  useEffect(() => {
    latest.current = { dirty, applySaved };
  });

  /** A result from checking the server. It never replaces what the user has typed. */
  const receivePolled = useCallback((updated: PostDto) => {
    if (!latest.current.dirty) {
      latest.current.applySaved(updated);
      return;
    }
    setServerPost(updated);
    // A variant that has started publishing can no longer be edited, so show it as the server has it.
    setAccounts((current) =>
      current.map((account) => {
        const fresh = updated.variants.find((item) => item.socialAccountId === account.accountId);
        if (fresh === undefined) return account;
        return {
          ...account,
          locked: isLocked(fresh) ? fresh : undefined,
          deleted: fresh.status === 'deleted' ? fresh : undefined,
        };
      }),
    );
  }, []);

  const awaiting =
    serverPost?.variants.some(
      (variant) =>
        isAwaitingResult(variant, new Date()) ||
        (watching.includes(variant.id) &&
          (variant.status === 'scheduled' || variant.status === 'publishing')),
    ) ?? false;
  const postId = serverPost?.id;

  useEffect(() => {
    if (!awaiting || postId === undefined) return undefined;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const schedule = () => {
      timer = setTimeout(() => {
        attempts += 1;
        void getPost(postId, controller.signal).then(
          (updated) => {
            if (controller.signal.aborted) return;
            receivePolled(updated);
            if (attempts >= POLL_LIMIT) setGaveUp(true);
            else schedule();
          },
          () => {
            if (controller.signal.aborted) return;
            if (attempts >= POLL_LIMIT) setGaveUp(true);
            else schedule();
          },
        );
      }, POLL_INTERVAL_MS);
    };
    schedule();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [awaiting, postId, pollRun, receivePolled]);

  useEffect(() => {
    const open = confirmingNow !== undefined;
    if (postNowWasOpen.current !== open) {
      if (open) postNowCancel.current?.focus();
      else restoreFocus(postNowButton.current);
      postNowWasOpen.current = open;
    }
  }, [confirmingNow]);

  // ---------- Actions on one account ----------

  async function runResultAction<T extends { readonly post: PostDto }>(
    send: () => Promise<T>,
    noticeFor: (result: T) => string,
    variantId: string,
    startsPolling = false,
  ): Promise<void> {
    setBusy(true);
    setBanner(undefined);
    try {
      const result = await send();
      applySaved(result.post);
      setBanner(success(noticeFor(result)));
      if (startsPolling) {
        setWatching((current) => [...current, variantId]);
        setGaveUp(false);
        setPollRun((run) => run + 1);
      }
    } catch (error) {
      const problem = toApiError(error);
      setBanner(
        problem.code === 'cannot_schedule' && problem.fields.length > 0
          ? failure('This post cannot be published to this account:', {
              lines: problem.fields.map((field) => field.message),
            })
          : failure(problem.message),
      );
    } finally {
      setBusy(false);
    }
  }

  const publishNow = (variant: VariantDto, body: PublishNowRequest) =>
    runResultAction(
      async () => ({ post: await publishVariantNow(variant.id, body) }),
      () => 'Publishing started.',
      variant.id,
      true,
    );
  const cancelScheduled = (variant: VariantDto) =>
    runResultAction(
      async () => ({ post: await cancelVariant(variant.id) }),
      () => 'Scheduled post cancelled.',
      variant.id,
    );
  const undoPosted = (variant: VariantDto) =>
    runResultAction(
      async () => ({ post: await undoVariantPosted(variant.id) }),
      () => 'Put back on the ready to post list.',
      variant.id,
    );
  const checkStillThere = (variant: VariantDto) => {
    const label = PLATFORM_RULES[variant.platform].label;
    return runResultAction(
      () => checkVariantPresence(variant.id),
      (result) =>
        result.presence === 'exists'
          ? `This post is still on ${label}.`
          : result.presence === 'gone'
            ? `This post is no longer on ${label}. ${
                variant.removal === 'api'
                  ? `Use Delete from ${label} to record that it is deleted.`
                  : 'Use Mark as deleted to record that.'
              }`
            : `${label} could not be asked whether this post is still there.${
                result.message === null ? '' : ` ${result.message}`
              }`,
      variant.id,
    );
  };
  const deleteFromPlatform = (variant: VariantDto) => {
    const label = PLATFORM_RULES[variant.platform].label;
    return runResultAction(
      () => deleteVariantFromPlatform(variant.id),
      (result) =>
        result.outcome === 'removed'
          ? `Deleted from ${label}.`
          : `This post was already gone from ${label}. It is marked as deleted.`,
      variant.id,
    );
  };
  const markDeleted = (variant: VariantDto) => {
    const label = PLATFORM_RULES[variant.platform].label;
    return runResultAction(
      () => markVariantDeleted(variant.id),
      (result) =>
        result.checked === 'gone'
          ? `Marked as deleted. ${label} confirmed that the post is gone.`
          : result.checked === 'unknown'
            ? `Marked as deleted. The app could not check with ${label} that the post is gone.`
            : `Marked as deleted. The app cannot check ${label}, so this is on your word.`,
      variant.id,
    );
  };

  /** Cancels each scheduled account in turn, with the request "Cancel scheduled post" sends. */
  async function cancelAll(variants: readonly VariantDto[]): Promise<void> {
    setBusy(true);
    setBanner(undefined);
    const names = distinctAccountNames(
      variants.map((variant) => ({
        accountId: variant.socialAccountId,
        platform: variant.platform,
        handle: variant.handle,
      })),
    );
    const rows: BannerRow[] = [];
    let last: PostDto | undefined;
    for (const variant of variants) {
      const name =
        names.get(variant.socialAccountId) ?? formatAccountName(variant.platform, variant.handle);
      try {
        last = await cancelVariant(variant.id);
        rows.push({ name, text: 'Scheduled post cancelled.' });
      } catch (error) {
        rows.push({ name, text: `Not cancelled. ${toApiError(error).message}` });
      }
    }
    if (last !== undefined) applySaved(last);
    const done = rows.filter((row) => row.text === 'Scheduled post cancelled.').length;
    const title = `Cancelled ${done} of ${rows.length} scheduled posts.`;
    setBanner(
      done === rows.length
        ? success(title, { rows, rowsLabel: 'Result of cancelling all' })
        : failure(title, { rows, rowsLabel: 'Result of cancelling all' }),
    );
    setBusy(false);
  }

  async function deleteFromAccounts(variantIds: readonly string[]): Promise<void> {
    setBusy(true);
    setBanner(undefined);
    try {
      const result = await deletePostFromAccounts(post?.id ?? '', variantIds);
      applySaved(result.post);
      const names = distinctAccountNames(
        result.results.map((item) => ({
          accountId: item.socialAccountId,
          platform: item.platform,
          handle: item.handle,
        })),
      );
      setBanner(
        success('Delete from accounts finished.', {
          rowsLabel: 'Result of deleting from accounts',
          rows: result.results.map((item) => {
            const line = describeDeleteFromAccounts(
              item,
              `${names.get(item.socialAccountId) ?? item.handle} (${PLATFORM_RULES[item.platform].label})`,
            );
            return {
              name: `${names.get(item.socialAccountId) ?? item.handle} (${PLATFORM_RULES[item.platform].label})`,
              text: line.text,
              url: line.url,
              urlLabel: `Open the post on ${PLATFORM_RULES[item.platform].label}`,
            };
          }),
        }),
      );
    } catch (error) {
      setBanner(failure(toApiError(error).message));
    } finally {
      setBusy(false);
    }
  }

  // ---------- Editing ----------

  function patchAccount(accountId: string, patch: Partial<AccountForm>) {
    setAccounts((current) =>
      current.map((account) =>
        account.accountId === accountId ? { ...account, ...patch } : account,
      ),
    );
  }

  function toggleAccount(account: SocialAccountDto, ticked: boolean) {
    setAccounts((current) =>
      ticked
        ? [
            ...current,
            {
              accountId: account.id,
              platform: account.platform,
              handle: account.handle,
              publishMode: account.publishMode,
              ownCaption: null,
              ownSchedule: null,
              locked: undefined,
              deleted: undefined,
              ...(account.platform === 'tiktok' ? { tiktok: EMPTY_TIKTOK_DRAFT } : {}),
              ...(account.platform === 'youtube' ? { youtube: EMPTY_YOUTUBE_DRAFT } : {}),
            },
          ]
        : current.filter((item) => item.accountId !== account.id),
    );
  }

  function selectAll() {
    setAccounts((current) => [
      ...current,
      ...brandAccounts
        .filter((account) => !current.some((item) => item.accountId === account.id))
        .map((account): AccountForm => ({
          accountId: account.id,
          platform: account.platform,
          handle: account.handle,
          publishMode: account.publishMode,
          ownCaption: null,
          ownSchedule: null,
          locked: undefined,
          deleted: undefined,
          ...(account.platform === 'tiktok' ? { tiktok: EMPTY_TIKTOK_DRAFT } : {}),
          ...(account.platform === 'youtube' ? { youtube: EMPTY_YOUTUBE_DRAFT } : {}),
        })),
    ]);
  }

  function selectNone() {
    setAccounts((current) => current.filter((account) => !isEditable(account)));
  }

  // ---------- Saving ----------

  function buildRequest(): { data: SavePostRequest } | { errors: FieldErrors } {
    setBanner(undefined);
    const now = clock();
    const errors: Record<string, string> = {};
    if (brandId === '') errors['brandId'] = 'Choose a brand.';
    if (
      timeMode === 'set' &&
      sharedTime.trim() === '' &&
      editable.some(({ account }) => account.ownSchedule === null)
    ) {
      // A set time with nothing in it would silently save drafts.
      errors['shared-time'] = 'Enter a date and time, or choose No time yet.';
    }
    const built = buildVariantInputs(
      accounts,
      { caption: sharedCaption, schedule: sharedSchedule },
      {
        timeZone,
        now,
        planning: held,
        trend,
        hasVideo: video !== null,
        postTitle: title,
        toUtc: zonedInputToUtc,
        isInvalidTime: (error: unknown): error is Error => error instanceof InvalidLocalTimeError,
      },
    );
    Object.assign(errors, built.errors);
    // What TikTok's guidelines make the person choose has to be there before a time is set.
    if (video !== null && !held) {
      built.inputs.forEach((input, index) => {
        const account = accounts[index];
        if (
          account === undefined ||
          input.scheduledAt === null ||
          !('tiktok' in input) ||
          account.platform !== 'tiktok' ||
          viaPostiz(account.accountId)
        ) {
          return;
        }
        const problems = tiktokScheduleProblems({
          settings: input.tiktok ?? null,
          creator: tiktokCreators[account.accountId] ?? null,
          durationMs: video.durationMs,
        });
        if (problems.length > 0) errors[`variants.${index}`] = problems.join('\n');
      });
      // YouTube needs "made for kids" answered, and a title it can send.
      built.inputs.forEach((input, index) => {
        const account = accounts[index];
        if (
          account === undefined ||
          input.scheduledAt === null ||
          !('youtube' in input) ||
          account.platform !== 'youtube'
        ) {
          return;
        }
        const problems = youtubeScheduleProblems({
          settings: input.youtube ?? null,
          caption: input.caption,
        });
        if (problems.length > 0) errors[`variants.${index}`] = problems.join('\n');
      });
    }
    const known = knownKeys(accounts.length);
    const parsed = savePostRequestSchema.safeParse({
      brandId,
      title,
      ...(video === null
        ? { mediaAssetIds: media.map((item) => item.id) }
        : { videoAssetId: video.id, coverMediaAssetId: video.cover?.id ?? null }),
      variants: built.inputs,
      ...detailsToRequest(details, initialDetails),
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const path = issue.path.join('.');
        const key = known.includes(path) ? path : FORM_KEY;
        const message = describeIssue(issue, labelFor(path));
        const existing = errors[key];
        if (existing === undefined) errors[key] = message;
      }
    }
    if (!parsed.success || Object.keys(errors).length > 0) return { errors };
    return { data: parsed.data };
  }

  /** Turns a refused save into messages against the accounts it names. */
  function saveErrors(error: ApiError): FieldErrors | undefined {
    if (error.code !== 'cannot_schedule') return undefined;
    const errors: Record<string, string> = {};
    for (const field of error.fields) {
      const key = /^variants\.\d+$/.test(field.path) ? field.path : FORM_KEY;
      const existing = errors[key];
      errors[key] = existing === undefined ? field.message : `${existing}\n${field.message}`;
    }
    if (Object.keys(errors).length === 0) errors[FORM_KEY] = error.message;
    return errors;
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void form.submit({
      validate: buildRequest,
      send: async (data) => {
        if (post === undefined) {
          const created = await createPost(workspace.id, data);
          void navigate(`/posts/${encodeURIComponent(created.id)}`, { state: { saved: true } });
        } else {
          const updated = await updatePost(post.id, data);
          if (returnTo !== undefined) {
            void navigate(returnTo);
            return;
          }
          applySaved(updated);
          setBanner(success('Post saved.', { lines: [summarisePost(updated, timeZone)] }));
        }
      },
      onError: saveErrors,
    });
  }

  function askPostNow() {
    setBanner(undefined);
    if (trend) {
      setBanner(failure('A trend post is not posted by the app. Post it by hand from Trends.'));
      return;
    }
    if (details.hold) {
      setBanner(
        failure(
          'This post needs approval, so it cannot be posted now. Untick "Needs approval before it is scheduled", or approve it on the Needs approval page.',
        ),
      );
      return;
    }
    const plan = planPostNow(
      accounts.map((account) => ({
        accountId: account.accountId,
        platform: account.platform,
        handle: account.handle,
        publishMode: variantPublishMode(
          account.publishMode,
          format,
          account.platform,
          media.length,
          video !== null,
        ),
        caption: captionOf(account, sharedCaption),
        schedule: scheduleOf(account, sharedSchedule),
        locked: account.locked !== undefined,
      })),
      serverPost?.variants ?? [],
      media,
      new Date(),
      format,
      video,
    );
    if (plan.automatic.length + plan.byHand.length === 0) {
      setBanner(
        failure(
          accounts.length === 0
            ? 'There is nothing to post. Choose at least one account.'
            : `Nothing can be posted now. ${plan.skipped
                .map((item) => `${item.name}: ${item.reasons.join(' ')}`)
                .join(' ')}`,
        ),
      );
      return;
    }
    setConfirmingNow(plan);
  }

  /** Saves exactly as the main button does. Only if that works, posts to every account that can be posted now. */
  function confirmPostNow(plan: PostNowPlan) {
    setPostingNow(true);
    void form
      .submit({
        validate: buildRequest,
        send: async (data) => {
          const savedPost =
            post === undefined
              ? await createPost(workspace.id, data)
              : await updatePost(post.id, data);
          let posted: Awaited<ReturnType<typeof publishPostNow>> | undefined;
          let problem: string | undefined;
          try {
            posted = await publishPostNow(savedPost.id, {
              uncertainAccountIds: [...plan.uncertainAccountIds],
            });
          } catch (error) {
            problem = `The post was saved, but posting failed: ${toApiError(error).message} Nothing was posted.`;
          }
          if (post === undefined) {
            void navigate(`/posts/${encodeURIComponent(savedPost.id)}`, {
              state: {
                saved: true,
                ...(posted === undefined ? {} : { postNow: posted.results }),
                ...(problem === undefined ? {} : { postNowError: problem }),
              },
            });
            return;
          }
          applySaved(posted?.post ?? savedPost);
          setBanner(postNowBanner(posted?.results, problem));
          const started = posted?.results.filter((item) => item.outcome === 'publishing') ?? [];
          if (started.length > 0) {
            setWatching((current) => [...current, ...started.map((item) => item.variantId)]);
            setGaveUp(false);
            setPollRun((run) => run + 1);
          }
        },
        onError: saveErrors,
      })
      .finally(() => {
        setPostingNow(false);
        setConfirmingNow(undefined);
      });
  }

  // ---------- What the form shows ----------

  const sharedAccounts = editable.filter(({ account }) => account.ownCaption === null);
  const errors = form.errors;

  /** One message for every shared account that has an error under `suffix`. */
  function sharedError(suffix: 'caption' | 'scheduledAt', own: 'ownCaption' | 'ownSchedule') {
    const found: Array<{ name: string; message: string }> = [];
    for (const { account, index } of editable) {
      const message = errors[`variants.${index}.${suffix}`];
      if (message !== undefined && account[own] === null) {
        found.push({ name: formatPlatformAccount(account.platform, account.handle), message });
      }
    }
    const unique = [...new Set(found.map((item) => item.message))];
    if (unique.length === 0) return undefined;
    if (unique.length === 1) return unique[0];
    return found.map((item) => `${item.name}: ${item.message}`).join(' ');
  }

  const sharedCaptionError = sharedError('caption', 'ownCaption');
  const sharedTimeError = sharedError('scheduledAt', 'ownSchedule') ?? errors['shared-time'];

  const summaryItems: SummaryItem[] = [];
  const seen = new Set<string>();
  const addItem = (item: SummaryItem) => {
    const key = `${item.target ?? ''}|${item.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    summaryItems.push(item);
  };
  for (const [key, message] of Object.entries(errors)) {
    if (key === FORM_KEY) addItem({ target: undefined, label: '', message });
    else if (key === 'brandId') addItem({ target: 'brandId', label: 'Brand', message });
    else if (key === 'title') addItem({ target: 'title', label: 'Internal title', message });
    else if (key === 'videoAssetId' || key === 'coverMediaAssetId') {
      addItem({ target: 'videoAssetId', label: 'Video', message });
    } else if (key === 'mediaAssetId' || key.startsWith('mediaAssetIds')) {
      addItem({ target: 'mediaAssetId', label: 'Images', message });
    } else if (key === 'shared-time') addItem({ target: 'shared-time', label: 'When', message });
    else if (key in DETAIL_LABELS) {
      addItem({ target: key, label: DETAIL_LABELS[key] ?? key, message });
    } else {
      const match = /^variants\.(\d+)(?:\.(caption|scheduledAt))?$/.exec(key);
      const account = match === null ? undefined : accounts[Number(match[1])];
      if (account === undefined) continue;
      const name = formatPlatformAccount(account.platform, account.handle);
      if (match?.[2] === 'caption') {
        addItem({
          target:
            account.ownCaption === null ? 'shared-caption' : `own-caption:${account.accountId}`,
          label: `Caption (${name})`,
          message,
        });
      } else if (match?.[2] === 'scheduledAt') {
        addItem({
          target: account.ownSchedule === null ? 'shared-time' : `own-time:${account.accountId}`,
          label: `Time (${name})`,
          message,
        });
      } else {
        addItem({
          target: `account:${account.accountId}`,
          label: name,
          message: message.split('\n').join(' '),
        });
      }
    }
  }

  const overLimitNames = editable
    .filter(({ account }) => {
      const [count] = captionCounts(captionOf(account, sharedCaption), [account.platform]);
      return count?.over === true;
    })
    .map(({ account }) => formatPlatformAccount(account.platform, account.handle));

  const action = trend
    ? { label: 'Save trend', note: 'Nothing is scheduled. Post it by hand from Trends.' }
    : mainAction(
        editable.map(({ account }) => scheduleOf(account, sharedSchedule).trim() !== ''),
        held,
        accounts.length - editable.length,
      );
  const previewAccount =
    accounts.find((account) => account.accountId === activeAccountId) ?? accounts[0];
  const previewVariant =
    previewAccount === undefined
      ? undefined
      : {
          platform: previewAccount.platform,
          handle: previewAccount.handle,
          caption: captionOf(previewAccount, sharedCaption),
        };
  const existingTitle = serverPost === undefined ? '' : serverPost.title;
  const heading =
    post === undefined ? 'New post' : existingTitle === '' ? UNTITLED_POST : existingTitle;
  useDocumentTitle(`${post === undefined ? 'New post' : 'Edit post'} - ${workspace.name}`);

  if (post === undefined && brands.length === 0) {
    return (
      <>
        <h1>New post</h1>
        <p>
          {workspace.name} has no brands. Add a brand on the{' '}
          <Link to={`/ventures/${encodeURIComponent(workspace.id)}`}>page of {workspace.name}</Link>{' '}
          before writing a post.
        </p>
      </>
    );
  }

  const hasVideo = video !== null;
  // What the app does with the images, if there are several: who is sent them, who gets them by hand.
  const sendsSeveral = (account: AccountForm): AccountPublishMode =>
    variantPublishMode(account.publishMode, format, account.platform, Math.max(media.length, 2));
  const videoMode = (account: AccountForm): AccountPublishMode =>
    variantPublishMode(account.publishMode, format, account.platform, 0, true);
  const videoAccounts = {
    automatic: accounts
      .filter((account) => videoMode(account) === 'automatic')
      .map((account) => ({
        name: formatAccountWithPlatform(account.platform, account.handle),
        platform: account.platform,
      })),
    byHand: accounts
      .filter((account) => videoMode(account) === 'manual')
      .map((account) => formatAccountWithPlatform(account.platform, account.handle)),
  };
  const videoProblemsByAccount =
    video === null
      ? []
      : accounts.flatMap((account) => {
          const problems = schedulingProblems(account.platform, { caption: '' }, [], format, {
            video,
            publishMode: videoMode(account),
          });
          return problems.length === 0
            ? []
            : [{ name: formatAccountWithPlatform(account.platform, account.handle), problems }];
        });
  const videoNotesList =
    video === null
      ? []
      : [
          ...new Set(
            accounts.flatMap((account) => videoNotes(account.platform, video, videoMode(account))),
          ),
        ];
  const whoPosts = {
    automatic: accounts
      .filter((account) => sendsSeveral(account) === 'automatic')
      .map((account) => formatAccountWithPlatform(account.platform, account.handle)),
    byHand: accounts
      .filter((account) => sendsSeveral(account) === 'manual')
      .map((account) => formatAccountWithPlatform(account.platform, account.handle)),
  };
  const shapeNotes = [
    ...new Set(
      accounts.flatMap((account) => {
        const note = carouselShapeNote(account.platform, media);
        return note === null ? [] : [note];
      }),
    ),
  ];

  const checking = awaiting
    ? gaveUp
      ? 'Still waiting. Reload the page to check again.'
      : 'Checking for the result'
    : undefined;
  const brandName = serverPost?.brandName ?? '';
  const formBusy = form.pending || postingNow || images.busy || videoBusy;

  return (
    <div className="composer">
      <div className="composer-main">
        <p className="back-link">
          {returnTo === undefined ? (
            <Link to="/posts">Back to posts</Link>
          ) : (
            <Link to={returnTo}>Back to approval</Link>
          )}
        </p>
        <h1 ref={h1} tabIndex={-1}>
          {heading}
        </h1>
        {post === undefined ? (
          <p className="composer-venture">
            Venture: <strong>{workspace.name}</strong>
            {onChangeVenture !== undefined && (
              <>
                {' '}
                <button type="button" className="sm" onClick={onChangeVenture}>
                  Change venture
                </button>
              </>
            )}
          </p>
        ) : (
          <p className="composer-venture">
            {[
              `Venture: ${workspace.name}`,
              `Brand: ${brandName}`,
              serverPost?.campaignName != null ? `Campaign: ${serverPost.campaignName}` : '',
              serverPost?.postCode != null ? `Code: ${serverPost.postCode}` : '',
            ]
              .filter(Boolean)
              .join('. ')}
            .
          </p>
        )}
        <ResultBanner
          banner={banner}
          onDismiss={() => {
            setBanner(undefined);
            h1.current?.focus();
          }}
        />
        {serverPost !== undefined && (
          <StatusSection
            post={serverPost}
            timeZone={timeZone}
            canManage={workspace.canManage}
            dirty={dirty}
            busy={busy}
            checking={checking}
            onPublish={publishNow}
            onCancel={cancelScheduled}
            onCancelAll={cancelAll}
            onUndoPosted={undoPosted}
            onCheck={checkStillThere}
            onDeleteFromPlatform={deleteFromPlatform}
            onMarkDeleted={markDeleted}
          />
        )}
        {post !== undefined && <h2>Edit</h2>}
        <form
          noValidate
          ref={formRef}
          aria-label={post === undefined ? 'New post' : 'Edit post'}
          onSubmit={handleSubmit}
        >
          <ErrorSummary items={summaryItems} formRef={formRef} errors={form.errors} />
          {post === undefined ? (
            <SelectField
              label="Brand"
              value={brandId}
              fieldKey="brandId"
              onChange={(value) => {
                setBrandId(value);
                setAccounts([]);
                setDetails((current) => ({ ...current, campaignId: '' }));
              }}
              options={brands.map((brand) => ({ value: brand.id, label: brand.name }))}
              {...(brands.length > 1 ? { placeholder: 'Choose a brand' } : {})}
              error={errors['brandId']}
            />
          ) : (
            <p>Brand: {post.brandName}</p>
          )}

          <TextField
            label="Internal title (optional)"
            hint="Only used in this app to tell posts apart. It is never published."
            value={title}
            onChange={setTitle}
            error={errors['title']}
            fieldKey="title"
          />

          <TrendSection
            value={details}
            savedTrend={serverPost?.kind === 'trend'}
            isNew={post === undefined}
            switchProblem={
              serverPost === undefined
                ? null
                : trendSwitchProblem(
                    serverPost.variants.map((variant) => ({
                      status: variant.status,
                      externalPostId: variant.externalPostId,
                      failureKind: variant.failureKind,
                    })),
                  )
            }
            errors={errors}
            busy={formBusy}
            onChange={(patch) => setDetails((current) => ({ ...current, ...patch }))}
            onSwitchConfirmed={() => setSwitchSaves((count) => count + 1)}
          />

          <AccountPicker
            brandId={brandId}
            brandAccounts={brandAccounts}
            accounts={accounts}
            format={format}
            imageCount={media.length}
            hasVideo={hasVideo}
            workspaceId={workspace.id}
            workspaceName={workspace.name}
            onToggle={toggleAccount}
            onSelectAll={selectAll}
            onSelectNone={selectNone}
          />

          <MediaSection
            kind={mediaKind}
            onKind={(next) => {
              if (next === 'video') images.reset([]);
              else setVideo(null);
              setMediaKind(next);
            }}
            imageCount={media.length}
            hasVideo={hasVideo}
            workspaceId={workspace.id}
            initialVideo={post?.video ?? null}
            onVideo={setVideo}
            onVideoBusy={setVideoBusy}
            videoError={errors['videoAssetId'] ?? errors['coverMediaAssetId']}
            videoAutomatic={videoAccounts.automatic}
            videoByHand={videoAccounts.byHand}
            videoProblems={videoProblemsByAccount}
            videoNotes={videoNotesList}
            imageList={{
              slots: images.slots,
              notice: images.notice,
              fieldError: errors['mediaAssetId'] ?? errors['mediaAssetIds'],
              addInput,
              onAdd: images.add,
              onReplace: images.replace,
              onRemove: images.remove,
              onMove: images.move,
              onRetry: images.retry,
              automaticNames: whoPosts.automatic,
              byHandNames: whoPosts.byHand,
              shapeNotes,
            }}
          />

          {serverPost?.video != null &&
            serverPost.variants.some((variant) => variant.publishMode === 'manual') && (
              <div className="video-downloads">
                <p>
                  <strong>Video to post by hand</strong>
                </p>
                <div className="actions">
                  <VideoDownloads video={serverPost.video} />
                </div>
              </div>
            )}

          {serverPost !== undefined && serverPost.media.length >= CAROUSEL_MIN_IMAGES && (
            <>
              <ImageDownloads
                images={serverPost.media}
                title={serverPost.title === '' ? (serverPost.postCode ?? '') : serverPost.title}
              />
              {serverPost.variants.some((variant) => variant.platform === 'linkedin') && (
                <p className="hint">{LINKEDIN_PDF_LINE}</p>
              )}
            </>
          )}

          {everyFixed ? (
            <p className="notice" role="note">
              Every account of this post is publishing, published or deleted, so its caption and
              time cannot be changed here. The accounts are listed under Status.
            </p>
          ) : (
            <>
              <SharedCaption
                value={sharedCaption}
                platforms={sharedAccounts.map(({ account }) => account.platform)}
                error={sharedCaptionError}
                onChange={setSharedCaption}
              />
              {!trend && (
                <SharedTime
                  mode={timeMode}
                  value={sharedTime}
                  timeZone={timeZone}
                  held={held}
                  error={sharedTimeError}
                  onMode={setTimeMode}
                  onChange={setSharedTime}
                  byHandNames={editable
                    .filter(
                      ({ account }) =>
                        variantPublishMode(
                          account.publishMode,
                          format,
                          account.platform,
                          media.length,
                          hasVideo,
                        ) === 'manual' &&
                        !formatIsByHand(format, media.length) &&
                        !(
                          media.length >= CAROUSEL_MIN_IMAGES &&
                          !PLATFORM_RULES[account.platform].multiImagePublishing
                        ) &&
                        !(hasVideo && !PLATFORM_RULES[account.platform].videoPublishing),
                    )
                    .map(({ account }) =>
                      formatAccountWithPlatform(account.platform, account.handle),
                    )}
                  formatNotice={
                    !hasVideo && formatIsByHand(format, media.length)
                      ? byHandFormatNotice(format)
                      : null
                  }
                  imageNotes={
                    hasVideo
                      ? [
                          ...new Set(
                            editable
                              .filter(
                                ({ account }) =>
                                  !PLATFORM_RULES[account.platform].videoPublishing ||
                                  unlinkedLinkedin(account),
                              )
                              .map(({ account }) => videoByHandNotice(account.platform)),
                          ),
                        ]
                      : !hasVideo &&
                          editable.some(
                            ({ account }) =>
                              account.platform === 'tiktok' && account.publishMode === 'automatic',
                          )
                        ? [TIKTOK_VIDEO_ONLY_MESSAGE]
                        : !hasVideo &&
                            editable.some(
                              ({ account }) =>
                                account.platform === 'youtube' &&
                                account.publishMode === 'automatic',
                            )
                          ? [YOUTUBE_VIDEO_ONLY_MESSAGE]
                          : media.length >= CAROUSEL_MIN_IMAGES &&
                              !formatIsByHand(format, media.length)
                            ? [
                                ...new Set(
                                  editable
                                    .filter(
                                      ({ account }) =>
                                        !PLATFORM_RULES[account.platform].multiImagePublishing ||
                                        unlinkedLinkedin(account),
                                    )
                                    .map(({ account }) => multiImageByHandNotice(account.platform)),
                                ),
                              ]
                            : []
                  }
                >
                  <RecommendedSlots
                    workspaceId={workspace.id}
                    timeZone={timeZone}
                    postId={serverPost?.id}
                    {...planFieldsOf(details, initialDetails, serverPost?.plannedOn ?? null)}
                    accounts={slotAccountsOf(
                      editable.map(({ account }) => ({
                        accountId: account.accountId,
                        platform: account.platform,
                        handle: account.handle,
                        schedule: scheduleOf(account, sharedSchedule),
                      })),
                      timeZone,
                    )}
                    canManage={workspace.canManage}
                    headingLevel={post === undefined ? 2 : 3}
                    onUse={(accountId, at, appliesToAll) => {
                      const input = utcToZonedInput(at, timeZone);
                      if (appliesToAll) {
                        setTimeMode('set');
                        setSharedTime(input);
                        setAccounts((current) =>
                          current.map((account) =>
                            isEditable(account) ? { ...account, ownSchedule: null } : account,
                          ),
                        );
                      } else {
                        patchAccount(accountId, { ownSchedule: input });
                      }
                    }}
                  />
                </SharedTime>
              )}
              <AccountOverrides
                noTimes={trend}
                entries={editable}
                sharedCaption={sharedCaption}
                sharedSchedule={sharedSchedule}
                timeZone={timeZone}
                held={held}
                media={media}
                video={video}
                format={format}
                errors={errors}
                attention={overLimitNames}
                onOwnCaption={(accountId, value) => patchAccount(accountId, { ownCaption: value })}
                onOwnSchedule={(accountId, value) =>
                  patchAccount(accountId, { ownSchedule: value })
                }
                onActivate={setActiveAccountId}
              />
              {video !== null &&
                editable
                  .filter(
                    ({ account }) =>
                      account.platform === 'tiktok' &&
                      account.publishMode === 'automatic' &&
                      !viaPostiz(account.accountId),
                  )
                  .map(({ account, index }) => (
                    <TiktokSection
                      key={account.accountId}
                      accountId={account.accountId}
                      handle={account.handle}
                      video={video}
                      settings={account.tiktok ?? EMPTY_TIKTOK_DRAFT}
                      error={
                        errors[`variants.${index}`] !== undefined &&
                        settingsFromDraft(account.tiktok ?? EMPTY_TIKTOK_DRAFT) === null
                          ? TIKTOK_SETTINGS_MISSING_MESSAGE
                          : undefined
                      }
                      onChange={(next) => patchAccount(account.accountId, { tiktok: next })}
                      onCreator={reportTiktokCreator}
                    />
                  ))}
              {video !== null &&
                editable
                  .filter(
                    ({ account }) =>
                      account.platform === 'tiktok' &&
                      account.publishMode === 'automatic' &&
                      viaPostiz(account.accountId),
                  )
                  .map(({ account }) => (
                    <div key={account.accountId} className="override tiktok-section">
                      <p>
                        {formatPlatformAccount('tiktok', account.handle)} posts through Postiz. The
                        video is public to everyone, comments are on, and duet and stitch are off.
                      </p>
                    </div>
                  ))}
              {video !== null &&
                editable
                  .filter(
                    ({ account }) =>
                      account.platform === 'youtube' && account.publishMode === 'automatic',
                  )
                  .map(({ account, index }) => {
                    const settings = account.youtube ?? EMPTY_YOUTUBE_DRAFT;
                    const fallback = defaultYoutubeTitle(title, captionOf(account, sharedCaption));
                    return (
                      <YoutubeSection
                        key={account.accountId}
                        accountId={account.accountId}
                        handle={account.handle}
                        video={video}
                        settings={settings}
                        defaultTitle={fallback}
                        error={
                          errors[`variants.${index}`] !== undefined &&
                          youtubeSettingsFromDraft(settings, fallback) === null
                            ? settings.madeForKids === null
                              ? YOUTUBE_SETTINGS_MISSING_MESSAGE
                              : 'Give the YouTube video a title. The post has no title or caption to take one from.'
                            : undefined
                        }
                        onChange={(next) => patchAccount(account.accountId, { youtube: next })}
                      />
                    );
                  })}
            </>
          )}

          <PostDetailsSection
            details={details}
            imageCount={media.length}
            hasVideo={hasVideo}
            onChange={(patch) => {
              setDetails((current) => ({
                ...current,
                ...patch,
                ...(patch.plan === 'week' && current.weekday === '' && patch.weekday === undefined
                  ? { weekday: '1' }
                  : {}),
              }));
            }}
            campaigns={brandCampaigns}
            errors={errors}
            post={serverPost}
            timeZone={timeZone}
          />

          {confirmingNow === undefined ? (
            <div className="composer-actions">
              <div className="actions">
                <button type="submit" className="primary" disabled={formBusy}>
                  {action.label}
                </button>
                {!trend && (
                  <button
                    type="button"
                    ref={postNowButton}
                    disabled={formBusy}
                    onClick={askPostNow}
                  >
                    Save and post now
                  </button>
                )}
              </div>
              {action.note !== null && <p className="meta">{action.note}</p>}
              {!trend && (
                <p className="hint">
                  Save and post now saves the post, then posts to every account that can be posted
                  now, without waiting for its time.
                </p>
              )}
            </div>
          ) : (
            <ConfirmAction
              groupLabel="Confirm save and post now"
              question={postNowQuestion(confirmingNow)}
              confirmLabel="Save and post now"
              pending={postingNow}
              cancelRef={postNowCancel}
              onConfirm={() => confirmPostNow(confirmingNow)}
              onCancel={() => setConfirmingNow(undefined)}
            >
              {confirmingNow.skipped.length > 0 && (
                <>
                  <p className="meta">Not posted:</p>
                  <ul>
                    {confirmingNow.skipped.map((item) => (
                      <li key={item.name}>
                        {item.name}: {item.reasons.join(' ')}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </ConfirmAction>
          )}
        </form>

        {post !== undefined && (
          <DeleteSection
            postId={post.id}
            variants={serverPost?.variants ?? post.variants}
            dirty={dirty}
            busy={busy}
            onDeleteFromAccounts={deleteFromAccounts}
            onDeleted={() => void navigate('/posts')}
          />
        )}
      </div>
      <PostPreview media={media} video={video} variant={previewVariant} />
    </div>
  );
}

/** The venture's campaigns, once read. An empty list until then. */
function useResourceCampaigns(workspaceId: string): readonly CampaignDto[] {
  const [campaigns, setCampaigns] = useState<readonly CampaignDto[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    listCampaigns(workspaceId, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setCampaigns(data);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [workspaceId]);
  return campaigns;
}

/**
 * Where saving should go back to: the approval page, when the composer was opened from it. Only
 * an address on that page is accepted, so the state cannot send the person anywhere else.
 */
export function approvalReturnFromState(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null || !('returnTo' in state)) return undefined;
  const value = state.returnTo;
  return typeof value === 'string' && /^\/needs-approval(\?[^#]*)?$/.test(value)
    ? value
    : undefined;
}
