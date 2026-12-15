import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import {
  BY_HAND_FORMAT_NOTICE,
  InvalidLocalTimeError,
  LOCKED_VARIANT_STATUSES,
  PLATFORM_RULES,
  countHashtags,
  effectivePostFormat,
  formatIsByHand,
  isHeldForApproval,
  formatAccountName,
  formatAccountWithPlatform,
  formatPlatformAccount,
  savePostRequestSchema,
  schedulingProblems,
  utcToZonedInput,
  variantPublishMode,
  zonedInputToUtc,
} from '@sp/contracts';
import type {
  AccountPublishMode,
  BrandDto,
  CampaignDto,
  PostFormat,
  DeleteFromAccountsAccountDto,
  MediaAssetDto,
  Platform,
  PostDto,
  PublishNowRequest,
  PublishPostNowAccountDto,
  SavePostRequest,
  SocialAccountDto,
  VariantDto,
  WorkspaceDto,
} from '@sp/contracts';
import {
  ApiError,
  cancelVariant,
  checkVariantPresence,
  deletePostFromAccounts,
  deleteVariantFromPlatform,
  markVariantDeleted,
  undoVariantPosted,
  createPost,
  deletePost,
  getPost,
  listCampaigns,
  publishPostNow,
  publishVariantNow,
  toApiError,
  updatePost,
  uploadMedia,
} from '../api/client.js';
import { ConfirmAction } from '../components/ConfirmAction.js';
import { ConfirmDelete } from '../components/ConfirmDelete.js';
import { MediaPreview } from '../components/MediaPreview.js';
import {
  FormError,
  SelectField,
  TextAreaField,
  TextField,
  useFocusFirstError,
} from '../components/fields.js';
import { PostDetailsSection, DETAILS_ERROR_KEYS } from '../components/PostDetailsSection.js';
import { PostPreview } from '../components/PostPreview.js';
import { PublishingBlock } from '../components/PublishingBlock.js';
import type { PublishOutcome } from '../components/PublishingBlock.js';
import { WorkspaceProvider, useWorkspace } from '../components/WorkspaceData.js';
import { VARIANT_STATUS_LABELS } from '../format.js';
import { FORM_KEY, describeIssue, useFormState } from '../forms.js';
import type { FieldErrors } from '../forms.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useVenture } from '../venture.js';
import { ImageConversionError, toJpeg } from '../media/toJpeg.js';
import { detailsFromPost, detailsKey, detailsToRequest } from '../postDetails.js';
import type { PostDetailsState } from '../postDetails.js';
import { planFieldsOf, slotAccountsOf } from '../recommendedSlotsInput.js';
import { RecommendedSlots } from '../components/RecommendedSlots.js';
import {
  isAwaitingResult,
  isDirty,
  isPostNowResults,
  distinctAccountNames,
  joinNames,
  DELETE_CONFIRMATION_WORD,
  describeDeleteFromAccounts,
  needsTypedDeleteConfirmation,
  offersDeleteFromAccounts,
  planDeleteFromAccounts,
  planDeletePost,
  planPostNow,
  postNowQuestion,
} from '../publishing.js';
import type { FormSnapshot, PostNowPlan } from '../publishing.js';

const NUMBER = new Intl.NumberFormat('en-GB');

/** While the worker should be acting on a variant, ask for the post this often, up to this many times. */
const POLL_INTERVAL_MS = 3000;
const POLL_LIMIT = 20;

interface VariantState {
  readonly accountId: string;
  readonly platform: Platform;
  readonly handle: string;
  /**
   * Whether the app posts for this account or a person does, by the account alone. A carousel or
   * video is by hand whatever this says: see `variantPublishMode`.
   */
  readonly publishMode: AccountPublishMode;
  readonly caption: string;
  /** The "Schedule for" input value, in the workspace's time zone. Empty means draft. */
  readonly schedule: string;
  /** Set for variants that are publishing or published. They are sent back unchanged. */
  readonly locked: VariantDto | undefined;
  /**
   * Set for a variant that was published and has been deleted. It is a record: it is sent back
   * unchanged, and the only thing to do with it is remove it from the post.
   */
  readonly deleted: VariantDto | undefined;
}

/** What the server holds for a variant the form cannot change. */
const fixedOf = (variant: VariantState): VariantDto | undefined =>
  variant.locked ?? variant.deleted;

function isLocked(variant: VariantDto): boolean {
  return LOCKED_VARIANT_STATUSES.includes(variant.status);
}

function variantFromDto(
  variant: VariantDto,
  timeZone: string,
  /** The post is held for approval, so the form shows the planned time. */
  held: boolean,
  /** The account's own mode, since the variant's has the post's format in it. */
  accountMode: AccountPublishMode = variant.publishMode,
): VariantState {
  const shown = held ? variant.plannedAt : variant.scheduledAt;
  return {
    accountId: variant.socialAccountId,
    platform: variant.platform,
    handle: variant.handle,
    publishMode: accountMode,
    caption: variant.caption,
    // Only a variant that is still scheduled, or ready to be posted by hand, keeps its time in
    // the form. A failed or cancelled one had its time in the past, which could not be saved
    // again as it is. A post waiting for approval shows the time planned for each account.
    schedule:
      shown === null ||
      (!held && variant.status !== 'scheduled' && variant.status !== 'ready_to_post') ||
      (held && variant.status !== 'draft')
        ? ''
        : utcToZonedInput(shown, timeZone),
    locked: isLocked(variant) ? variant : undefined,
    deleted: variant.status === 'deleted' ? variant : undefined,
  };
}

function variantFromAccount(account: SocialAccountDto): VariantState {
  return {
    accountId: account.id,
    platform: account.platform,
    handle: account.handle,
    publishMode: account.publishMode,
    caption: '',
    schedule: '',
    locked: undefined,
    deleted: undefined,
  };
}

