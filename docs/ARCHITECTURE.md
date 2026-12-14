# Architecture

A modular monolith in one TypeScript monorepo (pnpm workspaces and Turborepo).

## Processes

| Process | Code          | Job                                                            |
| ------- | ------------- | -------------------------------------------------------------- |
| Server  | `apps/server` | Express API under `/api/v1`. Also serves the built web app.    |
| Worker  | `apps/worker` | Consumes BullMQ jobs. Will publish posts from milestone 4.     |
| Migrate | `apps/server` | One-shot command that applies database migrations, then exits. |
| Web     | `apps/web`    | React app built with Vite. Static files, served by the server. |

PostgreSQL holds the data. Redis holds the BullMQ queues. Cloudflare R2 will hold images from
milestone 2.

## Packages

| Package        | Holds                                                        |
| -------------- | ------------------------------------------------------------ |
| `@sp/config`   | Environment parsing (Zod) and the JSON logger.               |
| `@sp/database` | Drizzle schema, migrations, database client.                 |
| `@sp/queue`    | Queue names, job types, and the Redis connection for BullMQ. |

Packages export TypeScript source. The server and worker are bundled with tsup into single files
that include every dependency.

## Container image

One image holds `server.cjs`, `worker.cjs`, `migrate.cjs`, `cli.cjs`, the built web app and the migration files.
It has no `node_modules`. Docker Compose runs the same image three times with different commands.
The `migrate` service must finish before the server and worker start.

## Health endpoints

| Route                        | Answers                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| `GET /api/v1/health`         | The server process is up. Used by the container health check.                        |
| `GET /api/v1/health/ready`   | PostgreSQL and Redis answer. Returns 503 if either does not.                         |
| `POST /api/v1/health/worker` | Sends a ping job through the queue and waits up to 5 seconds for a worker to answer. |

## Sign-in and sessions

- One account type: email and password. Accounts are created with the `setup` command, not in the app.
- Passwords are hashed with scrypt from Node's standard library.
- A session is a random token in an `HttpOnly`, `SameSite=Lax` cookie. The database stores only a
  SHA-256 hash of the token. Sessions last 30 days.
- Failed sign-ins are limited to 10 in 15 minutes, per address and per email.
- State-changing requests that carry an `Origin` header must come from the app's own origin.

## Who can see what

All access rules are in `apps/server/src/workspaces/access.ts`.

| Who                                  | Sees                                 | Can change                       |
| ------------------------------------ | ------------------------------------ | -------------------------------- |
| Organisation owner or admin          | Every workspace in that organisation | All of them, and create new ones |
| Workspace member with role `admin`   | That workspace                       | That workspace and its brands    |
| Workspace member with any other role | That workspace                       | Nothing                          |
| Anyone else                          | Nothing                              | Nothing                          |

A workspace the user may not see answers 404, the same as one that does not exist.

The other workspace roles (editor, publisher, approver, viewer) are stored but not yet told apart.
That arrives with the Internal MVP.

## Posts

- A **post** belongs to one brand and holds an internal title and at most one image.
- A **publication variant** is the version of a post for one social account: its own caption,
  time and status. A post has one variant per account it targets, and only accounts of its own brand.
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
  Drafts with no time are not on the calendar.
- The organisation calendar is shown in Europe/London. A workspace calendar is shown in that
  workspace's time zone. The browser's own time zone is never used.
- Weeks start on Monday.

## Publishing

The engine is in `packages/publishing`. The worker runs it; the server only changes state.

```
scheduled --claim--> publishing --> published
                          |-------> scheduled   temporary error: wait, then try again
                          |-------> failed      see "Why a variant failed"
```

**The database decides, not the queue.** Every 15 seconds the worker's tick asks PostgreSQL
which variants are due and adds a publish job for each. Redis holds no state that matters: if
every queued job is lost, publishing is delayed by one tick.

**No duplicates.** The first thing a publish job does is the claim: one `UPDATE` that moves the
variant from `scheduled` to `publishing` only if it is still scheduled and due. Whichever worker's
statement changes the row owns the attempt. Any other worker, a repeated job or a restart finds
nothing to claim and does nothing.

**An unknown result is never retried.** A platform adapter must say whether a post definitely
went out, definitely did not, or might have. Only "definitely did not, temporary" is retried
automatically. If contact is lost partway through, the variant fails as `uncertain` and waits for a
person, because sending again could publish it twice.

**Interrupted attempts.** A variant still `publishing` after 10 minutes was interrupted by a crash
or restart. The adapter is asked what happened, using what it recorded before the interruption.
It answers published, not published (try again) or cannot tell (`uncertain`).

**Retries.** After a temporary error the waits are 1, 5, 15 and 60 minutes. After the fifth
failed attempt the variant fails as `gave_up`.

**Missed times.** A variant found more than 6 hours after its time, never having been tried, fails
as `missed` instead of being published late. This happens if the app was switched off.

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

Each platform implements `SocialProvider` (`packages/publishing/src/provider.ts`): `publish` and
`recover`. There is no real adapter yet, so a due variant fails as `not_connected`. With
`MOCK_PUBLISHING=true` the worker uses a stand-in that keeps posts in memory.

## Social accounts

An account is added to a brand by its handle and starts as "not connected". Posts can be drafted
and scheduled for it. Publishing needs it connected, which arrives with the Instagram adapter.

## Images

- The web app converts any chosen image to JPEG before upload. The server accepts JPEG only, up to
  8 MB, and checks the bytes itself instead of trusting the declared type.
- With the five `R2_*` settings present, images go to Cloudflare R2 and are public by address.
- Without them, images go to `MEDIA_DIR` and the server serves them at `/media`, also without
  sign-in, to behave like the bucket. Instagram cannot fetch from there, so nothing can be published.
- File names in storage are random. The original name is kept only for display.
- An image that is no longer used by any post stays in storage. Nothing cleans these up yet.

## API

Request and response shapes are defined once, in `packages/contracts`, and used by both the server
and the web app. Every error has the shape `{ "error": { "code", "message", "fields"? } }`.

## Not built yet

The Instagram adapter. Each arrives in its own milestone. See the README.
