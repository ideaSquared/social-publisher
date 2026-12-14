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
`recover`. There is no real adapter yet, so a due variant fails as `not_connected`. With
`MOCK_PUBLISHING` set to `true` the app uses a stand-in that keeps posts in memory.

## Social accounts

An account is added to a brand by its handle and starts as "not connected". Posts can be drafted
and scheduled for it. Publishing needs it connected, which arrives with the Instagram adapter.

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

| Route                      | Answers                                                    |
| -------------------------- | ---------------------------------------------------------- |
| `GET /api/v1/health`       | The app is up.                                             |
| `GET /api/v1/health/ready` | The database answers and a wake-up is pending. 503 if not. |

## Not built yet

The Instagram adapter, and posting to X by hand (planned in the app, published by you).
