# Import API

For whoever writes the push step of the post generator. The generator sends each post to this app
over HTTPS. The posts arrive **waiting for approval**. The owner approves them, post by post, in the
app. Nothing is scheduled or published until then.

The app's address in the examples is `https://social.ideasquared.co.uk`. All example data is made up.

## Contents

1. [Authentication](#1-authentication)
2. [Suggested push order](#2-suggested-push-order)
3. [`GET /whoami`](#3-get-apiv1importwhoami)
4. [`POST /media`](#4-post-apiv1importmedia)
5. [`PUT /posts/:key`](#5-put-apiv1importpostskey)
6. [`GET /posts/:key`](#6-get-apiv1importpostskey), and [`GET /posts`](#6a-get-apiv1importposts) (list)
7. [`DELETE /posts/:key`](#7-delete-apiv1importpostskey)
8. [Idempotency and state rules](#8-idempotency-and-state-rules)
9. [Matching rules](#9-matching-rules)
10. [Errors](#10-errors)
11. [Limits](#11-limits)
12. [Video](#12-video)
13. [`PUT /campaigns`](#13-put-apiv1importcampaigns) (full keys)
14. [External posts](#14-external-posts) (full keys)

All paths below are under `/api/v1/import`. Every response is JSON, except that an upload's body is
the image itself. Every response has `Cache-Control: no-store`.

## 1. Authentication

Every request carries an **import key** and nothing else:

```
Authorization: Bearer sp_import_<43 characters>
```

- The owner or an admin makes a key in the app: **System status > Import keys**
  (`/system/import-keys`). The whole key is shown once, when it is made. The app keeps only a hash,
  so a lost key cannot be recovered: revoke it and make another.
- A key belongs to the organisation. It can see and change only that organisation's brands, accounts
  and imported posts, and it works on these routes only. It cannot sign in, and the rest of the API
  does not accept it.
- Revoking a key takes effect at once.
- Every key has a **scope** that says what it may do. You choose it when you make the key, and it
  cannot be changed afterwards: make a new key instead. See [Key scopes](#key-scopes).
- The browser session cookie is never accepted on these routes.
- Keep the key in a secret store or an environment variable of the generator. Never commit it. If
  one leaks, revoke it in the app.

A missing, wrong, malformed or revoked key gets the same answer, so it says nothing about which:

```
HTTP/1.1 401
WWW-Authenticate: Bearer

{ "error": { "code": "unauthenticated", "message": "A valid import key is needed." } }
```

Failed attempts are counted per source address. After 20 failures in 15 minutes from one address,
that address gets `429` with a `Retry-After` header (seconds) for every request, even with a good
key, until the window passes. Do not retry a 401 in a loop.

These routes skip the app's same-origin check on purpose. That check exists to stop another website
using a signed-in browser's cookie. These routes do not read cookies, and the caller is a script,
so there is nothing for another website to borrow.

### Key scopes

| Scope    | May call                                                                                                                                                                                                                                                                                                                    |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `drafts` | `GET /whoami`, `GET /context`, `PUT` and `GET /drafts/:key`. See [DRAFTS-API.md](DRAFTS-API.md). It cannot create posts.                                                                                                                                                                                                    |
| `build`  | `GET /whoami`, `GET /context`, `GET /drafts/:key`, the build routes (`GET /drafts`, `POST /drafts/claim`, `/drafts/:key/extend`, `/drafts/:key/result`), and everything that builds posts: `POST /media`, the video routes, and `PUT`, `GET` and `DELETE /posts/:key`, and `GET /posts` (the list). It cannot write drafts. |
| `full`   | Every import route, including any added later. Only a `full` key may call `PUT /campaigns` and the external post routes (sections 13 and 14), and only a `full` key may send `handledOutside` with `PUT /posts/:key` (section 5, "Already handled outside the app").                                                        |

- Keys made before scopes existed are `full`, so nothing that works today stops working.
- A request outside the key's scope is refused with `403` and `key_scope`, before the route does
  anything. A `drafts` key is also refused on a path that does not exist (`403`, not `404`), so a
  key learns nothing about routes it may not use. A `full` key gets the usual `404`.
- A request without a valid key is still `401`, whatever the scope.

## 2. Suggested push order

1. **`GET /whoami`** once per run. Check that every Brand in the sheet matches exactly one brand,
   and that every platform you will send has an account (or accept that it will be skipped).
   Note which brands have more than one account on a platform: you must name one for those.
2. For each image of each post (every slide of a carousel): **`POST /media?brand=<name>`**, with the
   image file, one call for each image. Keep the `mediaAssetId`s in the order the slides are shown.
   Sending the same image again returns the same id, so retrying is safe.
3. **`PUT /posts/<post code>`** with the whole post, including `mediaAssetIds`, the ids in slide
   order (or `mediaAssetId` for one image). Read the
   `outcome`, the per-variant results and the warnings, and write them to your own records.

   **For a post with a video instead of images**, do this in place of steps 2 and 3, in this order
   (details in section 12):

   1. `POST /media?brand=<name>` with the cover image, if the post has one. Keep its `mediaAssetId`.
   2. `POST /media/video/start?brand=<name>` with the file's name, size, type and SHA-256 (and the
      cover's id). If the answer is `200` with `"reused": true` the video is already stored: skip
      to 5.
   3. `PUT /media/video/<uploadId>/parts/<n>` for each part, `n` from 1, in any order.
   4. `POST /media/video/<uploadId>/complete`. Keep `mediaAssetId`.
   5. `PUT /posts/<post code>` with `"videoAssetId": "<that id>"` and, if there is a cover,
      `"coverMediaAssetId": "<the cover's id>"`. Send **no** image ids.

   **Send the post soon after the video.** A stored video that no post uses is deleted 24 hours
   after it was stored (the same rule as for images), and an upload that stops half way is aborted
   after 24 hours. **Export the mp4 with fast start** (ffmpeg: `-movflags +faststart`): Instagram
   refuses a file with its index at the end, and the response warns about it.

4. Later, **`GET /posts/<post code>`** to learn whether the owner approved it and, once it is
   published, where.
5. For a row removed from your plan: **`DELETE /posts/<post code>`**.

Run the whole thing again whenever you like. A post whose content has not changed is left exactly as
it is.

## 3. `GET /api/v1/import/whoami`

Shows what the key can reach, so you can check your mapping. Every scope may call it.

```json
{
  "scope": "full",
  "organisation": { "name": "Example Studios" },
  "workspaces": [
    {
      "id": "6f1c0b6e-0000-4000-8000-000000000001",
      "name": "Example Workspace",
      "timezone": "Europe/London",
      "scheduleSettingsSaved": true,
      "brands": [
        {
          "id": "6f1c0b6e-0000-4000-8000-000000000002",
          "name": "Example Brand",
          "accounts": [
            {
              "platform": "instagram",
              "platformLabel": "Instagram",
              "name": "example_brand",
              "displayName": "@example_brand"
            },
            {
              "platform": "facebook",
              "platformLabel": "Facebook",
              "name": "Example Brand Page",
              "displayName": "Example Brand Page"
            },
            {
              "platform": "tiktok",
              "platformLabel": "TikTok",
              "name": "example_one",
              "displayName": "@example_one"
            },
            {
              "platform": "tiktok",
              "platformLabel": "TikTok",
              "name": "example_two",
              "displayName": "@example_two"
            }
          ]
        }
      ]
    }
  ]
}
```

- `scope` is the key's scope: `drafts`, `build` or `full`.
- `name` is what to send in a variant's `account`. `displayName` is how the app shows it.
- `scheduleSettingsSaved: false` means the workspace has saved no schedule settings: its posting
  times are the defaults and it has no week 1. A post sent with `plannedDate` still gets planned
  times (from the default posting times); a post sent with `plannedWeek` and `plannedWeekday` gets
  none until week 1 is saved.
- It never contains tokens, webhook addresses, platform ids or anything about another organisation.

## 4. `POST /api/v1/import/media`

Uploads one image for a post. Send the file as the body.

```
POST /api/v1/import/media?brand=Example%20Brand
Authorization: Bearer sp_import_...
Content-Type: image/png
X-Filename: ISQ-V00.png        (optional, shown in the app)

<the file's bytes>
```

- The brand says which workspace the image belongs to. Use `brand=<name>` (matched as in
  section 9) or `brandId=<id>`, not both. A post can only use images uploaded for its own
  workspace.
- `Content-Type` must be `image/jpeg` or `image/png`. The file itself decides what it is: a PNG sent
  as `image/jpeg` is still converted.
- **PNG is converted to JPEG on the server**, in the Worker, with no native code (see decision 140
  in [DECISIONS.md](DECISIONS.md)): quality 92, full colour resolution, transparency flattened onto
  white, colour profiles ignored (read as sRGB). A 1080 x 1350 card takes a fraction of a second.
  Refused with a plain message: interlaced PNGs (save without interlacing), and anything over
  5,832,000 pixels (2160 x 2700).
- JPEG is stored as it is, after checking that it is a readable JPEG.
- Up to 8 MB, for the file you send and for the JPEG it becomes.
- The same image sent again for the same workspace is stored once: the response is `200` with the
  same id and `"reused": true`.
- An image that no post uses is removed after 24 hours.

```json
{
  "mediaAssetId": "6f1c0b6e-0000-4000-8000-000000000010",
  "width": 1080,
  "height": 1350,
  "fileSize": 214803,
  "converted": true,
  "reused": false
}
```

`201` for a new image, `200` for a reused one.

`POST /media` still takes **one image per call**. A post with several images (a carousel) is made
by calling it once for each slide and sending the ids together in `mediaAssetIds`: see section 5.
Each image is checked and converted on its own: a PNG is converted to JPEG, an interlaced PNG or
one over 2160 x 2700 is refused with 415, and a file over 8 MB is refused with 413, exactly as for
a single image. Nothing about the order is stored by this call; the order is the order of
`mediaAssetIds` in the `PUT`. Two identical slides give the same id, which may then appear twice in
the list.

A video's file is sent in parts, with the calls in section 12, and its cover image is sent here.

## 5. `PUT /api/v1/import/posts/:key`

Creates or updates one post. `:key` is your stable identifier for the post: use the post code (for
example `EXA-V00`). It follows the post code rule: letters, numbers, hyphens and underscores,
starting with a letter or number, at most 40 characters, and it is matched ignoring case. It
becomes the post's code in the app.

The body describes the **whole** post. A field left out is empty, not "unchanged".

```json
{
  "brand": "Example Brand",
  "campaign": "Spring launch",
  "title": "Three tips for planning a week of posts",
  "format": "carousel",
  "pillar": "Education",
  "checkNotes": "Check the link opens. Tag the partner on LinkedIn.",
  "link": "https://example.com/tips",
  "plannedWeek": 3,
  "plannedWeekday": 2,
  "mediaAssetIds": ["6f1c0b6e-0000-4000-8000-000000000010", "6f1c0b6e-0000-4000-8000-000000000011"],
  "variants": [
    { "platform": "Instagram", "caption": "Plan the week, not the day. #planning" },
    { "platform": "LinkedIn", "caption": "A longer version for LinkedIn." },
    { "platform": "TikTok", "caption": "Short and punchy.", "account": "example_one" }
  ]
}
```

| Field                           | Required     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `brand` or `brandId`            | one of them  | A name (matched as in section 9) or an exact id from `whoami`.                                                                                                                                                                                                                                                                                                                                                                       |
| `campaign`                      | no           | Up to 100 characters. Matched ignoring case within the brand, and created in the brand if there is none.                                                                                                                                                                                                                                                                                                                             |
| `title`                         | yes          | 1 to 120 characters. The post's internal name. Never published.                                                                                                                                                                                                                                                                                                                                                                      |
| `format`                        | no           | `text`, `card`, `carousel` or `video`. Left out: text without an image, card with one.                                                                                                                                                                                                                                                                                                                                               |
| `pillar`                        | no           | Up to 100 characters.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `checkNotes`                    | no           | "Check before posting". Up to 5,000 characters. Shown to the owner when approving.                                                                                                                                                                                                                                                                                                                                                   |
| `link`                          | no           | An `https` address, up to 500 characters.                                                                                                                                                                                                                                                                                                                                                                                            |
| `plannedWeek`, `plannedWeekday` | both or none | Week 1 to 520, and weekday 1 (Monday) to 7 (Sunday).                                                                                                                                                                                                                                                                                                                                                                                 |
| `plannedDate`                   | no           | `YYYY-MM-DD`. Instead of a week and weekday, never with them. A fixed date is never moved by the workspace's break.                                                                                                                                                                                                                                                                                                                  |
| `mediaAssetIds`                 | no           | The images in slide order, from `POST /media`, all for the same workspace as the post. 0 to 10 ids; the first is the cover. The same id may appear twice. Each must exist in the post's workspace or the answer is `400` with the path `mediaAssetIds.<index>`.                                                                                                                                                                      |
| `mediaAssetId`                  | no           | One image, as before. Send this or `mediaAssetIds`, not both (`400`). A list of one is the same post.                                                                                                                                                                                                                                                                                                                                |
| `videoAssetId`                  | no           | The post's video: the `mediaAssetId` from `POST /media/video/<uploadId>/complete` (or the `reused` answer of `start`), for the same workspace as the post. **A post has images or a video, not both**: sending this with `mediaAssetId` or a non-empty `mediaAssetIds` is `400`. A video id in an image field is `400` ("That file is a video, not an image"), and an image id here is `400` ("That file is an image, not a video"). |
| `coverMediaAssetId`             | no           | The video's cover image: an id from `POST /media`, same workspace. Only with `videoAssetId` (`400` otherwise). Left out: the cover the video was started with, if it had one. `null`: no cover. A video id is `400`.                                                                                                                                                                                                                 |
| `variants`                      | yes          | 1 to 20 items, each `{ "platform", "caption", "account"?, "youtube"? }`. Unknown fields are refused anywhere in the body.                                                                                                                                                                                                                                                                                                            |
| `handledOutside`                | no           | 0 to 20 items, each `{ "platform", "at", "account"? }`: accounts already posted, or scheduled, on the platform itself. `full` key only. See "Already handled outside the app" below.                                                                                                                                                                                                                                                 |
| `kind`                          | no           | `"trend"` or `"standard"`. A trend is posted by hand from the Trends page with the platform's trending sound. Left out: the post keeps the kind it has (a new post is standard). See "Trends" below.                                                                                                                                                                                                                                 |
| `trendSound`                    | no           | The sound or trend to use: a name or a link, up to 500 characters. Left out: kept. `null` or `""`: cleared.                                                                                                                                                                                                                                                                                                                          |
| `trendUseBy`                    | no           | `YYYY-MM-DD`: the last day the trend is worth posting. Left out: kept. `null`: cleared.                                                                                                                                                                                                                                                                                                                                              |

Variant: `platform` is a name as the sheet writes it (`Instagram`, `Facebook`, `TikTok`,
`LinkedIn`, `X`, also `Twitter`, `IG`, `FB`, `YouTube`, `Discord`). `caption` is 1 to 63,206
characters. A caption longer than its platform allows is **not refused**: the response has a
warning, and the owner sees the same problem when approving. `account` is only needed when the brand
has more than one account on the platform.

`youtube` is for a `YouTube` variant only (`400` on any other). `caption` is the video's
description. Left out, the variant keeps the settings it has. Sent, it replaces them all:

```json
{
  "platform": "YouTube",
  "caption": "The description.",
  "youtube": {
    "title": "5 puppy farm red flags to spot before you buy",
    "tags": ["puppy farm", "lucys law"],
    "madeForKids": false
  }
}
```

- `title`: required, 1 to 100 characters, no `<` or `>`.
- `madeForKids`: required, `true` or `false`. YouTube needs an answer and the app never guesses
  one, so send the owner's.
- `tags`: up to 30, each up to 100 characters, 500 in all. Default none.
- `categoryId`: YouTube's category number, from the composer's list. Default `"22"` (People & Blogs).
- `visibility`: `public` (default), `unlisted` or `private`.
- `notifySubscribers`: default `true`.

It is part of the fingerprint only when sent, so posts pushed before it existed are unchanged.

Times: each variant's planned time is worked out by the app from the workspace's posting times
and the post's date, or its week and weekday. You do not send times.

- A **date** needs no schedule settings: the posting times are the workspace's saved ones, or the
  app's defaults when none are saved. This is the way to send a plan that already has real dates.
- A **week and weekday** become a date only once the workspace has saved week 1 (and they follow
  its break). Without week 1 the post is imported with no times, and `warnings` says so.
- A day **in the past** is stored as sent, no time is worked out, and `warnings` says so ("The
  planned day, Monday 6 January 2020, is in the past ..."). The owner chooses a time when
  approving, as for any post without one.

Images and formats:

- **Two or more images make a carousel** whatever `format` says (except `video`). The app posts it
  itself to Instagram, to a Facebook Page that is linked and to a Discord channel that has a
  webhook, with the images in the order sent. Every other account (X, LinkedIn, TikTok, YouTube,
  an unlinked Facebook or Discord account) is posted by hand, and its variant `warnings` say so:
  "The app does not post several images to X. This post is posted by hand there ...". The post
  `warnings` no longer say that the post is by hand when images are supplied.
- Limits: at most 10 images in a post (Discord holds 10, and the app keeps one limit). Per platform,
  X accepts 4 and the variant gets a warning when there are more. Instagram needs every image
  between 4:5 and 1.91:1: each image outside it gives a warning that names it ("Image 2 is ..."),
  and Instagram crops every slide to the shape of the first. These are warnings, not refusals; the
  owner sees them when approving, and they stop scheduling until fixed.
- `format: "carousel"` with no images, or with one image, is posted by hand on every account.
  `format: "video"` **with no `videoAssetId`** is posted by hand on every account. For both, the post
  `warnings` say so, and the caption and the planned time are the owner's reminder.
- The images are part of the fingerprint, in order. Sending one image hashes as before, so a post
  already pushed with one image stays `unchanged`. Reordering the slides, or adding or removing
  one, is a change.

Video:

- **A post with a video is a video**, whatever `format` says (send `"video"`; any other format is
  stored as sent but the post is still treated as a video). The app posts it itself, as a reel, to
  Instagram and to a Facebook Page that is linked, and to a Discord channel that has a webhook (the
  file is attached when it is under 20 MiB, and its public address is posted in the message when it
  is larger). TikTok, YouTube, X, LinkedIn and an account that is not linked are posted by hand, and
  the variant `warnings` say so ("The app does not post videos to TikTok. This post is posted by hand
  there ...").
- The variant `warnings` also carry the platform's video rules, in plain words with the fix, for
  every account the app posts to: Instagram reels need H.264 or H.265 video, AAC audio, 3 seconds to
  15 minutes, at most 300 MB, at most 1920 pixels wide, 23 to 60 frames per second and **the index
  (the `moov` atom) at the start of the file** ("... Export the video again with fast start switched
  on (in ffmpeg: -movflags +faststart)"); Facebook reels need 3 to 90 seconds, a tall (9:16) picture
  of at least 540 x 960 and 24 to 60 frames per second. A value the app could not read (the frame
  rate, the sound format) never causes a warning. The warnings do not stop the import; they stop
  scheduling until fixed, and the owner sees them when approving.
- The video, and its cover, are part of the fingerprint (by their SHA-256). The same push again is
  `unchanged`; a new cover, or a different video, is a change (`updated`, or `reopened_for_approval`
  after approval). Pushing images where a video was, or the reverse, replaces one with the other.
- Once any account has published, or is publishing, the video and cover cannot change (`409`, as
  for images).

### Trends

A trend (for example a TikTok or Reels trend such as "I'm only staying for one drink") needs the
platform's own trending sound, which only the TikTok or Instagram app can add. Send
`"kind": "trend"` for one, with `trendSound` and `trendUseBy` if you have them:

```json
{
  "brand": "Wellyboot Games",
  "title": "I'm only staying for one drink",
  "kind": "trend",
  "trendSound": "https://www.tiktok.com/music/original-sound-123",
  "trendUseBy": "2027-01-31",
  "videoAssetId": "6f1c0b6e-0000-4000-8000-000000000020",
  "variants": [
    { "platform": "TikTok", "caption": "Only one drink. #farmlife" },
    { "platform": "Instagram", "caption": "Only one drink, honest." }
  ]
}
```

- A trend is **never approved, scheduled or published by the app**. It needs no approval
  (`approvalState` is `not_needed`), no times are worked out (planned slots are stored but not
  used, and no slot warnings are given), and the response `message` says it is posted by hand from
  Trends. Someone downloads it there, adds the sound, uploads it and marks each account as posted.
- `kind`, `trendSound` and `trendUseBy` are **kept when left out**, unlike the other fields. The
  owner can switch a post to a trend in the app, and a later push without `kind` does not undo
  that. Send `"kind": "standard"` to make it a normal post again (it then waits for approval).
- Any key that may push posts (`build` or `full`) may send them.
- A push for the key of a **trend draft** that leaves `kind` out is a trend, with the draft's
  `trendSound` and `trendUseBy` where the push leaves them out, so the builder's post for a trend
  draft is a trend even from an older builder. See
  [DRAFTS-API.md](DRAFTS-API.md#12-trend-drafts).
- They are part of the fingerprint only when a push sets one of them (`"kind": "trend"`, a sound or
  a date), so posts pushed before trends existed, and standard posts, keep their fingerprint and
  stay `unchanged`.
- Making an existing post a trend is refused (`409`) once the app has published one of its
  accounts, is publishing one, or may have published one (the same accounts that stop any change).
  An account marked as posted by hand stays posted.
- `GET /posts/:key` answers `kind`, `trendSound` and `trendUseBy`, and the `PUT` response answers
  `kind`.

### Already handled outside the app

For posts that were scheduled or posted in Meta Business Suite, LinkedIn, X or TikTok's own
scheduler before the app existed. Without this, the app would approve and publish them a second
time.

```json
{
  "brand": "ideaSquared",
  "title": "A little spark",
  "variants": [
    { "platform": "Instagram", "caption": "A little spark..." },
    { "platform": "Facebook", "caption": "A little spark..." },
    { "platform": "LinkedIn", "caption": "A little spark, longer." }
  ],
  "handledOutside": [
    { "platform": "Instagram", "at": "2026-11-30T12:00:00Z" },
    { "platform": "Facebook", "at": "2026-11-30T12:00:00Z" }
  ]
}
```

- `platform` is named as in `variants`. With no `account`, the entry covers every variant of that
  platform in the post; with `account` (matched as in section 9), only that account. `at` is the
  instant it was, or will be, posted: ISO 8601 with `Z` or an offset, between 2020 and 2099. It is
  stored in UTC.
- Every entry needs a variant of the same platform in the same push (`422` otherwise, naming the
  entry). An account listed twice is `422`. A variant skipped because the brand has no such account
  records nothing, and says so in `warnings`.
- A listed account is recorded as **posted by hand outside the app** at `at`. The app never posts
  it, it does not need approval, and it is not in "Needs approval", "Ready to post" or the failure
  lists. It shows on the Calendar and Posts list at `at` with the words "Posted by hand (from the
  sheet)", or, when `at` is still ahead, "Scheduled outside the app for <date>". It is one state
  with a time, not two: the app does nothing at that time either way, so only the words change when
  the time passes. There is no job that does it.
- A post whose every account is listed needs no approval (`approvalState` is `not_needed`), and
  needs no images or video. They are accepted if sent.
- The other variants of the post behave exactly as before: approval, scheduling, publishing.
- A `full` key only. A `build` or `drafts` key that sends a non-empty `handledOutside` gets `403` and
  `key_scope`, and nothing is changed. An empty list is allowed and says nothing.
- Each variant in the response has `handledOutsideAt` (UTC, or `null`), and `GET /posts/:key` has
  `handledOutside` for each account.
- An account recorded for a time still ahead goes back to the app when a later push leaves it out of
  the list, if the app can post to it itself (section 8). The owner can also take any account back
  with "Undo" on the post page. Either way it returns to the post as a draft, and the post waits for
  approval.

### Response

`201` when created, `200` otherwise.

```json
{
  "outcome": "created",
  "key": "EXA-V00",
  "postId": "6f1c0b6e-0000-4000-8000-000000000020",
  "webPath": "/posts/6f1c0b6e-0000-4000-8000-000000000020",
  "approvalState": "awaiting_approval",
  "newContentSinceRejection": false,
  "message": "Created. The post is waiting for approval.",
  "variants": [
    {
      "platform": "instagram",
      "account": "@example_brand",
      "status": "imported",
      "skipReason": null,
      "plannedAt": "2027-01-19T12:00:00.000Z",
      "handledOutsideAt": null,
      "warnings": []
    },
    {
      "platform": "linkedin",
      "account": null,
      "status": "skipped",
      "skipReason": "no LinkedIn account for Example Brand",
      "plannedAt": null,
      "handledOutsideAt": null,
      "warnings": []
    },
    {
      "platform": "tiktok",
      "account": "@example_one",
      "status": "imported",
      "skipReason": null,
      "plannedAt": "2027-01-19T17:00:00.000Z",
      "handledOutsideAt": null,
      "warnings": ["The caption is 2400 characters. TikTok allows 2200."]
    }
  ],
  "warnings": []
}
```

- `outcome`: `created`, `updated`, `unchanged` or `reopened_for_approval` (section 8).
- `webPath`: where to review the post in the web app (add the app's address).
- `variants` has one entry for each variant you sent, in the order you sent them. `plannedAt` is a
  UTC time, or `null` when none could be worked out.
- Per-variant `warnings`: the platform's rules for caption length, hashtags, image needed and image
  shape, and for a video its length, size, shape, codec, sound, frame rate and index position. They
  do not stop the import.
- `warnings`: things about the whole post, such as "No schedule settings are saved for the Example
  Workspace workspace, so no times were worked out", "No planned slot ... was sent", and the by-hand
  notice for a carousel, or for a video format with no video.
- `newContentSinceRejection`: true when the post is rejected and new content arrived after it was
  rejected.

If **no** variant has an account to go to, nothing is imported and the answer is `422`, with each
skip reason in `error.fields`.

## 6. `GET /api/v1/import/posts/:key`

The current state of an imported post.

```json
{
  "key": "EXA-V00",
  "postId": "6f1c0b6e-0000-4000-8000-000000000020",
  "webPath": "/posts/6f1c0b6e-0000-4000-8000-000000000020",
  "approvalState": "approved",
  "lastImportedAt": "2027-01-12T09:30:00.000Z",
  "deletionRequestedAt": null,
  "newContentSinceRejection": false,
  "variants": [
    {
      "platform": "instagram",
      "account": "@example_brand",
      "status": "published",
      "plannedAt": "2027-01-19T12:00:00.000Z",
      "scheduledAt": "2027-01-19T12:00:00.000Z",
      "publishedAt": "2027-01-19T12:00:04.000Z",
      "publishedUrl": "https://www.instagram.com/p/EXAMPLE/",
      "handledOutside": false
    }
  ]
}
```

- `approvalState`: `awaiting_approval`, `approved` or `rejected` (or `not_needed`, if the owner took
  it out of approval in the app).
- Variant `status`: `draft`, `scheduled`, `ready_to_post`, `publishing`, `published`, `failed`,
  `cancelled` or `deleted`. `publishedUrl` is set once published, when the platform gave an address;
  accounts posted by hand have the address the owner entered, or null.
- The owner's reason for rejecting, and anything about platform ids, is not returned.
- `404` if no imported post has that key. A post made in the app has no key and is never found.

## 6a. `GET /api/v1/import/posts`

Lists the organisation's imported posts, metadata only: no captions, notes, link or media. Read
only: it changes no post and no lease. Needs a `build` or `full` key (the same as `GET /posts/:key`,
which reads the same data); a `drafts` key gets `403` `key_scope`. Posts made in the app have no
key and are never listed.

| Query           | Meaning                                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------------------------- |
| `brand`         | A brand name (matched as in section 9) or a brand id. An unknown or ambiguous brand is `422`.                  |
| `status`        | `draft`, `scheduled` or `published`. Matches a post if **any** variant has that status.                        |
| `unscheduled`   | `true`: only posts with no `scheduled` and no `published` variant. (`draft` + `published` is not unscheduled.) |
| `approvalState` | `approved`, `awaiting_approval`, `not_needed` or `rejected`.                                                   |
| `kind`          | `standard` or `trend`.                                                                                         |
| `updatedSince`  | ISO 8601 time. Posts whose own or any variant's last change is at or after it.                                 |
| `limit`         | 1 to 500. Default 100.                                                                                         |
| `cursor`        | A `nextCursor` from the last page. Opaque: do not build one.                                                   |

Filters are optional and combine (all must match). Posts come oldest first by creation time, then
key, so paging is stable. A bad value or cursor is `400`.

```bash
curl -H "Authorization: Bearer $IMPORT_KEY" \
  "$APP/api/v1/import/posts?unscheduled=true&brand=AdoptDontShop&limit=2"
```

```json
{
  "posts": [
    {
      "key": "ADS-V00",
      "brand": "AdoptDontShop",
      "title": "Meet Biscuit",
      "postId": "6f1c0b6e-0000-4000-8000-000000000020",
      "webPath": "/posts/6f1c0b6e-0000-4000-8000-000000000020",
      "approvalState": "awaiting_approval",
      "kind": "standard",
      "trendSound": null,
      "trendUseBy": null,
      "lastImportedAt": "2027-01-12T09:30:00.000Z",
      "newContentSinceRejection": false,
      "variants": [
        {
          "platform": "instagram",
          "account": "@adoptdontshop",
          "status": "draft",
          "plannedAt": "2027-01-19T12:00:00.000Z",
          "scheduledAt": null,
          "publishedAt": null,
          "publishedUrl": null,
          "handledOutside": false
        }
      ]
    }
  ],
  "nextCursor": "WzE4MDAwMDAwMDAwMDAsIkFEUy1WMDAiXQ"
}
```

Each item is the same as `GET /posts/:key`, plus `brand` and `title`. `nextCursor` is `null` on the
last page. A post that changes between pages can appear on a later page than it would now; page
through once and use `updatedSince` to pick up changes.

## 7. `DELETE /api/v1/import/posts/:key`

Withdraws a row you removed from your plan. An imported post that is **not approved** and has nothing
scheduled or published is deleted at once (`200`):

```json
{ "outcome": "deleted", "key": "EXA-V00", "postId": "6f1c0b6e-0000-4000-8000-000000000020" }
```

If the post is approved, or an account is scheduled or ready to post, a key cannot delete it alone.
The answer is `202` and the deletion waits for a person:

```json
{
  "outcome": "deletion_requested",
  "key": "EXA-V00",
  "postId": "6f1c0b6e-0000-4000-8000-000000000020",
  "message": "This post is approved or scheduled, so it was not deleted. ..."
}
```

- **Nothing changes until someone decides.** The post stays approved and still goes out at its time.
- Someone signed in who can manage the workspace ticks it under **Needs approval**, "Deletions to
  confirm", and confirms, or keeps it. No import key can confirm. Asking again changes nothing.
- `GET /posts/:key` gives `deletionRequestedAt` while it waits: null again if it was kept, and `404`
  once it is deleted.
- Pushing new content for the key drops the request.
- A deletion is refused if an account has gone out in the meantime.

`409` with a plain reason if any account is publishing, published or failed. An account recorded as handled outside the app (section 5) does not stop a
delete: it is only a record, and the app has done nothing for it. `404` if there is no imported post with that key. After a delete, the key can
be used again to create a new post.

## 8. Idempotency and state rules

`PUT` is an idempotent upsert. The app keeps a **fingerprint** (SHA-256) of everything you sent for
the post: the brand it resolved to, campaign (ignoring case), title, format, pillar, notes, link,
planned slot, the images' bytes in order (or the video's bytes and its cover's), and for each variant its platform, the account it resolved to,
and its caption. The order of variants does not matter. It is a fingerprint of what was sent, not of
what the post holds now.

Sending the same content again changes nothing, whatever state the post is in, and answers
`unchanged`. That includes a post that has been published: re-pushing your whole plan is safe.
An edit the owner made in the app is not undone by pushing the same content again.

When the content has changed, by the post's state:

| The post with this key is...                                                                                                           | What happens                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| not there                                                                                                                              | **`created`**, waiting for approval, `201`. If a post made in the app already has this code: `409`, and that post is left alone.                                                     |
| waiting for approval                                                                                                                   | **`updated`** in place. A time the owner typed in the approval page is kept.                                                                                                         |
| rejected                                                                                                                               | **`updated`** in place. It stays rejected, with the owner's reason. The response and `GET` say `newContentSinceRejection: true`. The owner reopens it to bring it back to the list.  |
| approved, or scheduled without approval, and nothing has gone out                                                                      | **`reopened_for_approval`**: the content is replaced, the post goes back to waiting for approval, the owner's approval is cleared and its schedule is removed. The response says so. |
| any account published, publishing, deleted from its platform, or failed with an unknown outcome (but see below for one posted by hand) | **`409`**, with a plain reason. The post is not changed. Changes to a post that has gone out are made by hand in the app.                                                            |
| in a different brand from the one you now send                                                                                         | **`409`**. Delete it first if the brand really changed.                                                                                                                              |

#### Only the planned day is new

A push that differs from the last one **only in its planned slot**, where the post had no day in
the app (a week and weekday while the workspace has no week 1) or the same day (the date its week
and weekday already fall on), gives the post its day and is not counted as new content: the answer
is `updated` whatever the post's state, the message says `Planned for <day>. Nothing else changed,
...`, the approval, the accounts and their times stay as they are, `lastImportedAt` does not move
(so a rejected post is not flagged as having new content), and a post waiting for approval gets its
times worked out. It is never refused for an account that has gone out. "Only the slot" means
everything else is what was sent last time and the owner has not changed the slot in the app since.
Moving a post to a different day is a change, as in the table above. This lets a sender switch from
week and weekday to real dates without sending approved posts back to approval (decision 273).

#### Accounts handled outside the app (`handledOutside`)

An account recorded as handled outside the app is not "published by the app", so it never causes
the `409` above, and it never blocks changes to the post's other accounts. Its own rules, by what
the account is now and what the push says about it:

| The account is now...                                              | The push lists it                                                                                                                           | The push does not list it                                                                                                                                                                                                                     |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| not there yet (new post, or a new account on the post)             | Recorded at `at`.                                                                                                                           | A normal variant: approval, scheduling and publishing as before.                                                                                                                                                                              |
| a draft, scheduled or failed (clearly, not `uncertain`) by the app | **Moved** to handled outside, at `at`. Its schedule is removed. The post is `reopened_for_approval` if it was approved.                     | Unchanged.                                                                                                                                                                                                                                    |
| published, publishing, deleted, or failed `uncertain`, by the app  | **`409`**: "... its LinkedIn account has already been published, so it cannot be recorded as handled outside the app ...". Nothing changes. | As the existing rule: `409` when the content changed, no-op when it did not.                                                                                                                                                                  |
| marked "posted" by the owner in the app (by hand)                  | `409`, as the row above.                                                                                                                    | Left as it is, caption and all, while another account of the post is still to go out: that one gets the new content. With none left: `409`.                                                                                                   |
| already handled outside                                            | Same `at` and caption: no change. A new `at`, or a new caption, is written (it is a record of the sheet).                                   | **Taken back** if its time is still ahead, the app posts to the account itself, and the app has published no other account of the post: a draft, waiting for approval, even when the content is the same. Otherwise it stays handled outside. |
| handled outside, then marked deleted from its platform             | Left as it is (deleted).                                                                                                                    | Left as it is.                                                                                                                                                                                                                                |

- The fingerprint includes the `handledOutside` list (platform, account as named, time), but only
  when the list is not empty, so every fingerprint made before this existed is the same. Sending
  the same list again is `unchanged`.
- After the owner uses "Undo", sending the same content again is `unchanged` (nothing to do), so
  the account stays in the app's normal flow. A later push whose content differs, with the platform
  still listed, records it as handled outside again, unless the app has published it by then
  (`409`).
- When every account is handled outside, the post's `approvalState` is `not_needed` whatever it was.
  When one stops being, because a new variant is added or "Undo" is used, the post is
  `awaiting_approval` and the owner decides, as for any new post.
- The post's images may change while the only locked accounts are ones handled outside or posted by
  hand.
- When an account is taken back, the response's `message` says to delete any copy still scheduled on
  the platform. The app cannot see that copy, so approving while it is there posts twice.

A post made in the app (the composer) has no import key. It is never matched, changed, read or
deleted by these routes, even if its code equals your key: `PUT` answers `409`, and `GET` and
`DELETE` answer `404`.

If a variant was skipped because the brand had no such account, and the account is added later,
the next push sees a change (the variant now resolves to an account) and updates the post.

`lastImportedAt` is when content last arrived: when the post was created or its content changed. An
unchanged push does not move it.

## 9. Matching rules

**Brand.** With `brandId`: that brand, if it belongs to the key's organisation. With `brand`: the name
is compared ignoring case, spaces and punctuation (`Example-Brand`, `example brand` and
`EXAMPLEBRAND` are the same). First against brand names, then against workspace names where the
workspace has exactly one brand. No match, or several, is `422` naming the candidates. Send `brandId`
to settle an ambiguous name.

**Account.** For each variant, among the brand's accounts on that platform:

- exactly one: that one is used;
- several: `account` must name one, as the app stores names (ignoring case; a leading `@` and
  surrounding spaces are fine). Not naming one, or naming one the brand does not have, is `422`
  with the choices. The app never guesses between accounts;
- none: the variant is skipped (`"skipReason": "no LinkedIn account for Example Brand"`) and the rest
  are imported;
- two variants resolving to the same account is `422`.

**Campaign.** Matched ignoring case within the brand. Created if missing.

## 10. Errors

Every error is `{ "error": { "code", "message", "fields"? } }`. `fields` is a list of
`{ "path", "message" }` for validation errors, with paths such as `variants.2.account`.

| Status | `code`              | When                                                                                                                                                                                                                                                               |
| ------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 400    | `validation_failed` | The body or query is not valid: not JSON, a missing or unknown field, a bad value, a bad post key, an unusable image id.                                                                                                                                           |
| 401    | `unauthenticated`   | No key, or a wrong, malformed or revoked one. Always the same body.                                                                                                                                                                                                |
| 403    | `key_scope`         | The key's scope does not allow this request. See [Key scopes](#key-scopes). Nothing was changed.                                                                                                                                                                   |
| 404    | `not_found`         | No imported post has that key, or no such route.                                                                                                                                                                                                                   |
| 409    | `code_taken`        | The key is used by something of another kind: an external post (on `PUT /posts/:key` and `PUT /drafts/:key`), or a post or a draft (on `PUT /external-posts/:key`). Nothing was saved.                                                                             |
| 409    | `conflict`          | The post cannot be changed or deleted in its current state, belongs to another brand, or clashes with a post made in the app. The same `409` is used for a draft or a campaign suggestion written under a key that belongs to another brand. The message says why. |
| 413    | `payload_too_large` | The body is over the limit. Checked before the body is read.                                                                                                                                                                                                       |
| 415    | `unsupported_media` | Not `application/json` for JSON; not a readable JPEG or PNG for an image, with the reason (such as interlaced PNG); not a readable MP4 or MOV for a video (section 12).                                                                                            |
| 422    | `validation_failed` | The request is well formed but names things the app cannot match: brand, account, or every variant skipped.                                                                                                                                                        |
| 429    | `too_many_attempts` | Too many failed attempts from this address. `Retry-After` says how long.                                                                                                                                                                                           |
| 500    | `internal_error`    | A fault in the app. The body is always `Something went wrong.` with nothing else.                                                                                                                                                                                  |

A retry is safe after a network error or a 5xx: `PUT` and `DELETE` are idempotent, and an image
sent twice is stored once.

## 11. Limits

| What                                  | Limit                                                                 |
| ------------------------------------- | --------------------------------------------------------------------- |
| JSON body                             | 256 KiB                                                               |
| Image upload, and the JPEG it becomes | 8 MB                                                                  |
| PNG size                              | 2160 x 2700 pixels (5,832,000 pixels)                                 |
| Variants in one post                  | 20                                                                    |
| Images in one post                    | 10, or one video with an optional cover (never both)                  |
| Video file                            | 500 MiB, in parts of 8 MiB (section 12)                               |
| Title, campaign, pillar               | 120, 100 and 100 characters                                           |
| Check notes                           | 5,000 characters                                                      |
| Link                                  | 500 characters, `https`                                               |
| Post key                              | 40 characters                                                         |
| Import keys in use                    | 20 per organisation                                                   |
| Failed key attempts                   | 20 per source address in 15 minutes, then 429 until the window passes |

Requests are handled one at a time by the app's single database object. A PNG conversion holds it
for a fraction of a second, so do not upload many images in parallel.

## 12. Video

Sends one video (MP4 or QuickTime) so that it is stored, checked and ready to be attached to a post.
A video is too large for one request, so it is sent in **parts**. These calls store the file only.
The `mediaAssetId` they return is what `PUT /posts/:key` takes as **`videoAssetId`** (section 5),
with the cover's id as `coverMediaAssetId`. A video that is not attached to a post within 24 hours
is deleted.

**Export the file with fast start.** Instagram only accepts an mp4 whose index (the `moov` atom) is
before the picture data. With ffmpeg: `ffmpeg -i in.mov -c:v libx264 -c:a aac -movflags +faststart
out.mp4`. The `complete` answer says `"fastStart": false` and has a warning when it is not; the post's
warnings repeat it for each Instagram account.

All paths are under `/api/v1/import/media/video`. Authentication, error bodies, the `429` rule and
`Cache-Control: no-store` are as in sections 1 and 10.

### The steps

1. Work out the file's SHA-256 (64 hexadecimal characters) and its size in bytes.
2. **`POST /media/video/start`**: declare the file. If the same bytes are already stored for the
   brand's workspace, the answer says so and **nothing is sent**.
3. **`PUT /media/video/:uploadId/parts/:n`** for each part, `n` from 1 to `totalParts`.
4. **`POST /media/video/:uploadId/complete`**: the app joins the parts and checks the file.
5. To resume after a crash: **`GET /media/video/:uploadId`** lists the parts the app has. Send the
   missing ones, then complete.
6. To give up: **`DELETE /media/video/:uploadId`**.

### Start

```
POST /api/v1/import/media/video/start?brand=Example%20Brand
Authorization: Bearer sp_import_...
Content-Type: application/json

{
  "filename": "ISQ-V07.mp4",
  "fileSize": 27394715,
  "mimeType": "video/mp4",
  "sha256": "2c228bfc0a76dd35d2c85d79ad12fac039c1c6c6b85f88e68432927e73d1633b",
  "coverMediaAssetId": "6f1c0b6e-0000-4000-8000-000000000010"
}
```

- `brand` or `brandId` as in section 4. The video belongs to that brand's workspace.
- `mimeType` is `video/mp4` or `video/quicktime`. `fileSize` is from 1 byte to 524,288,000 (500 MiB).
- `sha256` is **required**. It is how the same bytes are recognised (below).
- `coverMediaAssetId` is optional: the id from `POST /media` of an image for the same workspace.
  It can also be sent when completing.

`201` for a new upload:

```json
{
  "uploadId": "0b6c7a9e-0000-4000-8000-000000000020",
  "state": "uploading",
  "fileSize": 27394715,
  "partSize": 8388608,
  "totalParts": 4,
  "parts": [],
  "mediaAssetId": null,
  "reused": false
}
```

`200` when the same bytes are already stored in that workspace (same `sha256`, whatever the file
name). The body is then the final answer, as for a completed upload, with `"reused": true`: do not
send any parts.

### Parts

```
PUT /api/v1/import/media/video/<uploadId>/parts/1
Authorization: Bearer sp_import_...
Content-Type: application/octet-stream
Content-Length: 8388608

<bytes 0 to 8388607 of the file>
```

- **The part size is fixed at 8,388,608 bytes (8 MiB).** Every part is exactly that long except the
  last, which is whatever remains (`fileSize - 8388608 * (totalParts - 1)`). Read `partSize` and
  `totalParts` from the start answer rather than hard-coding them. A part of any other length is
  refused with `400`, because R2 needs equal parts.
- A **`Content-Length` header is required**. A chunked body (no length) is refused with `411`.
- Part `n` holds bytes `(n - 1) * partSize` up to `n * partSize - 1`.
- **Sending a part again replaces it**, so a retry after a timeout is safe. Parts may be sent in any
  order. Send one at a time: the app handles requests one by one.
- Answer: `200 { "partNumber": 1, "size": 8388608 }`.
- Parts are streamed to storage and never held in the app's memory.

### Status (to resume)

`GET /media/video/<uploadId>` returns the same body as start, with `parts` listing
`{ "partNumber", "size" }` for every part the app holds. `state` is `uploading`, `completing` or
`completed`. After a crash, send the parts that are not listed, then complete. An upload nobody has
touched for **24 hours** is aborted and forgotten: the status is then `404`, and the run starts
again with `start`.

### Complete

```
POST /api/v1/import/media/video/<uploadId>/complete
Authorization: Bearer sp_import_...
Content-Type: application/json        (only when sending a body)

{ "coverMediaAssetId": "6f1c0b6e-0000-4000-8000-000000000010" }
```

The body is optional. The app joins the parts, then checks the stored file by reading only what it
needs: its size, its SHA-256 (against the one declared at the start), and the MP4's index (duration,
size as shown after rotation, video codec, whether it has sound, whether the index is at the start).
`201`:

```json
{
  "mediaAssetId": "98c83220-b431-4415-a355-6f4bea853a21",
  "width": 1080,
  "height": 1920,
  "durationMs": 30000,
  "fileSize": 27394715,
  "videoCodec": "avc1",
  "hasAudio": true,
  "audioCodec": "mp4a",
  "frameRate": 30,
  "fastStart": true,
  "warnings": [],
  "coverMediaAssetId": null,
  "reused": false
}
```

`audioCodec` is the sound track's format (`mp4a` is AAC), `null` for no sound. `frameRate` is the
average frames per second, `null` when the file's sample table could not give it.

- `warnings` are things that will probably stop a platform accepting the file, in plain words, such
  as an index at the end of the file (Instagram needs it at the start: export with "fast start"), a
  codec other than H.264 or H.265, a length under 3 or over 90 seconds, or a picture wider than it
  is tall. They do not stop the upload.
- Completing is **safe to repeat**: a second `complete` returns the same video. If the SHA-256 turns
  out to match a video stored meanwhile, the answer is `200` with `"reused": true` and that video's id.

### Identical bytes

The same bytes sent again give the same `mediaAssetId`. The match is on the SHA-256 of the whole
file within one workspace. The app does not hash the file while it arrives (a Worker cannot keep a
hash running across the separate part requests), so the SHA-256 comes from the caller and is
**verified on complete**, by reading the stored file back once. A file that does not match what was
declared is deleted and refused. Because the declared hash is known at the start, a repeated file is
recognised before any byte is sent.

### Errors specific to video

| Status | When                                                                                                                                          |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | A bad body, a missing `sha256`, a part number outside `1..totalParts`, a part of the wrong length.                                            |
| 404    | No such upload (never started, another organisation's, cancelled, or aborted after 24 hours).                                                 |
| 409    | `complete` with parts missing (the message names them), a part sent after finishing began, or 10 unfinished uploads already in the workspace. |
| 411    | A part without a `Content-Length`.                                                                                                            |
| 413    | `fileSize` over 500 MiB.                                                                                                                      |
| 415    | The stored file is not an MP4 or MOV video, is cut short, has no video track or no index. The file is deleted; start again.                   |
| 422    | The SHA-256 does not match; the stored size differs from the declared size; the cover is not an image in the workspace; no such brand.        |
| 503    | The video store did not answer. The upload is kept: send the part again or complete again.                                                    |

### Limits

| What                             | Limit                                         |
| -------------------------------- | --------------------------------------------- |
| File                             | 500 MiB, MP4 or QuickTime (H.264 recommended) |
| Part                             | 8 MiB, fixed; the last part may be shorter    |
| Parts                            | 63 at most                                    |
| Unfinished uploads per workspace | 10                                            |
| Quiet unfinished upload          | Aborted after 24 hours                        |
| A stored video no post uses      | Removed after 24 hours, as for images         |

Parts of 8 MiB are well below Cloudflare's request body limits (100 MB on Free and Pro, 200 MB on
Business; see `docs/ARCHITECTURE.md`, "Video"). `/api/v1/import/*` is already bypassed by Cloudflare
Access, so no extra rule is needed.

### Attaching the video to a post, and resuming a push

After `complete` (or a `reused` answer from `start`), send the post:

```
PUT /api/v1/import/posts/ISQ-V07
{ "brand": "Example Brand", "title": "Launch reel", "format": "video",
  "videoAssetId": "98c83220-b431-4415-a355-6f4bea853a21",
  "coverMediaAssetId": "6f1c0b6e-0000-4000-8000-000000000010",
  "plannedWeek": 3, "plannedWeekday": 2,
  "variants": [ { "platform": "Instagram", "caption": "Watch this." },
                { "platform": "TikTok", "caption": "Watch this on TikTok." } ] }
```

The order of calls for one post, and what to do when a run stops half way:

1. Cover image (`POST /media`): safe to repeat, the same image gives the same id.
2. `start` with the SHA-256. A video already stored is recognised: `200`, `"reused": true`, no bytes
   to send, go to step 5. Otherwise it answers `201` with an `uploadId`: **write the `uploadId`
   down at once** (in the generator's own records). A run that stops during step 3 resumes with
   `GET /media/video/<uploadId>`, which lists the parts the app holds, and sends only the missing
   ones. If the id was lost, `start` again begins a **new** upload (it does not find the old one):
   the old one is aborted by the app after 24 hours, and until then it counts towards the limit of
   10 unfinished uploads per workspace. A file whose upload was completed is still recognised as
   `reused`.
3. The parts. Sending one again replaces it.
4. `complete`: safe to repeat.
5. `PUT /posts/<key>`: safe to repeat; the same push is `unchanged`.

Errors for the `PUT` that concern video: `400` for images and a video together, a video id in an
image field, an image id as the video, a cover that is a video or is not in the workspace, or a
`videoAssetId` that does not exist ("That video is not in the <workspace> workspace. Upload it with
this brand."); `409` when the post has already gone out and the video or cover differs.

### A complete example in shell

```bash
FILE=ISQ-V07.mp4; BRAND="Example Brand"
SIZE=$(stat -c %s "$FILE"); SHA=$(sha256sum "$FILE" | cut -d' ' -f1)
START=$(curl -sS -X POST "$APP/api/v1/import/media/video/start?brand=$(jq -rn --arg b "$BRAND" '$b|@uri')" \
  -H "Authorization: Bearer $IMPORT_KEY" -H "Content-Type: application/json" \
  -d "{\"filename\":\"$FILE\",\"fileSize\":$SIZE,\"mimeType\":\"video/mp4\",\"sha256\":\"$SHA\"}")
UPLOAD=$(echo "$START" | jq -r '.uploadId // empty'); [ -z "$UPLOAD" ] && { echo "$START"; exit 0; }  # reused
PART=$(echo "$START" | jq .partSize); TOTAL=$(echo "$START" | jq .totalParts)
for ((n=1; n<=TOTAL; n++)); do
  dd if="$FILE" bs="$PART" skip=$((n-1)) count=1 status=none |
    curl -sS -X PUT "$APP/api/v1/import/media/video/$UPLOAD/parts/$n" \
      -H "Authorization: Bearer $IMPORT_KEY" -H "Content-Type: application/octet-stream" --data-binary @-
done
curl -sS -X POST "$APP/api/v1/import/media/video/$UPLOAD/complete" -H "Authorization: Bearer $IMPORT_KEY"
```

This was run against the app locally with a 26 MB, 30 second, 1080 x 1920 H.264 file: four parts,
stored with the answer above; a second run answered `reused: true` without sending a byte.

## 13. `PUT /api/v1/import/campaigns`

Makes a campaign, or changes one, for a brand. **Only a `full` key may call it** (any other scope gets
`403` `key_scope`). It exists for moving existing campaigns into the app. Posts and drafts still
never create a campaign. It uses the same code as the Campaigns screen, so every rule below is the
owner's rule. It never deletes a campaign.

A campaign is found by its brand and its name, ignoring case. `Content-Type: application/json`, at
most 256 KiB. Unknown fields are refused with `400`.

```json
{
  "brand": "Example Brand",
  "name": "Spring launch",
  "stage": "awareness",
  "type": "Always-on",
  "status": "active",
  "goal": "Get sign-ups",
  "audience": "Landlords",
  "callToAction": "Join the waiting list",
  "watchFor": "No promises about dates",
  "startDate": "2027-03-01",
  "endDate": "2027-03-31",
  "pacing": "even"
}
```

| Field                | Rules                                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| `brand` or `brandId` | One of them, as in [section 9](#9-matching-rules).                                                   |
| `name`               | Required. 1 to 100 characters. It finds the campaign, and is never changed by this call.             |
| `stage`              | Optional. One of `awareness`, `consideration`, `conversion`, or `null` for no stage.                 |
| `type`               | Optional. Free text, up to 60 characters, such as `Always-on` or `Direct ask`.                       |
| `status`             | Optional. One of `planned`, `active`, `paused`, `finished`. See below.                               |
| `goal`               | Optional. Up to 1,000 characters.                                                                    |
| `audience`           | Optional. Up to 1,000 characters.                                                                    |
| `callToAction`       | Optional. Up to 500 characters.                                                                      |
| `watchFor`           | Optional. Up to 1,000 characters.                                                                    |
| `startDate`          | Optional. `YYYY-MM-DD`.                                                                              |
| `endDate`            | Optional. `YYYY-MM-DD`, on or after `startDate`. The period is at most 731 days, counting both days. |
| `pacing`             | Optional. One of `even`, `front_loaded`, `phases`.                                                   |

Accepted values, exactly (lower case, no other spelling):

- `stage`: `awareness`, `consideration`, `conversion` (or `null`)
- `status`: `planned`, `active`, `paused`, `finished`
- `pacing`: `even`, `front_loaded`, `phases`
- `type` is free text, not a list.

**A field you leave out is left alone.** On a new campaign it takes the default the Campaigns screen
gives: no stage, an empty `type`, `goal`, `audience`, `callToAction` and `watchFor`, status
`planned`, pacing `even`, and no dates. On an existing campaign nothing changes, so a change the
owner made in the app to a field you do not send is kept. To clear a text field send `""`; to clear
the stage send `null`. A period cannot be removed once it is set.

**Dates and status.** A campaign may have no dates (send neither). A new campaign needs both dates or
neither (`400` otherwise); on an existing campaign one date may be sent alone, and is checked against
the stored other one. For a campaign **with** dates, the status follows the dates (planned before the
start, active during, finished after), so the only `status` you may send is `paused` (stop it) or
`active` (resume it); `planned` or `finished` gets `400` with the field `status`. A campaign
**without** dates takes its period from its posts (from the earliest to the latest date they are
published, scheduled or planned for), and its status then follows that period in the same way; only
a stored `paused` is kept until the period is over. A campaign without dates and with no dated post
keeps whatever status you send, and it counts as open unless it is `finished`.

Answer:

```json
{
  "outcome": "created",
  "id": "6f1c0b6e-0000-4000-8000-000000000003",
  "name": "Spring launch",
  "webPath": "/campaigns/6f1c0b6e-0000-4000-8000-000000000003"
}
```

| `outcome`   | Status | Meaning                                                                                  |
| ----------- | ------ | ---------------------------------------------------------------------------------------- |
| `created`   | 201    | A new campaign.                                                                          |
| `updated`   | 200    | The campaign existed and at least one field you sent differs. Only those fields changed. |
| `unchanged` | 200    | Everything you sent is already as stored. Nothing was written.                           |

`name` in the answer is the name as stored, which may differ in case from the one you sent. A brand
that cannot be matched, or belongs to another organisation, is `422`. A bad value is `400` with
`fields`. Sending the same request again is always `unchanged`.

A campaign made here shows in `GET /context` like any other: `campaigns` lists every campaign of the
brand that is not finished, with `status` the one its dates give today, or the dates of its posts
when it has none, or the stored one when neither gives a date (so a campaign without dates whose
posts have all gone out is finished and left out, and one with no dated post and status `planned` is
listed as `planned`). `startDate` and `endDate` there are the campaign's own, and null without them.

## 13a. `GET` and `PUT /api/v1/import/schedule-settings/:workspaceId`

A venture's schedule settings: week 1, the break, and the recommended windows and limits for each
platform group. **Only a `full` key may call them** (any other scope gets `403` `key_scope`). The
venture is a workspace id from `whoami`; another organisation's, or one that does not exist, is
`404`.

`GET` returns `{ "settings": ScheduleSettingsDto }`, as the Schedule settings page reads it.
`PUT` takes the same body as that page (`week1Start`, a Monday; `breakStart` and `breakWeeks`;
`times` for every platform group) and returns `{ "settings": ... }`. It is the same save: it changes
no post's time. Invalid settings are `400` with the page's messages.

## 14. External posts

An **external post** is a record of a post that is handled outside the app, for example one already
scheduled by hand on the platform. The app only remembers it, so the drafting task knows the code is
taken and the angle was used. **It is never published and never shown as a post:** it is in no post
list, calendar, approval list, ready-to-post list or count, and the scheduler never reads it. It has
no captions, images or accounts.

**Only a `full` key may call these three routes** (any other scope gets `403` `key_scope`).

A key is the same kind as a post code: letters, numbers, hyphens and underscores, starting with a
letter or number, at most 40 characters, not case-sensitive. It is unique among external posts,
posts (by code or import key) and drafts. The owner's composer refuses a post code that an external post has, as it refuses a code another post has. A clash on the import routes is `409` `code_taken`, whichever way round, and
nothing is saved: `PUT /external-posts/:key` when a post or a draft has the key, and `PUT /posts/:key`
or `PUT /drafts/:key` (for a new key) when an external post has it. Delete the external post to free
the key.

### `PUT /api/v1/import/external-posts/:key`

Writes the whole record: a field you leave out is empty. Unknown fields are refused with `400`.

```json
{
  "brand": "Example Brand",
  "title": "Three tips for move-in day",
  "format": "card",
  "platforms": ["Instagram", "X"],
  "campaign": "Spring launch",
  "pillar": "Education",
  "plannedDate": "2027-03-04",
  "note": "Scheduled on the platforms by hand"
}
```

| Field                | Rules                                                                                                                                                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `brand` or `brandId` | One of them, as in [section 9](#9-matching-rules).                                                                                                                                                                         |
| `title`              | Required. 1 to 120 characters.                                                                                                                                                                                             |
| `format`             | Required. One of `text`, `card`, `carousel`, `video`.                                                                                                                                                                      |
| `platforms`          | Required, 1 to 10. Each a platform as the sheet writes it (`Instagram`, `X`, `Twitter`, `LinkedIn`, `Facebook`, `TikTok`, `YouTube`, `Discord`, matched ignoring case). Repeats are ignored. An unknown platform is `400`. |
| `campaign`           | Optional. The name of a campaign that **already exists** for the brand, matched ignoring case. It is never created.                                                                                                        |
| `pillar`             | Optional. Up to 100 characters.                                                                                                                                                                                            |
| `plannedDate`        | Optional. `YYYY-MM-DD`, or `null`. The date the post was or will be published.                                                                                                                                             |
| `note`               | Optional. Up to 500 characters.                                                                                                                                                                                            |

Answer:

```json
{
  "outcome": "created",
  "key": "EX-020",
  "campaign": "Spring launch",
  "warnings": []
}
```

`outcome` is `created` (201), `updated` (200, the record existed and a field differs) or
`unchanged` (200). `key` is the key as stored. `campaign` is the stored campaign's name, or `null`.
If you named a campaign that does not exist, the record is stored **with no campaign**, no campaign is
created, and `warnings` says so (the same warning comes with every repeat). Create the campaign
(section 13) and send the record again: it is then linked (`updated`).

### `DELETE /api/v1/import/external-posts/:key`

Deletes the record and nothing else. Answer `200` `{ "outcome": "deleted", "key": "EX-020" }`, or `404`
when there is no such record.

### `GET /api/v1/import/external-posts?brand=<name>`

Lists the organisation's external posts, by brand and then key. `?brand=` (a name) or `?brandId=`
narrows it to one brand; with neither, every brand. An unknown brand is `422`.

```json
{
  "externalPosts": [
    {
      "key": "EX-020",
      "brand": "Example Brand",
      "brandId": "6f1c0b6e-0000-4000-8000-000000000002",
      "title": "Three tips for move-in day",
      "format": "card",
      "platforms": ["instagram", "x"],
      "campaign": "Spring launch",
      "pillar": "Education",
      "plannedDate": "2027-03-04",
      "note": "Scheduled on the platforms by hand",
      "createdAt": "2027-02-01T09:00:00.000Z",
      "updatedAt": "2027-02-01T09:00:00.000Z"
    }
  ]
}
```

`platforms` come back as the app's own names: `instagram`, `x`, `facebook`, `linkedin`, `tiktok`,
`youtube`, `discord`.

### In `GET /context`

External posts are in the context of their brand (see [DRAFTS-API.md](DRAFTS-API.md#2-get-apiv1importcontext)):
their keys are in `codes`, their pillars in `pillars`, and they are in `recent` with `kind` `external`
and `state` `external`. They are recent when `plannedDate` is on or after 28 days ago (so anything
planned later too), or, with no date, when the record was written in the last 28 days.
