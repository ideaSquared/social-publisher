# Architecture

One Cloudflare Worker, in a TypeScript monorepo (pnpm workspaces and Turborepo).

## Parts

| Part           | Code                         | Job                                                                                                                       |
| -------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Worker         | `apps/api/src/index.ts`      | Entry point. Sends `/api/*` to the Durable Object, serves `/media/*` from R2, and serves the web app for everything else. |
| Durable Object | `AppObject` in the same file | Holds the SQLite database, runs the whole API, and wakes itself to publish posts. There is exactly one, named `main`.     |
| Web app        | `apps/web`                   | React built with Vite. Static files served by the Worker.                                                                 |
| Contracts      | `packages/contracts`         | API request schemas and response types, shared by the API and the web app.                                                |

Data is in SQLite inside the Durable Object, through Drizzle. Images are in R2.

## Why one Durable Object

- **Real transactions.** Database calls inside the object are synchronous, so a transaction cannot
  be interleaved with another request. Saving a post and claiming a variant for publishing rely on
  this.
- **Exact timing with no queue.** The object has one alarm. It is always set to the moment the next
  variant is due.
- **Small.** One user and a few hundred posts a year do not need more.

Its limit is 10 GB of storage and one thread. That is far more than this tool needs.

## Sign-in and sessions

- One account type: email and password. Accounts are created through the set-up route, not in the app.
- Passwords are hashed with scrypt.
- A session is a random token in an `HttpOnly`, `SameSite=Lax`, `Secure` cookie. The database stores
  only a SHA-256 hash of the token. Sessions last 30 days.
- Failed sign-ins are limited to 10 in 15 minutes, per address and per email.
- State-changing requests that carry an `Origin` header must come from the app's own origin.

### Account set-up

There is no sign-up screen and no server to run a command on. `POST /api/v1/setup/owner` creates the
organisation, its workspaces and an owner account, and `POST /api/v1/setup/password` changes a
password. Both need the `SETUP_TOKEN` secret as a bearer token. Without that secret configured, the
routes answer 404.

## Who can see what

All access rules are in `apps/api/src/workspaces/access.ts`.

| Who                                  | Sees                                 | Can change                       |
| ------------------------------------ | ------------------------------------ | -------------------------------- |
| Organisation owner or admin          | Every workspace in that organisation | All of them, and create new ones |
| Workspace member with role `admin`   | That workspace                       | That workspace and what is in it |
| Workspace member with any other role | That workspace                       | Nothing                          |
| Anyone else                          | Nothing                              | Nothing                          |

A workspace the user may not see answers 404, the same as one that does not exist.

The other workspace roles (editor, publisher, approver, viewer) are stored but not yet told apart.

## Posts

- A **post** belongs to one brand and holds an internal title and at most one image.
- A **publication variant** is the version of a post for one social account: its own caption,
  time and status. A post has one variant per account it targets, and only accounts of its own brand.
  A post may have none: that is a draft not yet aimed at any account. It is never on the calendar,
  and its image is kept because it has not been published.
- A variant with no time is a **draft** and may break the platform's rules. A variant with a time
  is **scheduled**, and is only accepted if it could be published: see `schedulingProblems` in
  `packages/contracts`.
- A variant for an X account is never published by the app. It has the status `ready_to_post` once
  its time has come, and is published when the owner ticks it off: see "Posts made by hand".
- A variant that is publishing or published is locked. It cannot be changed or removed, its post
  cannot be deleted, and the post's image cannot be changed.
- Times are stored in UTC. The web app shows and reads them in the workspace's time zone
  (`packages/contracts/src/time.ts`), including across clock changes.

## Calendar

- `GET /api/v1/calendar` returns one entry per variant in a time range, from every workspace the
  user can see, or one workspace or brand.
- An entry sits at the time it was published, or the time it is scheduled if it has not gone out.
- The organisation calendar is shown in Europe/London. A workspace calendar is shown in that
  workspace's time zone. The browser's own time zone is never used. Weeks start on Monday.

## Publishing

The engine is in `apps/api/src/publishing`.

```
scheduled --claim--> publishing --> published
                          |-------> scheduled   temporary error: wait, then try again
                          |-------> failed      see "Why a variant failed"
```

**The database decides.** The Durable Object's alarm is set to when the next variant is due, or one
hour ahead if nothing is. When it fires, the object asks the database what is due, publishes each
variant, and sets the alarm again. Anything that changes a variant's time or status re-plans the
alarm at once.

**No duplicates.** Publishing a variant starts with the claim: one `UPDATE` that moves it from
`scheduled` to `publishing` only if it is still scheduled and due. A second run finds nothing to
claim and does nothing.

**An unknown result is never retried.** A platform adapter must say whether a post definitely
went out, definitely did not, or might have. Only "definitely did not, temporary" is retried
automatically. If contact is lost partway through, the variant fails as `uncertain` and waits for a
person, because sending again could publish it twice.

