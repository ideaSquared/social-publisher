# CLAUDE.md

Social Publisher plans, schedules and publishes ideaSquared's social posts, on Cloudflare: a Hono Worker, a Durable Object with
SQLite, and R2. `README.md` says what it does, `docs/ARCHITECTURE.md` how, and `docs/DECISIONS.md` why.

## Commands

- Before you call a change done: `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build`. CI runs the same.
- Database change: edit `apps/api/src/db/schema.ts`, then
  `pnpm --filter @sp/api exec drizzle-kit generate --name <what_it_does>`. Never edit a migration that has been deployed.

## Working here

- **Every merge to `main` deploys to production.** There is no staging. Migrations run when the Durable Object starts, so a merge
  also changes the live database.
- Never publish to a real account from a test or while trying something. Tests mock the platforms; `MOCK_PUBLISHING` does the
  same when you run the app.
- social-generator pulls drafts from this app and pushes posts back. A change to `docs/DRAFTS-API.md` or `docs/IMPORT-API.md`
  must keep working with the version of it people already have.
- A workspace the user cannot see answers 404, not 403, so that nobody learns it exists.
- Database calls in the Durable Object are synchronous. Keep slow work, such as hashing or R2, outside a transaction. How to
  write API tests, and why fake timers do not move the alarm, is in `docs/DEVELOPMENT.md`.
- Validate outside input with Zod, in `packages/contracts` when the web app shares it.

## Logging

Server code logs through `apps/api/src/logger.ts`, never `console.*`. This app does not use `@ideasquared/log` yet. Never log
tokens, passwords or personal data.
