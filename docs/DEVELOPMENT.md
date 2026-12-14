# Development

## You need

- Node.js 22 or newer
- pnpm 10 (`corepack enable` installs the pinned version)
- PostgreSQL 16 and Redis 7, either installed locally or from Docker Compose

## First run

```bash
pnpm install
```

```bash
cp .env.example .env
```

Set `POSTGRES_PASSWORD` in `.env`, and use the same password inside `DATABASE_URL`.

Start only the database and Redis, published on localhost:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres redis
```

Apply the migrations:

```bash
pnpm db:migrate
```

Create the organisation, workspaces and your account (run from `apps/server`):

```bash
cd apps/server && pnpm exec tsx --env-file=../../.env src/cli.ts setup --email you@example.com --name "Your Name"
```

Start the server, worker and web app with reload:

```bash
pnpm dev
```

Open http://localhost:5173. Vite forwards `/api` to the server on port 3000.

## Checks

| Command                 | Does                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm lint`             | ESLint, strict rules, no `any`.                                                                 |
| `pnpm format:check`     | Prettier.                                                                                       |
| `pnpm typecheck`        | TypeScript in every package.                                                                    |
| `pnpm test`             | Unit tests. No services needed.                                                                 |
| `pnpm test:integration` | Tests against real PostgreSQL and Redis. Needs `DATABASE_URL` and `REDIS_URL` set in the shell. |
| `pnpm build`            | Production bundles and the web build.                                                           |

CI runs all of these on every pull request, then builds the container image, starts the stack with
Docker Compose and checks the health endpoints.

## Change the database

1. Edit `packages/database/src/schema.ts`.
2. Generate a migration with a name that says what it does:

   ```bash
   pnpm --filter @sp/database exec drizzle-kit generate --name add_workspaces
   ```

3. Commit the new files in `packages/database/migrations`. Never edit a migration that has been merged.

## Rules

- Strict TypeScript. No `any`.
- Validate all outside input with Zod.
- Secrets live in `.env`, which is never committed. Never log tokens or passwords.
- Mock social platforms in automated tests. Real accounts are for manual tests only.
- Conventional commits. One pull request per milestone.
