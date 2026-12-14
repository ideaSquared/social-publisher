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

One image holds `server.cjs`, `worker.cjs`, `migrate.cjs`, the built web app and the migration files.
It has no `node_modules`. Docker Compose runs the same image three times with different commands.
The `migrate` service must finish before the server and worker start.

## Health endpoints

| Route                        | Answers                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| `GET /api/v1/health`         | The server process is up. Used by the container health check.                        |
| `GET /api/v1/health/ready`   | PostgreSQL and Redis answer. Returns 503 if either does not.                         |
| `POST /api/v1/health/worker` | Sends a ping job through the queue and waits up to 5 seconds for a worker to answer. |

## Not built yet

Sign-in, the workspace model, the composer, the calendar, the publishing queue and the Instagram
adapter. Each arrives in its own milestone. See the README.
