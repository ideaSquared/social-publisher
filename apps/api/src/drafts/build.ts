import { randomBytes } from 'node:crypto';
import { inList } from '../db/in-list.js';
import { and, asc, eq, gt, isNotNull, lte, or, sql } from 'drizzle-orm';
import { DRAFT_LEASE_MS, DRAFT_LIST_MAX } from '@sp/contracts';
import type {
  ClaimedDraftDto,
  DraftBuildOn,
  DraftResultRequest,
  DraftResultResponse,
  DraftState,
  ImportDraftDto,
} from '@sp/contracts';
import { hashToken } from '../auth/sessions.js';
import type { Database, Draft } from '../db/index.js';
import { schema } from '../db/index.js';
import { HttpError, notFound } from '../http/errors.js';
import { findImportedPost } from '../import/service.js';
import { NO_CLAIM, draftRows, findDraftByKey, toImportDraftDto } from './service.js';

const { drafts, posts } = schema;

/** A draft can be claimed when it is queued, or its builder's lease has run out. */
function claimable(now: Date) {
  return or(
    eq(drafts.state, 'queued'),
    and(
      eq(drafts.state, 'building'),
      isNotNull(drafts.leaseExpiresAt),
      lte(drafts.leaseExpiresAt, now),
    ),
  );
}

/**
 * The drafts in a state, oldest first, at most 100. `queued` also lists the drafts whose lease has
 * run out, because they can be claimed.
 */
export function listDraftsForBuilder(
  db: Database,
  organisationId: string,
  state: DraftState,
  now: Date,
): ImportDraftDto[] {
  return draftRows(
    db,
    and(
      eq(drafts.organisationId, organisationId),
      state === 'queued'
        ? claimable(now)
        : state === 'building'
          ? and(eq(drafts.state, 'building'), gt(drafts.leaseExpiresAt, now))
          : eq(drafts.state, state),
    ),
    { oldestFirst: true, limit: DRAFT_LIST_MAX },
  ).map(toImportDraftDto);
}

/**
 * Takes up to `limit` drafts for the builder, oldest first: each becomes `building`, with a lease
 * of 30 minutes and a new random token, of which only the hash is kept. Only drafts whose
 * `buildOn` is the one asked for (`any` when left out), so a builder that cannot make game
 * footage never takes a draft that needs it. It runs without waiting
 * for anything, inside the Durable Object that holds the database, so two claims never see the
 * same draft as free.
 */
export function claimDrafts(
  db: Database,
  organisationId: string,
  request: {
    limit: number;
    builder?: string | undefined;
    keys?: readonly string[] | undefined;
    buildOn?: DraftBuildOn | undefined;
  },
  now: Date,
): ClaimedDraftDto[] {
  const wanted = request.keys?.map((key) => key.toLowerCase());
  const candidates = db
    .select({ id: drafts.id })
    .from(drafts)
    .where(
      and(
        eq(drafts.organisationId, organisationId),
        claimable(now),
        eq(drafts.buildOn, request.buildOn ?? 'any'),
        wanted === undefined ? undefined : inList(sql`lower(${drafts.key})`, wanted),
      ),
    )
    .orderBy(asc(drafts.createdAt), asc(drafts.key))
    .limit(request.limit)
    .all();
  const leaseEnds = new Date(now.getTime() + DRAFT_LEASE_MS);
  const claimed: ClaimedDraftDto[] = [];
  for (const { id } of candidates) {
    const token = randomBytes(32).toString('base64url');
    db.update(drafts)
      .set({
        state: 'building',
        claimTokenHash: hashToken(token),
        claimedAt: now,
        leaseExpiresAt: leaseEnds,
        claimedBy: request.builder ?? null,
        updatedAt: now,
      })
      .where(eq(drafts.id, id))
      .run();
    const row = draftRows(db, eq(drafts.id, id))[0];
    if (row === undefined) continue;
    claimed.push({
      ...toImportDraftDto(row),
      claimToken: token,
      leaseExpiresAt: leaseEnds.toISOString(),
    });
  }
  return claimed;
}

