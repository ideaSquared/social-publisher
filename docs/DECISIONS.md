# Decisions

Newest last. Decisions marked "Founder" were made by the Founder on 14 December 2026 and are also
recorded in the Exploration PRD. The rest were made during the build and can be changed.

| #   | Decision                                                                                 | By      | Why                                                                           |
| --- | ---------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------- |
| 1   | No Next.js. The web app is React built with Vite.                                        | Founder | The app sits behind a sign-in, so server rendering adds nothing.              |
| 2   | Express serves both the API and the built web app.                                       | Founder | One server container.                                                         |
| 3   | PostgreSQL with Drizzle.                                                                 | Founder | Lighter than Prisma, no generated client.                                     |
| 4   | Redis with BullMQ for the queue.                                                         | Founder | Standard queue with retries built in.                                         |
| 5   | Images in Cloudflare R2 with public read.                                                | Founder | Instagram fetches images from a public URL and the home server is private.    |
| 6   | Runs on the home server (Proxmox), home network only, behind the existing reverse proxy. | Founder | No VPS cost.                                                                  |
| 7   | Slice 0 is single-image posts on Instagram only.                                         | Founder | Instagram has no text-only posts.                                             |
| 8   | App sign-in is email and password.                                                       | Founder | No outside dependency on a home network.                                      |
| 9   | TypeScript 6.0, not 7.0.                                                                 | Build   | typescript-eslint 8 does not support TypeScript 7 yet.                        |
| 10  | Server and worker are bundled into single files with every dependency included.          | Build   | The image needs no `node_modules`, and workspace packages need no build step. |
| 11  | A small JSON logger in `@sp/config` instead of a logging library.                        | Build   | Enough for now, and it bundles without special handling.                      |
| 12  | Redis runs with append-only persistence and `noeviction`.                                | Build   | Scheduled jobs must survive a restart and must never be evicted.              |
| 13  | The Content Security Policy does not upgrade insecure requests.                          | Build   | TLS ends at the reverse proxy, and plain HTTP must work on the server itself. |
| 14  | Passwords are hashed with scrypt from Node's standard library.                           | Build   | Argon2 needs a native module, which the single-file bundle cannot carry.      |
| 15  | Sessions are random tokens stored as hashes in PostgreSQL, not signed tokens.            | Build   | A session can be ended at once, and there is no signing secret to manage.     |
| 16  | No access answers 404, not 403.                                                          | Build   | IDs of other workspaces cannot be probed.                                     |
| 17  | Accounts are created by a command on the server, not in the app.                         | Build   | Slice 0 has one admin, so there is no sign-up or invitation screen to secure. |
| 18  | Migrations take a database lock while they run.                                          | Build   | Two processes starting together would otherwise collide.                      |
| 19  | The web app uses React Router and plain `fetch`, with no UI or data library.             | Build   | Few screens so far. Revisit when the calendar is built.                       |
