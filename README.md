# Social Publisher

A self-hosted tool that plans, schedules and publishes social posts for every ideaSquared brand from
one calendar. It is an internal tool. The first slice covers one calendar, one composer and one
platform (Instagram).

## Status

Milestones 0 to 4 are built. You can sign in, manage workspaces, brands and social accounts, upload
an image, write posts with a caption and time for each account, and see them on month and week
calendars. The worker publishes posts when they are due, but there is no Instagram adapter yet, so
a due post fails as "not connected" unless the stand-in platform is turned on (see `.env.example`).

| #   | Milestone                                               | State   |
| --- | ------------------------------------------------------- | ------- |
| 0   | Foundation: monorepo, Docker Compose, CI, migrations    | Built   |
| 1   | Sign-in, organisation, workspaces and brands            | Built   |
| 2   | Composer: posts, per-account captions, one image        | Built   |
| 3   | Calendar: month and week views                          | Built   |
| 4   | Publishing engine against a mock platform               | Built   |
| 5   | Instagram adapter                                       | Next    |
| 6   | Deploy to the home server and start the four-week trial | Planned |

## Run it

You need Docker with the Compose plugin.

```bash
cp .env.example .env
```

Edit `.env` and set `POSTGRES_PASSWORD`. Then start everything:

```bash
docker compose up --build -d
```

Create the organisation, its four workspaces and your account. It asks for a password of at least
12 characters and does not show it while you type:

```bash
docker compose run --rm server node cli.cjs setup --email you@example.com --name "Your Name"
```

Open http://localhost:3000 and sign in.

To change a password later:

```bash
docker compose run --rm server node cli.cjs set-password --email you@example.com
```

## Develop

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Documents

- [Architecture](docs/ARCHITECTURE.md)
- [Decisions](docs/DECISIONS.md)
- [Development](docs/DEVELOPMENT.md)
- [Set up the Meta app](docs/setup/meta-app.md)
- [Set up the Cloudflare R2 bucket](docs/setup/r2-bucket.md)