**Interrupted attempts.** A variant still `publishing` after 10 minutes was interrupted. The adapter
is asked what happened, using what it recorded before the interruption.

**Retries.** After a temporary error the waits are 1, 5, 15 and 60 minutes. After the fifth
failed attempt the variant fails as `gave_up`.

**Missed times.** A variant found more than 6 hours after its time, never having been tried, fails
as `missed` instead of being published late.

**If a wake-up itself fails,** the error is logged and the alarm is set for one minute later.

### Posts made by hand (X)

Each platform has a `publishMode` in `PLATFORM_RULES`: `automatic` (Instagram) or `manual` (X). The
engine treats the two as separate concepts, and nothing in the Instagram path knows about X.

```
scheduled --due--> ready_to_post --"Mark as posted"--> published
                        ^                                  |
                        '-------------- undo --------------'
```

- Every pass of the scheduler first runs `markManualVariantsReady`: one guarded `UPDATE` that moves
  due variants of manual platforms from `scheduled` to `ready_to_post`. It calls no provider, and a
  repeated run changes nothing. There is no provider for X.
- The queries that find, claim and fail variants (`findDueVariantIds`, `publishVariant`,
  `failMissedVariants`) only see accounts of automatic platforms, so a manual variant cannot be
  claimed, retried, failed or counted as missed. A ready item stays ready until it is ticked off,
  however late. It is not touched by the 6 hour "missed" rule.
- `POST /api/v1/variants/:id/mark-posted` moves `ready_to_post` to `published`, sets the published
  time to now and stores the optional post address (an https address on x.com or twitter.com) as
  `externalUrl`. `POST /api/v1/variants/:id/undo-posted` moves `published` back to `ready_to_post`
  and clears the time and address. Both need a manager of the workspace and only work on manual
  platforms. A ready item can also be cancelled, like a scheduled one.
- Saving a ready item again with the same time keeps it ready. Choosing a new time schedules it
  again.
- A ready item keeps its post's image in storage, because the image is only removed once every
  variant is published or cancelled. After 30 days from the last publish the image is removed, and
  an undo after that brings the post back without its image.
- `GET /api/v1/ready-to-post` lists ready items, oldest first, for every workspace the user can
  see. The publishing summary has a `readyToPost` count, which the menu shows.

X's own rules are approximate here. The 280 character limit is a plain count of characters, with an
emoji counting as one. X counts every link as a fixed length and counts some emoji and non-Latin
characters as two, so a caption close to the limit may be accepted or refused by X differently.
X has no hashtag limit and no image shape limit in the app, and an image is optional.

### Why a variant failed

| Kind            | Was it published? | What to do                                            |
| --------------- | ----------------- | ----------------------------------------------------- |
| `rejected`      | No                | Fix what the platform objected to, then try again.    |
| `not_connected` | No                | Connect the account.                                  |
| `gave_up`       | No                | Try again later.                                      |
| `missed`        | No                | Choose a new time or publish now.                     |
| `uncertain`     | Possibly          | Check the account. Only try again if it is not there. |

Trying again after `uncertain` needs an explicit confirmation that the account was checked.

### Platform adapters

Each platform implements `SocialProvider` (`apps/api/src/publishing/provider.ts`): `publish` and
`recover`. With `MOCK_PUBLISHING` set to `true` the app uses a stand-in that keeps posts in memory.
Otherwise Instagram uses the real adapter, `publishing/instagram-provider.ts`.

The Instagram adapter publishes in four calls and records a checkpoint before each risky one:

1. check `content_publishing_limit` (a full allowance is a temporary error with a plain message);
2. checkpoint `creating`, then `POST /<id>/media` with the image address and caption;
3. checkpoint `container`, then poll `GET /<container>?fields=status_code` until `FINISHED`;
4. checkpoint `publishing`, then `POST /<id>/media_publish`, then read the post's `permalink`.

Before step 4 nothing is public, so every failure is safe to try again. If step 4 ends unclearly (a
timeout, a network failure, a server error), the adapter asks Instagram about the container and
never sends again blindly. `recover` does the same from the checkpoint, and answers `uncertain`
only when Instagram cannot be asked.

| Meta's answer                                                   | Outcome                                                   |
| --------------------------------------------------------------- | --------------------------------------------------------- |
| Code 190 or 102 (token invalid, expired, revoked)               | `not_connected`, and the account shows "Reconnect needed" |
| Codes 10 and 200 to 299 (permission missing)                    | `not_connected`, and the account shows "Reconnect needed" |
| Codes 4, 17, 32, 613, 80001 to 80014 (rate limits), HTTP 429    | Temporary: try again later                                |
| Code 1 or 2, `is_transient`, HTTP 5xx, timeout, network failure | Temporary: try again later                                |
| Any other API error (bad image, caption, format, policy)        | `rejected`, with Meta's own message shown                 |

