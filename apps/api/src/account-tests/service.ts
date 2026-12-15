import { and, count, desc, eq, gte, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import {
  ACCOUNT_TEST_HOURLY_LIMIT,
  ACCOUNT_TEST_STEPS,
  DEFAULT_TEST_CAPTION,
  INSTAGRAM_DELETE_PERMISSION_MESSAGE,
  MEDIA_MIME_TYPE,
  NO_API_REMOVAL_PLATFORMS,
  PLATFORM_RULES,
  TIKTOK_NO_TEST_MESSAGE,
  formatAccountName,
} from '@sp/contracts';
import type {
  AccountLastTestDto,
  AccountTestDto,
  AccountTestFailure,
  AccountTestStep,
  AccountTestStepStatus,
  AppDeletion,
  Platform,
  StartAccountTestsRequest,
  StartAccountTestsResponse,
} from '@sp/contracts';
import { publishModeOf } from '../accounts/publish-mode.js';
import type { AccountTest, Database } from '../db/index.js';
import { schema } from '../db/index.js';
import type { StoredTestSteps } from '../db/schema.js';
import { conflict, forbidden, notFound } from '../http/errors.js';
import type { Logger } from '../logger.js';
import type { MediaStorage } from '../media/storage.js';
import type {
  ExistsOutcome,
  PostReference,
  ProviderRegistry,
  RemoveOutcome,
} from '../publishing/provider.js';
import { getWorkspaceAccess } from '../workspaces/access.js';
import { TEST_IMAGE_HEIGHT, TEST_IMAGE_WIDTH, testImageBytes } from './test-image.js';

const {
  accountTests,
  brands,
  mediaAssets,
  metaConnections,
  postMedia,
  posts,
  publicationVariants,
  socialAccounts,
  workspaces,
} = schema;

/**
 * "Test this account": post a labelled test post, check it is there, delete it, check it is gone.
 *
 * How it works, and why it is built this way:
 *
 * - The test is a row in `account_tests` that the scheduler drives. Starting one only writes the
 *   row (`queued`), so no request waits for a platform. Tests run one at a time.
 * - Posting reuses the publishing engine. When a test becomes active the engine is given an
 *   ordinary post and variant (a card with the test image and the caption) in the organisation's
 *   hidden internal workspace, so the same claim, checkpoint, `in_progress`, recovery and
 *   "an unclear result is settled by asking, never by sending again" rules apply, with the
 *   same provider code. Nobody can see that workspace, so the post appears in no list, count,
 *   calendar, search, campaign or import. When publishing ends the post, variant and image are
 *   removed and what delete and exists need (the platform's ID, address, checkpoint) is kept on
 *   the test row.
 * - The other steps (is it there, delete it, is it gone) call the provider's `exists` and
 *   `remove`, each recorded before and after. Both are safe to repeat, so a restart at any point
 *   only asks again.
 * - A test post is never silently left live: a failed delete leaves the test `failed` with the
 *   post `live`, which shows on the Accounts page and in "Needs you" until it is deleted again
 *   or the person marks it as deleted.
 */
export interface AccountTestDeps {
  readonly db: Database;
  readonly storage: MediaStorage;
  readonly providers: ProviderRegistry;
  readonly logger: Logger;
  readonly now?: () => Date;
}

const clock = (deps: { readonly now?: (() => Date) | undefined }): Date =>
  deps.now?.() ?? new Date();
const labelOf = (platform: Platform): string => PLATFORM_RULES[platform].label;

/** While a test is in flight the scheduler looks at it this often. */
export const TEST_POLL_MS = 5_000;
const HOUR_MS = 60 * 60 * 1000;
/** A test still going after this long has stopped moving. */
export const STUCK_AFTER_MS = 2 * HOUR_MS;

const HIDDEN_WORKSPACE_SLUG = '_connection-tests';

// ---------- Steps ----------

function freshSteps(): StoredTestSteps {
  const blank = { status: 'pending' as const, startedAt: null, finishedAt: null, message: null };
  return {
    posting: { ...blank },
    on_platform: { ...blank },
    deleting: { ...blank },
    gone: { ...blank },
  };
}

function setStep(
  steps: StoredTestSteps,
  step: AccountTestStep,
  status: AccountTestStepStatus,
  now: Date,
  message: string | null = null,
): StoredTestSteps {
  const current = steps[step];
  return {
    ...steps,
    [step]: {
      status,
      startedAt: status === 'pending' ? null : (current.startedAt ?? now.getTime()),
      finishedAt:
        status === 'done' || status === 'failed' || status === 'skipped' ? now.getTime() : null,
      message,
    },
  };
}

// ---------- Rows and DTOs ----------

interface TestRow {
  readonly test: AccountTest;
  readonly platform: Platform;
  readonly handle: string;
}

function loadRows(db: Database, where: ReturnType<typeof eq> | undefined): TestRow[] {
  return db
    .select({
      test: accountTests,
      platform: socialAccounts.platform,
      handle: socialAccounts.handle,
    })
    .from(accountTests)
    .innerJoin(socialAccounts, eq(socialAccounts.id, accountTests.socialAccountId))
    .where(where)
    .orderBy(desc(accountTests.createdAt), desc(accountTests.id))
    .all();
}

/** The test post may still be on the platform and nobody has dealt with it. */
export function isUnresolved(test: AccountTest): boolean {
  return (
    test.status === 'failed' &&
    (test.postState === 'live' || test.postState === 'unknown') &&
    test.resolvedAt === null
  );
}

function canRetryDelete(test: AccountTest): boolean {
  return isUnresolved(test) && test.externalPostId !== null;
}

function durationOf(test: AccountTest, now: Date): number | null {
  if (test.startedAt === null) return null;
  return Math.max((test.finishedAt ?? now).getTime() - test.startedAt.getTime(), 0);
}

export function toTestDto({ test, platform, handle }: TestRow, now: Date): AccountTestDto {
  return {
    id: test.id,
    socialAccountId: test.socialAccountId,
    workspaceId: test.workspaceId,
    platform,
    handle,
    batchId: test.batchId,
    status: test.status,
    caption: test.caption,
    steps: ACCOUNT_TEST_STEPS.map((step) => {
      const stored = test.steps[step];
      const started = stored.startedAt;
      const finished = stored.finishedAt;
      return {
        step,
        status: stored.status,
        startedAt: started === null ? null : new Date(started).toISOString(),
        finishedAt: finished === null ? null : new Date(finished).toISOString(),
        durationMs: started === null ? null : Math.max((finished ?? now.getTime()) - started, 0),
        message: stored.message,
      };
    }),
    postState: test.postState,
    address: test.externalUrl,
    failure: test.failure,
    message: test.message,
    createdAt: test.createdAt.toISOString(),
    startedAt: test.startedAt?.toISOString() ?? null,
    finishedAt: test.finishedAt?.toISOString() ?? null,
    durationMs: durationOf(test, now),
    unresolved: isUnresolved(test),
    canRetryDelete: canRetryDelete(test),
  };
}

export function getTestRow(db: Database, testId: string): TestRow | undefined {
  return loadRows(db, eq(accountTests.id, testId))[0];
}

/**
 * Tests the user can see: every active one, every unresolved one, and any started in the last
 * day, newest first, for the given workspaces.
 */
export function listTests(
  db: Database,
  workspaceIds: readonly string[],
  now: Date,
  accountId?: string,
): AccountTestDto[] {
  if (workspaceIds.length === 0) return [];
  const since = new Date(now.getTime() - 24 * HOUR_MS);
  const rows = loadRows(
    db,
    and(
      inArray(accountTests.workspaceId, [...workspaceIds]),
      accountId === undefined ? undefined : eq(accountTests.socialAccountId, accountId),
      or(
        inArray(accountTests.status, ['queued', 'running']),
        gte(accountTests.createdAt, since),
        and(
          eq(accountTests.status, 'failed'),
          inArray(accountTests.postState, ['live', 'unknown']),
          isNull(accountTests.resolvedAt),
        ),
      ),
    ),
  ).slice(0, 100);
  return rows.map((row) => toTestDto(row, now));
}

/** The latest test of each account, for the account list. */
export function lastTestsByAccount(
  db: Database,
  accountIds: readonly string[],
  now: Date,
): Map<string, AccountLastTestDto> {
  const found = new Map<string, AccountLastTestDto>();
  if (accountIds.length === 0) return found;
  const rows = db
    .select()
    .from(accountTests)
    .where(inArray(accountTests.socialAccountId, [...accountIds]))
    .orderBy(desc(accountTests.createdAt), desc(accountTests.id))
    .all();
  for (const test of rows) {
    if (found.has(test.socialAccountId)) continue;
    found.set(test.socialAccountId, {
      id: test.id,
      status: test.status,
      finishedAt: test.finishedAt?.toISOString() ?? null,
      durationMs: durationOf(test, now),
      unresolved: isUnresolved(test),
      message: test.message,
    });
  }
  return found;
}

/**
 * Whether the app can delete a post on this account itself, as far as it knows. Facebook and
 * Discord are known to be deletable by the app. Instagram is what the last attempt learned.
 */
export function appDeletionOf(
  platform: Platform,
  instagramState: 'unknown' | 'works' | 'refused' | null,
  automatic: boolean,
): AppDeletion {
  if (!automatic) return 'by_hand';
  // TikTok's API cannot delete a post, so a post made there is always deleted by hand.
  if (NO_API_REMOVAL_PLATFORMS.includes(platform)) return 'by_hand';
  if (platform !== 'instagram') return 'app';
  if (instagramState === 'works') return 'app';
  if (instagramState === 'refused') return 'by_hand';
  return 'unknown';
}

// ---------- Starting ----------

function describeWait(ms: number): string {
  const minutes = Math.max(Math.ceil(ms / 60_000), 1);
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

/**
 * Queues a test for each named account. Access is checked for every account first, and a
 * stranger's account is "not found". An account that cannot be tested now is reported in
 * `refused` with the reason, and the others are queued.
 */
export function startAccountTests(
  deps: AccountTestDeps,
  userId: string,
  body: StartAccountTestsRequest,
): StartAccountTestsResponse {
  const { db } = deps;
  const now = clock(deps);
  const caption = body.caption ?? DEFAULT_TEST_CAPTION;
  const unique = [...new Set(body.accountIds)];

  const loaded = unique.map((accountId) => {
    const row = db
      .select({
        account: socialAccounts,
        instagramState: metaConnections.instagramDeleteState,
      })
      .from(socialAccounts)
      .leftJoin(metaConnections, eq(metaConnections.id, socialAccounts.metaConnectionId))
      .where(eq(socialAccounts.id, accountId))
      .get();
    const access =
      row === undefined ? undefined : getWorkspaceAccess(db, userId, row.account.workspaceId);
    if (row === undefined || access === undefined) throw notFound('Account not found.');
    if (!access.canManage) {
      throw forbidden(
        'Only an organisation owner or admin, or the venture admin, can test accounts.',
      );
    }
    return row;
  });

  const batchId = loaded.length > 1 ? crypto.randomUUID() : null;
  const started: AccountTestDto[] = [];
  const refused: Array<{ accountId: string; message: string }> = [];
  const confirmed = new Set(body.confirmManualDeletion ?? []);

  for (const { account, instagramState } of loaded) {
    const name = formatAccountName(account.platform, account.handle);
    const label = labelOf(account.platform);
    const refuse = (message: string): void => {
      refused.push({ accountId: account.id, message });
    };
    const automatic = publishModeOf(account) === 'automatic';
    if (account.platform === 'tiktok') {
      // A test needs an image post, which TikTok does not take, and TikTok cannot delete a post.
      refuse(TIKTOK_NO_TEST_MESSAGE);
      continue;
    }
    if (!automatic) {
      refuse('The app does not post here, so there is nothing to test.');
      continue;
    }
    if (account.connectionStatus !== 'connected') {
      refuse(`${name} is not connected. Connect it first, then test it.`);
      continue;
    }
    const provider = deps.providers.get(account.platform);
    if (provider?.remove === undefined || provider.exists === undefined) {
      refuse(`The app cannot delete posts on ${label}, so it cannot test this account.`);
      continue;
    }
    const earlier = db
      .select()
      .from(accountTests)
      .where(eq(accountTests.socialAccountId, account.id))
      .orderBy(desc(accountTests.createdAt))
      .all();
    if (earlier.some((test) => test.status === 'queued' || test.status === 'running')) {
      refuse(`${name} is already being tested.`);
      continue;
    }
    const leftLive = earlier.find(isUnresolved);
    if (leftLive !== undefined) {
      refuse(
        `An earlier test post may still be on ${label}${leftLive.externalUrl === null ? '' : ` at ${leftLive.externalUrl}`}. Delete it there and mark it as deleted before testing ${name} again.`,
      );
      continue;
    }
    const recent = earlier.filter((test) => test.createdAt.getTime() > now.getTime() - HOUR_MS);
    if (recent.length >= ACCOUNT_TEST_HOURLY_LIMIT) {
      const oldest = recent[recent.length - 1];
      const wait =
        oldest === undefined ? HOUR_MS : oldest.createdAt.getTime() + HOUR_MS - now.getTime();
      refuse(
        `${name} has been tested ${ACCOUNT_TEST_HOURLY_LIMIT} times in the last hour. A test is a real post and counts toward ${label}'s limits. Try again in ${describeWait(wait)}.`,
      );
      continue;
    }
    if (
      appDeletionOf(account.platform, instagramState, true) === 'by_hand' &&
      !confirmed.has(account.id)
    ) {
      refuse(
        `${label} has refused to let the app delete posts, so a test post would stay on ${name} until you delete it yourself. Tick the account to test it anyway.`,
      );
      continue;
    }
    const inserted = db
      .insert(accountTests)
      .values({
        workspaceId: account.workspaceId,
        socialAccountId: account.id,
        startedBy: userId,
        batchId,
        caption,
        status: 'queued',
        steps: freshSteps(),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    started.push(
      toTestDto({ test: inserted, platform: account.platform, handle: account.handle }, now),
    );
  }
  return { tests: started, refused };
}

// ---------- Retry and resolve ----------

/** "Try deleting again": the test goes back to the deleting step. The scheduler does the work. */
export function retryDelete(db: Database, testId: string, now: Date): void {
  const row = getTestRow(db, testId);
  if (row === undefined) throw notFound('Test not found.');
  if (!canRetryDelete(row.test)) {
    throw conflict('There is no test post to delete again.');
  }
  const steps = setStep(
    setStep(row.test.steps, 'deleting', 'pending', now),
    'gone',
    'pending',
    now,
  );
  db.update(accountTests)
    .set({
      status: 'running',
      steps,
      failure: null,
      message: null,
      finishedAt: null,
      updatedAt: now,
    })
    .where(and(eq(accountTests.id, testId), eq(accountTests.status, 'failed')))
    .run();
}

/**
 * The person says they deleted the test post themselves. Where the platform can be asked, it is,
 * and a post that is still there is refused. Where it cannot, their word is taken.
 */
export async function resolveTest(
  deps: AccountTestDeps,
  testId: string,
  userId: string,
): Promise<void> {
  const row = getTestRow(deps.db, testId);
  if (row === undefined) throw notFound('Test not found.');
  if (!isUnresolved(row.test)) throw conflict('This test post has already been dealt with.');
  if (row.test.externalPostId !== null) {
    const answer = await askExists(deps, row.test, row.platform, row.handle);
    if (answer.kind === 'exists') {
      throw conflict(`This test post is still on ${labelOf(row.platform)}. Delete it there first.`);
    }
  }
  const now = clock(deps);
  deps.db
    .update(accountTests)
    .set({ resolvedAt: now, resolvedBy: userId, updatedAt: now })
    .where(and(eq(accountTests.id, testId), isNull(accountTests.resolvedAt)))
    .run();
}

// ---------- Platform questions ----------

function referenceOf(
  test: AccountTest,
  platform: Platform,
  handle: string,
): PostReference | undefined {
  if (test.externalPostId === null) return undefined;
  return {
    variantId: test.hiddenVariantId ?? test.id,
    account: {
      id: test.socialAccountId,
      platform,
      handle,
      connectionStatus: 'connected',
    },
    externalPostId: test.externalPostId,
    checkpoint: test.providerCheckpoint,
  };
}

async function askExists(
  deps: AccountTestDeps,
  test: AccountTest,
  platform: Platform,
  handle: string,
): Promise<ExistsOutcome> {
  const reference = referenceOf(test, platform, handle);
  const provider = deps.providers.get(platform);
  if (reference === undefined || provider?.exists === undefined) {
    return { kind: 'unknown', message: `${labelOf(platform)} cannot be asked.` };
  }
  try {
    return await provider.exists(reference);
  } catch (error) {
    deps.logger.warn('Checking a test post failed', { testId: test.id, error });
    return {
      kind: 'unknown',
      message: `${labelOf(platform)} could not be asked whether the test post is there.`,
    };
  }
}

async function askRemove(
  deps: AccountTestDeps,
  test: AccountTest,
  platform: Platform,
  handle: string,
): Promise<RemoveOutcome> {
  const reference = referenceOf(test, platform, handle);
  const provider = deps.providers.get(platform);
  if (reference === undefined || provider?.remove === undefined) return { kind: 'not_supported' };
  try {
    return await provider.remove(reference);
  } catch (error) {
    deps.logger.warn('Deleting a test post failed', { testId: test.id, error });
    return { kind: 'retry', message: `${labelOf(platform)} could not be reached.` };
  }
}

// ---------- Messages ----------

const at = (address: string | null): string => (address === null ? '' : ` at ${address}`);

function postedButNotDeleted(label: string, address: string | null, reason: string): string {
  return `The test post was published but could not be deleted. It is still on ${label}${at(address)}. Delete it there. ${reason}`.trim();
}

// ---------- Driving a test ----------

type Patch = Partial<typeof accountTests.$inferInsert>;

/** Writes a change to a test that is still running. Returns the updated row. */
function save(deps: AccountTestDeps, test: AccountTest, patch: Patch): AccountTest {
  const now = clock(deps);
  const updated = deps.db
    .update(accountTests)
    .set({ ...patch, updatedAt: now })
    .where(and(eq(accountTests.id, test.id), eq(accountTests.status, 'running')))
    .returning()
    .get();
  return updated ?? test;
}

/** The hidden workspace and brand for an organisation, made the first time they are needed. */
function internalWorkspace(
  db: Database,
  organisationId: string,
): { workspaceId: string; brandId: string } {
  const existing = db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.organisationId, organisationId), eq(workspaces.isInternal, true)))
    .get();
  const workspaceId =
    existing?.id ??
    db
      .insert(workspaces)
      .values({
        organisationId,
        name: 'Connection tests',
        slug: HIDDEN_WORKSPACE_SLUG,
        description: 'Internal. Holds connection-test posts while they are being published.',
        isInternal: true,
      })
      .returning({ id: workspaces.id })
      .get().id;
  const brand = db
    .select({ id: brands.id })
    .from(brands)
    .where(eq(brands.workspaceId, workspaceId))
    .get();
  const brandId =
    brand?.id ??
    db
      .insert(brands)
      .values({ workspaceId, name: 'Connection tests', slug: 'connection-tests' })
      .returning({ id: brands.id })
      .get().id;
  return { workspaceId, brandId };
}

/** Removes the hidden post, variant and image. Never touches a variant that is being published. */
async function cleanUpHidden(deps: AccountTestDeps, test: AccountTest): Promise<AccountTest> {
  const { db } = deps;
  if (test.hiddenPostId === null && test.hiddenMediaAssetId === null) return test;
  if (test.hiddenVariantId !== null) {
    const variant = db
      .select({ status: publicationVariants.status })
      .from(publicationVariants)
      .where(eq(publicationVariants.id, test.hiddenVariantId))
      .get();
    if (variant?.status === 'publishing') return test;
  }
  let storageKey: string | undefined;
  db.transaction((tx) => {
    if (test.hiddenPostId !== null) tx.delete(posts).where(eq(posts.id, test.hiddenPostId)).run();
    if (test.hiddenMediaAssetId !== null) {
      storageKey = tx
        .select({ key: mediaAssets.storageKey })
        .from(mediaAssets)
        .where(eq(mediaAssets.id, test.hiddenMediaAssetId))
        .get()?.key;
      tx.delete(mediaAssets).where(eq(mediaAssets.id, test.hiddenMediaAssetId)).run();
    }
    tx.update(accountTests)
      .set({ hiddenPostId: null, hiddenMediaAssetId: null })
      .where(eq(accountTests.id, test.id))
      .run();
  });
  if (storageKey !== undefined) {
    await deps.storage.delete(storageKey).catch((error: unknown) => {
      deps.logger.warn('Could not remove a test image', { testId: test.id, error });
    });
  }
  return { ...test, hiddenPostId: null, hiddenMediaAssetId: null };
}

/** Makes the hidden post for a test the engine will publish. Safe to repeat: nothing is sent yet. */
async function startPosting(deps: AccountTestDeps, test: AccountTest): Promise<AccountTest> {
  const { db } = deps;
  const now = clock(deps);
  const account = db
    .select()
    .from(socialAccounts)
    .where(eq(socialAccounts.id, test.socialAccountId))
    .get();
  const owner =
    account === undefined
      ? undefined
      : db
          .select({ organisationId: workspaces.organisationId })
          .from(workspaces)
          .where(eq(workspaces.id, account.workspaceId))
          .get();
  if (account === undefined || owner === undefined) {
    return fail(deps, test, 'posting', 'not_posted', 'not_posted', 'The account no longer exists.');
  }
  const hidden = internalWorkspace(db, owner.organisationId);
  const bytes = testImageBytes();
  const storageKey = `${hidden.workspaceId}/${crypto.randomUUID()}.jpg`;
  try {
    await deps.storage.put(storageKey, bytes, MEDIA_MIME_TYPE);
  } catch (error) {
    deps.logger.error('Could not store the test image', { testId: test.id, error });
    return fail(
      deps,
      test,
      'posting',
      'not_posted',
      'not_posted',
      'The test image could not be stored.',
    );
  }
  const ids = db.transaction((tx) => {
    const asset = tx
      .insert(mediaAssets)
      .values({
        workspaceId: hidden.workspaceId,
        filename: 'connection-test.jpg',
        storageKey,
        mimeType: MEDIA_MIME_TYPE,
        fileSize: bytes.length,
        width: TEST_IMAGE_WIDTH,
        height: TEST_IMAGE_HEIGHT,
      })
      .returning({ id: mediaAssets.id })
      .get();
    const post = tx
      .insert(posts)
      .values({
        workspaceId: hidden.workspaceId,
        organisationId: owner.organisationId,
        brandId: hidden.brandId,
        title: 'Connection test',
        format: 'card',
      })
      .returning({ id: posts.id })
      .get();
    tx.insert(postMedia)
      .values({ postId: post.id, mediaAssetId: asset.id, position: 0, role: 'image' })
      .run();
    const variant = tx
      .insert(publicationVariants)
      .values({
        workspaceId: hidden.workspaceId,
        postId: post.id,
        socialAccountId: account.id,
        caption: test.caption,
        status: 'scheduled',
        scheduledAt: now,
      })
      .returning({ id: publicationVariants.id })
      .get();
    return { assetId: asset.id, postId: post.id, variantId: variant.id };
  });
  return save(deps, test, {
    hiddenMediaAssetId: ids.assetId,
    hiddenPostId: ids.postId,
    hiddenVariantId: ids.variantId,
    steps: setStep(test.steps, 'posting', 'running', now),
  });
}

/**
 * Ends a test as failed at a step, saying what state the platform is in. The steps after it are
 * skipped, unless the caller carries on (see `on_platform`).
 */
function fail(
  deps: AccountTestDeps,
  test: AccountTest,
  step: AccountTestStep,
  postState: AccountTest['postState'],
  failure: AccountTestFailure,
  message: string,
): AccountTest {
  const now = clock(deps);
  let steps = setStep(test.steps, step, 'failed', now, message);
  let reached = false;
  for (const later of ACCOUNT_TEST_STEPS) {
    if (later === step) reached = true;
    else if (reached && steps[later].status === 'pending')
      steps = setStep(steps, later, 'skipped', now);
  }
  const updated = deps.db
    .update(accountTests)
    .set({
      status: 'failed',
      steps,
      postState,
      failure,
      message,
      finishedAt: now,
      updatedAt: now,
    })
    .where(and(eq(accountTests.id, test.id), inArray(accountTests.status, ['queued', 'running'])))
    .returning()
    .get();
  deps.logger.warn('Account test failed', { testId: test.id, step, failure });
  return updated ?? test;
}

/** The test post is gone and nothing went wrong that stops the test passing. */
function finish(deps: AccountTestDeps, test: AccountTest, label: string): AccountTest {
  const now = clock(deps);
  // The post was never seen on the platform while it was live, so the test cannot be a pass.
  const problem = test.steps.on_platform.status === 'failed';
  const updated = deps.db
    .update(accountTests)
    .set({
      status: problem ? 'failed' : 'passed',
      postState: 'deleted',
      failure: problem ? 'not_verified' : null,
      message: problem
        ? `The test post was published and deleted, but ${label} could not be asked whether it was there while it was live, so this test is not a pass.`
        : null,
      finishedAt: now,
      updatedAt: now,
    })
    .where(and(eq(accountTests.id, test.id), eq(accountTests.status, 'running')))
    .returning()
    .get();
  deps.logger.info('Account test finished', { testId: test.id, passed: !problem });
  return updated ?? test;
}

/** Looks at the engine's variant and moves the posting step on when it has ended. */
async function stepPosting(
  deps: AccountTestDeps,
  test: AccountTest,
  label: string,
): Promise<AccountTest | 'wait'> {
  const now = clock(deps);
  if (test.hiddenVariantId === null) return startPosting(deps, test);
  const variant = deps.db
    .select()
    .from(publicationVariants)
    .where(eq(publicationVariants.id, test.hiddenVariantId))
    .get();
  if (variant === undefined) {
    return fail(
      deps,
      test,
      'posting',
      'unknown',
      'posting_unclear',
      `The record of the test post is missing, so it is not known whether it reached ${label}. Check ${label}, delete the test post there if it is there, then use Mark as deleted.`,
    );
  }
  switch (variant.status) {
    case 'published': {
      if (variant.externalPostId === null) {
        return fail(
          deps,
          test,
          'posting',
          'unknown',
          'posting_unclear',
          `${label} did not give the test post an ID, so it cannot be checked or deleted. Check ${label}, delete it there if it is there, then use Mark as deleted.`,
        );
      }
      const next = save(deps, test, {
        externalPostId: variant.externalPostId,
        externalUrl: variant.externalUrl,
        providerCheckpoint: variant.providerCheckpoint,
        postState: 'live',
        steps: setStep(setStep(test.steps, 'posting', 'done', now), 'on_platform', 'running', now),
      });
      // The post is on the platform now: the hidden copy and its image are no longer needed.
      return cleanUpHidden(deps, next);
    }
    case 'failed': {
      const reason = variant.failureReason ?? 'No reason was given.';
      const cleaned = await cleanUpHidden(deps, test);
      if (variant.failureKind === 'uncertain') {
        return fail(
          deps,
          cleaned,
          'posting',
          'unknown',
          'posting_unclear',
          `It is not known whether the test post reached ${label}. Check ${label}, delete the test post there if it is there, then use Mark as deleted. ${reason}`,
        );
      }
      return fail(
        deps,
        cleaned,
        'posting',
        'not_posted',
        'not_posted',
        `The test post was not published, so nothing was posted to ${label}. ${reason}`,
      );
    }
    case 'scheduled': {
      // A temporary error: the engine would try again later. A test does not wait for that.
      const retrying =
        variant.attemptCount > 0 &&
        variant.processingStartedAt === null &&
        variant.failureReason !== null;
      if (retrying) {
        const cleaned = await cleanUpHidden(deps, test);
        return fail(
          deps,
          cleaned,
          'posting',
          'not_posted',
          'not_posted',
          `The test post was not published, so nothing was posted to ${label}. ${variant.failureReason ?? ''} Run the test again later.`.trim(),
        );
      }
      return 'wait';
    }
    case 'publishing':
      return 'wait';
    default:
      return fail(
        deps,
        await cleanUpHidden(deps, test),
        'posting',
        'not_posted',
        'not_posted',
        `The test post was not published, so nothing was posted to ${label}.`,
      );
  }
}

/** Does as much of one test as can be done now. Returns the test as it stands. */
async function advanceTest(deps: AccountTestDeps, first: AccountTest): Promise<AccountTest> {
  const row = getTestRow(deps.db, first.id);
  if (row === undefined) return first;
  const { platform, handle } = row;
  const label = labelOf(platform);
  let test = row.test;

  // Nothing here should take this long: the engine gives up on a post it cannot publish after
  // half an hour. A test that is still going has stopped moving, and must not hold up the rest.
  const startedAt = test.startedAt?.getTime() ?? test.createdAt.getTime();
  if (clock(deps).getTime() - startedAt > STUCK_AFTER_MS) {
    const step = ACCOUNT_TEST_STEPS.find((name) => test.steps[name].status !== 'done') ?? 'gone';
    return test.externalPostId !== null
      ? fail(
          deps,
          test,
          step,
          'unknown',
          'not_confirmed',
          `The test did not finish. Check ${label}${at(test.externalUrl)} to see whether the test post is still there, and delete it if it is.`,
        )
      : fail(
          deps,
          test,
          step,
          test.hiddenVariantId === null ? 'not_posted' : 'unknown',
          test.hiddenVariantId === null ? 'not_posted' : 'posting_unclear',
          test.hiddenVariantId === null
            ? `The test did not start, so nothing was posted to ${label}.`
            : `The test did not finish. It is not known whether the test post reached ${label}. Check ${label}, delete it there if it is there, then use Mark as deleted.`,
        );
  }

  for (let guard = 0; guard < 8 && test.status === 'running'; guard += 1) {
    const now = clock(deps);
    if (test.steps.posting.status === 'pending' || test.steps.posting.status === 'running') {
      const next = await stepPosting(deps, test, label);
      if (next === 'wait') return test;
      test = next;
      continue;
    }

    if (test.steps.on_platform.status === 'running') {
      const answer = await askExists(deps, test, platform, handle);
      if (answer.kind === 'exists') {
        test = save(deps, test, {
          steps: setStep(
            setStep(test.steps, 'on_platform', 'done', now),
            'deleting',
            'running',
            now,
          ),
        });
      } else if (answer.kind === 'gone') {
        // It was published and the platform says it is not there: nothing left to delete.
        test = fail(
          deps,
          test,
          'on_platform',
          'unknown',
          'not_verified',
          `The test post was published, but ${label} says it is not there${at(test.externalUrl)}. Check ${label} to see whether it appeared.`,
        );
      } else {
        // Could not be asked. The post is probably live, so it is still deleted below.
        test = save(deps, test, {
          failure: 'not_verified',
          message: `The test post was published, but ${label} could not be asked whether it is there. ${answer.message}`,
          steps: setStep(
            setStep(test.steps, 'on_platform', 'failed', now, answer.message),
            'deleting',
            'running',
            now,
          ),
        });
      }
      continue;
    }

    if (test.steps.deleting.status === 'pending' && test.steps.on_platform.status === 'done') {
      test = save(deps, test, { steps: setStep(test.steps, 'deleting', 'running', now) });
      continue;
    }

    if (test.steps.deleting.status === 'running') {
      const result = await askRemove(deps, test, platform, handle);
      if (result.kind === 'removed' || result.kind === 'already_gone') {
        test = save(deps, test, {
          steps: setStep(setStep(test.steps, 'deleting', 'done', now), 'gone', 'running', now),
        });
        continue;
      }
      // Anything else is settled by asking, never by assuming: it may have gone anyway.
      const seen = await askExists(deps, test, platform, handle);
      if (seen.kind === 'gone') {
        test = save(deps, test, {
          steps: setStep(setStep(test.steps, 'deleting', 'done', now), 'gone', 'running', now),
        });
        continue;
      }
      const reason =
        result.kind === 'permission_refused'
          ? INSTAGRAM_DELETE_PERMISSION_MESSAGE
          : result.kind === 'not_supported'
            ? `The app cannot delete posts on ${label}.`
            : result.message;
      test = fail(
        deps,
        test,
        'deleting',
        'live',
        result.kind === 'permission_refused' ? 'permission_refused' : 'delete_failed',
        postedButNotDeleted(label, test.externalUrl, reason),
      );
      continue;
    }

    if (test.steps.gone.status === 'running') {
      const answer = await askExists(deps, test, platform, handle);
      if (answer.kind === 'gone') {
        test = finish(
          deps,
          save(deps, test, { steps: setStep(test.steps, 'gone', 'done', now) }),
          label,
        );
      } else if (answer.kind === 'exists') {
        test = fail(
          deps,
          test,
          'gone',
          'live',
          'still_there',
          `The app asked ${label} to delete the test post, but ${label} still shows it${at(test.externalUrl)}. Delete it there.`,
        );
      } else {
        test = fail(
          deps,
          test,
          'gone',
          'unknown',
          'not_confirmed',
          `The test post was deleted, but ${label} could not be asked whether it is gone${at(test.externalUrl)}. Check ${label} to make sure it is not there. ${answer.message}`,
        );
      }
      continue;
    }
    break;
  }
  return test;
}

/**
 * One pass over connection tests, for the scheduler: removes leftovers of finished tests,
 * moves the running test on, and starts the next queued one when none is running. Never throws
 * for one test's trouble.
 */
export async function advanceAccountTests(deps: AccountTestDeps): Promise<number> {
  const { db } = deps;
  let worked = 0;

  // Hidden posts a finished test left behind (a restart between steps).
  const leftovers = db
    .select()
    .from(accountTests)
    .where(
      and(
        inArray(accountTests.status, ['passed', 'failed']),
        or(isNotNull(accountTests.hiddenPostId), isNotNull(accountTests.hiddenMediaAssetId)),
      ),
    )
    .limit(20)
    .all();
  for (const test of leftovers) await cleanUpHidden(deps, test);

  const running = db
    .select()
    .from(accountTests)
    .where(eq(accountTests.status, 'running'))
    .orderBy(accountTests.createdAt)
    .all();
  for (const test of running) {
    worked += 1;
    try {
      await advanceTest(deps, test);
    } catch (error) {
      deps.logger.error('Advancing an account test failed', { testId: test.id, error });
    }
  }

  const stillRunning = db
    .select({ n: count() })
    .from(accountTests)
    .where(eq(accountTests.status, 'running'))
    .get();
  if ((stillRunning?.n ?? 0) === 0) {
    const next = db
      .select()
      .from(accountTests)
      .where(eq(accountTests.status, 'queued'))
      .orderBy(accountTests.createdAt, accountTests.id)
      .limit(1)
      .get();
    if (next !== undefined) {
      const now = clock(deps);
      const claimed = db
        .update(accountTests)
        .set({
          status: 'running',
          startedAt: now,
          steps: setStep(next.steps, 'posting', 'running', now),
          updatedAt: now,
        })
        .where(and(eq(accountTests.id, next.id), eq(accountTests.status, 'queued')))
        .returning()
        .get();
      if (claimed !== undefined) {
        worked += 1;
        try {
          await startPosting(deps, claimed);
        } catch (error) {
          deps.logger.error('Starting an account test failed', { testId: claimed.id, error });
        }
      }
    }
  }
  return worked;
}

/** When the scheduler should next look at tests: soon while one is queued or running. */
export function nextAccountTestWake(db: Database, now: Date): Date | null {
  const active = db
    .select({ status: accountTests.status })
    .from(accountTests)
    .where(inArray(accountTests.status, ['queued', 'running']))
    .all();
  if (active.length === 0) return null;
  return active.some((test) => test.status === 'queued') &&
    !active.some((test) => test.status === 'running')
    ? now
    : new Date(now.getTime() + TEST_POLL_MS);
}

/** Test posts that may still be on a platform, for "Needs you". */
export function unresolvedTests(
  db: Database,
  workspaceIds: readonly string[],
  now: Date,
): AccountTestDto[] {
  if (workspaceIds.length === 0) return [];
  return loadRows(
    db,
    and(
      inArray(accountTests.workspaceId, [...workspaceIds]),
      eq(accountTests.status, 'failed'),
      inArray(accountTests.postState, ['live', 'unknown']),
      isNull(accountTests.resolvedAt),
    ),
  ).map((row) => toTestDto(row, now));
}
