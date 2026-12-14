# Social Publisher

A tool that plans, schedules and publishes social posts for every ideaSquared brand from one
calendar. It is an internal tool. It runs entirely on Cloudflare.

## Status

You can sign in, manage workspaces, brands and social accounts, upload an image, write posts with a
caption and time for each account, see them on month and week calendars, and have them published
when they are due.

There is no Instagram adapter yet. Until there is, a due post fails as "not connected", unless the
stand-in platform is turned on with `MOCK_PUBLISHING`.

| #   | Milestone                                        | State   |
| --- | ------------------------------------------------ | ------- |
| 0   | Foundation                                       | Built   |
| 1   | Sign-in, organisation, workspaces and brands     | Built   |
| 2   | Composer: posts, per-account captions, one image | Built   |
| 3   | Calendar: month and week views                   | Built   |
| 4   | Publishing engine against a mock platform        | Built   |
| 5   | Move to Cloudflare                               | Built   |
| 6   | Instagram adapter (Meta Unified login)           | Next    |
| 7   | Deploy and start the four-week trial             | Planned |

## Run it on your machine

You need Node.js 22.19 or newer and pnpm 10. No Docker, database or other service is needed: the
Cloudflare runtime runs locally.

```bash
pnpm install
```

```bash
cp apps/api/.dev.vars.example apps/api/.dev.vars
```

Edit `apps/api/.dev.vars` and set `SETUP_TOKEN` to a long random value. Then build the web app and
start the Worker:

```bash
pnpm --filter @sp/web build
```

```bash
pnpm --filter @sp/api dev
```

Create the organisation, its four workspaces and your account. Replace the token, email, name and
password (at least 12 characters):

```bash
curl -X POST http://localhost:8787/api/v1/setup/owner \
  -H "Authorization: Bearer YOUR_SETUP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","name":"Your Name","password":"a-long-password"}'
```

Open http://localhost:8787 and sign in.

## Documents

- [Architecture](docs/ARCHITECTURE.md)
- [Decisions](docs/DECISIONS.md)
- [Development](docs/DEVELOPMENT.md)
- [Deploying to Cloudflare](docs/DEPLOY.md)
- [Set up the Meta app](docs/setup/meta-app.md)
