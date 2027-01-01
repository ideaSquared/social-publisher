# Development

## You need

- Node.js 22.19 or newer
- pnpm 10 (`corepack enable` installs the pinned version)

Nothing else. The Cloudflare runtime, the database and R2 all run locally through Wrangler.

## First run

See "Run it on your machine" in the [README](../README.md).

## Working on the web app

Run the Worker in one terminal:

```bash
pnpm --filter @sp/api dev
```

and the web app with reload in another:

```bash
pnpm --filter @sp/web dev
```

Open http://localhost:5173. Vite forwards `/api` and `/media` to the Worker on port 8787.

Local data is kept in `apps/api/.wrangler`. Delete that folder to start again from nothing.

## Checks

| Command             | Does                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| `pnpm lint`         | ESLint, strict rules, no `any`.                                                                      |
| `pnpm format:check` | Prettier.                                                                                            |
| `pnpm typecheck`    | TypeScript in every package.                                                                         |
| `pnpm test`         | All tests. The API tests run in the Workers runtime with a real Durable Object, SQLite and local R2. |
| `pnpm build`        | Builds the web app, then bundles the Worker as a deploy would, without deploying.                    |

CI runs all of these on every pull request.

## Writing API tests

Tests are in `apps/api/test` and use the helpers in `test/helpers.ts`.

- Each test file gets its own empty storage. Tests in one file share it.
- `new Client().signIn(email)` behaves like a browser tab with a session.
- `withDb((db) => ...)` runs inside the Durable Object, for preparing or inspecting data.
- Database calls are synchronous: `.get()`, `.all()`, `.run()`. A transaction's function must not
  be `async`. Do anything slow, such as hashing or an R2 call, before or after it.
- Time: pass `now` into the engine. Fake timers do not move the Durable Object's alarm; use
  `runDurableObjectAlarm`.
- The Durable Object's alarm is real in tests. A request that changes the schedule can set it for
  now, and it then runs at the same time as a `scheduler.wake()` or `advanceAccountTests()` in the
  test. That never happens in production, and it makes tests fail at random. In a file that wakes
  the scheduler itself, call `turnOffRealAlarm()` after the imports.

## Change the database

1. Edit `apps/api/src/db/schema.ts`.
2. Generate a migration with a name that says what it does:

   ```bash
   pnpm --filter @sp/api exec drizzle-kit generate --name add_something
   ```

3. Commit the new files in `apps/api/migrations`. Never edit a migration that has been deployed.

Migrations are bundled into the Worker and applied when the Durable Object starts.

## Rules

- Strict TypeScript. No `any`.
- Validate all outside input with Zod.
- Secrets are set with `wrangler secret put`, or in `.dev.vars` locally, which is never committed.
  Never log tokens or passwords.
- Mock social platforms in automated tests. Real accounts are for manual tests only.
- Conventional commits. One pull request per milestone.