/** What the form holds that the server stores. Locked variants count as what the server holds. */
function snapshotOf(
  brandId: string,
  title: string,
  media: MediaAssetDto | null,
  variants: readonly VariantState[],
  details: PostDetailsState,
): FormSnapshot {
  return {
    brandId,
    title,
    mediaId: media?.id ?? null,
    details: detailsKey(details),
    variants: variants.map((variant) => ({
      accountId: variant.accountId,
      caption: fixedOf(variant)?.caption ?? variant.caption,
      schedule: fixedOf(variant) === undefined ? variant.schedule : '',
    })),
  };
}

function addError(errors: Record<string, string>, key: string, message: string): void {
  const existing = errors[key];
  errors[key] = existing === undefined ? message : `${existing} ${message}`;
}

/** The field keys the composer can show an error against. */
function knownKeys(variantCount: number): string[] {
  const keys = ['title', 'brandId', 'mediaAssetId', ...DETAILS_ERROR_KEYS];
  for (let index = 0; index < variantCount; index += 1) {
    keys.push(`variants.${index}.caption`, `variants.${index}.scheduledAt`);
  }
  return keys;
}

function labelFor(key: string): string {
  if (key === 'title') return 'Internal title';
  if (key.endsWith('.caption')) return 'Caption';
  return 'This field';
}

/** Shown when the upload never reached the app, which is what an expired Cloudflare Access sign-in looks like. */
export const UPLOAD_NOT_REACHED_MESSAGE =
  'The upload did not reach the app. Your Cloudflare Access sign-in may have expired. Reload the page and try again.';

function describeMediaError(error: unknown): string {
  if (error instanceof ImageConversionError) return error.message;
  if (error instanceof ApiError) {
    if (error.kind === 'redirect' || error.kind === 'unreadable') return UPLOAD_NOT_REACHED_MESSAGE;
    if (error.kind === 'network') {
      return 'The upload could not reach the server. Check your connection and try again. If your connection is fine, your Cloudflare Access sign-in may have expired: reload the page.';
    }
    if (error.code === 'payload_too_large' || error.status === 413) {
      return 'The server says this image is too large. Choose a smaller image.';
    }
    if (error.code === 'unsupported_media' || error.status === 415) {
      return 'The server does not accept this type of image. Choose a JPEG, PNG, WebP or GIF file.';
    }
    if (error.code === 'forbidden' || error.status === 403) {
      return 'You do not have permission to upload images to this venture.';
    }
    if (error.code === 'not_found' || error.status === 404) {
      return 'The venture was not found, so the image could not be uploaded. Reload the page and try again.';
    }
    if (error.code === 'unauthenticated' || error.status === 401) {
      return 'You are signed out, so the image could not be uploaded. Sign in and try again.';
    }
    return error.message;
  }
  return 'The image could not be added. Try again.';
}

/**
 * /posts/new. The post belongs to a venture: the one chosen in the top bar, the only one the
 * user can see, or one picked here first. Picking here does not change the top bar.
 */
export function NewPostRoute() {
  const { status, venture, ventures } = useVenture();
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [changing, setChanging] = useState(false);
  const manageable = ventures.filter((item) => item.canManage);

  if (status === 'ready' && ventures.length === 0) {
    return (
      <>
        <h1>New post</h1>
        <p>You do not have access to any ventures yet.</p>
      </>
    );
  }
  const onlyId = ventures.length === 1 ? ventures[0]?.id : undefined;
  const targetId = changing ? undefined : (picked ?? venture?.id ?? onlyId);
  if (targetId === undefined) {
    return (
      <VentureStep
        ventures={manageable}
        onChoose={(id) => {
          setPicked(id);
          setChanging(false);
        }}
      />
    );
  }
  return (
    <WorkspaceProvider workspaceId={targetId} heading="New post">
      <ComposerPage
        post={undefined}
        onChangeVenture={ventures.length > 1 ? () => setChanging(true) : undefined}
      />
    </WorkspaceProvider>
  );
}

/** The step before the composer when it is not clear which venture the post is for. */
function VentureStep({
  ventures,
  onChoose,
}: {
  readonly ventures: readonly WorkspaceDto[];
  readonly onChoose: (id: string) => void;
}) {
  useDocumentTitle('New post');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  if (ventures.length === 0) {
    return (
      <>
        <h1>New post</h1>
        <p>You do not have permission to change posts in any venture.</p>
        <p>
          <Link to="/posts">Back to posts</Link>
        </p>
      </>
    );
  }
  return (
    <>
      <h1>New post</h1>
      <form
        noValidate
        aria-label="Choose a venture"
        onSubmit={(event) => {
          event.preventDefault();
          if (value === '') setError('Choose a venture.');
          else onChoose(value);
        }}
      >
        <SelectField
          label="Which venture is this post for?"
          value={value}
          onChange={(next) => {
            setValue(next);
            setError(undefined);
          }}
          placeholder="Choose a venture"
          options={ventures.map((item) => ({ value: item.id, label: item.name }))}
          error={error}
        />
        <button type="submit" className="secondary">
          Continue
        </button>
      </form>
    </>
  );
}

/** /posts/:postId. The venture is the post's own, whatever the top bar shows. */
export function PostRoute() {
  const { postId } = useParams();
  // The key makes React start from a clean state when moving between posts.
  return <ExistingPost key={postId} postId={postId ?? ''} />;
}

function ExistingPost({ postId }: { readonly postId: string }) {
  const { state } = useResource(
    useCallback((signal: AbortSignal) => getPost(postId, signal), [postId]),
  );
  useDocumentTitle(
    state.status === 'error' && state.error.code === 'not_found' ? 'Post not found' : 'Edit post',
  );

  if (state.status === 'loading') {
    return (
      <>
        <h1>Edit post</h1>
        <p role="status">Loading post.</p>
      </>
    );
  }
  if (state.status === 'error') {
    return (
      <>
        <h1>{state.error.code === 'not_found' ? 'Post not found' : 'Edit post'}</h1>
        {state.error.code === 'not_found' ? (
          <p>This post does not exist, or you do not have access to it.</p>
        ) : (
          <p className="form-error" role="alert">
            <span className="error-prefix">Error: </span>
            {state.error.message}
          </p>
        )}
        <p>
          <Link to="/posts">Back to posts</Link>
        </p>
      </>
    );
  }
  return (
    <WorkspaceProvider workspaceId={state.data.workspaceId} heading="Edit post">
      <ComposerPage post={state.data} onChangeVenture={undefined} />
    </WorkspaceProvider>
  );
}