const staleClaim = (key: string, why: string): HttpError =>
  new HttpError(
    409,
    'stale_claim',
    `The claim on ${key} is no longer valid (${why}). Nothing was changed. The draft will be offered again if it is still waiting.`,
  );

/** The draft with this key, or 404. */
function draftOf(db: Database, organisationId: string, key: string): Draft {
  const draft = findDraftByKey(db, organisationId, key);
  if (draft === undefined) throw notFound('No draft has that key.');
  return draft;
}

/** Throws unless the token is the one handed out, the draft is still being built, and the lease has not run out. */
function assertHeld(draft: Draft, token: string, now: Date): void {
  if (draft.state !== 'building') throw staleClaim(draft.key, `the draft is ${draft.state}`);
  if (draft.claimTokenHash === null || draft.claimTokenHash !== hashToken(token)) {
    throw staleClaim(draft.key, 'the token is not the current one');
  }
  if (draft.leaseExpiresAt === null || draft.leaseExpiresAt <= now) {
    throw staleClaim(draft.key, 'the lease has run out');
  }
}

/** Gives the builder 30 minutes more, from now. */
export function extendDraft(
  db: Database,
  organisationId: string,
  key: string,
  token: string,
  now: Date,
): { key: string; leaseExpiresAt: string } {
  const draft = draftOf(db, organisationId, key);
  assertHeld(draft, token, now);
  const leaseExpiresAt = new Date(now.getTime() + DRAFT_LEASE_MS);
  db.update(drafts).set({ leaseExpiresAt, updatedAt: now }).where(eq(drafts.id, draft.id)).run();
  return { key: draft.key, leaseExpiresAt: leaseExpiresAt.toISOString() };
}

/**
 * Records how a build went.
 *
 * - The same result sent again after it was accepted (same token, same revision, same outcome)
 *   is accepted again and changes nothing.
 * - A claim that is no longer held (another token, a lease that ran out, a draft that is not being
 *   built, a revision that has moved on) is 409 `stale_claim`, and nothing changes.
 * - `built` needs the post that was built to exist, as an imported post with the draft's key (422
 *   `post_missing` otherwise). It is linked to the draft, which becomes `built`.
 * - `failed` makes the draft `failed`.
 */
export function recordResult(
  db: Database,
  organisationId: string,
  key: string,
  request: DraftResultRequest,
  now: Date,
): DraftResultResponse {
  const draft = draftOf(db, organisationId, key);
  const postOf = (postId: string | null): DraftResultResponse['post'] => {
    if (postId === null) return null;
    const post = db.select().from(posts).where(eq(posts.id, postId)).get();
    return post === undefined ? null : { id: post.id, approvalState: post.approvalState };
  };
  const respond = (row: Draft): DraftResultResponse => ({
    key: row.key,
    state: row.state,
    revision: row.revision,
    post: postOf(row.postId),
  });

  if (
    draft.state === request.outcome &&
    draft.revision === request.revision &&
    draft.claimTokenHash !== null &&
    draft.claimTokenHash === hashToken(request.claimToken)
  ) {
    return respond(draft);
  }
  assertHeld(draft, request.claimToken, now);
  if (draft.revision !== request.revision) {
    throw staleClaim(draft.key, 'the draft was changed after it was claimed');
  }

  let postId: string | null = draft.postId;
  if (request.outcome === 'built') {
    const post = findImportedPost(db, organisationId, draft.key);
    if (post === undefined) {
      throw new HttpError(
        422,
        'post_missing',
        `No post with the key ${draft.key} exists yet. Send it with PUT /import/posts/${draft.key} first, then report the result.`,
      );
    }
    postId = post.id;
  }
  const updated = db
    .update(drafts)
    .set({
      state: request.outcome,
      postId,
      resultMessages: request.messages ?? [],
      // The token's hash stays, so the same result sent again is recognised. The lease is over.
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(eq(drafts.id, draft.id))
    .returning()
    .get();
  return respond(updated);
}

export { NO_CLAIM };