All Graph calls go through one client (`meta/graph.ts`) with a 15 second timeout per call and an
injectable `fetch`, so tests use a fake Meta.

## Social accounts

An account is added to a brand by its handle and starts as "not connected". Posts can be drafted
and scheduled for it. Publishing needs it connected to Instagram.

An X account is added the same way, with a handle of up to 15 letters, digits and underscores. It
never has a connection: the app shows it as "Posted by hand" instead of "Not connected", and
scheduling does not look at connections for any platform, so it is never blocked. Its stored
connection status stays `not_connected` and means nothing.

## Instagram connection

Instagram is connected with Meta's Unified login (a Facebook Login for Business configuration).
Code is in `apps/api/src/meta`.

1. **Start.** `GET /api/v1/oauth/meta/start?workspaceId=...` needs a signed-in user who can manage
   the workspace. It stores a random single-use `state` (only its SHA-256 hash, bound to the user
   and workspace, valid for 10 minutes) and redirects to Meta's login dialog with the configuration
   ID. The redirect address is built from the request's own origin.
2. **Callback.** `GET /api/v1/oauth/meta/callback` is a top-level navigation, so it carries the
   `SameSite=Lax` session cookie. It checks the session, uses up the state (another user's state is
   refused and not used up), then exchanges the code, upgrades a short-lived token to a long-lived
   one, lists the Instagram accounts the login granted, stores the encrypted token with that list,
   and redirects to the workspace page with `?meta=<result>`. The result is one of a fixed list of
   words (`META_RESULTS` in `packages/contracts`); nothing from Meta is put in the address.
3. **Choose.** The workspace page shows the discovered accounts. For each one the user links it to
   an existing Instagram account of the workspace (the one with the same handle is preselected),
   adds it to a brand as a new account, or skips it. One request saves the whole choice in one
   transaction, then the unchosen accounts are forgotten. A login nobody chose from is deleted
   after 24 hours.

Cloudflare Access is bypassed for `/api/v1/oauth/*`, so these two routes check the session
themselves, answer only with redirects, and say nothing to someone who is not signed in.

**Token storage.** `meta_connections` holds one row per login, shared by all the accounts chosen
from it. The token is encrypted with AES-GCM using a key derived with HKDF from `META_APP_SECRET`,
with the row's ID as additional data. No API returns a token and none is logged. Changing the app
secret makes stored tokens unreadable: the affected accounts show "Reconnect needed" and have to be
connected again. `social_accounts.instagram_user_id` is unique, so one Instagram account belongs to
one account row.

**State of an account.** "Connected", "Not connected", or "Reconnect needed" (stored as
`needs_attention`). A connection past its expiry shows as "Reconnect needed" without anything having
to change it. Disconnecting clears the link and deletes the token if no other account uses it.

**Without the secret.** If `META_APP_SECRET` is missing, connecting shows "Meta app secret is not
configured", and publishing fails as `not_connected`. `GET /api/v1/health/ready` reports
`meta.configured`, a boolean only. It does not affect the readiness status. The System page shows it.

## Images

- The web app converts any chosen image to JPEG before upload. The API accepts JPEG only, up to
  8 MB, and checks the bytes itself instead of trusting the declared type.
- Images are stored in R2 under random names. The original name is kept only for display.
- The Worker serves them at `/media/<key>` with no sign-in, because a social platform has to be able
  to fetch them. The names cannot be guessed, but anyone with an address can open the image, so
  nothing private belongs there.
- **Clean-up** runs on every wake-up of the scheduler:
  - an upload not used by any post is removed after 24 hours;
  - a post's image is removed 30 days after the last account it was going to has published.

  After that the post has no image in the app. The platform keeps its own copy.

## API

Every error has the shape `{ "error": { "code", "message", "fields"? } }`.

| Route                                   | Answers                                                    |
| --------------------------------------- | ---------------------------------------------------------- |
| `GET /api/v1/health`                    | The app is up.                                             |
| `GET /api/v1/health/ready`              | The database answers and a wake-up is pending. 503 if not. |
| `GET /api/v1/oauth/meta/start`          | Starts the Instagram login. Redirects.                     |
| `GET /api/v1/oauth/meta/callback`       | Ends the Instagram login. Redirects.                       |
| `GET /api/v1/ready-to-post`             | Posts waiting to be made by hand, oldest first.            |
| `POST /api/v1/variants/:id/mark-posted` | Marks a ready post as posted by hand.                      |
| `POST /api/v1/variants/:id/undo-posted` | Puts a post marked as posted back on the ready list.       |

## Not built yet

Refreshing Instagram connections automatically: when one expires, the account shows "Reconnect needed" and the user connects again.
