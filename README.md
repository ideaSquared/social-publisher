# Social Publisher

A tool that plans, schedules and publishes social posts for every ideaSquared brand from one
calendar. It is an internal tool. It runs entirely on Cloudflare.

## Status

You can sign in, manage workspaces, brands and social accounts, upload an image, write posts with a
caption and time for each account, see them on month and week calendars, and have them published
when they are due.

Posts for X, Facebook, LinkedIn, TikTok, YouTube and Discord accounts are planned and scheduled in the
same composer and calendar, but are not sent by the app unless the account is linked: a Facebook Page
assigned on the Instagram and Facebook connection page, a Discord account with a webhook (see
[Discord webhook](docs/setup/discord-webhook.md)), a TikTok or YouTube account connected with its
own login (TikTok and YouTube: videos only), a TikTok account linked to a Postiz channel (see
[Set up Postiz](docs/setup/postiz.md)), or a LinkedIn account linked to a company or showcase
page of the organisation's LinkedIn login is published automatically. LinkedIn needs LinkedIn to
approve the app first (see [LinkedIn app setup](docs/setup/linkedin-app.md)); until then LinkedIn
stays by hand and nothing changes. For every other
account, when a post is due it shows under "Ready to post".
You post it on that platform yourself, then mark it as posted in the app. Each account can have a
profile address, which "Open <platform>" uses. TikTok and YouTube posts are normally video: the app
stores the video, and "Ready to post" gives you the video and its cover to download and upload on the
platform. See "Posts made by hand" in [Architecture](docs/ARCHITECTURE.md).

"Save and post now" in the composer saves the post, asks you to confirm, then posts to every account
on it that can be posted now: Instagram accounts are published at once and accounts on the other
platforms become ready to post by hand. See "Save and post now" in [Architecture](docs/ARCHITECTURE.md).

Trend posts (a TikTok or Reels trend that needs the platform's own trending sound, which only the
TikTok or Instagram app can add) are kept out of approval and scheduling. Switch on "Trend" on a
post (or send `"kind": "trend"` to the import API) and it appears under "Trends": download the video,
add the sound in the app, upload it there, then mark each account as posted. The app never schedules
or publishes a trend. See "Trends" in [Architecture](docs/ARCHITECTURE.md).

A published post can be deleted from the app. On Facebook Pages and Discord the app deletes it. On
Instagram the app tries, which Meta allows only once the permission `instagram_manage_contents` has
been added to the login configuration (see [Meta app setup](docs/setup/meta-app.md)); if Instagram
refuses, you delete the post on Instagram and mark it as deleted here. Accounts posted by hand are marked as
deleted on your word. "Delete from all accounts" does this for every account of a post in one step and keeps the post; "Delete post" removes the post from the app. A deleted post shows as "Deleted". See "Deleting published posts" in
[Architecture](docs/ARCHITECTURE.md).

**Test this account.** On the Accounts page, an organisation owner or admin (or a venture admin) can
test any account the app posts to, or all of them one after another. The app posts a clearly
labelled test post (a plain "Connection test" image and a caption you can change), checks that it
is on the platform, deletes it and checks that it is gone, showing each step as it happens. A test
post is real and public for a moment, and counts toward the platform's limits. If it cannot be
deleted, it stays on the Accounts page and under "Needs you" on This week until you delete it again
or mark it as deleted. See "Connection tests" in [Architecture](docs/ARCHITECTURE.md).

Posts can be grouped into **campaigns** (per brand), and carry the details of a content plan: a
code, pillar, format, notes to check before posting, a link and a planned week and weekday or fixed
date. A **Schedule** tab (for people who manage the workspace) holds the Monday week 1 starts on, an
optional break and each platform's first time of day and gap, and the app works out the time of each
account from them, in the workspace's time zone. A post can be put into **approval**: nothing is
scheduled or published until it is approved on the "Needs approval" page. It shows one post at a
time with Approve, Reject and Skip (keys A, R, S) and Undo for a few seconds; "See all as a list"
shows every post, where a whole week can be approved at once.
A post can have up to 10 images, in the order you set. With two or more it is a carousel: the app posts it to Instagram, to linked Facebook Pages and to linked Discord channels, and every other account is posted by hand, with the images to download in order or as one zip. A post can instead have one video (up to 500 MB, an MP4 or MOV, with an optional cover image), never both: the app posts it as a reel to Instagram and to linked Facebook Pages, and to linked Discord channels (attached when under 20 MB, otherwise as a link). Every other account is posted by hand, with the video to download. Export the video with "fast start" (ffmpeg: `-movflags +faststart`), which Instagram needs. Reels have not been tried against a real account: see [Meta app set-up](docs/setup/meta-app.md), "Video reels". A campaign
can be deleted with its posts (the name must be typed) or without them. See "Campaigns", "Post
details and formats", "Schedule settings" and "Approval" in [Architecture](docs/ARCHITECTURE.md).

