# Deploying to Cloudflare

The app deploys by itself through [shipper](https://github.com/ideaSquared/shipper), the deploy tool
every ideaSquared product uses: every merge to `main` runs the checks and then deploys. `ship.yaml` at
the repo root says how. This needs three repository secrets, set once, and a fourth to connect
Instagram. Until the two Cloudflare secrets exist, the deploy jobs are skipped.

Before the first deploy, also:

- make `main` the repository's default branch (Settings > General). shipper only deploys commits on
  the default branch;
- create a GitHub Environment named `production` (Settings > Environments > New environment). The
  deploy job runs in it and fails with "environment not found" without it. On a private repository,
  environments need a paid GitHub plan;
- check the `SHIP_NOTIFY_SECRET` organisation secret is available to this repository, or the deploy
  runs without its Discord message.

`ship doctor social-publisher production` checks most of this.

A first deploy has not happened yet. These steps are written from Cloudflare's documentation and
the project's configuration, and have not been run against the real account.

The app's address is `https://social.ideasquared.co.uk`. The domain is already in the Cloudflare
account. Deploying creates the DNS record.

## 1. Create a Cloudflare API token

1. In the Cloudflare dashboard, go to **My Profile > API Tokens > Create Token**. The labels may differ.
2. Start from the **Edit Cloudflare Workers** template.
3. Under account resources, choose your account. Under zone resources, choose `ideasquared.co.uk`.
4. Check the token includes these permissions, and add any that are missing:
   - Account: Workers Scripts (Edit)
   - Account: Workers R2 Storage (Edit)
   - Zone: Workers Routes (Edit)
5. Create the token and copy it. It is shown once.

The template's exact contents were not checked against the account. If the deploy fails with a
permission error, the message names what is missing.

## 2. Add the repository secrets

In GitHub, open the repository's **Settings > Secrets and variables > Actions** and add:

| Name                     | Value                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`   | The token from step 1.                                                                         |
| `CLOUDFLARE_ACCOUNT_ID`  | Your account ID. It is on the right of the Workers overview page.                              |
| `SETUP_TOKEN`            | A long random value you make up, at least 24 characters. Keep a copy: you use it in step 4.    |
| `META_APP_SECRET`        | Optional until you connect Instagram. The Meta app secret: see below.                          |
| `TIKTOK_CLIENT_SECRET`   | Optional until you connect TikTok. The TikTok app's client secret: see below.                  |
| `YOUTUBE_CLIENT_SECRET`  | Optional until you connect YouTube. The Google OAuth client's secret: see below.               |
| `LINKEDIN_CLIENT_SECRET` | Optional until LinkedIn approves the app. The LinkedIn app's Primary Client Secret: see below. |
| `POSTIZ_API_KEY`         | Optional. The Postiz API key, to publish to TikTok through Postiz: see below.                  |
| `MEDIA_ANNOUNCE_SECRET`  | Optional. Shared with the ideaSquared bot, to copy published posts to Discord: see below.      |

`META_APP_SECRET` is the app secret from the Meta app's **App settings > Basic**, not the
"Instagram app secret". If the secret is set, the deploy stores it as a Worker secret, the same way
as `SETUP_TOKEN`. If it is not set, that step is skipped without an error, and the app shows "Meta
app secret is not configured" when you try to connect Instagram. The app ID and the configuration ID
are public and are already in `apps/api/wrangler.jsonc`. See [Set up the Meta app](setup/meta-app.md).

The secret also derives the key that encrypts stored Instagram tokens, and, unless you set
`APP_ENCRYPTION_SECRET` as a Worker secret (`wrangler secret put APP_ENCRYPTION_SECRET`, optional),
the key that encrypts stored Discord webhook addresses. If you ever change it, every connected
account shows "Reconnect needed" and has to be connected again, and each Discord webhook has to be
pasted again. See [Discord webhook](setup/discord-webhook.md).

`TIKTOK_CLIENT_SECRET` is the client secret of the TikTok app (the **Sandbox** one while TikTok has not
approved the app, then the production one). It is stored as a Worker secret the same way, and skipped
without an error when it is not set; the Accounts page then says "The TikTok client secret is not set
on the server" and TikTok stays by hand. It also derives the key that encrypts stored TikTok tokens, so
changing it (for example from the sandbox secret to the production one) means connecting each TikTok
account again. The client key is public, in `apps/api/wrangler.jsonc`. See
[Set up the TikTok app](setup/tiktok-app.md).

`YOUTUBE_CLIENT_SECRET` is the client secret of the Google OAuth client (Web application) in the
Google Cloud project, from **Google Auth Platform > Clients**. It is stored as a Worker secret the same
way, and skipped without an error when it is not set; the Accounts page then says "The YouTube client
ID or client secret is not set on the server" and YouTube stays by hand. It also derives the key that
encrypts stored YouTube tokens, so changing it means connecting each YouTube channel again. The client
ID is public, in `apps/api/wrangler.jsonc` (`YOUTUBE_CLIENT_ID`). See [Set up YouTube](setup/youtube-app.md).

`LINKEDIN_CLIENT_SECRET` is the **Primary Client Secret** on the LinkedIn developer app's **Auth** tab.
It is stored as a Worker secret the same way, and skipped without an error when it is not set; the
LinkedIn connection page then says "LinkedIn cannot be connected yet: the LinkedIn client ID
(LINKEDIN_CLIENT_ID) or client secret (LINKEDIN_CLIENT_SECRET) is not set on the server", and every
LinkedIn account stays posted by hand. It also derives the key that encrypts the stored LinkedIn login,
so changing it means connecting LinkedIn again (the page links stay). The Client ID is public: it goes in
`apps/api/wrangler.jsonc` (`LINKEDIN_CLIENT_ID`). Both are needed before
LinkedIn can be connected. See [Set up LinkedIn](setup/linkedin-app.md).

`POSTIZ_API_KEY` is the API key from Postiz (**Settings > Public API**). With it, a TikTok account
linked to a Postiz channel on the Accounts page is published through Postiz, whose TikTok app TikTok
has approved. It is stored as a Worker secret the same way, and skipped without an error when it is not
set; nothing about Postiz is then shown, and TikTok works as before. The app never logs it. Postiz's
address is public, in `apps/api/wrangler.jsonc` (`POSTIZ_API_URL`, Postiz's cloud by default). Changing
the key changes nothing stored. See [Set up Postiz](setup/postiz.md).

`MEDIA_ANNOUNCE_SECRET` is a random value (`openssl rand -hex 32`) shared with the ideaSquared bot, which
must have the same value under the same name (`wrangler secret put MEDIA_ANNOUNCE_SECRET` in the
ideasquared-bot repository). With it, each post that goes live is copied to `#media-announcements` in the
venture's Discord server. It is stored as a Worker secret the same way, and skipped without an error when
it is not set; nothing is then sent. To switch copies off again, delete the Worker secret **and** the
repository secret. The bot's address is public, in `apps/api/wrangler.jsonc` (`MEDIA_ANNOUNCE_URL`). See
"Copies in Discord" in [Architecture](ARCHITECTURE.md).

## 3. Deploy

Merge a pull request into `main`, or re-run the latest CI run on `main`. After the checks pass, CI:

1. creates the image bucket `social-publisher-media` if it does not exist (`prepare` job);
2. deploys through shipper (`deploy` job): checks the commit, builds the web app, uploads the Worker,
   checks `/api/v1/health` answers and rolls the Worker back if it does not, and posts the result to
   Discord;
3. stores `SETUP_TOKEN` and, if set, `META_APP_SECRET`, `TIKTOK_CLIENT_SECRET`, `YOUTUBE_CLIENT_SECRET`, `LINKEDIN_CLIENT_SECRET`, `POSTIZ_API_KEY` and `MEDIA_ANNOUNCE_SECRET` as secrets of the Worker (`worker-secrets` job).

You can also deploy `main` with `ship deploy social-publisher production`, roll back with
`ship rollback social-publisher production`, and see what is live with `ship status social-publisher`.
A rollback does not undo database changes.

The bucket stays private. The app serves the images itself.

## 4. Create your account

Do this before turning on Cloudflare Access in step 5, or Access will block the request.

Replace the token, email, name and password (at least 12 characters):

```bash
curl -X POST https://social.ideasquared.co.uk/api/v1/setup/owner \
  -H "Authorization: Bearer YOUR_SETUP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","name":"Your Name","password":"a-long-password"}'
```

It creates the organisation, its four workspaces and your account. Open
https://social.ideasquared.co.uk and sign in.

To change a forgotten password later:

```bash
curl -X POST https://social.ideasquared.co.uk/api/v1/setup/password \
  -H "Authorization: Bearer YOUR_SETUP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","password":"a-new-long-password"}'
```

## 5. Put Cloudflare Access in front

Access makes Cloudflare ask who you are before anyone reaches the app's own sign-in page.

In the Cloudflare dashboard, open **Zero Trust > Access > Applications**. The labels may differ.

1. Add a **self-hosted** application for `social.ideasquared.co.uk`, with a policy that allows only
   your own email address.
2. Add a second self-hosted application for `social.ideasquared.co.uk/media/*`. Instagram fetches
   images and videos from here and cannot sign in.
3. Add a third for `social.ideasquared.co.uk/api/v1/oauth/*`. Meta, TikTok and Google (YouTube) send you back here after you
   connect an account. The two routes there check the app's own sign-in, so the bypass is safe.
4. Add a fourth for `social.ideasquared.co.uk/api/v1/health`. shipper checks it after every deploy and
   cannot sign in. Without it, every deploy fails its health check and is rolled back. It returns only
   `{"status":"ok"}`.

**The three extra applications (steps 2 to 4) and the one in "Let Facebook read robots.txt" below
must each have a policy with the action "Bypass" and "Everyone" included.** A policy with the action "Allow" is not enough: it still sends visitors to a
login page, and Instagram cannot fetch the image. If images show as broken in the app, this is the
first thing to check.

5. Add a fifth for `social.ideasquared.co.uk/api/v1/import/*`, **if you use the post generator**
   (see [Import API](IMPORT-API.md)). The generator is a script, not a person, and cannot sign in to
   Cloudflare. See "Let the generator in" below.
6. Open the app in a private window. You should be asked to sign in to Cloudflare first.

### Let Facebook read robots.txt

**This is needed for Facebook Reels, and is outside `/media/*`.** When the app publishes a video to a
Facebook Page as a reel, Meta's fetcher reads the video from `/media/...` and, Meta's documentation
says, first reads the site's `/robots.txt`, which must allow it. The app serves one
(`apps/web/public/robots.txt`): it lets `facebookexternalhit` fetch `/media/` and disallows everything
else for every crawler. With Access in front, the fetcher is sent to the Cloudflare login page instead
of the file, so add one more Bypass:

1. In **Zero Trust > Access > Applications**, choose **Add an application**, then **Self-hosted**.
2. Name it, for example "Social Publisher robots.txt".
3. Under **Public hostname** enter the subdomain `social`, the domain `ideasquared.co.uk`, and the path
   `robots.txt`.
4. Add a policy. Give it any name, set the **Action** to **Bypass**, and under **Include** choose
   **Everyone**.
5. Save the application.

Check it from your own computer: `curl -i https://social.ideasquared.co.uk/robots.txt` must answer `200`
with `User-agent: facebookexternalhit` as its first group. A `302` or a Cloudflare page means the
Bypass is missing or its action is not "Bypass".

**Until this exists, Facebook Reels may fail.** What Meta does when it cannot read the file is not
documented (UNVERIFIED): it may refuse to fetch the video, and the post then fails with Meta's message.
Instagram reels do not depend on it, as far as Meta's documentation says. The file shows nothing
private: it only says that crawlers are not welcome.

### Let the generator in

The generator sends posts to `https://social.ideasquared.co.uk/api/v1/import/*` with a key, not a
Cloudflare login. Do this once Access is on:

1. In **Zero Trust > Access > Applications**, choose **Add an application**, then **Self-hosted**.
2. Name it, for example "Social Publisher import API".
3. Under **Public hostname** (or **Application domain**) enter the subdomain `social`, the domain
   `ideasquared.co.uk`, and the path `api/v1/import/*`.
4. Add a policy. Give it any name, set the **Action** to **Bypass**, and under **Include** choose
   **Everyone**.
5. Save the application.
6. In the app, open **System status > Import keys** and make a key for the generator. Put it in the
   generator's settings, not in any file that is committed.

Check it from your own computer, with a real key (nothing is changed by this call):

```bash
curl -i https://social.ideasquared.co.uk/api/v1/import/whoami \
  -H "Authorization: Bearer YOUR_IMPORT_KEY"
```

You must get `200` and JSON. A `302` or a Cloudflare login page means the Bypass rule is missing, or
its path is wrong, or its action is not "Bypass". Without the header you must get `401` with
`{"error":{"code":"unauthenticated",...}}` from the app, not a Cloudflare page.

**Why this is safe.** Bypass means Cloudflare no longer asks who is calling, so anyone on the
internet can reach these paths. The app protects them itself: every route needs an import key, and
a key only works on `/api/v1/import/*`. The app stores only a hash of each key, shows a key once,
counts failed attempts per address and then refuses that address, limits the size of every body, checks
every field, and returns no detail in errors. A browser's session cookie is not accepted there, and
an import key is not accepted anywhere else. A key can be revoked in the app and stops working at once.
Treat a key like a password. If you do not use the generator, do not add this application: the paths
then stay behind Cloudflare Access like the rest of the app.

### Check it worked

In the app, open a post that has a video: the player must play it, and `curl -I
https://social.ideasquared.co.uk/media/<key>.mp4` must answer `200` with `Accept-Ranges: bytes` and no
redirect.

In the app, open a post that has an image and press **Check public access** under the image. It must
say "Public". If it says "Not public", the Bypass rule for `/media/*` is missing, or its policy action
is not "Bypass". The same page also shows the full address of the image, with
a button to copy it, so you can open it in a private window as well.

Once Access is on, the set-up routes in step 4 are behind it too. To use them again, add a
temporary Bypass for `/api/v1/setup/*`, or turn the application off for a moment.

How many users Cloudflare's free Zero Trust plan allows was not confirmed. This app needs one.

## Trying it without real accounts

Set `MOCK_PUBLISHING` to `"true"` in the `vars` of `apps/api/wrangler.jsonc`, and merge. Posts then
go to a stand-in that keeps them in memory. A caption containing `[reject]`, `[retry]` or
`[uncertain]` gets that result, and a video post whose caption contains `[processing]` is first
reported as still being processed and published about a minute later. Set it back to `"false"` before connecting real accounts.

## Deploying by hand

Prefer `ship deploy social-publisher production`: it goes through the same checks as a merge. Without
shipper, from a machine signed in with `wrangler login`:

```bash
pnpm run deploy
```

Data is kept between deploys. Database changes are applied when the app next starts.
