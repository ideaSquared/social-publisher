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

## API

Request and response shapes are defined once, in `packages/contracts`, and used by both the server
and the web app. Every error has the shape `{ "error": { "code", "message", "fields"? } }`.

## Not built yet

The composer, the calendar, the publishing queue and the Instagram adapter. Each arrives in its own milestone. See the README.
