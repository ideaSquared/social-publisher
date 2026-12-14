# Social Publisher

A self-hosted tool that plans, schedules and publishes social posts for every ideaSquared brand from
one calendar. It is an internal tool. The first slice covers one calendar, one composer and one
platform (Instagram).

## Status

Milestone 0 (foundation) is built. The app starts, runs its database migrations, and shows a system
status page. There is no sign-in, calendar or publishing yet.

| #   | Milestone                                               | State   |
| --- | ------------------------------------------------------- | ------- |
| 0   | Foundation: monorepo, Docker Compose, CI, migrations    | Built   |
| 1   | Sign-in, organisation, workspaces and brands            | Next    |
| 2   | Composer: posts, per-account captions, one image        | Planned |
| 3   | Calendar: month and week views                          | Planned |
| 4   | Publishing engine against a mock platform               | Planned |
| 5   | Instagram adapter                                       | Planned |
| 6   | Deploy to the home server and start the four-week trial | Planned |

## Run it

You need Docker with the Compose plugin.

```bash
cp .env.example .env
```

Edit `.env` and set `POSTGRES_PASSWORD`. Then:

```bash
docker compose up --build
```

Open http://localhost:3000. The page shows whether the API, database, queue and worker answer.

## Develop

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Documents

- [Architecture](docs/ARCHITECTURE.md)
- [Decisions](docs/DECISIONS.md)
- [Development](docs/DEVELOPMENT.md)
- [Set up the Meta app](docs/setup/meta-app.md)
- [Set up the Cloudflare R2 bucket](docs/setup/r2-bucket.md)