function ComposerPage({
  post,
  onChangeVenture,
}: {
  readonly post: PostDto | undefined;
  readonly onChangeVenture: (() => void) | undefined;
}) {
  const { workspace } = useWorkspace();
  const existing = post !== undefined;
  useDocumentTitle(`${existing ? 'Edit post' : 'New post'} - ${workspace.name}`);

  if (!workspace.canManage) {
    return (
      <>
        <h1>{existing ? 'Edit post' : 'New post'}</h1>
        <p>You do not have permission to change posts in this venture.</p>
        <p>
          <Link to="/posts">Back to posts</Link>
        </p>
      </>
    );
  }
  return <ComposerForm post={post} onChangeVenture={onChangeVenture} />;
}

function wasJustCreated(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'saved' in state && state.saved === true;
}

/** What "Save and post now" reported on the page the post was created on, carried here by the router. */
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

function ComposerForm({
  post,
  onChangeVenture,
}: {
  readonly post: PostDto | undefined;
  readonly onChangeVenture: (() => void) | undefined;
}) {
  const { workspace, brands, accounts } = useWorkspace();
  const navigate = useNavigate();
  const location = useLocation();
  const timeZone = workspace.timezone;
  // A brand is chosen for the person only when the venture has exactly one. With several, none
  // is chosen: the first by name is not a reason to post there.
  const onlyBrandId = brands.length === 1 ? (brands[0]?.id ?? '') : '';

  /** A variant as the form holds it. The account's own mode is kept apart from the post's format. */
  const toVariantState = (variant: VariantDto, held: boolean): VariantState =>
    variantFromDto(
      variant,
      timeZone,
      held,
      accounts.find((account) => account.id === variant.socialAccountId)?.publishMode,
    );
  const postHeld = post !== undefined && isHeldForApproval(post.approvalState);

  const [brandId, setBrandId] = useState(post?.brandId ?? onlyBrandId);
  const [title, setTitle] = useState(post?.title ?? '');
  const [media, setMedia] = useState<MediaAssetDto | null>(post?.media ?? null);
  const [details, setDetails] = useState<PostDetailsState>(() => detailsFromPost(post));
  /** The details as last loaded or saved. The request says only what changed since. */
  const [initialDetails, setInitialDetails] = useState<PostDetailsState>(() =>
    detailsFromPost(post),
  );
  const [variants, setVariants] = useState<readonly VariantState[]>(
    () => post?.variants.map((variant) => toVariantState(variant, postHeld)) ?? [],
  );
  const [serverPost, setServerPost] = useState<PostDto | undefined>(post);
  const [baseline, setBaseline] = useState<FormSnapshot>(() =>
    snapshotOf(
      post?.brandId ?? onlyBrandId,
      post?.title ?? '',
      post?.media ?? null,
      post?.variants.map((variant) => toVariantState(variant, postHeld)) ?? [],
      detailsFromPost(post),
    ),
  );
  const campaignsState = useResource(
    useCallback((signal: AbortSignal) => listCampaigns(workspace.id, signal), [workspace.id]),
  ).state;
  const brandCampaigns: readonly CampaignDto[] =
    campaignsState.status === 'ready'
      ? campaignsState.data.filter((campaign) => campaign.brandId === brandId)
      : [];
  const [busyVariant, setBusyVariant] = useState<string | undefined>(undefined);
  const [outcome, setOutcome] = useState<PublishOutcome | undefined>(undefined);
  /** Variants the user has just sent for publishing, which are watched until they resolve. */
  const [watching, setWatching] = useState<readonly string[]>([]);
  const [pollRun, setPollRun] = useState(0);
  const [gaveUp, setGaveUp] = useState(false);
  const [saved, setSaved] = useState(wasJustCreated(location.state));
  const carried = postNowFromState(location.state);
  const [confirmingNow, setConfirmingNow] = useState<PostNowPlan | undefined>(undefined);
  const [postingNow, setPostingNow] = useState(false);
  const [nowResults, setNowResults] = useState(carried.results);
  const [nowProblem, setNowProblem] = useState(carried.error);
  const postNowButton = useRef<HTMLButtonElement | null>(null);
  const postNowCancel = useRef<HTMLButtonElement | null>(null);
  const postNowWasOpen = useRef(false);
  const [activeAccountId, setActiveAccountId] = useState<string | undefined>(undefined);
  const [deletingAll, setDeletingAll] = useState(false);
  const [allResults, setAllResults] = useState<readonly DeleteFromAccountsAccountDto[] | undefined>(
    undefined,
  );
  const [allProblem, setAllProblem] = useState<string | undefined>(undefined);
  const [mediaBusy, setMediaBusy] = useState<string | undefined>(undefined);
  const [mediaError, setMediaError] = useState<string | undefined>(undefined);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const fileId = useId();

  const form = useFormState(knownKeys(variants.length));
  const formRef = useFocusFirstError(form.errors);

  const known = knownKeys(variants.length);
  const brandAccounts = accounts.filter((account) => account.brandId === brandId);

  async function chooseImage(file: File) {
    setMediaError(undefined);
    setMediaBusy('Preparing image');
    try {
      const jpeg = await toJpeg(file);
      setMediaBusy('Uploading image');
      setMedia(await uploadMedia(workspace.id, jpeg.blob, file.name));
      setSaved(false);
    } catch (error) {
      setMediaError(describeMediaError(error));
    } finally {
      setMediaBusy(undefined);
    }
  }

  function changeVariant(
    index: number,
    patch: Partial<Pick<VariantState, 'caption' | 'schedule'>>,
  ) {
    setVariants((current) =>
      current.map((variant, position) => (position === index ? { ...variant, ...patch } : variant)),
    );
  }

  function toggleAccount(account: SocialAccountDto, ticked: boolean) {
    setVariants((current) =>
      ticked
        ? [...current, variantFromAccount(account)]
        : current.filter((variant) => variant.accountId !== account.id),
    );
  }

  function applySaved(updated: PostDto) {
    const held = isHeldForApproval(updated.approvalState);
    const nextVariants = updated.variants.map((variant) => toVariantState(variant, held));
    const nextDetails = detailsFromPost(updated);
    setBrandId(updated.brandId);
    setTitle(updated.title);
    setMedia(updated.media);
    setVariants(nextVariants);
    setDetails(nextDetails);
    setInitialDetails(nextDetails);
    setServerPost(updated);
    setBaseline(
      snapshotOf(updated.brandId, updated.title, updated.media, nextVariants, nextDetails),
    );
  }

  const dirty = isDirty(snapshotOf(brandId, title, media, variants, details), baseline);
  const latest = useRef({ dirty, applySaved, timeZone });
  useEffect(() => {
    latest.current = { dirty, applySaved, timeZone };
  });

  /** A result from checking the server. It never replaces what the user has typed. */
  const receivePolled = useCallback((updated: PostDto) => {
    if (!latest.current.dirty) {
      latest.current.applySaved(updated);
      return;
    }
    setServerPost(updated);
    // A variant that has started publishing can no longer be edited, so show it as the server has it.
    setVariants((current) =>
      current.map((variant) => {
        const fresh = updated.variants.find((item) => item.socialAccountId === variant.accountId);
        if (fresh === undefined) return variant;
        return {
          ...variant,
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

  async function runVariantAction(
    variantId: string,
    send: () => Promise<PostDto>,
    notice: string,
    startsPolling: boolean,
  ): Promise<void> {
    return runResultAction(
      variantId,
      async () => ({ post: await send() }),
      () => notice,
      startsPolling,
    );
  }

  /** Like `runVariantAction`, for a request whose answer decides what to tell the owner. */
  async function runResultAction<T extends { readonly post: PostDto }>(
    variantId: string,
    send: () => Promise<T>,
    noticeFor: (result: T) => string,
    startsPolling = false,
  ): Promise<void> {
    setBusyVariant(variantId);
    setOutcome(undefined);
    try {
      const result = await send();
      applySaved(result.post);
      setSaved(false);
      setOutcome({ variantId, kind: 'notice', messages: [noticeFor(result)] });
      if (startsPolling) {
        setWatching((current) => [...current, variantId]);
        setGaveUp(false);
        setPollRun((run) => run + 1);
      }
    } catch (error) {
      const failure = toApiError(error);
      setOutcome(
        failure.code === 'cannot_schedule' && failure.fields.length > 0
          ? {
              variantId,
              kind: 'error',
              lead: 'This post cannot be published to this account:',
              messages: failure.fields.map((field) => field.message),
            }
          : { variantId, kind: 'error', messages: [failure.message] },
      );
    } finally {
      setBusyVariant(undefined);
    }
  }

  function publishNow(variantId: string, body: PublishNowRequest): Promise<void> {
    return runVariantAction(
      variantId,
      () => publishVariantNow(variantId, body),
      'Publishing started.',
      true,
    );
  }

  function cancelScheduled(variantId: string): Promise<void> {
    return runVariantAction(
      variantId,
      () => cancelVariant(variantId),
      'Scheduled post cancelled.',
      false,
    );
  }

  function undoPosted(variantId: string): Promise<void> {
    return runVariantAction(
      variantId,
      () => undoVariantPosted(variantId),
      'Put back on the ready to post list.',
      false,
    );
  }

  /** One request that deletes from the chosen published accounts. The post stays. */
  async function deleteFromAccounts(variantIds: readonly string[]): Promise<void> {
    setDeletingAll(true);
    setAllResults(undefined);
    setAllProblem(undefined);
    setOutcome(undefined);
    try {
      const result = await deletePostFromAccounts(post?.id ?? '', variantIds);
      applySaved(result.post);
      setSaved(false);
      setAllResults(result.results);
    } catch (error) {
      setAllProblem(toApiError(error).message);
    } finally {
      setDeletingAll(false);
    }
  }

  function checkStillThere(variant: VariantDto): Promise<void> {
    const label = PLATFORM_RULES[variant.platform].label;
    return runResultAction(
      variant.id,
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
    );
  }

  function deleteFromPlatform(variant: VariantDto): Promise<void> {
    const label = PLATFORM_RULES[variant.platform].label;
    return runResultAction(
      variant.id,
      () => deleteVariantFromPlatform(variant.id),
      (result) =>
        result.outcome === 'removed'
          ? `Deleted from ${label}.`
          : `This post was already gone from ${label}. It is marked as deleted.`,
    );
  }

  function markDeleted(variant: VariantDto): Promise<void> {
    const label = PLATFORM_RULES[variant.platform].label;
    return runResultAction(
      variant.id,
      () => markVariantDeleted(variant.id),
      (result) =>
        result.checked === 'gone'
          ? `Marked as deleted. ${label} confirmed that the post is gone.`
          : result.checked === 'unknown'
            ? `Marked as deleted. The app could not check with ${label} that the post is gone.`
            : `Marked as deleted. The app cannot check ${label}, so this is on your word.`,
    );
  }

  /** The saved copy of a variant, for the ones that exist on the server. */
  function savedVariant(accountId: string): VariantDto | undefined {
    return serverPost?.variants.find((variant) => variant.socialAccountId === accountId);
  }

  function publishingBlock(accountId: string): ReactNode {
    const variant = savedVariant(accountId);
    if (variant === undefined) return null;
    return (
      <PublishingBlock
        variant={variant}
        timeZone={timeZone}
        canManage={workspace.canManage}
        dirty={dirty}
        held={serverPost !== undefined && isHeldForApproval(serverPost.approvalState)}
        busy={busyVariant !== undefined}
        outcome={outcome?.variantId === variant.id ? outcome : undefined}
        onPublish={(body) => publishNow(variant.id, body)}
        onCancel={() => cancelScheduled(variant.id)}
        onUndoPosted={() => undoPosted(variant.id)}
        onCheck={() => checkStillThere(variant)}
        onDeleteFromPlatform={() => deleteFromPlatform(variant)}
        onMarkDeleted={() => markDeleted(variant)}
      />
    );
  }

  useEffect(() => {
    const open = confirmingNow !== undefined;
    if (postNowWasOpen.current !== open) {
      if (open) postNowCancel.current?.focus();
      else postNowButton.current?.focus();
      postNowWasOpen.current = open;
    }
  }, [confirmingNow]);

  function buildRequest(): { data: SavePostRequest } | { errors: FieldErrors } {
    setSaved(false);
    setNowResults(undefined);
    setNowProblem(undefined);
    const errors: Record<string, string> = {};
    if (brandId === '') errors['brandId'] = 'Choose a brand.';

    const now = Date.now();
    // A post waiting for approval keeps its times as plans, so a time already past is accepted
    // here and refused when the post is approved.
    const planning = details.hold;
    const inputs = variants.map((variant, index) => {
      const fixed = fixedOf(variant);
      if (fixed !== undefined) {
        return {
          socialAccountId: variant.accountId,
          caption: fixed.caption,
          scheduledAt: fixed.scheduledAt,
        };
      }
      let scheduledAt: string | null = null;
      if (variant.schedule.trim() !== '') {
        const key = `variants.${index}.scheduledAt`;
        try {
          const at = zonedInputToUtc(variant.schedule, timeZone);
          if (!planning && at.getTime() <= now) errors[key] = 'Choose a time in the future.';
          else scheduledAt = at.toISOString();
        } catch (error) {
          if (!(error instanceof InvalidLocalTimeError)) throw error;
          errors[key] = error.message;
        }
      }
      return { socialAccountId: variant.accountId, caption: variant.caption, scheduledAt };
    });

    const parsed = savePostRequestSchema.safeParse({
      brandId,
      title,
      mediaAssetId: media?.id ?? null,
      variants: inputs,
      ...detailsToRequest(details, initialDetails),
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const path = issue.path.join('.');
        const key = known.includes(path) ? path : FORM_KEY;
        // Messages already set above take priority.
        if (errors[key] === undefined) addError(errors, key, describeIssue(issue, labelFor(path)));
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
          applySaved(await updatePost(post.id, data));
          setSaved(true);
        }
      },
      onError: saveErrors,
    });
  }

  /** Asks first. Nothing is saved or posted until the question is confirmed. */
  function askPostNow() {
    setNowResults(undefined);
    setNowProblem(undefined);
    if (details.hold) {
      setNowProblem(
        'This post needs approval, so it cannot be posted now. Untick "Needs approval before it is scheduled", or approve it on the Needs approval page.',
      );
      return;
    }
    const plan = planPostNow(
      variants.map((variant) => ({
        accountId: variant.accountId,
        platform: variant.platform,
        handle: variant.handle,
        publishMode: variantPublishMode(variant.publishMode, effectiveFormat),
        caption: fixedOf(variant)?.caption ?? variant.caption,
        schedule: variant.schedule,
        locked: variant.locked !== undefined,
      })),
      serverPost?.variants ?? [],
      media,
      new Date(),
      details.format === '' ? null : details.format,
    );
    if (plan.automatic.length + plan.byHand.length === 0) {
      setNowProblem(
        variants.length === 0
          ? 'There is nothing to post. Choose at least one account.'
          : `Nothing can be posted now. ${plan.skipped
              .map((item) => `${item.name}: ${item.reasons.join(' ')}`)
              .join(' ')}`,
      );
      return;
    }
    setConfirmingNow(plan);
  }

  /** Saves exactly as Save does. Only if that works, posts to every account that can be posted now. */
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
          setSaved(true);
          setNowResults(posted?.results);
          setNowProblem(problem);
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

  const effectiveFormat: PostFormat = effectivePostFormat(
    details.format === '' ? null : details.format,
    media !== null,
  );
  const previewSource =
    variants.find((variant) => variant.accountId === activeAccountId) ?? variants[0];
  const previewVariant =
    previewSource === undefined
      ? undefined
      : {
          platform: previewSource.platform,
          handle: previewSource.handle,
          caption: fixedOf(previewSource)?.caption ?? previewSource.caption,
        };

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

  return (
    <div className="composer">
      <div className="composer-main">
        <p className="back-link">
          <Link to="/posts">Back to posts</Link>
        </p>
        <h1>{post === undefined ? 'New post' : 'Edit post'}</h1>
        <p className="composer-venture">
          Venture: <strong>{workspace.name}</strong>
          {post === undefined && onChangeVenture !== undefined && (
            <>
              {' '}
              <button type="button" className="sm" onClick={onChangeVenture}>
                Change venture
              </button>
            </>
          )}
        </p>
        {post !== undefined && (
          <p className="meta" aria-live="polite">
            {awaiting
              ? gaveUp
                ? 'Still waiting. Reload the page to check again.'
                : 'Checking for the result'
              : ''}
          </p>
        )}
        <form
          noValidate
          ref={formRef}
          aria-label={post === undefined ? 'New post' : 'Edit post'}
          onSubmit={handleSubmit}
        >
          {post === undefined ? (
            <SelectField
              label="Brand"
              value={brandId}
              onChange={(value) => {
                setBrandId(value);
                setVariants([]);
                setDetails((current) => ({ ...current, campaignId: '' }));
              }}
              options={brands.map((brand: BrandDto) => ({ value: brand.id, label: brand.name }))}
              {...(brands.length > 1 ? { placeholder: 'Choose a brand' } : {})}
              error={form.errors['brandId']}
            />
          ) : (
            <p>Brand: {post.brandName}</p>
          )}

          <TextField
            label="Internal title (optional)"
            hint="Only used in this app to tell posts apart. It is never published."
            value={title}
            onChange={setTitle}
            error={form.errors['title']}
          />

          <div className="field">
            <label htmlFor={fileId}>Image</label>
            <p className="hint" id={`${fileId}-hint`}>
              Choose a JPEG, PNG, WebP or GIF file. It is converted to JPEG in your browser before
              it is uploaded.
            </p>
            <input
              id={fileId}
              ref={fileInput}
              type="file"
              accept="image/*"
              disabled={mediaBusy !== undefined}
              aria-describedby={`${fileId}-hint`}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file !== undefined) void chooseImage(file);
              }}
            />
            {mediaBusy !== undefined && <p role="status">{mediaBusy}.</p>}
            {mediaError !== undefined && (
              <p className="field-error" role="alert">
                <span className="error-prefix">Error: </span>
                {mediaError}
              </p>
            )}
            {form.errors['mediaAssetId'] !== undefined && (
              <p className="field-error" role="alert">
                <span className="error-prefix">Error: </span>
                {form.errors['mediaAssetId']}
              </p>
            )}
            {media !== null && (
              <MediaPreview
                key={media.id}
                media={media}
                onRemove={() => {
                  setMedia(null);
                  setSaved(false);
                  fileInput.current?.focus();
                }}
              />
            )}
          </div>

          <PostDetailsSection
            details={details}
            onChange={(patch) => {
              setSaved(false);
              setDetails((current) => ({
                ...current,
                ...patch,
                ...(patch.plan === 'week' && current.weekday === '' && patch.weekday === undefined
                  ? { weekday: '1' }
                  : {}),
              }));
            }}
            campaigns={brandCampaigns}
            errors={form.errors}
            post={serverPost}
            timeZone={timeZone}
          />

          <fieldset className="accounts-picker">
            <legend>Accounts</legend>
            {brandId === '' ? (
              <p>Choose a brand to see its accounts.</p>
            ) : brandAccounts.length === 0 ? (
              <p>
                This brand has no social accounts. Add one on the{' '}
                <Link to={`/ventures/${encodeURIComponent(workspace.id)}`}>
                  page of {workspace.name}
                </Link>
                .
              </p>
            ) : (
              brandAccounts.map((account) => {
                const variant = variants.find((item) => item.accountId === account.id);
                const locked = variant?.locked !== undefined;
                return (
                  <label key={account.id} className="check">
                    <input
                      type="checkbox"
                      checked={variant !== undefined}
                      disabled={locked}
                      onChange={(event) => toggleAccount(account, event.target.checked)}
                    />
                    <span>
                      {formatAccountWithPlatform(account.platform, account.handle)}
                      {variant?.locked !== undefined &&
                        `, ${VARIANT_STATUS_LABELS[variant.locked.status]}, cannot be removed`}
                      {variant?.deleted !== undefined &&
                        `, ${VARIANT_STATUS_LABELS[variant.deleted.status]}, untick to remove it from this post`}
                    </span>
                  </label>
                );
              })
            )}
            {brandId !== '' && variants.length === 0 && (
              <p className="meta">
                No accounts selected. This will be saved as a draft that is not going anywhere yet.
              </p>
            )}
          </fieldset>

          <RecommendedSlots
            workspaceId={workspace.id}
            timeZone={timeZone}
            postId={serverPost?.id}
            {...planFieldsOf(details, initialDetails, serverPost?.plannedOn ?? null)}
            accounts={slotAccountsOf(
              variants.filter((variant) => fixedOf(variant) === undefined),
              timeZone,
            )}
            canManage={workspace.canManage}
            onUse={(accountId, at) => {
              setSaved(false);
              setVariants((current) =>
                current.map((variant) =>
                  variant.accountId === accountId && fixedOf(variant) === undefined
                    ? { ...variant, schedule: utcToZonedInput(at, timeZone) }
                    : variant,
                ),
              );
            }}
          />

          {variants.map((variant, index) => {
            const fixed = fixedOf(variant);
            return fixed !== undefined ? (
              <LockedVariant
                key={variant.accountId}
                variant={variant}
                locked={fixed}
                deleted={variant.deleted !== undefined}
                publishing={publishingBlock(variant.accountId)}
                onActivate={() => setActiveAccountId(variant.accountId)}
              />
            ) : (
              <VariantFieldset
                key={variant.accountId}
                index={index}
                variant={variant}
                workspace={workspace}
                media={media}
                format={details.format === '' ? null : details.format}
                held={details.hold}
                errors={form.errors}
                publishing={publishingBlock(variant.accountId)}
                onChange={(patch) => changeVariant(index, patch)}
                onActivate={() => setActiveAccountId(variant.accountId)}
              />
            );
          })}

          <FormError errors={form.errors} />
          {saved && <p role="status">Post saved.</p>}
          {confirmingNow === undefined ? (
            <div className="actions">
              <button
                type="submit"
                className="primary"
                disabled={form.pending || postingNow || mediaBusy !== undefined}
              >
                Save
              </button>
              <button
                type="button"
                ref={postNowButton}
                disabled={form.pending || postingNow || mediaBusy !== undefined}
                onClick={askPostNow}
              >
                Save and post now
              </button>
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
          <PostNowResult results={nowResults} problem={nowProblem} />
        </form>

        {post !== undefined && (
          <DeleteFromAccounts
            variants={serverPost?.variants ?? post.variants}
            dirty={dirty}
            busy={deletingAll || busyVariant !== undefined}
            results={allResults}
            problem={allProblem}
            onRun={deleteFromAccounts}
          />
        )}
        {post !== undefined && (
          <DeletePost
            postId={post.id}
            variants={serverPost?.variants ?? post.variants}
            onDeleted={() => void navigate('/posts')}
          />
        )}
      </div>
      <PostPreview media={media} variant={previewVariant} />
    </div>
  );
}

function PostNowResult({
  results,
  problem,
}: {
  readonly results: readonly PublishPostNowAccountDto[] | undefined;
  readonly problem: string | undefined;
}) {
  if (results === undefined && problem === undefined) return null;
  const publishing = results?.filter((item) => item.outcome === 'publishing') ?? [];
  const byHand = results?.filter((item) => item.outcome === 'ready_to_post') ?? [];
  const skipped = results?.filter((item) => item.outcome === 'skipped') ?? [];
  const names = distinctAccountNames(
    (results ?? []).map((item) => ({
      accountId: item.socialAccountId,
      platform: item.platform,
      handle: item.handle,
    })),
  );
  const nameOf = (item: PublishPostNowAccountDto): string =>
    names.get(item.socialAccountId) ?? formatAccountName(item.platform, item.handle);
  return (
    <section className="panel" aria-label="Result of save and post now">
      {problem !== undefined && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}
      {results !== undefined && (
        <div role="status">
          <h2>Posted now</h2>
          {results.length === 0 && <p>This post has no accounts, so nothing was posted.</p>}
          {publishing.length > 0 && (
            <p>
              Publishing now: {joinNames(publishing.map(nameOf))}. The status of each account below
              updates by itself.
            </p>
          )}
          {byHand.length > 0 && (
            <p>
              Ready to post by hand: {joinNames(byHand.map(nameOf))}. Post it yourself, then mark it
              as posted on the <Link to="/ready-to-post">Ready to post</Link> page.
            </p>
          )}
          {skipped.length > 0 && (
            <>
              <p>Not posted:</p>
              <ul>
                {skipped.map((item) => (
                  <li key={item.variantId}>
                    {nameOf(item)}: {item.reasons.join(' ')}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function counterText(caption: string, platform: Platform): string {
  const rules = PLATFORM_RULES[platform];
  const length = [...caption].length;
  const hashtags = countHashtags(caption);
  const lengthText = `${NUMBER.format(length)} of ${NUMBER.format(rules.captionMaxLength)} characters${
    length > rules.captionMaxLength ? ' (over the limit)' : ''
  }`;
  if (rules.maxHashtags === null) return lengthText;
  const hashtagText = `${hashtags} of ${rules.maxHashtags} hashtags${
    hashtags > rules.maxHashtags ? ' (over the limit)' : ''
  }`;
  return `${lengthText}, ${hashtagText}`;
}

interface VariantFieldsetProps {
  readonly index: number;
  readonly variant: VariantState;
  readonly workspace: WorkspaceDto;
  readonly media: MediaAssetDto | null;
  /** The format chosen for the post, or null for the default. */
  readonly format: PostFormat | null;
  /** The post waits for approval, so the time is a plan and nothing is scheduled. */
  readonly held: boolean;
  readonly errors: FieldErrors;
  readonly publishing: ReactNode;
  readonly onChange: (patch: Partial<Pick<VariantState, 'caption' | 'schedule'>>) => void;
  /** The focus moved into this account's card, so the preview should show it. */
  readonly onActivate: () => void;
}

function VariantFieldset({
  index,
  variant,
  workspace,
  media,
  format,
  held,
  errors,
  publishing,
  onChange,
  onActivate,
}: VariantFieldsetProps) {
  const id = useId();
  const counterId = `${id}-counter`;
  const problemsId = `${id}-problems`;
  const rules = PLATFORM_RULES[variant.platform];
  const scheduling = variant.schedule.trim() !== '';
  const problems = schedulingProblems(
    variant.platform,
    { caption: variant.caption },
    media,
    format,
  );
  const mode = variantPublishMode(variant.publishMode, format);
  const reasons = errors[`variants.${index}`]?.split('\n');

  return (
    <fieldset className="variant" onFocus={onActivate}>
      <legend>{formatPlatformAccount(variant.platform, variant.handle)}</legend>
      {publishing}
      {reasons !== undefined && (
        <div className="field-error" role="alert">
          <p>
            <span className="error-prefix">Error: </span>
            This post cannot be scheduled for this account:
          </p>
          <ul>
            {reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
      <TextAreaField
        label="Caption"
        rows={6}
        value={variant.caption}
        onChange={(caption) => onChange({ caption })}
        error={errors[`variants.${index}.caption`]}
        describedById={counterId}
      />
      <p className="meta" id={counterId}>
        {counterText(variant.caption, variant.platform)}
      </p>
      {formatIsByHand(format) && (
        <p className="notice" role="note">
          {BY_HAND_FORMAT_NOTICE}
        </p>
      )}
      <TextField
        label={
          held
            ? `Planned time (${workspace.timezone} time)`
            : `Schedule for (${workspace.timezone} time)`
        }
        hint={
          held
            ? 'Nothing is scheduled until the post is approved. Leave empty to use the time from the schedule settings, if the post has a planned day.'
            : mode === 'manual'
              ? `Leave empty to keep this as a draft. At this time the post becomes ready to post. The app does not post it to ${rules.label} for you.`
              : 'Leave empty to keep this as a draft.'
        }
        type="datetime-local"
        value={variant.schedule}
        onChange={(schedule) => onChange({ schedule })}
        error={errors[`variants.${index}.scheduledAt`]}
        {...(problems.length > 0 ? { describedById: problemsId } : {})}
      />
      {problems.length > 0 && (
        <div id={problemsId} className={scheduling && !held ? 'field-error' : 'meta'}>
          <p>
            {scheduling && !held ? (
              <>
                <span className="error-prefix">Error: </span>
                This cannot be scheduled yet:
              </>
            ) : (
              'This cannot be scheduled until these are fixed:'
            )}
          </p>
          <ul>
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
    </fieldset>
  );
}

function LockedVariant({
  variant,
  locked,
  deleted,
  publishing,
  onActivate,
}: {
  readonly variant: VariantState;
  readonly locked: VariantDto;
  /** The post was deleted from its platform, so the account can be removed from this post. */
  readonly deleted: boolean;
  readonly publishing: ReactNode;
  readonly onActivate: () => void;
}) {
  return (
    <fieldset className="variant variant-locked" onFocus={onActivate}>
      <legend>{formatPlatformAccount(variant.platform, variant.handle)}</legend>
      <p>
        {deleted
          ? 'This account cannot be changed because its post was deleted. Untick the account to remove it from this post.'
          : 'This account cannot be changed because it is publishing or has been published.'}
      </p>
      {publishing}
      <dl className="details">
        <dt>Caption</dt>
        <dd className="caption-text">{locked.caption === '' ? 'No caption.' : locked.caption}</dd>
      </dl>
    </fieldset>
  );
}

function DeleteFromAccounts({
  variants,
  dirty,
  busy,
  results,
  problem,
  onRun,
}: {
  readonly variants: readonly VariantDto[];
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly results: readonly DeleteFromAccountsAccountDto[] | undefined;
  readonly problem: string | undefined;
  readonly onRun: (variantIds: readonly string[]) => Promise<void>;
}) {
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const button = useRef<HTMLButtonElement | null>(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const rows = planDeleteFromAccounts(variants);
  const names = distinctAccountNames(
    variants.map((variant) => ({
      accountId: variant.socialAccountId,
      platform: variant.platform,
      handle: variant.handle,
    })),
  );

  useEffect(() => {
    if (previous.current !== choosing) {
      if (choosing) cancel.current?.focus();
      else button.current?.focus();
      previous.current = choosing;
    }
  }, [choosing]);

  // Only the accounts still published can be chosen, whatever was ticked before a refresh.
  const ticked = rows.filter((row) => selected.has(row.variantId));
  const count = ticked.length;
  const offered = offersDeleteFromAccounts(variants);

  function open(): void {
    setSelected(new Set(rows.map((row) => row.variantId)));
    setChoosing(true);
  }

  function toggle(variantId: string, on: boolean): void {
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(variantId);
      else next.delete(variantId);
      return next;
    });
  }

  // Nothing to choose between with fewer than two published accounts. The result of a run stays
  // visible even when it leaves fewer than two.
  if (!offered && results === undefined) return null;
  return (
    <section className="panel" aria-labelledby="delete-accounts-heading">
      <h2 id="delete-accounts-heading">Delete from accounts</h2>
      <p className="hint">
        Deletes this post on the platforms of the accounts you choose. The post stays in this app
        and each of those accounts shows as Deleted.
      </p>
      {offered &&
        (dirty ? (
          <p>Save your changes before deleting.</p>
        ) : choosing ? (
          <ConfirmAction
            groupLabel="Confirm deleting from accounts"
            question="Choose the accounts to delete this post from. This cannot be undone. The post stays in this app."
            confirmLabel={`Delete from ${count} ${count === 1 ? 'account' : 'accounts'}`}
            confirmDisabled={count === 0}
            pending={busy}
            cancelRef={cancel}
            onConfirm={() =>
              void onRun(ticked.map((row) => row.variantId)).then(() => setChoosing(false))
            }
            onCancel={() => setChoosing(false)}
          >
            <fieldset className="accounts-picker">
              <legend>Accounts to delete from</legend>
              <div className="actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setSelected(new Set(rows.map((row) => row.variantId)))}
                >
                  Select all
                </button>
                <button type="button" disabled={busy} onClick={() => setSelected(new Set())}>
                  Select none
                </button>
              </div>
              {rows.map((row) => (
                <label key={row.variantId} className="check">
                  <input
                    type="checkbox"
                    checked={selected.has(row.variantId)}
                    disabled={busy}
                    onChange={(event) => toggle(row.variantId, event.target.checked)}
                  />
                  <span>
                    {row.name}
                    <br />
                    <span className="meta">{row.text}</span>
                    {row.url !== null && (
                      <>
                        {' '}
                        <a href={row.url} target="_blank" rel="noreferrer">
                          Open the post
                        </a>
                      </>
                    )}
                  </span>
                </label>
              ))}
            </fieldset>
          </ConfirmAction>
        ) : (
          <button type="button" ref={button} disabled={busy} onClick={open}>
            Delete from accounts…
          </button>
        ))}
      {problem !== undefined && (
        <p className="field-error" role="alert">
          <span className="error-prefix">Error: </span>
          {problem}
        </p>
      )}
      {results !== undefined && (
        <div role="status">
          <h3>Result</h3>
          <ul>
            {results.map((result) => {
              const line = describeDeleteFromAccounts(
                result,
                `${names.get(result.socialAccountId) ?? result.handle} (${PLATFORM_RULES[result.platform].label})`,
              );
              return (
                <li key={result.variantId}>
                  {line.text}
                  {line.url !== null && (
                    <>
                      {' '}
                      <a href={line.url} target="_blank" rel="noreferrer">
                        Open the post on {PLATFORM_RULES[result.platform].label}
                      </a>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

function DeletePost({
  postId,
  variants,
  onDeleted,
}: {
  readonly postId: string;
  readonly variants: readonly VariantDto[];
  readonly onDeleted: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  const previous = useRef(false);
  const plan = planDeletePost(variants);

  useEffect(() => {
    if (previous.current !== confirming) {
      if (confirming) cancelButton.current?.focus();
      else deleteButton.current?.focus();
      previous.current = confirming;
    }
  }, [confirming]);

  const typed = needsTypedDeleteConfirmation(variants);
  return (
    <section className="danger-zone" aria-labelledby="delete-post-heading">
      <p className="danger-zone-label">Danger area</p>
      <h2 id="delete-post-heading">Delete post</h2>
      <p>
        Deletes the whole post: every account it was published to, where the app can, and then the
        post itself, with its captions and schedule, from this app. This cannot be undone.
      </p>
      {confirming ? (
        <ConfirmDelete
          groupLabel="Confirm deleting this post"
          question={
            typed
              ? 'Delete this whole post? This cannot be undone.'
              : 'Delete this post? This cannot be undone.'
          }
          confirmLabel={typed ? 'Delete post and everything on it' : 'Confirm delete'}
          requireWord={typed ? DELETE_CONFIRMATION_WORD : undefined}
          cancelRef={cancelButton}
          remove={() => deletePost(postId)}
          onCancel={() => setConfirming(false)}
          onDeleted={onDeleted}
        >
          {plan.lines.length > 0 && (
            <>
              <p>What will happen to each account:</p>
              <ul>
                {plan.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
          {typed && (
            <p>
              The post, its captions and its schedule will be removed from this app. This cannot be
              undone.
            </p>
          )}
        </ConfirmDelete>
      ) : (
        <button
          type="button"
          className="danger"
          ref={deleteButton}
          onClick={() => setConfirming(true)}
        >
          Delete post
        </button>
      )}
    </section>
  );
}