Many accounts can be added at once from rows copied out of a spreadsheet, on the "Add accounts from a
list" page (linked from Accounts). Single accounts, profile addresses and Discord webhooks are managed on the Accounts page, which lists the accounts by venture with a summary of how many the app posts to, how many you post by hand and how many need you, and one next step on each row that needs one. The list is checked first and nothing is
created until you confirm. See "Adding accounts from a list" in [Architecture](docs/ARCHITECTURE.md).

Instagram is connected once for the whole organisation through Meta's Unified login. An owner or
admin then assigns each Instagram account to a workspace and brand on the "Instagram accounts"
page, and the app publishes to them through Meta's Graph API. This has been tested only against a
fake Meta, not a real account: see
[Set up the Meta app](docs/setup/meta-app.md). The stand-in platform can be turned on with
`MOCK_PUBLISHING` to try the app without real accounts.

TikTok is connected one account at a time ("Connect TikTok" on the account), and the app then posts
videos to it with TikTok's Direct Post: you choose who can view the video, the interaction settings, commercial content disclosure
and consent in the composer, as TikTok's guidelines require. While TikTok has not audited the app
every post is private to the account. Photo and text posts, and accounts not connected, stay by hand.
TikTok cannot delete posts, so those are deleted in TikTok. Needs the Worker secret
`TIKTOK_CLIENT_SECRET`. See [Set up the TikTok app](docs/setup/tiktok-app.md).

Because TikTok did not approve the app for public posts, a TikTok account can instead publish through
Postiz, whose TikTok app is approved. Link the account to its Postiz channel on the Accounts page
("Publish through Postiz"). The app then uploads scheduled videos (MP4 only) to Postiz, which posts them
publicly, and the app checks until TikTok has the video. On the Trends page "Send to TikTok" puts a
trend video and its caption in the account's TikTok inbox as a draft, to add the sound and post it on
the phone. A link to Postiz wins over a direct TikTok connection. Built and tested against a stand-in
Postiz; it needs the Worker secret `POSTIZ_API_KEY`. Without it nothing about Postiz is shown. See
[Set up Postiz](docs/setup/postiz.md).

YouTube is connected one channel at a time ("Connect YouTube" on the Accounts page, signing in with
the Google Workspace account and choosing the channel's Brand Account). The app then uploads videos
to it, Shorts and normal videos, with a resumable upload: you choose the title, visibility, whether it
is made for kids (required), category, tags and whether subscribers are told in the composer. After
each upload the app reads back the visibility YouTube reports and shows it on the post. It can test
the channel with a private video it deletes again, and delete videos it uploaded. Photo and text
posts, and channels not connected, stay by hand. Needs the Worker secret `YOUTUBE_CLIENT_SECRET` (the
client ID is in `apps/api/wrangler.jsonc`). See [Set up YouTube](docs/setup/youtube-app.md).

LinkedIn is connected once for the whole organisation ("Connect LinkedIn" on the Accounts page, logging
in as a LinkedIn member who is a super admin of the company page and the showcase pages). Each page is
then linked to one LinkedIn account in the app (matched by page name on the first connection), and the
app posts to it as the page: text, one image, several images as one multi-image post, and videos. It
tests each page with a test post it deletes again, and deletes posts it made. LinkedIn's login lasts 60
days and most apps get no refresh token, so the Accounts page and This week say "Reconnect before
<date>" a week before it ends. Built and tested against a stand-in LinkedIn; it needs LinkedIn to approve
the app's Community Management API, the Client ID in `apps/api/wrangler.jsonc` and the Worker secret
`LINKEDIN_CLIENT_SECRET`. Until then every LinkedIn account stays posted by hand. See
[Set up LinkedIn](docs/setup/linkedin-app.md).

| #   | Milestone                                                                              | State                                  |
| --- | -------------------------------------------------------------------------------------- | -------------------------------------- |
| 0   | Foundation                                                                             | Built                                  |
| 1   | Sign-in, organisation, workspaces and brands                                           | Built                                  |
| 2   | Composer: posts, one shared caption and time with per-account changes, up to 10 images | Built                                  |
| 3   | Calendar: month and week views                                                         | Built                                  |
| 4   | Publishing engine against a mock platform                                              | Built                                  |
| 5   | Move to Cloudflare                                                                     | Built                                  |
| 6   | Instagram adapter (Meta Unified login)                                                 | Built, untested against a real account |
| 7   | Deploy and start the four-week trial                                                   | Planned                                |

## Run it on your machine

You need Node.js 22.19 or newer and pnpm 10. No Docker, database or other service is needed: the
Cloudflare runtime runs locally.

```bash
pnpm install
```

```bash
cp apps/api/.dev.vars.example apps/api/.dev.vars
```

Edit `apps/api/.dev.vars` and set `SETUP_TOKEN` to a long random value. To connect Instagram
locally, also set `META_APP_SECRET` and turn `MOCK_PUBLISHING` off. Then build the web app and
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
- [Set up the TikTok app](docs/setup/tiktok-app.md)
- [Set up Postiz](docs/setup/postiz.md)
- [Set up YouTube](docs/setup/youtube-app.md)
- [Set up LinkedIn](docs/setup/linkedin-app.md)
