# Architecture

One Cloudflare Worker, in a TypeScript monorepo (pnpm workspaces and Turborepo).

## Parts

| Part           | Code                         | Job                                                                                                                       |
| -------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Worker         | `apps/api/src/index.ts`      | Entry point. Sends `/api/*` to the Durable Object, serves `/media/*` from R2, and serves the web app for everything else. |
| Durable Object | `AppObject` in the same file | Holds the SQLite database, runs the whole API, and wakes itself to publish posts. There is exactly one, named `main`.     |
| Web app        | `apps/web`                   | React built with Vite. Static files served by the Worker.                                                                 |
| Contracts      | `packages/contracts`         | API request schemas and response types, shared by the API and the web app.                                                |

Data is in SQLite inside the Durable Object, through Drizzle. Images are in R2.

## Why one Durable Object

- **Real transactions.** Database calls inside the object are synchronous, so a transaction cannot
  be interleaved with another request. Saving a post and claiming a variant for publishing rely on
  this.
- **Exact timing with no queue.** The object has one alarm. It is always set to the moment the next
  variant is due.
- **Small.** One user and a few hundred posts a year do not need more.

Its limit is 10 GB of storage and one thread. That is far more than this tool needs.

## Sign-in and sessions

- One account type: email and password. Accounts are created through the set-up route, not in the app.
- Passwords are hashed with scrypt.
- A session is a random token in an `HttpOnly`, `SameSite=Lax`, `Secure` cookie. The database stores
  only a SHA-256 hash of the token. Sessions last 30 days.
- Failed sign-ins are limited to 10 in 15 minutes, per address and per email.
- State-changing requests that carry an `Origin` header must come from the app's own origin.

### Account set-up

There is no sign-up screen and no server to run a command on. `POST /api/v1/setup/owner` creates the
organisation, its workspaces and an owner account, and `POST /api/v1/setup/password` changes a
password. Both need the `SETUP_TOKEN` secret as a bearer token. Without that secret configured, the
routes answer 404.

## Who can see what

All access rules are in `apps/api/src/workspaces/access.ts`.

| Who                                  | Sees                                 | Can change                       |
| ------------------------------------ | ------------------------------------ | -------------------------------- |
| Organisation owner or admin          | Every workspace in that organisation | All of them, and create new ones |
| Workspace member with role `admin`   | That workspace                       | That workspace and what is in it |
| Workspace member with any other role | That workspace                       | Nothing                          |
| Anyone else                          | Nothing                              | Nothing                          |

A workspace the user may not see answers 404, the same as one that does not exist.

The Meta login and the Meta accounts page (see "Meta connection") belong to the
organisation, not to a workspace. Only an organisation owner or admin can use them. A workspace
admin cannot, and neither can a member. A member of the organisation who is not an owner or admin
gets 403, and a user outside the organisation gets 404.

The other workspace roles (editor, publisher, approver, viewer) are stored but not yet told apart.

Campaigns can be read by anyone who can see the workspace. Changing and deleting campaigns, the
schedule settings (which only managers can even read), and approving, rejecting and reopening posts
need manage rights.

## Adding accounts from a list

`POST /api/v1/accounts/bulk` takes rows pasted from a spreadsheet (Brand, Platform, Handle, then
optionally Profile URL and Account status). The web app splits the text with `parseAccountRows`
(`packages/contracts/src/bulkAccounts.ts`); the server does the checking in
`apps/api/src/accounts/bulk.ts`.

- With `dryRun: true` it only reports what each row would do: will be added, already exists (and
  where), skipped (status not Created, or Instagram), needs a brand, or a specific problem.
- With `dryRun: false` it creates every row that will be added in one transaction, with
  `insertSocialAccount`, the same insert as adding one account. The request carries
  `expectedIndexes`, the rows the preview promised. If any of them can no longer be added, nothing
  is created and the response holds a fresh preview and the reason.
- Names and profile addresses are checked by `createSocialAccountRequestSchema`, the single-account
  schema. Nothing about platform rules is repeated.
- The Brand cell is matched ignoring case, spaces and punctuation: brand names first, then
  workspace names (a workspace with one brand is that brand). Otherwise the person picks a brand
  once for each value (`brandChoices`).
- Access is checked for every row with the workspace rules: a row for a workspace the user cannot
  manage is a problem, and a workspace the user cannot see is treated as not existing.

## Posts

- A **post** belongs to one brand and holds an internal title and up to 10 images, in order (see "Images of a post").
- A **publication variant** is the version of a post for one social account: its own caption,
  time and status. A post has one variant per account it targets, and only accounts of its own brand.
  A post may have none: that is a draft not yet aimed at any account. It is never on the calendar,
  and its image is kept because it has not been published.
- A variant with no time is a **draft** and may break the platform's rules. A variant with a time
  is **scheduled**, and is only accepted if it could be published: see `schedulingProblems` in
  `packages/contracts`.
- A variant for an account that is posted by hand (every account on a manual platform, and a
  Facebook account that is not linked to a Page) is never published by the app. It has the status
  `ready_to_post` once its time has come, and is published when the owner ticks it off: see
  "Posts made by hand".
- A variant that is publishing or published is locked. It cannot be changed or removed, and the
  post's image cannot be changed. A published post can be deleted: see "Deleting published posts".
- A variant that was published and has been deleted from its platform has the status `deleted`. It
  is terminal and not locked: see "Deleting published posts".
- Times are stored in UTC. The web app shows and reads them in the workspace's time zone
  (`packages/contracts/src/time.ts`), including across clock changes.
- A post can also carry a campaign, a code, a pillar, a format, notes to check before posting, a
  link and a planned slot, and has an approval state. See "Campaigns", "Post details and formats"
  and "Approval" below.

## Calendar

- `GET /api/v1/calendar` returns one entry per variant in a time range, from every workspace the
  user can see, or one workspace or brand.
- An entry sits at the time it was published, or the time it is scheduled if it has not gone out.
- A post waiting for approval has no scheduled time. Its entries sit at their planned time, are
  marked `approvalState: awaiting_approval` and are drawn with a "Needs approval" chip and a dashed
  bar, so they are not mistaken for scheduled posts. Rejected posts are not on the calendar.
- Entries carry the campaign name, the post code and the format. The week view shows them.
- The organisation calendar is shown in Europe/London. A workspace calendar is shown in that
  workspace's time zone. The browser's own time zone is never used. Weeks start on Monday.
- Each workspace (venture) has a colour, `workspaces.colour`: `#rrggbb` in lower case, or null.
  `WorkspaceDto.colour` carries it; `ventureColourOf` (contracts, `ventureColours.ts`) gives the
  colour to draw, a palette colour chosen from the id when none is stored. `PATCH /workspaces/:id`
  with `colour` needs an organisation owner or admin (a venture admin gets 403) and refuses
  anything but `#rrggbb` (400). Migration 0020 adds the column and fills it by exact name, only
  where still null: ideaSquared `#e8911a`, AdoptDontShop `#dc1a45`, CreatrGrid `#7c3aed`,
  Wellyboot Games `#2f7d32` (a placeholder: it has no brand colour yet). Set-up and
  `POST /organisations/:id/workspaces` give a venture with one of those names its colour.

## Attention, search and lists across workspaces

These routes only read. Each one covers the workspaces the user can see (see "Who can see what"), and
an optional `workspaceId` narrows it to one. A workspace the user cannot see answers 404 "Workspace not
found.", as the calendar does, so the filter can only narrow. A user outside a workspace gets none of
its posts, accounts, campaigns or counts. Every answer is `Cache-Control: no-store`. The code is in
`apps/api/src/overview`, and the types are in `packages/contracts/src/overview.ts`.

- `GET /api/v1/attention` returns counts and, for three kinds, the newest items. The counts are exact.
  Each list holds at most 20 items (`ATTENTION_LIST_LIMIT`).
  - **Failed**: accounts of posts with the status `failed` and a failure kind that is not `uncertain`.
    A failure with no kind counts as failed. Listed newest due time first.
  - **Unknown result**: accounts with the status `failed` and the failure kind `uncertain`: the
    platform did not say whether the post went out. Listed newest due time first.
  - **Needs reconnection**: social accounts whose connection status is `needs_attention`. This is the
    status the accounts list shows, so it includes a login that has passed its expiry
    (`effectiveConnectionStatus`), not only the stored value. Listed by workspace name, platform and
    handle.
  - **Ready to post** and **awaiting approval** are the same numbers as `/publishing/summary` for the
    same scope, because both come from `summarisePublishing`. `oldestReadyToPostAt` is the earliest
    scheduled time of the accounts that are ready to post, or null when there are none.
  - A post held for approval keeps its accounts as drafts, so it is never counted as failed.
- `GET /api/v1/posts` returns every post in scope, newest created first, as the per-workspace list
  builds them, with `workspaceName` and `workspaceTimezone`. Each workspace is capped at 200 posts, and
  the whole answer at 500. `filter` keeps posts with at least one account that matches: `failed` (not
  an unknown result), `unknown_result`, or any account status.
- `GET /api/v1/accounts` returns every social account in scope, as the per-workspace list shows it,
  with `workspaceName`. They are ordered by workspace name, brand name, platform and handle.
- `GET /api/v1/search?q=` finds posts (title, post code, or any account's caption), campaigns (name) and
  accounts (handle or display name). The text must be 2 to 100 characters after trimming, otherwise
  the answer is 400. Matching looks for the text anywhere, ignores upper and lower case for ASCII
  letters, and takes every character literally: `%` and `_` are not wildcards. One leading `@` is
  ignored when matching handles. Each group holds at most 8 results (`SEARCH_GROUP_LIMIT`): posts
  newest created first, campaigns by name, accounts by workspace name, platform and handle. A post
  shows the start of the caption that matched (or of its first caption), at most 140 characters, and
  the platforms of its accounts.

## Campaigns

A **campaign** (`campaigns`) is a named group of posts for one brand in one workspace. The name is
unique per brand, ignoring case. It has a stage (awareness, consideration, conversion, or not set),
a type (free text such as "Always-on"), a status, and the free text fields goal, audience, call to
action and what to watch.

A campaign has a **period**: `start_date` and `end_date`, both included, calendar dates in the
workspace's time zone, at most 731 days. A new campaign needs both. A campaign made before periods
existed has none; the form asks for them the next time it is changed, and once set they can be
changed and not removed.

A campaign without its own dates (an older one, or one made by the import API, as the sheet's
campaigns were) takes its **period from its posts**: from the earliest to the latest date of its
posts in the workspace's time zone. A post's dates are the publication date of an account that went
out (published, handled outside the app, or since deleted), the scheduled time of one scheduled,
ready to post or publishing, and the planned time of a draft; a post with none of these counts with
its planned day. Failed and cancelled accounts and rejected posts give no date. The owner's own
dates always win.

| Status     | A campaign with a period (its own, or from its posts)                                   | No period at all          |
| ---------- | --------------------------------------------------------------------------------------- | ------------------------- |
| `planned`  | Today is before the start date.                                                         | Set by hand. The default. |
| `active`   | Today is from the start date to the end date, or later while posts are still to go out. | Set by hand.              |
| `paused`   | Set by hand, and shown until the period is over.                                        | Set by hand.              |
| `finished` | Today is after the end date and no post is still to go out.                             | Set by hand.              |

"Still to go out" is a post with an account scheduled, ready to post, publishing or a draft with a
planned time, dated today or later. Only a campaign's own end date can be passed while that is so;
the page then says "N posts are still to go out after the end date, so the campaign is active."

`resolveCampaignPeriod` in `packages/contracts/src/campaigns.ts` decides the period and status, from
the stored status, the campaign's dates, the dates of its posts and today's date in the workspace's
time zone, with `effectiveCampaignStatus` for the rule. `campaignStates` in
`apps/api/src/campaigns/service.ts` reads the posts and accounts of every campaign asked for in one
query (`inList` on the campaign ids) and is used by the campaign DTOs and the import context. The
stored `status` column of a campaign with its own dates only records `paused` or not, so the API
accepts `paused` and `active` for it and refuses `planned` and `finished`. For a campaign whose
period comes from its posts, a stored `planned`, `active` or `finished` is not used. The DTO carries
the status in effect, `statusSource` (`dates` when there is a period, else `manual`), `paused`,
`startDate` and `endDate` (the campaign's own, or null), `periodSource` (`set`, `from_posts` or
`none`), `period` (the period in effect) and `stillToGo`. The status is a note for the owner. It
starts and stops nothing.

The Campaigns list and the campaign page show a period from posts as "From its posts: 2 to 20
November 2026 (19 days). Ended 25 days ago." The campaign page offers "Set these dates" to those who
can manage, which sends the two dates in a `PATCH`, so they become the campaign's own. Only the
display and the status use a period from posts: recommended times, pacing, the warnings about a
post outside the period and the drafts check use the campaign's own dates only.

A campaign also has a **pacing** (`even`, `front_loaded` or `phases`), used when times are recommended
for its posts. `campaignPeriodInfo` and `describeCampaignPeriod` give the length of the period and
where today is in it ("Day 4 of 21. 18 days left, including today."), and `periodPosition` says
whether a time is before, inside or after the period. A post whose time is outside the period is
never moved: the app warns and offers a recommended time.

- A post is in zero or one campaign, and the campaign must be of the post's own brand and
  workspace. It is chosen in the composer's Details section. A save that leaves `campaignId` out keeps
  it, and `null` clears it.
- Anyone who can see the workspace can read campaigns. Creating, changing and deleting need manage
  rights, and a user outside the workspace gets 404.
- The list shows, for each campaign, counts of posts: total, awaiting approval, scheduled (at least
  one account scheduled, ready to post or publishing) and published (at least one account
  published). A post can be counted in more than one.
- The campaign page lists its posts in schedule order: by the earliest time the post has (published,
  scheduled or planned, then the planned day), posts with no time last.

### Deleting a campaign

Both actions are in a "Danger area" on the campaign page, which first says how many posts there
are, how many are published and on which platforms.

- `POST /api/v1/campaigns/:id/delete` with `{ "confirmName": "<the name, exactly>" }` deletes the
  campaign **and its posts**. A wrong name is a 400 and nothing is deleted. Each post is deleted by
  `deletePostEverywhere` (see "Deleting published posts"), one after another, so everything that
  applies to deleting one post applies here: a post still on a platform the app can check, being
  published, or refused by its platform is **kept**. The answer is always 200 with one entry per
  post (`deleted` or `kept`, with the reason), and `campaignDeleted`. The campaign is removed only
  when no post is left in it, checked in the same transaction as the removal; otherwise it stays with
  the posts that remain. Repeating the request carries on with what is left. Once the campaign is
  gone a repeat is a 404.
- `POST /api/v1/campaigns/:id/delete-keep-posts` removes the campaign only. Its posts stay, with no
  campaign. It needs no typed name, because nothing is lost.

## Post details and formats

Optional fields of a post, from the planning sheet:

| Field                           | Rule                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------- |
| `postCode`                      | `^[A-Za-z0-9][A-Za-z0-9_-]*$`, up to 40 characters. Unique per organisation, ignoring case. |
| `pillar`                        | Up to 100 characters.                                                                       |
| `format`                        | `text`, `card`, `carousel` or `video`. Null means the default.                              |
| `checkNotes`                    | Up to 5000 characters. Shown prominently on the approval page.                              |
| `link`                          | An https address.                                                                           |
| `plannedWeek`, `plannedWeekday` | A week number (1 to 520) and a weekday (1 Monday to 7 Sunday), given together.              |
| `plannedDate`                   | A fixed date, `YYYY-MM-DD`. Not together with a week and weekday.                           |

The unique code is kept by a unique index on `(organisation_id, lower(post_code))`. `posts` has an
`organisation_id` for it, which the migration fills in for existing posts. A request that leaves a
field out keeps what the post has, and the web app sends only the fields that changed.

The **format** is stored only when chosen. The default is `text` for a post with no image and `card`
for one with an image. The API returns `format` (as chosen, or null) and `effectiveFormat`.

### Images of a post

A post has **an ordered list of images, or one video with an optional cover image**, never both
(see "A video of a post"). The `post_media` table holds `(post_id, media_asset_id, position, role)`;
for images the role is `image` and position 0 is the cover. Migration 0010 copies every existing post's single image to
position 0. The old `posts.media_asset_id` column is left in the table, emptied and ignored,
because SQLite cannot drop a column with a foreign key without rebuilding `posts`, and dropping
`posts` would cascade into its variants. Deleting a post removes its `post_media` rows.

- `PostDto.media` is the list of images in order (`[]` for none). The first is the cover. The old
  single `media` field is gone: every caller was updated.
- `POST`/`PUT` a post accepts `mediaAssetIds` (up to 10, in order) or the older `mediaAssetId`,
  which stands for a list of one (null for none). One of them is required. The same asset may
  appear twice. Every asset must belong to the post's workspace.
- "The image cannot be changed once published anywhere" holds for the whole list: once any account
  is publishing or published, adding, removing, replacing or reordering an image is a 409.
- Clean-up (`media/cleanup.ts`) keeps every image of a saved post. Unused uploads go after a day.
  When every account of a post is published, cancelled or deleted and the last went out over 30
  days ago, all its images go together, except one that another unfinished post still uses.
- Reading code uses `media/post-media.ts` (`loadPostMedia` for images, `loadPostVideos`,
  `loadPostContent`, `setPostMedia`, `setPostVideo`, `coverImages`).
- Several images: the web composer has a list with Move earlier, Move later, Replace and Remove
  buttons for each image (no drag), uploads files one at a time in the order chosen, keeps a failed
  file as a row that can be tried again, and shows who will post the carousel. The list state is
  `composer/useImageSlots.ts`.
- The calendar, This week, the posts list and the approval page show the first image where they
  show one, and "n images" from two. Search results and the campaign timeline show no image.

### A video of a post

- `post_media` rows with `role = 'video'` (position 0) and `role = 'cover'` (position 1, optional)
  hold it. The file is a `media_assets` row with `kind = 'video'` (see "Video"). Migration
  `0011_add_video_to_posts.sql` adds `role` (default `image`, so every existing row is an image) and is
  additive.
- `PostDto.video` is the video (address, file name, length, size, shape, codec, sound, frame rate,
  whether the index is at the start, the cover, the generic warnings), or null; `media` is empty for
  it. `effectiveFormat` is `video` whatever was chosen. The save request takes `videoAssetId` and
  `coverMediaAssetId`: no cover sent means the cover this post already has for this video, or else
  the one the video was uploaded with; null means none. One request with images and a video is a 400.
- **The kinds are checked everywhere an id is accepted.** An image path (post save, the import API's
  image fields) refuses `kind = 'video'`, and a video path refuses an image; a cover must be an image
  (decision 206).
- Locking is the images' rule: once any account is publishing or published the video and its cover
  cannot change, nor be replaced by images (409).
- Clean-up treats the video and cover rows like image rows (see "Clean-up", under "Video").
- Ready to post lists the video (`ReadyToPostItemDto.video`) and the calendar marks a post with a
  video (`hasVideo`, and the cover as its picture).

### Carousels, videos and by hand

Format: with two or more images the effective format is `carousel`, whatever was chosen
(`effectivePostFormat(format, imageCount, hasVideo)`); a stored video makes it `video`. A post with one image is a card (or
the format chosen), exactly as before. Stored `format` is unchanged.

Per platform, `PLATFORM_RULES[...]` has `maxImages` and `multiImagePublishing`. The app sends
several images to Instagram, Facebook (linked) and Discord (linked): `multiImagePublishing` is true
only for them. Everywhere else a post with several images is by hand, and **Ready to post** and
the post page list each image to download and offer a zip.

### When a post is posted by hand because of what it holds

This describes the rule as it now stands. A post is by hand for an account, whatever the account's
own mode, when the app has nothing it can send there:

| Post holds                            | Instagram, Facebook (linked), LinkedIn (linked), Discord (linked)       | Every other account       |
| ------------------------------------- | ----------------------------------------------------------------------- | ------------------------- |
| a video                               | automatic: a reel, a Page reel, a LinkedIn video, an attachment or link | by hand                   |
| format `video` with no video stored   | by hand                                                                 | by hand                   |
| a carousel with fewer than two images | by hand                                                                 | by hand                   |
| two or more images                    | automatic                                                               | by hand                   |
| one image, or none                    | as the account's own mode                                               | as the account's own mode |

"Every other account" is X and an unlinked Facebook, LinkedIn, Discord, TikTok or YouTube account. When
a by-hand variant is due it becomes "Ready to post", and the files are uploaded on the platform by
hand. The composer, the approval page and the Ready to post page say so in one sentence.

There is one predicate. In contracts, `variantPublishMode(accountMode, format, platform, imageCount,
hasVideo)` returns `manual` for a stored video on a platform without `videoPublishing`, for a video
format with no video stored, for a carousel with fewer than two images, and for two or more images on a
platform without `multiImagePublishing`, and the account's mode otherwise. The SQL twins test for a
`video` row first and count only `image` rows as images. A variant the app has already published (it has
an `externalPostId`) follows its account alone, so what the app can ask or delete does not change when
the media is cleaned up. The API has `variantModeOf` for code that has the rows, and
`variantIsAutomatic(db)` and `variantIsManual(db)` as database conditions (in
`apps/api/src/accounts/publish-mode.ts`). They are used by the engine's queries, so a due by-hand variant
is made ready and never claimed, retried or counted as missed; by "Save and post now"; by the ready list,
"Mark as posted" and "Undo", which accept Instagram only for a post that is by hand there; by the post DTOs
(`VariantDto.publishMode`, `removal`) and by the web app. `schedulingProblems` takes the post's images,
format, video and the variant's mode (`options.video`, `options.publishMode`), and
`apps/api/src/posts/problems.ts` (`variantProblems`) is what every place that schedules a variant calls.
A video or an empty carousel is not asked for an image. With several images each is checked for shape
(the message names it) and the count against the platform's `maxImages` (X: 4).

The platform's video rules are in `packages/contracts/src/video.ts` (`videoProblems`, `videoNotes`) and
are literal sentences with the fix:

| Platform       | A problem (stops scheduling)                                                                                                                                                                                                                        | A note (does not) |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Instagram reel | not H.264 or H.265; sound not AAC (when known); under 3 s or over 15 min; over 300 MB; over 1920 px wide; under 23 or over 60 fps (when known); index (`moov`) at the end of the file ("re-export with fast start; ffmpeg: `-movflags +faststart`") | not 9:16          |
| Facebook reel  | not H.264, H.265, VP9 or AV1; sound not AAC (when known); under 3 s or over 90 s; wider than 0.75 (not tall); under 540 x 960; under 24 or over 60 fps (when known)                                                                                 | tall, not 9:16    |
| TikTok         | over 10 minutes (any account)                                                                                                                                                                                                                       |                   |
| Discord        | the caption too long to leave room for the link, for a video of 20 MiB or more                                                                                                                                                                      | goes as a link    |
| LinkedIn       | under 3 s or over 30 minutes; under 75 KB or over 500 MB (linked pages only)                                                                                                                                                                        |                   |
| X, YouTube     | nothing is checked (limits not researched)                                                                                                                                                                                                          |                   |

Instagram and Facebook rules apply only to an account the app posts to. A value the app could not read
(the frame rate of a file with no usable sample table, the sound format of a silent file) never blocks.

## Publishing

The engine is in `apps/api/src/publishing`.

```
scheduled --claim--> publishing --> published
                          |-------> scheduled   temporary error: wait, then try again
                          |-------> failed      see "Why a variant failed"
```

**The database decides.** The Durable Object's alarm is set to when the next variant is due, or one
hour ahead if nothing is. When it fires, the object asks the database what is due, publishes each
variant, and sets the alarm again. Anything that changes a variant's time or status re-plans the
alarm at once.

**No duplicates.** Publishing a variant starts with the claim: one `UPDATE` that moves it from
`scheduled` to `publishing` only if it is still scheduled and due. A second run finds nothing to
claim and does nothing.

**An unknown result is never retried.** A platform adapter must say whether a post definitely
went out, definitely did not, or might have. Only "definitely did not, temporary" is retried
automatically. If contact is lost partway through, the variant fails as `uncertain` and waits for a
person, because sending again could publish it twice.

**Interrupted attempts.** A variant still `publishing` after 10 minutes was interrupted. The adapter
is asked what happened, using what it recorded before the interruption.

**Retries.** After a temporary error the waits are 1, 5, 15 and 60 minutes. After the fifth
failed attempt the variant fails as `gave_up`.

**Missed times.** A variant found more than 6 hours after its time, never having been tried, fails
as `missed` instead of being published late.

**A reel the platform is still processing.** Instagram and Facebook take a video and process it for
a while, so an adapter can answer `in_progress` (`mayPublish`, `retryAfterMs`) instead of an outcome.
The engine then:

- puts the variant back to `scheduled` with `next_attempt_at` = now + the wait asked for (never less
  than 15 seconds; the reel adapters ask for 60), **keeps the checkpoint** (it names the container or
  video the platform holds, so the next call carries on and never starts another), and does **not**
  count an attempt: the claim's increment is taken back, so waiting never uses up the five attempts that
  temporary errors are allowed;
- sets `processing_started_at` once, at the first `in_progress`, and keeps it through every wait;
- gives up when `now - processing_started_at` reaches `MAX_PROCESSING_MS` (30 minutes): `gave_up`
  ("Nothing was published") when the adapter said the platform cannot publish by itself yet (Instagram
  before `media_publish`; Facebook before `finish`), and `uncertain` ("Check the account ...") when it
  may (`mayPublish`: Facebook after `finish`). An unclear result is never retried;
- never marks it stale (it is `scheduled` between looks, and the 10-minute rule is for `publishing`),
  never counts it as missed (`processing_started_at` is set), and never lets it be cancelled, published
  again, or edited (409), because the platform may publish it by itself;
- after an interruption in the middle of a look, asks the adapter (`recover`), which answers
  `in_progress` for a reel that exists and was not published, so it is resumed and not sent again.
  A status that cannot be read after the request to publish is `in_progress` (possibly published),
  never `retry`.

`attempt_count`, `next_attempt_at`, the checkpoint and `processing_started_at` are cleared by any save
that starts the variant afresh (`FRESH_ATTEMPT`), which a processing variant cannot reach.

**If a wake-up itself fails,** the error is logged and the alarm is set for one minute later.

### Save and post now

The composer's "Save and post now" button asks for confirmation, saves the post as "Save" does,
and only if that works calls `POST /api/v1/posts/:postId/publish-now`. The endpoint needs a
manager of the workspace and does everything in one transaction (`publishPostNow`):

- Accounts the app publishes to are scheduled for now, as the per-account "Publish now" does, and
  the scheduler is woken. Accounts posted by hand become `ready_to_post` at once. Which an account
  is follows `publishModeOf` (see below), so a linked Facebook Page is scheduled and an unlinked
  Facebook account is made ready.
- Variants that are published, publishing, ready to post or already due are skipped, as are
  variants with scheduling problems (`schedulingProblems`) and variants whose last failure was
  `uncertain`. Those need the per-account confirmation. Saving clears the `uncertain` mark, so the
  web app sends the affected account IDs in `uncertainAccountIds` and they stay skipped.
- A time already set on a posted variant is replaced by now.
- The response holds the post and one entry per account: `publishing`, `ready_to_post` or
  `skipped` with plain reasons. A second call changes nothing.

### Publish mode: per platform, resolved per account

Each platform has a `publishMode` in `PLATFORM_RULES`: `automatic` (Instagram), `manual` (X) or
`either` (Facebook, LinkedIn, Discord, TikTok and YouTube). An account's own mode is only ever
`automatic` or `manual`, and is resolved in one place, `accountPublishMode(platform, linked)` in
`packages/contracts`:

| Platform mode | Account is... | Posts go out                     |
| ------------- | ------------- | -------------------------------- |
| `automatic`   | any           | by the app                       |
| `manual`      | any           | by hand                          |
| `either`      | linked        | by the app                       |
| `either`      | not linked    | by hand, exactly as for `manual` |

What "linked" means is the platform's `linkVia` in `PLATFORM_RULES`: `meta_login` (Instagram,
Facebook) or `webhook` (Discord). One predicate decides it, `isLinked` in
`apps/api/src/accounts/publish-mode.ts`: an account is **linked** when `social_accounts.meta_connection_id`
is set, which assignment on the Meta accounts page does and "Do not use" undoes, or when
`social_accounts.discord_webhook_ciphertext` is set, which "Set webhook" does and "Remove webhook"
undoes, or when `tiktok_connection_id` or `youtube_connection_id` is set (the account's own login), or
when `linkedin_connection_id` is set (`linkedin_login`: the account is linked to a page of the
organisation's LinkedIn login, which unlinking the page or disconnecting LinkedIn undoes; see
"LinkedIn"). Nothing else unlinks it. A linked account whose
login was disconnected, has expired or lost a permission keeps its link, shows "Reconnect needed"
or "Not connected", and its posts fail as `not_connected`. They are never quietly turned into
by-hand posts.

The code that decides is `apps/api/src/accounts/publish-mode.ts`: `publishModeOf(account)` for
code that has the row (select `linkSelection` to get the columns it needs), and `accountIsAutomatic()`
and `accountIsManual()` as database conditions for the engine's queries. All three use the same
test, so a new way of linking is added in that file and nowhere else. The engine, the API and the web app name no platform: the account list,
the post (`VariantDto.publishMode`) and the composer all carry the account's resolved mode.
Making another platform automatic later is a change of `publishMode` and a provider.

#### Posts made by hand

```
scheduled --due--> ready_to_post --"Mark as posted"--> published
                        ^                                  |
                        '-------------- undo --------------'
```

- Every pass of the scheduler first runs `markManualVariantsReady`: one guarded `UPDATE` that moves
  due variants of accounts posted by hand from `scheduled` to `ready_to_post`. It calls no
  provider, and a repeated run changes nothing.
- The queries that find, claim and fail variants (`findDueVariantIds`, `publishVariant`,
  `failMissedVariants`) only see variants the app publishes (`variantIsAutomatic`: an account the app
  publishes to, on a post whose format the app can send), so a by-hand variant cannot be claimed,
  retried, failed or counted as missed. A ready item stays ready until it is ticked off,
  however late. It is not touched by the 6 hour "missed" rule.
- `POST /api/v1/variants/:id/mark-posted` moves `ready_to_post` to `published`, sets the published
  time to now and stores the optional post address as `externalUrl`. The address must be an https
  address on the variant's platform's own domains (`PLATFORM_RULES[platform].hosts`, with `www.`,
  `m.` or `mobile.` allowed); anything else is a 400 on `postUrl` that names the allowed sites. `POST /api/v1/variants/:id/undo-posted` moves `published` back to `ready_to_post`
  and clears the time and address. Both need a manager of the workspace and refuse Instagram.
  They work on a Facebook account whether or not it is linked now, so a post that became ready
  before the Page was linked can still be ticked off. A post the app published itself (it has the
  platform's post ID) cannot be undone as if posted by hand. A ready item can also be cancelled, like a scheduled one.
- Saving a ready item again with the same time keeps it ready. Choosing a new time schedules it
  again.
- A ready item keeps its post's image in storage, because the image is only removed once every
  variant is published, cancelled or deleted. After 30 days from the last publish the image is removed, and
  an undo after that brings the post back without its image.
- `GET /api/v1/ready-to-post` lists ready items, oldest first, for every workspace the user can
  see. The publishing summary has a `readyToPost` count, which the menu shows.

Every platform's rules are approximate here. A caption limit is a plain count of characters, with
an emoji counting as one. Platforms count some characters differently (X counts every link as a
fixed length and some emoji and non-Latin characters as two), so a caption close to a limit may be
accepted or refused by the platform differently.

| Platform  | Caption limit | Account name                                                        |
| --------- | ------------- | ------------------------------------------------------------------- |
| Instagram | 2200          | Handle: 1 to 30 letters, numbers, full stops, underscores.          |
| X         | 280           | Handle: 1 to 15 letters, numbers, underscores.                      |
| Facebook  | 63206         | Page name: 1 to 100 characters, spaces and capitals kept.           |
| LinkedIn  | 3000          | Handle: 3 to 100 letters, numbers, hyphens (the page address).      |
| TikTok    | 2200          | Handle: 2 to 24 letters, numbers, full stops, underscores.          |
| YouTube   | 5000          | Handle: 3 to 30 letters, numbers, full stops, hyphens, underscores. |
| Discord   | 2000          | Server name: 1 to 100 characters, spaces and capitals kept.         |

Only Instagram has a hashtag limit (30) and image shape limit, and only Instagram needs an image
(a post with a stored video needs none).
With several images the shape rule is applied to each image and the message names it. `maxImages`
is 20 for Instagram and LinkedIn, 10 for Facebook and Discord, 35 for TikTok, 4 for X and unknown
for YouTube; it is checked only for a post with two or more images. A post holds at most 10.
A Facebook Page post with no image is a text post.
Where a post has no video, TikTok and YouTube cards on the Ready to post page say that the app stores
images only and the video is added on the platform by hand. Where a video is stored, that line is
replaced by "Download video" and the cover (see "Ready to post").

"Open <platform>" on a Ready to post card goes where `platformOpenUrl` says: X opens its composer
with the caption filled in (`captionUrl` in the rule data). Every other platform opens the account's
profile address if it has one, and otherwise the platform's `homeUrl`. The page is grouped by a
platform filter (shown when more than one platform is waiting), and every card names its platform.

### Why a variant failed

| Kind            | Was it published? | What to do                                            |
| --------------- | ----------------- | ----------------------------------------------------- |
| `rejected`      | No                | Fix what the platform objected to, then try again.    |
| `not_connected` | No                | Connect the account.                                  |
| `gave_up`       | No                | Try again later.                                      |
| `missed`        | No                | Choose a new time or publish now.                     |
| `uncertain`     | Possibly          | Check the account. Only try again if it is not there. |

Trying again after `uncertain` needs an explicit confirmation that the account was checked.

### Platform adapters

Each platform implements `SocialProvider` (`apps/api/src/publishing/provider.ts`): `publish` and
`recover`, and optionally `remove` and `exists` (see "Deleting published posts"). With `MOCK_PUBLISHING` set to `true` the app uses a stand-in that keeps posts in memory.
Otherwise Instagram uses `publishing/instagram-provider.ts` and Facebook Pages use
`publishing/facebook-provider.ts`, and Discord uses `publishing/discord-provider.ts`. In mock mode
the same stand-in serves all three. A temporary-error outcome (`retry`) may carry `retryAfterMs`,
and the engine waits at least that long.

The Instagram adapter publishes in four calls and records a checkpoint before each risky one:

1. check `content_publishing_limit` (a full allowance is a temporary error with a plain message);
2. checkpoint `creating`, then `POST /<id>/media` with the image address and caption;
3. checkpoint `container`, then poll `GET /<container>?fields=status_code` until `FINISHED`;
4. checkpoint `publishing`, then `POST /<id>/media_publish`, then read the post's `permalink`.

Before step 4 nothing is public, so every failure is safe to try again. If step 4 ends unclearly (a
timeout, a network failure, a server error), the adapter asks Instagram about the container and
never sends again blindly. `recover` does the same from the checkpoint, and answers `uncertain`
only when Instagram cannot be asked.

**A carousel (two or more images)** has the same shape with more containers. `PublishRequest` has
`images` (all, in order, each with its asset ID) as well as `image` (the first). Steps 2 and 3
become: for each image, checkpoint then `POST /<id>/media` with `image_url` and
`is_carousel_item=true` (no caption), saving the list of child IDs (`children`) and the images they
were made for (`mediaKey`) after each one; wait until every child is `FINISHED` (a child that
fails is `rejected`, and the message says "image 2 of 5"); then `POST /<id>/media` with
`media_type=CAROUSEL`, `children` and the caption, save its ID (`parentId`, `containerId`) and wait
for it. Step 4 publishes the parent. Checkpoint stages are `creating`, `children`, `container` and
`publishing`; none but `publishing` has made anything public, and `recover` answers
`not_published` for them.

A temporary failure before publishing returns `retry` with `keepCheckpoint`, which the engine
stores instead of clearing it (`PublishOutcome` of kind `retry`). The next attempt reuses the
recorded children in order while Instagram still has them (a status check of each; the first one
that is `EXPIRED`, `ERROR` or missing is made again with every one after it), and the parent too
if it was made for the same children. A checkpoint made for different images, or the same images
in another order, is ignored. A publish that timed out and is found not to have gone out keeps the
containers the same way. The error mapping is the table below, unchanged.

| Meta's answer                                                   | Outcome                                                   |
| --------------------------------------------------------------- | --------------------------------------------------------- |
| Code 190 or 102 (token invalid, expired, revoked)               | `not_connected`, and the account shows "Reconnect needed" |
| Codes 10 and 200 to 299 (permission missing)                    | `not_connected`, and the account shows "Reconnect needed" |
| Codes 4, 17, 32, 613, 80001 to 80014 (rate limits), HTTP 429    | Temporary: try again later                                |
| Code 1 or 2, `is_transient`, HTTP 5xx, timeout, network failure | Temporary: try again later                                |
| Any other API error (bad image, caption, format, policy)        | `rejected`, with Meta's own message shown                 |

Codes 341 (application limit) and 368 (temporarily blocked: a refusal, with Meta's message) are
also handled for Facebook: 341 is a rate limit, 368 is `rejected`.

#### The Facebook adapter

`createFacebookProvider` publishes to a Page in one call that makes the post public, so there is
only one checkpoint:

1. read the account's login token, as the Instagram adapter does (`not_connected` if there is none,
   the app secret is missing, the login has expired or the stored token cannot be read);
2. get a **Page access token** with `GET /<page>?fields=access_token` using the login token. It is
   used for this attempt only and never stored, logged or returned. If Meta returns no token, or
   refuses this question for a reason other than the login or rate limits, the login token itself
   is used;
3. checkpoint `{stage: 'publishing', startedAt, kind: 'photo' | 'feed'}`, then either
   `POST /<page>/photos` with `url` and `caption` (the post has an image: the engine supplies the
   full public https address) or `POST /<page>/feed` with `message` (text only). A photo returns
   `{id, post_id}` and the `post_id` is kept; a feed post returns `{id}`;
4. `GET /<post>?fields=permalink_url`, falling back to `https://www.facebook.com/<post>`. An address
   that is not on facebook.com is not trusted.

Before step 3 nothing is public, so a failure there is `retry`, `not_connected` or `rejected`. After
step 3 starts, a definite refusal from Meta (anything that is not a transient error) is final. An
unclear end (timeout, network failure, server error, an answer with no ID) is settled by asking
`GET /<page>/published_posts?fields=id,message,created_time,permalink_url&limit=25` and matching
on trimmed text and time (from two minutes before the attempt began). There is no idempotency key,
so the adapter never sends again:

| What `published_posts` shows                                                   | Result                  |
| ------------------------------------------------------------------------------ | ----------------------- |
| A post with the same text made since the attempt began (the newest if several) | `published`             |
| No post at all made since the attempt began, seen twice a few seconds apart    | `not_published` (retry) |
| Other posts since it began, and this was a text post with a caption            | `not_published` (retry) |
| Other posts since it began, and this was a photo post or had an empty caption  | `uncertain`             |
| Meta cannot be asked, or answers with something unreadable                     | `uncertain`             |

A photo post's caption is expected to appear as the post's `message`. That is unverified, which is
why an unmatched post after a photo is `uncertain` and not a reason to send again. `recover` does
the same from the checkpoint, and answers `not_published` only when there is no checkpoint.

A missing permission (`10`, `200` to `299`) fails as `not_connected` and marks **only that account**
as needing a new login, not the whole connection, so Instagram on the same login keeps working. The
message names the three permissions to add. A token error (`190`, `102`) marks the whole login, as
for Instagram.

All Graph calls go through one client (`meta/graph.ts`) with a 15 second timeout per call and an
injectable `fetch`, so tests use a fake Meta.

### Deleting published posts

Code: `apps/api/src/posts/removal.ts`. Whether an account is linked is decided by the same
`isLinked` and `publishModeOf` as publishing (a Meta account assigned, or a Discord webhook stored),
never by `metaConnectionId` alone. Every step can be repeated: a post a platform no longer has
counts as deleted, and each change of status is a guarded update (`published` to `deleted`, once).
The platform calls are awaited, so other requests can run between them; nothing is assumed across
one.

What the app can do about a published post is `variantRemoval` in `packages/contracts`, sent with
each variant as `removal`:

| `removal`    | When                                                                                                                | The app can                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `api`        | Instagram, Facebook linked to a Page, or Discord with a webhook, and the app holds the post's ID                    | Check, and try to delete              |
| `check_only` | Nothing at present (kept for a platform that can be asked but not told)                                             | Check. The owner deletes it           |
| `by_hand`    | Every other platform, a Facebook or Discord account that is not linked, and any post the app did not publish itself | Nothing. The owner says it is deleted |

Provider capabilities are optional. `remove(request)` answers `removed`, `already_gone`,
`not_supported`, `permission_refused`, `not_connected`, `retry` or `failed` (the last four with a
message). `permission_refused` is Instagram's answer when Meta says the app lacks
`instagram_manage_contents`: the login works, so the account is **not** marked as needing to be
connected again, and the flows answer "must delete yourself" with the literal message, so Mark as
deleted stays the fallback.
`exists(request)` answers `exists`, `gone` or `unknown` (with a message). The Facebook adapter
implements both, with the same login and Page token handling and error classification as
publishing, and never logs a token. The Discord adapter implements both with the account's
webhook (see "The Discord adapter"). The Instagram adapter implements both: `remove` is `DELETE /<media>` (see "Deleting posts" in `docs/setup/meta-app.md` for the UNVERIFIED DELETE-or-POST question and the one constant that switches it), and it records on the Meta connection what the attempt learned (`instagram_delete_state`: `unknown`, `works` or `refused`, cleared when the login is made again). The stand-in
platform implements both, and can be told a post was deleted elsewhere.

- **Facebook delete:** `DELETE /<post_id>` with the Page token. Error 100 with subcode 33 is
  `already_gone`. No answer at all is settled by asking `exists` before saying anything.
- **Exists:** `GET /<id>?fields=id`. Only error 100 with subcode 33 is `gone`. Any other error is
  `unknown`, never `gone`.
- `POST /variants/:id/check` asks once and changes nothing. The web app never asks by itself when a
  post page loads, because of Meta's rate limits.
- `POST /variants/:id/delete-from-platform` (`api` only) deletes, then marks the variant `deleted`
  with the time. A failure leaves it `published` and says why.
- `POST /variants/:id/mark-deleted` asks the platform where it can (`api` and `check_only`). If
  the post exists it answers 409 `still_on_platform`: "This post is still on <platform>. Delete it
  there first." If it cannot be asked, the owner's word is taken. `by_hand` is never asked.
- `POST /posts/:id/delete-from-accounts` ("Delete from accounts…") does the per-account work for
  the accounts named, or for every published account, in one call, and **keeps the post**. The
  optional body `{ "variantIds": [...] }` names variants of this post (1 to 50 UUIDs). Each must
  belong to the post and be published, being published or already deleted; otherwise the request
  is refused with 400 `validation_failed` before any platform is asked. A named account that is
  already deleted is reported as `already_gone`, so sending the same request again is safe.
  Without `variantIds` (or with no body) it acts on every account that is published, being
  published or already deleted. Each account is handled on its own, so one failing never stops the
  others. It answers one result per account asked about: `removed` (deleted on the platform),
  `already_gone` (the platform no longer had it, or it was already deleted; marked deleted),
  `must_delete_yourself` (the app cannot delete it, or could not tell it is gone; left published,
  with the post's address when known), `still_on_platform` (left published), `failed` (with the
  reason) or `skipped` (being published). It never takes the owner's word: marking a by-hand
  account is a separate step. It is safe to repeat.
- `DELETE /posts/:id` works for posts with published variants:
  1. refuse while any variant is `publishing`;
  2. ask each `check_only` post whether it is still there, and refuse with `still_on_platform`
     before deleting anything if one is;
  3. delete each `api` post from Facebook. If any fails, refuse, keep what was deleted marked as
     `deleted`, and delete nothing else. Repeating carries on;
  4. in one transaction, check again that nothing started publishing, then remove the post and its
     variants. `by_hand` posts are removed from the app only.
- The post's image is not deleted at once. No post uses it afterwards, so the clean-up of unused
  uploads removes it.
- **A deleted variant** is terminal, like `cancelled`. It is not published, retried, cancelled or
  posted by "Save and post now", and is not on the ready list. A save that leaves it unchanged keeps
  it; one that changes its caption or time is refused. To post to the account again, remove it from
  the post, save, and add the account again. The calendar, the post list and the counts show it as
  "Deleted". The publishing summary has a `deleted` count.
- All of it needs a manager of the workspace, like other changes to a post.

**The three delete actions on the post page** are separate, with different names and helper text:

1. Per account, in that account's section: "Delete from <platform>" or "Mark as deleted".
2. "Delete from accounts…" (its own panel). It is shown only when **two or more** accounts are
   published (status `published`; deleted, cancelled and unpublished accounts do not count). With
   one published account it is not shown: that account's own button and "Delete post" cover it.
   The panel after a run still shows its result. It lists every published account with a tick box
   (all ticked at first, "Select all" and "Select none"), what will happen to each, and a button
   "Delete from N accounts" that is disabled when none is ticked. It sends one request with the
   ticked variant IDs. The post stays.
3. "Delete post", alone in a "Danger area" below the other two. It deletes every account where the
   app can, then removes the post, its captions and its schedule from the app. It cannot be undone.
   The confirmation lists what happens to each published, publishing or already deleted account.
   **Typed confirmation rule:** if any account is `published`, `publishing` or `deleted`, the
   person must type `DELETE` (exact, case-sensitive) in a labelled field before "Delete post and
   everything on it" is enabled. A post with only drafts, scheduled, ready, failed or cancelled
   accounts keeps the plain "Confirm delete". Focus goes to Cancel when the confirmation opens. The
   post page is the only place the whole post is deleted; the posts list has no delete action.
   The server rules above are unchanged.

### Connection tests ("Test this account")

Code: `apps/api/src/account-tests/` (`service.ts`, `routes.ts`, `test-image.ts`), table
`account_tests`, web `components/AccountTests.tsx` on the Accounts page.

A test posts a labelled post to one automatic account, checks it is there, deletes it and checks it
is gone, and records each step. TikTok cannot delete or look up a post, so its test is post-only: see
"TikTok tests: post only" below. It is a first-class, persisted run that the scheduler drives, not
something an HTTP request waits for.

- **Who:** an organisation owner or admin, or the admin of the account's workspace
  (`getWorkspaceAccess(...).canManage`). Anyone who can see the account can read the result. A
  stranger gets 404.
- **Start:** `POST /account-tests` with `{ accountIds, caption?, confirmManualDeletion? }`. It writes
  one `queued` row per account and returns at once with the rows and a `refused` list (account, literal
  reason). Refusals: the app does not post there; not connected; already queued or running (one per
  account); an earlier test post that may still be live; the hourly limit (3 per account, said in
  words, and that a test counts toward the platform's limits); an Instagram account that has refused
  deleting unless the account is in `confirmManualDeletion`.
- **One at a time:** a queued test starts only when none is running, so "Test all connected
  accounts" runs one after another.
- **Posting reuses the engine.** When a test starts, the scheduler gives the engine an ordinary post
  and variant (a `card` with the bundled 1080 by 1080 "Connection test" JPEG stored in R2 like an
  upload, and the caption, scheduled now) in a hidden **internal workspace** (`workspaces.is_internal`,
  one per organisation, "Connection tests"). The engine's claim, checkpoint, `in_progress`,
  interrupted-attempt recovery and "an unclear result is settled by asking, never by sending again"
  rules all apply with the same provider code. The test follows the variant: `published` moves it on,
  `failed` ends it (`uncertain` leaves the post state `unknown`), and a temporary error (the engine
  would retry in minutes) ends the test as "nothing was posted, run it again later" rather than
  waiting. Long processing keeps the test running while the engine waits (it gives up after 30
  minutes).
- **Why a hidden workspace:** every list, count, calendar, search, campaign, plan, approval, import
  match and "Needs you" read goes through the workspaces a user can access
  (`workspaces/access.ts`), which never includes an internal one, and the Meta assignment options
  skip it. So test posts need no filter in each query. The post, variant and image are removed as
  soon as publishing ends (the engine is done with them); the platform's ID, address and checkpoint
  are copied to the `account_tests` row. A leftover (a restart between steps) is removed on the next
  wake-up.
- **The other steps** call the provider's `exists` and `remove` directly, recorded before and after.
  Both are safe to repeat, so a restart only asks again. If a delete does not report success, the test
  asks `exists` before saying anything: gone counts as deleted.
- **Steps:** Posting, On <platform>, Deleting, Gone (TikTok: Posting, Processing at TikTok,
  Published, Deleting, Gone). Each has a status (`pending`, `running`,
  `done`, `failed`, `skipped`, and `not_possible` for the TikTok steps that cannot be done), start and finish times and a message. If "On <platform>" cannot be
  answered the step fails but the post is still deleted, and the test does not pass.
- **Failure messages say what state the platform is in** (`post_state`: `not_posted`, `live`,
  `unknown`, `deleted`), for example "The test post was published but could not be deleted. It is
  still on Instagram at <address>. Delete it there." Instagram's refusal adds the literal permission
  message. A test that is `failed` with the post `live` or `unknown` and not resolved is **unresolved**:
  it shows on the Accounts page (the row says the post may still be on the platform, the test stays
  listed with its steps) and under "Needs you" on This week (`testPostsLeftLive` in the attention
  counts and list), and blocks another test of that account. Two buttons: **Try deleting again**
  (`POST /account-tests/:id/retry-delete`, back to the Deleting step) and **Mark as deleted**
  (`POST /account-tests/:id/resolve`, which asks the platform and refuses while the post is still
  there, as for real posts).
- **Reads:** `GET /account-tests` (active, unresolved, TikTok tests not yet acknowledged and the last day's tests, optional
  `workspaceId` and `accountId`), `GET /account-tests/:id`, `GET /account-tests/image` (the picture
  shown in the confirmation). The account list carries `lastTest` and `appDeletion`
  (`app`, `unknown`, `by_hand`) for each account. The web app polls while a test is queued or
  running (every second at first, then every three), and shows running tests again after a reload.
- **Mock platform:** captions steer the end of a test: `[delete-permission]`, `[delete-fail]`,
  `[delete-retry]`, `[delete-ignored]` (says deleted, stays), `[exists-unknown]`, as well as the
  existing `[reject]`, `[retry]` and `[uncertain]`.

#### TikTok tests: post only

A connected TikTok account is tested too, but TikTok's API can neither delete a post nor look one up, so the test is **post-only** and the person deletes the video (decision 253).

- **The video.** `account-tests/test-video.ts` holds the bytes (base64, like the test image). It is a 4 second, 540 by 960, 30 frames per second MP4 (H.264 main profile, silent AAC track, index at the start, about 33 KB) saying "Connection test", "Social Publisher" and "This post will be deleted". The source file and how it was made are in `account-tests/assets/` (`make-test-video.sh` runs ffmpeg; `make-test-video-module.mjs` writes the TypeScript copy). It meets TikTok's media requirements (MP4, H.264, 23 to 60 fps, each side 360 to 4096 pixels; no minimum length is documented). It is stored in R2 as a `kind = 'video'` asset in the hidden workspace for the run and removed with the hidden post, as the image is.
- **The run.** The same engine, hidden workspace and TikTok provider as a real post. Settings are fixed: privacy `SELF_ONLY`, comments, Duet and Stitch off, no commercial content, consent given. Before posting, creator info is read from TikTok again (`tiktok/creator-lookup.ts`); if it does not offer "Only me" the test fails at Posting with "TikTok does not offer "Only me" for this account now..." and nothing is posted. A request is refused at once on the same words when the stored creator info already lacks it.
- **Steps** (`accountTestStepsFor`): Posting, Processing at TikTok, Published, Deleting, Gone. Posting is done when the whole video has been handed over (the engine reports it as processing), Processing at TikTok runs while the engine asks TikTok for the status, Published when TikTok says so. Deleting and Gone are `not_possible` (a step status) with "TikTok does not let apps delete posts." and "TikTok does not let apps look up a post." Only the steps of the platform are stored, so other platforms' rows are unchanged.
- **Result.** `status = passed`, `post_state = left_for_you`, `message` = "The test video was posted to TikTok as private (only this account can see it). The app cannot delete TikTok posts. Delete it in TikTok." plus the address when known (UNVERIFIED: TikTok documents none). `leftForYou` is true on the test and in "Last tested" (`AccountLastTestDto`) until the person presses **I have deleted it** (`POST /account-tests/:id/resolve`, no question to TikTok, `resolved_at` set). It is **not** `unresolved`: it is not under "Needs you" (`testPostsLeftLive` does not count it) and does not use the "may still be live" wording. While it is not acknowledged the result stays on the Accounts page, also after a reload, and a new test of that account is refused. Failures are as for other platforms: refused by TikTok at any point before it is public is `failed`, `not_posted`; a video still processing when the test gives up is `failed`, `unknown` and unresolved, settled by Mark as deleted. An unclear result is settled by asking TikTok for the status, never by sending again.
- **Confirmation.** For a TikTok account it shows the creator's name and @name from creator info (read when the confirmation opens), the video, "Only me" with comments, Duet and Stitch off, and the consent line as a box that must be ticked for each ticked TikTok account (`tiktokConsent` in `POST /account-tests`; the account must also be in `confirmManualDeletion`). TikTok accounts are not ticked by default in "Test all connected accounts", as for an Instagram account that refused deleting. The video is served at `GET /account-tests/video` (single byte ranges supported).
- **Mock.** The real TikTok client and provider run against `tiktok/mock-tiktok.ts`. Captions steer it: `[tiktok-processing]` (three looks), `[tiktok-stall]`, `[tiktok-fail:<reason>]`, `[tiktok-init:<code>]`. A login `mock-code+noprivate` is an account not offered "Only me".

#### The Discord adapter

An account on a Discord server is posted to a single channel through an incoming webhook that the
owner creates in Discord and pastes into the app: see [Discord webhook](setup/discord-webhook.md).
`createDiscordProvider` sends one request,
`POST https://discord.com/api/webhooks/{id}/{token}?wait=true`, with `content` (the caption),
`embeds: [{ image: { url } }]` when there is an image (the engine's public https address, which
Discord fetches) and always `allowed_mentions: { parse: [] }`, so a caption cannot ping `@everyone`,
a role or a person. `wait=true` returns the message, and its `id` is the external ID. The post's
address is `https://discord.com/channels/{guild_id}/{channel_id}/{message_id}`, built from the
server ID saved with the webhook.

A webhook send has no idempotency key, and a webhook cannot list or search its messages. So the
checkpoint is written before the request, and after the request has gone out nothing can be asked:

| Discord's answer                                 | Outcome                                                              |
| ------------------------------------------------ | -------------------------------------------------------------------- |
| 2xx with a message `id` and `channel_id`         | `published`                                                          |
| 2xx without them                                 | `uncertain`                                                          |
| Timeout, network failure, no answer              | `uncertain`. Never retried.                                          |
| 5xx without a Discord error body                 | `uncertain`                                                          |
| 5xx with a Discord error body (a numeric `code`) | `retry`                                                              |
| 429                                              | `retry`, after at least `retry_after` (or `Retry-After`)             |
| 404, 401, code 10015 or 50027                    | `not_connected`; the account shows "Reconnect needed". Never retried |
| 403                                              | `not_connected`                                                      |
| 400 or 413, codes 50006, 50035, 40005            | `rejected`, with Discord's message                                   |
| Any other 4xx                                    | `rejected`                                                           |

Before sending, a post with no text and no image, a caption over 2000 characters, or an image that
is not publicly reachable is `rejected`. `recover` answers `not_published` when no checkpoint was
written and `uncertain` after one, because nothing can be asked. An `uncertain` post is resolved by
the owner looking in the channel.

Setting the webhook (`PUT /api/v1/accounts/:id/discord-webhook`, managers only): the address is
checked for shape (`parseDiscordWebhookUrl` in `packages/contracts`: https, `discord.com`,
`discordapp.com` or their `canary.` and `ptb.` forms, `/api/webhooks/{id}/{token}` with an optional
`/api/vN`), then `GET /webhooks/{id}/{token}` confirms it and returns its `name`, `channel_id` and
`guild_id`. The address is stored encrypted in `social_accounts.discord_webhook_ciphertext`; the name,
channel and server IDs are stored in plain columns. The API returns only
`discordWebhook: { name, channelId }`. The address is never returned, logged or put in an error
message, and the web field is a password field that is cleared once saved. Removing it
(`DELETE` on the same path) clears all four columns and returns the account to by hand. It is
refused with 409 while posts are scheduled or publishing for the account, the same rule as
unassigning a Facebook Page (`refuseWhileActive`).

**Encryption key.** The key comes from `APP_ENCRYPTION_SECRET` when that Worker secret is set, and
otherwise from `META_APP_SECRET`, which the deployed app already has. It is derived with HKDF using
its own salt and info strings, so the webhook key is not the Meta token key even when both come from
the same secret, and the account's ID is bound to each value as AES-GCM additional data. If neither
secret is set, "Set webhook" is refused with a message saying so. If the secret changes, stored
webhooks become unreadable: posts fail as `not_connected` with a message saying so, and each webhook
is pasted again. See decision 103.

**Deleting a message.** `remove` is `DELETE /webhooks/{id}/{token}/messages/{message_id}` and
`exists` is `GET` on the same path, with the message ID stored as the external ID.

| `remove`: Discord's answer                     | Outcome                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| 2xx (204)                                      | `removed`                                                          |
| 404 with code 10008 (Unknown Message)          | `already_gone`                                                     |
| 404 with code 10015, 401, or code 50027        | `not_connected`; the account shows "Reconnect needed"              |
| 403                                            | `not_connected`, the account is not marked                         |
| 429, or 5xx                                    | `retry`                                                            |
| Timeout, network failure, no answer            | Asks `exists` first: `gone` is `removed`, anything else is `retry` |
| Any other answer, including a 404 with no code | `failed`, with Discord's message                                   |

| `exists`: Discord's answer                     | Outcome                 |
| ---------------------------------------------- | ----------------------- |
| 2xx                                            | `exists`                |
| 404 with code 10008                            | `gone`                  |
| Anything else, no answer, or no usable webhook | `unknown`, never `gone` |

The exact error for a deleted message is UNVERIFIED (see `setup/discord-webhook.md`).

A webhook can only delete and read its own messages, and Discord answers Unknown Message for any
other, which would look like a deleted one. So the external ID of a Discord message is
`<webhookId>:<messageId>` (the webhook ID is not secret; only the token is). `remove` and `exists`
call Discord only when that webhook ID is the one now stored for the account. For a message from an
earlier webhook, from an unknown one (an ID with no webhook part), or with a malformed ID, nothing
is sent: `exists` answers `unknown` and `remove` answers `delete_by_hand`. Those never mark a post
deleted. The per-account delete refuses with the message, "Delete from accounts…" lists the
account as `must_delete_yourself` with the post's link, and "Delete post" refuses until the owner
has deleted it in Discord and used "Mark as deleted". The post's address is built from the message
ID alone. See decision 109.

## Social accounts

An account is added to a brand by its handle and starts as "not connected". Posts can be drafted
and scheduled for it. Publishing needs it linked to a Meta account (an Instagram account or a
Facebook Page), which is done for the whole organisation on the Meta accounts page: see "Meta
connection". A Discord account is published to once it has a webhook, which a manager sets on the
account in the workspace's accounts section.

An account that is posted by hand (any account on a manual platform, and a Facebook or Discord
account that is not linked) has no connection to show: the app shows it as "Posted by hand" instead of "Not
connected", and scheduling does not look at connections for any platform, so it is never blocked.
Its stored connection status stays `not_connected` and means nothing. A Facebook account becomes
automatic when it is assigned a Page and goes back to by hand when it is unassigned.

**Names.** `social_accounts.handle` holds the account's name on its platform, for every platform.
`PLATFORM_RULES[platform].nameKind` says what kind it is. A `handle` platform (Instagram, X,
LinkedIn, TikTok, YouTube) stores it without the @ and in lower case, and shows it as `@name`. A
`display_name` platform (Facebook Pages, Discord servers) stores the name as written, with spaces
and capitals, and shows it with no @. Every place that shows an account (web and API messages)
goes through `formatAccountName`, `formatPlatformAccount` or `formatAccountWithPlatform` in
`packages/contracts`. An account is unique per platform, ignoring case: the old unique constraint
still holds for exact matches and a unique index on `(platform, lower(handle))` covers the rest.
Lists name the platform next to the account, so `wellybootgames` on four platforms is four
distinguishable entries.

**Profile address.** Each account has an optional `profile_url`, an https address on the platform's
own domains. It is set when the account is added or changed with
`PATCH /api/v1/accounts/:id` (managers only), and an empty value clears it.

## Meta connection

Instagram and Facebook Pages are connected with one Meta login (Facebook Login for Business, a
configuration ID). The connection belongs to the **organisation**: one login covers every Instagram
account and Facebook Page the founder runs, and each is then assigned to a workspace and brand. Code
is in `apps/api/src/meta`. The Page permissions (`pages_manage_posts`, `pages_read_engagement`,
`pages_show_list`) are part of the login configuration in Meta's dashboard, not of this app.

1. **Start.** `GET /api/v1/oauth/meta/start` needs a signed-in organisation owner or admin. It takes
   no workspace. (An optional `organisationId` picks the organisation when the user is an owner or
   admin of more than one; with exactly one it is not needed.) It stores a random single-use
   `state` (only its SHA-256 hash, bound to the user and the organisation, valid for 10 minutes)
   and redirects to Meta's login dialog with the configuration ID. The redirect address is built
   from the request's own origin. Anyone else is sent to `/workspaces` without a reason.
2. **Callback.** `GET /api/v1/oauth/meta/callback` is a top-level navigation, so it carries the
   `SameSite=Lax` session cookie. It checks the session, uses up the state (another user's state is
   refused and not used up), checks the user is still an owner or admin, then exchanges the code,
   upgrades a short-lived token to a long-lived one, lists the Instagram accounts the login
   granted, then lists the Facebook Pages (see "Facebook Pages"), and stores the encrypted token,
   every account and every Page on the organisation's connection. It redirects to
   `/accounts/meta?meta=<result>` (the old `/meta-accounts` and `/instagram-accounts` addresses redirect there in the web
   app). The result is one of a fixed list of words
   (`META_RESULTS` in `packages/contracts`); nothing from Meta is put in the address. A login that
   shares no Instagram accounts and no Pages stores nothing.
3. **Reconnect.** Logging in again updates the organisation's existing connection (new token, new
   expiry, status "connected") instead of adding one. Accounts are matched by Instagram user ID, so
   assignments stay even if a handle changed. Accounts the new login does not share are marked
   unavailable.
4. **Assign.** The Meta accounts page lists every Instagram account and every Facebook Page Meta
   returned, in two sections. Each is assigned to a workspace and brand, or left unused. See
   "Assignment" below.

Cloudflare Access is bypassed for `/api/v1/oauth/*`, so these two routes check the session
themselves, answer only with redirects, and say nothing to someone who is not signed in. The other
routes below are behind the normal sign-in and need an organisation owner or admin.

**Tables.**

| Table                     | Holds                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `meta_connections`        | One Meta login for an organisation: encrypted token, expiry, status, when the accounts were last read. The schema allows several per organisation. The app uses the oldest one. |
| `meta_instagram_accounts` | Every Instagram account a login returned: Instagram's ID, username, first and last seen, and `unavailable_since` once Meta stops returning it. Never deleted.                   |
| `meta_facebook_pages`     | Every Facebook Page a login returned: the Page ID, name, link, username, first and last seen, and `unavailable_since`. Never deleted. No Page token is kept.                    |
| `social_accounts`         | The account a workspace posts to. When it has a `platform_account_id` and a `meta_connection_id` it is the assignment of that Instagram account or Facebook Page.               |
| `meta_oauth_states`       | Pending logins: hashed state, user, organisation, expiry.                                                                                                                       |

**Token storage.** The token is encrypted with AES-GCM using a key derived with HKDF from
`META_APP_SECRET`, with the connection's ID as additional data, so the ID of a connection never
changes. No API returns a token and none is logged. The Meta accounts page returns no token and
none of Meta's own IDs. Changing the app secret makes the stored token unreadable: the
connection shows "Reconnect needed" and has to be connected again.
`social_accounts.platform_account_id` (the Instagram user ID or the Page ID) is unique per platform,
so one Instagram account or Page belongs to one account row. It was `instagram_user_id` until
migration 0004, which renamed the column in place, so the Instagram links that exist keep working.
A **Page access token is never stored**: it is fetched from Meta for each publish attempt.

**State of the login and of an account.** "Connected", "Not connected", or "Reconnect needed"
(stored as `needs_attention`). A login past its expiry shows as "Reconnect needed" without anything
having to change it, and so do the accounts on it. When Meta rejects the token while publishing or
refreshing, the login and all its accounts become "Reconnect needed".

### Facebook Pages

After the Instagram accounts, the login and "Refresh accounts" list the Pages with
`GET /me/accounts?fields=id,name,link,username&limit=100`, following the `paging.cursors.after`
cursor (never the `next` address, which carries a token), up to 2000 Pages. Page access tokens are
not requested here.

Listing Pages **never fails the login or the refresh**. The result is a state on the connection
(`facebook_pages_state`, with Meta's own message and the time of the attempt), shown on the page:

| State                | Meaning                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `not_checked`        | Never tried: a login made before Pages were supported. Press Refresh accounts.              |
| `available`          | Meta listed the Pages (there may be none).                                                  |
| `permission_missing` | A permission error (codes 10, 200 to 299): the login configuration has no Page permissions. |
| `error`              | Any other failure. The Pages already listed are kept.                                       |

On `permission_missing`, the accounts already assigned to a Page show "Reconnect needed" (they stay
linked, so their posts fail as `not_connected`), and Instagram is not touched. The page says
"Facebook Pages are not available: the Meta login does not include the Page permissions." and shows
Meta's message. A login that shares Pages but no Instagram accounts is accepted.

### Assignment

Assigning an Instagram account to a brand (`PUT /organisations/:id/instagram/accounts/:id/assignment`
with a workspace and brand) or a Facebook Page (`PUT /organisations/:id/facebook/pages/:id/assignment`)
works on the `social_accounts` row for that account. Names are unique per platform ignoring case,
so there is at most one row:

| Situation                                                               | What happens                                                                                                                                                                    |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No row with this name or Meta ID                                        | A row is created in the brand, connected. For a Page its name is the Page's name and its profile address is the Page's link (only if that is an https address on facebook.com). |
| A hand-made row with the same name (ignoring case), in the chosen brand | It is linked. No duplicate. For a Page its profile address becomes the Page's link. Its scheduled posts, if any, are then published by the app.                                 |
| A row in another brand or workspace (hand-made, or assigned before)     | It is **moved**, if nothing refers to it. Otherwise the change is refused.                                                                                                      |
| The row is linked to a different Instagram account or Page              | Refused.                                                                                                                                                                        |
| Meta no longer returns the account                                      | Refused: it cannot publish. Refresh, or connect again with that account shared.                                                                                                 |

Moving and unassigning rules:

- **Scheduled or publishing posts block both.** The answer is 409 with a plain message that says
  how many ("@x has 2 posts scheduled or publishing. Cancel them or wait until they have been
  published before you move this account."). They would otherwise fail or go to the wrong place.
- **Any other post blocks a move, not an unassign.** A move changes the account's brand, and a post
  may only target accounts of its own brand. A draft, a failed post or a published one would end up
  pointing at an account in a different brand. The message says how many posts use it.
- **"Do not use" (unassign)** clears the link on the row. The row stays in its brand as
  "Not connected" with its posts and history. An Instagram account then cannot publish; a Facebook
  account goes back to being posted by hand. It can be assigned again, to the
  same brand or, if no post uses it, another one. It can be deleted from the workspace page.
- Each change runs in one transaction. A refusal changes nothing.

### Refresh and disconnect

- `POST /organisations/:id/instagram/refresh` reads the accounts and the Pages again with the
  stored token (the paths keep the name `instagram`). New
  accounts are added. An account Meta no longer returns gets `unavailable_since`, and the account
  assigned to it becomes "Reconnect needed". Nothing is deleted. An account that comes back is
  available and connected again. A token Meta rejects marks the login "Reconnect needed". A failure
  to reach Meta changes nothing.
- `DELETE /organisations/:id/instagram/connection` deletes the stored token and sets the login and
  its accounts to "Not connected". The list of accounts and the assignments are kept, so
  connecting again restores them. Publishing to every account on the login stops.

### Publishing

The Instagram adapter finds an account's token through `social_accounts.meta_connection_id`, as
before. Moving the connection from workspaces to the organisation did not change what it reads or
how it behaves, only the wording of its "connect it on the Meta accounts page" messages. The
Facebook adapter finds the login the same way: see "The Facebook adapter".

**Without the secret.** If `META_APP_SECRET` is missing, connecting shows "Meta app secret is not
configured", and publishing fails as `not_connected`. `GET /api/v1/health/ready` reports
`meta.configured`, a boolean only. It does not affect the readiness status. The System page shows it.

## TikTok

TikTok is connected **per account**, not per organisation (TikTok has no organisation-wide login), and
the app posts **videos** to a connected account with the Content Posting API's Direct Post. Every
other TikTok post, and every post to a TikTok account that is not connected, is by hand. Code is in
`apps/api/src/tiktok` and `apps/api/src/publishing/tiktok-provider.ts`. The owner's steps are in
[setup/tiktok-app.md](setup/tiktok-app.md); decisions 235 to 245 give the reasons and the sources.

- **Mode.** `PLATFORM_RULES.tiktok` is `either`, `linkVia: 'tiktok_login'`, `videoPublishing` and
  `videoOnly`. An account is linked when `social_accounts.tiktok_connection_id` is set (`isLinked`, and
  `accountIsAutomatic` and `variantIsAutomatic` in SQL, which also say a post with no stored video is by
  hand on a video-only platform). Disconnecting deletes the connection and the account is by hand again.
- **Tables.** `tiktok_connections` (one per account: `open_id` unique, encrypted access and refresh
  tokens, both expiry times, scopes, status and message, the creator facts last read) and
  `tiktok_oauth_states` (as `meta_oauth_states`). `publication_variants.tiktok_settings` holds what the
  person chose for the post.
- **Login.** `GET /api/v1/oauth/tiktok/start?accountId=` and `/callback` (outside the sign-in check,
  Cloudflare Access bypasses `/api/v1/oauth/*`; both check the session). The callback exchanges the code,
  reads user info and creator info (neither failing the login), stores the tokens encrypted
  (`tiktok/token-crypto.ts`) and links the account. See decisions 236 and 237.
- **Tokens.** `tiktok/access.ts` hands out a fresh access token, refreshing under five minutes before
  expiry and once more on `access_token_invalid`, one refresh at a time per account. A refused refresh
  marks the account `needs_attention` with a message; housekeeping keeps unused logins alive.
- **Provider.** `createTiktokProvider`: creator info, init (checkpoint `initialising` first), upload address and
  `publish_id` saved, chunks in order from R2, then `in_progress` while TikTok processes, then published.
  Recovery and resumption ask the status and never send again. No `remove`, no `exists`. See decision 239.
- **Settings.** The composer's TikTok section (`apps/web/src/composer/TiktokSection.tsx`) follows TikTok's
  Direct Post guidelines; its settings are saved with the variant and required to schedule (decision 241).
- **Routes.** `GET /api/v1/tiktok` (can TikTok be connected?), `GET /api/v1/accounts/:id/tiktok/creator-info`,
  `DELETE /api/v1/accounts/:id/tiktok`.
- **Tests.** "Test this account" posts a bundled private video (decision 253, "Connection tests"); deleting a post is by hand.
- **Mock.** With `MOCK_PUBLISHING` the real client and provider run against `tiktok/mock-tiktok.ts`
  (decision 244).

### TikTok through Postiz

TikTok did not approve the app's own TikTok app for public posts, so a TikTok account can instead be
linked to a TikTok channel in Postiz, whose TikTok app is approved. Code is in `apps/api/src/postiz`
and `apps/api/src/publishing/postiz-provider.ts`. The owner's steps are in
[setup/postiz.md](setup/postiz.md); decisions 308 to 312 give the reasons and the sources.

- **Config.** The Worker secret `POSTIZ_API_KEY` (optional) and the var `POSTIZ_API_URL` (Postiz's
  cloud by default). Without the key nothing about Postiz is shown, no channel can be linked and the
  provider fails a linked account's post as not connected. `postiz/config.ts` reads both.
- **Link.** `social_accounts.postiz_integration_id` (unique) and `postiz_channel_name`. A linked
  account is automatic in `isLinked`, `accountIsAutomatic` and `variantIsAutomatic`, needs no TikTok
  login, and is published through Postiz even when it also has one.
- **Client.** `postiz/client.ts`: `GET /integrations`, `POST /upload` (streamed multipart), `POST /posts`
  and `GET /posts`, with timeouts and Zod-checked replies. `postiz/messages.ts` turns each failure into
  plain words and a disposition (retry, rejected, not connected).
- **Provider.** The `tiktok` provider is a router (`createTiktokRouter`): an attempt with a Postiz
  checkpoint goes to Postiz, one with a TikTok `publishId` to the direct provider, any other by the
  account's link. `createPostizTiktokProvider` uploads, saves `creating`, creates the post (DIRECT_POST,
  public, fixed settings), saves `created` with Postiz's post ID and reports `in_progress`; later ticks
  read the post's state until `PUBLISHED` or `ERROR`. A create with no answer is `uncertain`.
- **Trends.** `POST /api/v1/variants/:id/send-to-tiktok` uploads a trend's video and creates an UPLOAD
  post, which puts a draft in the account's TikTok inbox. It stores `publication_variants.inbox_sent_at`
  and `inbox_postiz_post_id`; the Trends list returns them as `sentToInboxAt` with the channel's name.
- **Routes.** `GET /api/v1/postiz` (is the key set?), `GET /api/v1/postiz/channels` (TikTok channels
  only), `PUT` and `DELETE /api/v1/accounts/:id/postiz`.
- **Tests.** No account test for a linked account: a test video would be public.
- **Mock.** With `MOCK_PUBLISHING` the real client and provider run against `postiz/mock-postiz.ts`,
  with a mock key, so Postiz counts as set up in development and tests.

## YouTube

YouTube is connected **per channel** with its own Google login, like TikTok, and the app uploads
**videos** to a connected channel with `videos.insert` (Shorts and normal videos alike: YouTube decides
which is a Short). It can test the connection and delete the videos it uploaded. Every other YouTube
post, and every post to a channel that is not connected, is by hand. Code is in `apps/api/src/youtube`
and `apps/api/src/publishing/youtube-provider.ts`. The owner's steps are in
[setup/youtube-app.md](setup/youtube-app.md); decisions 263 to 272 give the reasons and the sources.

- **Mode.** `PLATFORM_RULES.youtube` is `either`, `linkVia: 'youtube_login'`, `videoPublishing` and
  `videoOnly`. Linked when `social_accounts.youtube_connection_id` is set (`isLinked`, `linked()` in
  SQL). A variant recorded as handled outside the app (`handled_outside`) is by hand whatever the
  account, in `variantModeOf` and in `postIsByHandForVariant`, so it is never uploaded.
- **Tables** (migration `0019_add_youtube_connections`). `youtube_connections` (one per account,
  `channel_id` unique, encrypted access and refresh tokens, access expiry, scopes, status and message)
  and `youtube_oauth_states` (hashed state, user, account, expiry). `publication_variants` gains
  `youtube_settings` (JSON) and `publish_note` (what YouTube reported, shown on the post).
- **Login.** `GET /api/v1/oauth/youtube/start?accountId=` redirects to Google with
  `access_type=offline`, `prompt=consent select_account`, the one scope `youtube.force-ssl`, and a
  state of 32 random bytes whose SHA-256 is stored (single use, ten minutes, bound to the user and the
  account). `/callback` exchanges the code, refuses a login without the scope or a refresh token, reads
  `channels.list?mine=true`, refuses no channel, refuses a channel connected to another account, encrypts
  the tokens (`youtube/token-crypto.ts`, HKDF from `YOUTUBE_CLIENT_SECRET`, row and kind bound) and links
  the account. It answers only with a redirect to `/accounts?youtube=<fixed word>`. A refused login is
  revoked at once.
- **Tokens.** `youtube/access.ts` refreshes under five minutes before expiry and once more on a 401,
  one refresh at a time per account (the refresh promise is shared inside the Durable Object). Only
  `invalid_grant` marks the account `needs_attention` with "Google no longer accepts this connection.
  Connect this account to YouTube again to post to it."; `invalid_client` says the server's client ID or
  secret is wrong and changes nothing; anything else is temporary. Housekeeping refreshes logins unused
  for 30 days. Disconnecting (`DELETE /api/v1/accounts/:id/youtube`) revokes the refresh token, then
  deletes the connection.
- **Provider.** Resumable upload streamed from R2 in chunks of 8 MiB (32 x 256 KiB), at most 16 per
  run. Checkpoints: `initialising` before the session is asked for, `session` with the session URI as soon
  as it is known and the byte count after each chunk, `finalising` before the last chunk, `uploaded` with
  the video ID as soon as YouTube names it. A restart asks the session (`Content-Range: bytes */total`)
  and carries on, or finds the finished video. A session gone before the last chunk starts again (no
  video can exist); after it, the channel's latest uploads are searched by title and start time, and if
  none matches the variant is `uncertain`. It is never uploaded twice on an unclear result. While
  YouTube processes, the variant is `in_progress` (`videos.list` `status,processingDetails`); after 30
  minutes the engine marks it `uncertain`. Once processed, `status.privacyStatus` is read back and
  written to `publish_note`, with a literal sentence when YouTube reports private against the request.
  The cover is sent with `thumbnails.set` (JPEG or PNG, up to 20 MiB); a refusal is a sentence in the
  note, never a failure. `quotaExceeded` retries after midnight Pacific time. `exists` uses
  `videos.list`; `remove` uses `videos.delete` (404 is already gone); `variantRemoval` is `api`.
- **Settings.** `youtubePostSettingsSchema` in `packages/contracts/src/youtube.ts`: title 1 to 100
  characters without `<` or `>` (default the post's internal title, else the caption's first line),
  visibility (default public), made for kids (no default, required), category (default 22, People &
  Blogs, from a short list), tags (500 characters in all, YouTube's counting), notify subscribers
  (default on; only for public). The caption is the description (5,000). The server refuses to
  schedule without them (`variantProblems`). The composer's `YoutubeSection` says whether YouTube will
  treat the video as a Short (vertical or square, up to 3 minutes).
- **Routes.** `GET /api/v1/youtube` (configured, mock), the two OAuth routes, `DELETE
/api/v1/accounts/:id/youtube`.
- **Tests.** "Test this account" uploads the bundled 4 second test video as private (not made for
  kids, subscribers not told), checks it with `videos.list`, deletes it and checks it is gone. Steps:
  Posting, On YouTube, Deleting, Gone. Ticked by default in "Test all".
- **Mock.** With `MOCK_PUBLISHING` the real client, access and provider run against
  `youtube/mock-youtube.ts`, which answers Google's and YouTube's addresses. Login codes
  (`mock-code+shorttoken`, `+refreshfails`, `+noscope`, `+norefresh`, `+nochannel`, `+twochannels`,
  `+badcode`, `@<channel>`; `/oauth/youtube/start?mockCode=`) and caption marks (`[yt-private]`,
  `[yt-processing]`, `[yt-stall]`, `[yt-fail:<reason>]`, `[yt-reject:<reason>]`, `[yt-quota]`,
  `[yt-nothumb]`) steer it; uploads can be interrupted and resumed.

## LinkedIn

LinkedIn is connected **once per organisation**, like Meta: a LinkedIn member who is a super admin of
the company page and the showcase pages logs in once, and each LinkedIn account in the app is linked to
one of the pages that login administers. The app then posts **as the page** (`urn:li:organization:N`;
showcase pages are organizations too): text, one image, several images as one multi-image post, and
videos. It can test each page and delete the posts it made. Built ahead of LinkedIn's approval: until
the Community Management API is approved and `LINKEDIN_CLIENT_ID` and `LINKEDIN_CLIENT_SECRET` are set,
nothing can be connected and every LinkedIn account stays by hand. Code is in `apps/api/src/linkedin`
and `apps/api/src/publishing/linkedin-provider.ts`. The owner's steps are in
[setup/linkedin-app.md](setup/linkedin-app.md); decisions 274 to 283 give the reasons and the sources.

- **Mode.** `PLATFORM_RULES.linkedin` is `either`, `linkVia: 'linkedin_login'`, `multiImagePublishing`
  and `videoPublishing`. Linked when `social_accounts.linkedin_connection_id` is set (`isLinked`,
  `linked()` in SQL); `platform_account_id` then holds the page's organization ID. A `handled_outside`
  variant is by hand whatever the account.
- **Tables** (migration `0020_add_linkedin_connections`). `linkedin_connections` (one per organisation:
  encrypted access token and its expiry, encrypted refresh token and its expiry when LinkedIn gave one,
  scopes, status and message, when the pages were read), `linkedin_pages` (organization ID, name, vanity
  name, company or showcase, the member's role, unavailable since; kept when LinkedIn stops listing a
  page) and `linkedin_oauth_states` (hashed state, user, organisation, expiry). `social_accounts` gains
  `linkedin_connection_id`.
- **Login.** `GET /api/v1/oauth/linkedin/start?organisationId=` (organisation owner or admin) redirects
  to `https://www.linkedin.com/oauth/v2/authorization` with the scopes `w_organization_social
r_organization_social rw_organization_admin` and a state of 32 random bytes whose SHA-256 is stored
  (single use, ten minutes). `/callback` exchanges the code (secret in the form body), refuses a login
  without the scopes (`scope_missing`) or with no page it may post to (`no_pages`), lists the pages
  (`organizationAcls?q=roleAssignee&state=APPROVED`, roles ADMINISTRATOR or CONTENT_ADMINISTRATOR, then
  `GET /rest/organizations/{id}` per page, `organizationsLookup` as a fallback), encrypts the tokens
  (`linkedin/token-crypto.ts`, HKDF from `LINKEDIN_CLIENT_SECRET`) and, on the first connection only,
  links accounts whose page address or handle is a page's vanity name. It answers only with a redirect to
  `/accounts/linkedin?linkedin=<fixed word>`. Reconnecting updates the login in place and keeps every link.
- **Tokens.** `linkedin/access.ts`. The login ends with the access token (60 days), or with the refresh
  token when LinkedIn gave one (then the access token is refreshed under seven days before its end, by the
  hourly housekeeping or before a post). An ended login, a refused refresh, an unreadable stored token or
  a 401 marks the connection and every linked account `needs_attention`; a 403 on a post marks only that
  account (the member lacks a role on that page). The accounts list and This week (`linkedinLoginEndsAt`
  on `GET /attention`) warn from seven days before the end.
- **Routes.** `GET /api/v1/organisations/:id/linkedin` (the login, the pages with the account each is
  linked to, and the LinkedIn accounts), `POST .../linkedin/refresh` (read the pages again; never links),
  `PUT .../linkedin/pages/:pageId` with `{ accountId }` or `{ accountId: null }`, `DELETE .../linkedin`
  (forget the login; every linked account back to by hand; refused while a linked account has posts
  scheduled or publishing, as is unlinking).
- **Provider.** Versioned REST (`LinkedIn-Version: 202611`, `X-Restli-Protocol-Version: 2.0.0`; one
  constant in `linkedin/client.ts`). Images are read from R2 and PUT to the `initializeUpload` address,
  each URN checkpointed (`images`); videos go in LinkedIn's 4 MiB parts from R2, at most 16 per run,
  each ETag checkpointed (`video_parts`), then `finalizeUpload` (`video_finalized`). Media still
  PROCESSING is `in_progress`; PROCESSING_FAILED is refused with LinkedIn's reason. Then `publishing` is
  checkpointed and `POST /rest/posts` sent once (`content.media` for one image or a video,
  `content.multiImage` for two to twenty images); the `x-restli-id` URN is checkpointed `created` and is
  the external post ID (address `https://www.linkedin.com/feed/update/<urn>/`). An unclear answer is
  settled by the post itself or the page's recent posts matched on the media URNs or the text, never by
  sending again. `remove` is `DELETE /rest/posts/{urn}`, `exists` is `GET /rest/posts/{urn}`;
  `variantRemoval` is `api`.
- **Pages in the app.** `/accounts/linkedin` (`LinkedinAccountsPage`): the login's state, when it ends,
  Connect or Reconnect LinkedIn, Refresh pages, Disconnect LinkedIn, and one row per page with a select
  of LinkedIn accounts. The Accounts page has "Connect LinkedIn" with Connect Meta, TikTok and YouTube; an
  unlinked LinkedIn row says "Not linked to a LinkedIn page" with Connect LinkedIn (no login yet) or Link
  a page; a linked one shows Test.
- **Tests.** "Test this account" posts the test image to the page, checks it, deletes it and checks it
  is gone. Ticked by default in "Test all".
- **Mock.** With `MOCK_PUBLISHING` the real client, access and provider run against
  `linkedin/mock-linkedin.ts`: login codes (`mock-code`, `+refresh`, `+refreshfails`, `+soon`,
  `+noscope`, `+nopages`, `+contentadmin`, `+badcode`; `/oauth/linkedin/start?mockCode=`), four pages
  (ideasquared, creatrgrid, adoptdontshopapp, wellybootgames), uploads with ETags, processing, posts,
  `[li-reject]` and `[li-lost]` in the text, and deletion.

## Images

### Several images: what each adapter sends

- **Facebook** (two or more images): each image is uploaded unpublished (`POST /<page>/photos`,
  `url`, `published=false`), the photo IDs saved after each (`photos`, `mediaKey`, stage
  `uploading`), then checkpoint `publishing` and one `POST /<page>/feed` with the message and
  `attached_media[n]={"media_fbid":"<id>"}`. A retry keeps the uploaded photos (`keepCheckpoint`,
  stage `uploaded` or `uploading`) and reuses those Facebook still has. An unclear feed call is
  settled by `published_posts`, never by posting again. `remove` deletes the post, then each
  recorded photo (`PostReference.checkpoint`), ignoring failures.
- **Discord**: one message, one embed with an `image` for each image (at most 10), no `url` on the
  embeds, `allowed_mentions` empty. An unclear result is `uncertain`, as before.
- **The stand-in** records the image addresses it was sent (`published[].imageUrls`).
- The test helpers `FakeMeta.onCarouselPublishing`, `FakeMeta.onMultiPhotoPost` and
  `FakeDiscord.embedImages` script these flows.

- The web app converts any chosen image to JPEG before upload. The composer's upload accepts JPEG
  only, up to 8 MB, and checks the bytes itself instead of trusting the declared type. The import
  API's upload also takes PNG and converts it on the server: see "Import API".
- Images are stored in R2 under random names. The original name is kept only for display.
- The Worker serves them at `/media/<key>` with no sign-in, because a social platform has to be able
  to fetch them. The names cannot be guessed, but anyone with an address can open the image, so
  nothing private belongs there.
- **Clean-up** runs on every wake-up of the scheduler:
  - an upload not used by any post is removed after 24 hours;
  - a post's image is removed 30 days after the last account it was going to has published (a
    deleted variant counts as published, from the time it was published);
  - the image of a post that has been deleted is no longer used by any post, so the first rule
    removes it.

  After that the post has no image in the app. The platform keeps its own copy.

## Video

A video can be uploaded, checked, stored, attached to a post (see "A video of a post"), played back, and
published as an Instagram reel, a Facebook Page reel, or a Discord attachment or link. What is still
open is in `docs/video-wiring-notes.md`.

### Storage and upload protocol

- A video is a `media_assets` row with `kind = 'video'` (images have `kind = 'image'`), plus
  `duration_ms`, `video_codec`, `has_audio`, `fast_start` and an optional `cover_media_asset_id`
  (an image of the same workspace). `file_size`, `mime_type`, `width` and `height` are the columns
  images already use; `width` and `height` are the size as shown, after rotation. Two more columns come
  from the file's sample tables: `audio_codec` (the sound track's sample entry, `mp4a` is AAC) and
  `frame_rate` (average frames per second, null when it could not be worked out). Migration
  `0011_add_video_to_posts.sql` is additive; it is the only migration of this release.
- The file is an R2 object `<workspace id>/<uuid>.mp4` (or `.mov`), served at `/media/<key>`.
- A video is sent in **parts of exactly 8 MiB** (the last may be shorter) to the Worker, which streams
  each part into an R2 **multipart upload** (`createMultipartUpload`, `uploadPart`, `complete`,
  `abort`). The part body goes through a `FixedLengthStream`, because R2 needs a stream of known
  length, so a part is never read into memory. R2 needs equal parts of at least 5 MiB, and the part size
  is far below every Cloudflare plan's request body limit (100 MB Free and Pro, 200 MB Business). The
  plan of the zone is not known (UNVERIFIED); 8 MiB works on all.
- State lives in two tables: `media_uploads` (one row per upload: workspace, file name, size, type,
  declared SHA-256, R2's upload id, state `uploading` / `completing` / `completed`) and
  `media_upload_parts` (part number, ETag and size; sending a part again replaces its row).
- Routes for signed-in people, same access rules as image upload (a workspace manager; a stranger gets
  404, a viewer 403), in `media/video-routes.ts`:
  `POST /workspaces/:id/media/video-uploads` (start), `GET .../video-uploads/:uploadId` (status, to
  resume after a reload), `PUT .../video-uploads/:uploadId/parts/:n`, `POST .../:uploadId/complete`,
  `DELETE .../:uploadId` (cancel), and `PUT /workspaces/:id/media/:mediaId/cover`.
- The import API has the same set under `/api/v1/import/media/video/...` (`import/video-routes.ts`,
  mounted before the other import routes, with the same key check on its own paths). See
  `docs/IMPORT-API.md`, section 12.
- The shared logic is `media/video-uploads.ts`. `media/video-storage.ts` is the R2 wrapper
  (`VideoStorage`), and `media/mp4.ts` the reader.

### Limits

500 MiB per file, 63 parts, MP4 or QuickTime (`.mov`). H.264 in an MP4 is recommended. WebM is not
accepted: the reader understands the MP4 family only, and Instagram and Facebook want MP4 or MOV.
Ten unfinished uploads per workspace. A part with a wrong length, or without a `Content-Length`, is
refused.

### Checking a file

On `complete` the parts are joined, then the object is checked **by range reads only**
(`media/mp4.ts`, pure TypeScript, no dependencies). Top-level boxes are walked by reading 16-byte
headers, so `moov` is found whether it is at the start or the end, and only `moov` is read whole (at
most 32 MiB). It reads `mvhd` (duration), each `trak`'s `tkhd` (size and the rotation matrix),
`mdhd`, `hdlr` (video or sound) and the first `stsd` entry (the codec). A file is refused, with a
literal message, if it is not a video, is cut short, has no index, is fragmented, has an unreadable
index, or has no video track. The file is then deleted and the upload forgotten.
When the SHA-256 was declared, the stored object is streamed once through `node:crypto` and compared
(it cannot be hashed while it arrives, because the parts are separate requests and a Worker keeps no
hash state between them). A mismatch deletes the file. The same bytes in the same workspace are one
video: a repeated start returns the stored video and no byte needs sending.
Things that will probably stop a platform accepting the file (index at the end, codec, length under
3 s or over 90 s, a wide picture, under 540 x 960, over 300 MB) are returned as `warnings`, computed
from the stored columns. They do not stop the upload.

### Serving

`/media/<key>.mp4` goes through `media/serve-video.ts`: `GET` and `HEAD`, `Content-Type` from the
object, `Content-Length`, `Accept-Ranges: bytes`, the same long cache header as images, `ETag`, `304`
for `If-None-Match`, a single range as `206` with `Content-Range`, `416` with `Content-Range: bytes
*/<size>` for an unsatisfiable range, and the whole file for a range it does not take (several
ranges, another unit, `If-Range` that does not match). The object is streamed from R2. Image
responses are unchanged. `publicMedia` gives a video the same full https address as an image: the key
pattern in `media/storage.ts` accepts `.mp4` and `.mov`.

### Clean-up

- `cleanUpVideoUploads` (called from the scheduler's housekeeping, after `cleanUpMedia`) aborts an
  upload whose last activity was over 24 hours ago, deletes its joined file if it stopped while
  finishing, and forgets finished upload records after 24 hours.
- A finished video that no post uses is removed by `cleanUpMedia`, **with the same query as images**:
  no `post_media` row names it (as an image, a video or a cover) and it is over 24 hours old. A cover is
  an image that is not a post's image, so `cleanUpMedia` also leaves an image alone while a video names
  it as its own cover. The 30-day rule (30 days after the last account of a finished post published)
  removes the post's video and cover together, unless another post that is not finished uses them or
  another video still names the image as its cover. An attached video or cover is never deleted early;
  abandoned multipart uploads are aborted by `cleanUpVideoUploads`, as above.

### Meta reels

`publishing/meta-video.ts` holds `publishInstagramReel`, `publishFacebookReel`, `recover...`,
`...ReelExists` and `remove...` as plain functions, which the Instagram and Facebook providers call
(`publishReel` in each). They take the Graph client, a token, the public video address from the
engine's public-media helper (`https://.../media/<key>.mp4`), the caption, the cover address (Instagram
only) and the usual `checkpoint` and `saveCheckpoint`, and return the providers' outcomes plus
`in_progress` (see "A reel the platform is still processing"). Errors are mapped with
`classifyGraphError`; a `not_connected` outcome makes the provider run the same side effect as for an
image (mark the login, or only this Facebook account, as needing attention). The rules are the image
providers': a checkpoint before each step that can make the post public, an unclear publish settled by
asking the platform, `uncertain` only when it cannot be asked.

Instagram: container with `media_type=REELS`, poll `status_code`, `media_publish`. Facebook:
`video_reels` `start`, the `file_url` header on `rupload.facebook.com`, `finish` with
`video_state=PUBLISHED`, poll the video's `status`. Every checkpoint has `kind: reel`; that is how the
provider's `recover`, `exists` and `remove` know that a stored external ID is a reel's. Instagram reels
cannot be deleted from here (no `instagram_manage_contents`); a Facebook reel is deleted with
`DELETE /<video-id>` (UNVERIFIED). The mock provider records the video and cover addresses
(`published[].videoUrl`, `coverUrl`) and, for a video post whose caption contains `[processing]`, first
answers `in_progress`. Research and unverified points are in `docs/setup/meta-app.md`, "Video reels".

### Discord

A video under 20 MiB is attached to the message (`DiscordClient.executeWithFile`): the form
(`payload_json` and `files[0]`) is written around the stored file's own stream, with a body of known
length (`FixedLengthStream`), so the file is never in memory. At 20 MiB or more the message holds the
public address of the video and the cover as its picture. Both are one request, with
`allowed_mentions` empty, the checkpoint saved first and a lost answer `uncertain` (never retried).

### Web

`VideoUpload` (`apps/web/src/components/VideoUpload.tsx`) is mounted in the composer's media section
(`composer/MediaSection.tsx`), as the alternative to the image list. It checks the file in the browser (type, size, and length and shape through a `<video>` element), sends
parts one at a time with progress, retries a failed part three times with a growing wait, pauses and
resumes, remembers the upload in `localStorage` so choosing the same file after a reload sends only
the missing parts, cancels, plays the stored file with the native player (which seeks through the
range support above), and picks a cover through the existing image upload. The Content Security Policy
in `apps/web/public/_headers` gained `media-src 'self' blob:` (the `blob:` is for the length check).

`MediaSection` has the choice "Images" or "Video". Changing it when the other kind holds something asks
first ("... removes the 2 images from this post. Remove them?") and, once confirmed, clears the other
kind; with nothing in the way it changes at once. In video mode it shows the stored video with the native
player, its length, size and shape, the cover picker, which accounts post the video (as a reel, as a Page
reel, attached or as a link on Discord) and which are by hand, each account's problems with the fix, and
the notes. The form cannot be saved while a video is being sent. The save request carries
`videoAssetId` and the cover's id, and no image ids.

A post with a video shows "Video, 0:32" and its cover (or a plain placeholder, never a player) on the
posts list, the approval card, the calendar boxes ("Video"), This week ("Video") and Ready to post, where
the by-hand accounts get **Download video** and **Download cover image** (`components/VideoDownloads.tsx`)
and a player in the details that loads nothing until it is used. The post page offers the same downloads
when any account is by hand. `public/robots.txt` allows Meta's fetcher to read `/media/` and nothing else.

## Web app: navigation and layout

The web app is React with react-router. Everything below is in `apps/web/src`.

**Shell.** `components/Shell.tsx` draws a skip link, a sticky 56px top bar and the page. The top bar holds the mark and "Social Publisher" as one link to `/`, the venture switcher, the search button, the "New post" link (hidden on `/posts/new` and `/posts/:postId`, where the composer's own Save is the one signal-coloured button, and on the one-at-a-time view of `/needs-approval`, where Approve is) and the user menu (who is signed in, the theme choice, a link to System, Sign out). From 64rem wide the sections are a sidebar (Inbox, Needs approval, Ready to post, Trends, Calendar, Campaigns, Drafts, Posts, Accounts, Ventures). Below that they are a bottom tab bar (Inbox, Ready to post, Trends, Calendar, More); "More" opens a sheet with every section and System. Only one `Main` navigation is rendered at a time (`useMediaQuery`). After moving to another page focus moves to `<main>`, unless the address has a hash.

**Routes.** All inside the shell, after sign-in.

| Address                                                                                    | Page                                                                                                                                 |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `/`                                                                                        | Inbox: To approve (by campaign, with Approve all), Needs you, the week                                                               |
| `/calendar`, `?ventures=<id>,<id>`                                                         | Calendar of all ventures, some of them, or one with a brand filter; full width and window height                                     |
| `/posts`, `?filter=`                                                                       | Posts list (`GET /posts`)                                                                                                            |
| `/posts/new`, `/posts/:postId`                                                             | Composer. The venture is the chosen one, the only one, one picked first, or the post's own                                           |
| `/drafts`                                                                                  | Drafts the weekly task wrote, by state (`GET /drafts`), with Edit, Reject, Reopen, Build again and Delete                            |
| `/needs-approval`, `?post=`, `?view=list`, `?state=rejected`                               | One post at a time (opening at `post`), or the list by week and day, or the rejected posts. See "Needs approval"                     |
| `/ready-to-post`                                                                           | As before, filtered by the chosen venture                                                                                            |
| `/campaigns`, `/campaigns/:campaignId`                                                     | Campaigns grouped by venture; one campaign                                                                                           |
| `/accounts`, `?state=`, `?platform=`, `?status=needs_attention`, `?account=<id>`, `?add=1` | All accounts (`GET /accounts`) grouped by venture; the one place accounts are managed: Manage opens an account's panel under its row |
| `/accounts/meta`, `/accounts/add`                                                          | Instagram and Facebook connection; add accounts from a list                                                                          |
| `/ventures`, `/ventures/:workspaceId`, `/ventures/:workspaceId/schedule`                   | Ventures; one venture's settings and brands with a count of accounts; schedule settings                                              |
| `/system`                                                                                  | System status                                                                                                                        |

Old addresses redirect with `replace` and keep the query string and hash: `/workspaces` to `/ventures`; `/workspaces/:id` to `/ventures/:id`; `/workspaces/:id/calendar|posts|posts/new|campaigns` to `/calendar|/posts|/posts/new|/campaigns` with `?venture=:id`; `/workspaces/:id/posts/:postId` to `/posts/:postId`; `/workspaces/:id/campaigns/:campaignId` to `/campaigns/:campaignId`; `/workspaces/:id/schedule` to `/ventures/:id/schedule`; `/meta-accounts` and `/instagram-accounts` to `/accounts/meta` (the `meta` result parameter survives); `/add-accounts` to `/accounts/add`.

**Venture filter.** `VentureProvider` (`venture.tsx`) reads `listWorkspaces` once and exposes `useVenture()`. The choice is in `sessionStorage` (`sp-venture`). `?venture=<id>` or `?venture=all` wins and is then removed with `replace`; an unknown id means "All ventures". Pages render only once the list is read, so they never ask for the wrong venture first. A filtered page says "Showing <venture> only." with a "Show all ventures" button, except the calendar, whose venture chips say it. Pages that need one venture's data (`useWorkspace()`) get it from `WorkspaceProvider`, resolved from the address, the post or the campaign.

**Attention.** `AttentionProvider` (`attention.tsx`) reads `GET /attention?workspaceId=` after the ventures are known, every 60 seconds, when the venture changes and on `refresh()`. A failed read keeps the last answer. It feeds the counts in the navigation and the "Needs you" list on the Inbox. It also reads `GET /drafts` on the same schedule and counts the drafts in `failed` and in `queued` or `building` for the chosen venture (`GET /attention` has no draft count); a failed draft read leaves the other numbers alone. The Drafts menu entry shows the sum, and This week shows a "Drafts" section with the two numbers, only when one of them is above 0.

**Accounts page.** `pages/AccountsPage.tsx` holds the summary line, the filters, the "Add an account" form and one open panel. The list is `components/AccountsList.tsx`: one `<section>` per venture with an `<h2>` ("CreatrGrid — 5 accounts, 1 needs you") and one table inside it named by that heading (columns Account, How it posts, Status, Last tested, Actions; brand shown only when the venture has several brands). What each row says is worked out in `accountsView.ts` from the list `GET /accounts` already returns, with no extra request or API field: `describeAccount` gives the state, the literal reason and the one next step (Reconnect Meta, Connect Meta, Link a Page, Connect TikTok, Reconnect TikTok, Add webhook, Replace webhook, Delete test post, Test, Test again), `lastTestedShort` the compact "Last tested" ("Passed, 15 Dec"; the sentence stays in the panel), `groupByVenture` the groups. Accounts that need the person sort first in their venture, then Instagram, Facebook, TikTok, YouTube, X, LinkedIn, Discord. Filters live in the address: `?state=needs_you|app|hand` (buttons), `?platform=` (select), and the older `?status=needs_attention` (connections that need redoing only, used by links from other pages). Under 40rem of list width (a container query, not the window) each row becomes a block; the table keeps `role` attributes so it is still one table to a screen reader. Nothing scrolls sideways. The open account is `?account=<id>`. `components/AccountControls.tsx` holds the panel (`AccountPanel`), the add form (venture, then brand, never defaulted when a venture has several) and the connection chips. The panel is a native modal `<dialog>` (`showModal`, `aria-modal`, named by its `<h2>`): a side panel over the right of the page on wide screens (34rem), the whole screen under 40rem. It never sits in the table, so opening it moves no row and does not scroll the page. Focus goes to its title; Tab stays inside it; Close, Escape or a click on the backdrop closes it and focus returns to the row's Manage button (`aria-haspopup="dialog"`, `aria-expanded`). Its parts are always in this order, each under a short `<h3>`, and a part that does not apply is left out: **Status** (the row's chip and reason from `describeAccount`, "You post it yourself from Ready to post" when by hand, and the row's one next step as the panel's only filled button: Connect or Reconnect Meta, TikTok, YouTube or LinkedIn, Link a Page, Link a page, Add webhook, Replace webhook, Delete test post; Test is not repeated there), **Connection** (only for platforms with one: the Meta login and its expiry with a link to the Instagram and Facebook connection page; `TiktokControls`, `YoutubeControls` with who it is connected as and quiet Reconnect and Disconnect; `LinkedinControls` with the linked page and the login's end; `DiscordWebhookControls` with the webhook, quiet Replace and Remove, and its form), **Test** (only when the app posts: "Last tested" in one line and "Test this account"; the test confirmation opens inside the panel, through a portal from `AccountTests`), **Details** (name, display name, brand, venture, profile address with Edit), then **Delete account** as a quiet red link with its confirmation. Longer help is behind a closed "How this works" (`components/HowThisWorks.tsx`). TikTok and YouTube Connect is not offered when the server is not set up for them. "Delete test post" in the panel closes it and moves to the test results; "Add webhook" or "Replace webhook" on a row opens the panel with the webhook form open. An account that the venture filter or the status filter hides is still shown in its panel, with a note naming its venture when that differs; the page then reads `GET /accounts` once more without a venture to find it. `/ventures/:id#account-<id>` redirects to `/accounts?account=<id>` (`OldAccountAddress` in `redirects.tsx`).

**Search.** `components/SearchDialog.tsx` is a native `<dialog>` with a combobox and a listbox in groups Pages, Posts, Campaigns and Accounts. Pages are matched in the browser. The rest come from `GET /search?q=` after 2 characters and 200ms, aborting the earlier request. It is never narrowed by the venture switcher.

**Themes and fonts.** `styles/tokens.css` holds the ideaSquared Design System tokens as `light-dark()` pairs; `color-scheme: light dark` follows the device and `data-theme="light|dark"` on `<html>` overrides it. `public/theme.js`, loaded in `<head>` without `defer`, applies the stored choice before the first paint, so the Content Security Policy needs no inline script. Fraunces, Inter Tight and JetBrains Mono are bundled from `src/assets/fonts` and served from the app's own origin (`font-src 'self'`).

**Contrast.** Measured with the WCAG relative-luminance formula from the token values, both themes. Text needs 4.5:1; control borders, focus rings and markers need 3:1. No Design System value needed changing; the primary button's hover keeps navy text on signal-600 instead of the Design System's white.

| Pair                                                  | Light | Dark  | Minimum |
| ----------------------------------------------------- | ----- | ----- | ------- |
| body text --fg-body on --bg                           | 13.26 | 11.96 | 4.5     |
| body text --fg-body on --bg-raised                    | 14.33 | 10.75 | 4.5     |
| headings --fg on --bg                                 | 17.19 | 16.54 | 4.5     |
| --fg on --bg-raised                                   | 18.59 | 14.87 | 4.5     |
| --fg on --bg-sunken                                   | 15.75 | 17.47 | 4.5     |
| --fg-muted on --bg                                    | 6.67  | 6.86  | 4.5     |
| --fg-muted on --bg-raised                             | 7.21  | 6.17  | 4.5     |
| --fg-muted on --bg-sunken                             | 6.11  | 7.25  | 4.5     |
| --fg-subtle on --bg                                   | 4.99  | 5.06  | 4.5     |
| --fg-subtle on --bg-raised                            | 5.40  | 4.55  | 4.5     |
| --fg-subtle on --bg-sunken                            | 4.57  | 5.35  | 4.5     |
| --fg-body on --bg-sunken                              | 12.14 | 12.64 | 4.5     |
| link --link on --bg                                   | 16.54 | 16.54 | 4.5     |
| link --link on --bg-raised                            | 17.88 | 14.87 | 4.5     |
| link hover --link-hover on --bg                       | 4.97  | 9.01  | 4.5     |
| link hover on --bg-raised                             | 5.37  | 8.10  | 4.5     |
| --danger (error text) on --bg                         | 4.95  | 5.08  | 4.5     |
| --danger on --danger-bg (banner)                      | 4.56  | 4.56  | 4.5     |
| --danger on --bg-raised                               | 5.35  | 4.56  | 4.5     |
| --fg on --danger-bg (confirm box)                     | 15.85 | 14.87 | 4.5     |
| primary: --accent-fg on --accent (rest)               | 7.23  | 7.23  | 4.5     |
| primary hover: --accent-fg on signal-600              | 5.02  | 5.02  | 4.5     |
| secondary: --btn-secondary-fg on bg (rest)            | 17.88 | 17.19 | 4.5     |
| secondary hover                                       | 16.08 | 15.75 | 4.5     |
| danger filled: --danger-solid-fg on --danger          | 5.35  | 5.08  | 4.5     |
| ghost: --fg on --bg-raised (hover)                    | 18.59 | 14.87 | 4.5     |
| ghost text --fg on --bg                               | 17.19 | 16.54 | 4.5     |
| danger ghost: --danger on --bg                        | 4.95  | 5.08  | 4.5     |
| danger ghost hover: --danger on --danger-bg           | 4.56  | 4.56  | 4.5     |
| count badge: --accent-fg on --accent                  | 7.23  | 7.23  | 4.5     |
| nav active: --fg on --nav-active over --bg            | 14.62 | 12.57 | 4.5     |
| nav hover: --fg on --nav-hover over --bg              | 15.55 | 14.21 | 4.5     |
| nav active over --bg-raised (sheet)                   | 15.78 | 11.05 | 4.5     |
| checked option: --fg on --nav-active over --bg-raised | 15.78 | 11.05 | 4.5     |
| kbd hint --fg-muted on --bg-raised                    | 7.21  | 6.17  | 4.5     |
| today mark: --fg on --accent-soft                     | 17.08 | 7.04  | 4.5     |
| status draft: fg on its bg                            | 6.11  | 7.25  | 4.5     |
| status scheduled: fg on its bg                        | 4.71  | 4.57  | 4.5     |
| status ready: fg on its bg                            | 4.92  | 5.97  | 4.5     |
| status published: fg on its bg                        | 4.78  | 5.35  | 4.5     |
| status failed: fg on its bg                           | 4.56  | 4.56  | 4.5     |
| status publishing: fg on its bg                       | 4.92  | 5.97  | 4.5     |
| status approval: fg on its bg                         | 4.92  | 5.97  | 4.5     |
| status cancelled                                      | 6.11  | 7.25  | 4.5     |
| status deleted                                        | 6.11  | 7.25  | 4.5     |
| chip border draft: fg on --bg                         | 6.67  | 6.86  | 3       |
| chip border draft: fg on --bg-raised                  | 7.21  | 6.17  | 3       |
| chip border scheduled: fg on --bg                     | 4.96  | 5.08  | 3       |
| chip border scheduled: fg on --bg-raised              | 5.37  | 4.57  | 3       |
| chip border ready: fg on --bg                         | 4.95  | 7.23  | 3       |
| chip border ready: fg on --bg-raised                  | 5.35  | 6.50  | 3       |
| chip border published: fg on --bg                     | 4.97  | 5.95  | 3       |
| chip border published: fg on --bg-raised              | 5.37  | 5.35  | 3       |
| chip border failed: fg on --bg                        | 4.95  | 5.08  | 3       |
| chip border failed: fg on --bg-raised                 | 5.35  | 4.56  | 3       |
| calendar entry text --fg on scheduled bg              | 16.31 | 14.87 | 4.5     |
| calendar entry text --fg on ready bg                  | 17.08 | 13.64 | 4.5     |
| calendar entry text --fg on failed bg                 | 15.85 | 14.87 | 4.5     |
| calendar entry text --fg on published bg              | 16.55 | 14.87 | 4.5     |
| calendar entry text --fg on draft bg                  | 15.75 | 17.47 | 4.5     |
| calendar entry --fg-muted on scheduled bg             | 6.33  | 6.17  | 4.5     |
| calendar entry --fg-muted on ready bg                 | 6.63  | 5.66  | 4.5     |
| calendar entry --fg-muted on failed bg                | 6.15  | 6.17  | 4.5     |
| calendar entry --fg-muted on published bg             | 6.42  | 6.17  | 4.5     |
| calendar entry --fg-muted on draft bg                 | 6.11  | 7.25  | 4.5     |
| platform chip --fg-body on --bg-sunken                | 12.14 | 12.64 | 4.5     |
| focus ring on --bg                                    | 3.34  | 7.23  | 3       |
| focus ring on --bg-raised                             | 3.61  | 6.50  | 3       |
| focus ring on --bg-sunken                             | 3.06  | 7.64  | 3       |
| control border --line-strong on --bg                  | 3.37  | 3.39  | 3       |
| control border on --bg-raised                         | 3.64  | 3.05  | 3       |
| control border on --bg-sunken                         | 3.08  | 3.58  | 3       |
| today/selected outline --accent-line on --bg-raised   | 3.56  | 6.50  | 3       |
| --accent-line on --bg                                 | 3.29  | 7.23  | 3       |
| danger border --danger on --bg-raised                 | 5.35  | 4.56  | 3       |
| login (dark only): eyebrow signal-400 on --bg-raised  | 1.98  | 8.10  | 4.5     |
| login (dark only): --fg-body on --bg-raised           | 14.33 | 10.75 | 4.5     |

### Venture colours

Measured with the WCAG formula. Stripe: `color-mix` of the colour with 25% black on light and 30%
white on dark. Tint: 12% of the colour on white (light), 18% on navy-800 (dark). Swatches are the
colour itself with a 1px edge in the text colour.

| Venture (colour)          | Stripe on box, light | Stripe on tint, light | Stripe on box, dark | Stripe on tint, dark | --fg on tint, light / dark | --fg-muted on tint, light / dark |
| ------------------------- | -------------------- | --------------------- | ------------------- | -------------------- | -------------------------- | -------------------------------- |
| ideaSquared `#e8911a`     | 4.20                 | 3.79                  | 8.58                | 6.47                 | 16.78 / 11.21              | 6.51 / 4.65                      |
| AdoptDontShop `#dc1a45`   | 7.64                 | 6.32                  | 4.85                | 4.44                 | 15.38 / 13.63              | 5.97 / 5.66                      |
| CreatrGrid `#7c3aed`      | 8.51                 | 7.10                  | 4.89                | 4.28                 | 15.51 / 13.01              | 6.02 / 5.40                      |
| Wellyboot Games `#2f7d32` | 7.78                 | 6.61                  | 5.51                | 4.66                 | 15.80 / 12.58              | 6.13 / 5.22                      |

The fallback palette (`#0f766e`, `#1d4ed8`, `#b45309`, `#be185d`, `#0369a1`, `#4d7c0f`) keeps
the stripe at 3.95:1 or more on its tint and text above 4.5:1. Status words in a box sit on the
raised surface, not the tint, so the status table above still applies.

### Calendar and Posts list

- `components/Calendar.tsx` groups each day's entries with `groupEntriesByPost` (`thisWeek.ts`) and
  draws each row with `PostBox` (`components/PostBox.tsx`), which This week's status words share
  through `RowStatus`. `PostBox` sets `--venture` to the venture's colour; `calendar.css` draws
  the stripe and tint from it. Every box's link names the venture; the month grid writes its
  letters (`ventureInitials`), the week view and phone list its name when several are shown.
- Venture chips (`pages/CalendarPages.tsx`): "All ventures" and one toggle button
  (`aria-pressed`) per venture, with its swatch, shown when the user can see more than one.
  The choice is in `?ventures=`. With none, the top-bar switcher decides. Choosing chips also
  sets the top bar (one chip: that venture; several: "All ventures"); choosing in the top bar
  removes `?ventures=` (`setVentureId` in `venture.tsx`; the calendar uses `followVentureId`,
  which leaves the address alone). One venture is that venture's calendar; several are the
  organisation calendar narrowed in the browser. See decision 291.
- Full screen: on the calendar `main` has no maximum width and is at least the window's height.
  In the month view the grid takes the rest of the height: `useMonthFit` measures it, shares it
  between the weeks and works out how many one-line posts (`PostBox compact`) fit in a day
  (`fitMonthCells`; the heights are fixed in `.calendar-fill` and must match). A day with more
  shows as many as fit and "N more", a link to that week. With nothing to measure (tests) a day
  shows four. Below 26rem of grid height the page scrolls instead of squashing the rows.
- The venture switcher draws the chosen venture's swatch inside the select. The Ventures page
  (`components/VentureColourForm.tsx`) shows each venture's colour and hex; an organisation owner
  or admin gets a colour input and "Save colour".
- Below 40rem (`useMediaQuery`) the calendar draws `Agenda`, a list of days, instead of the month
  grid. The week view is always `Agenda`; its seven columns come from container queries.
- `pages/PostsPage.tsx` loads posts by venture and "Show" filter only. Search (`q`), Platform,
  Brand, Campaign and Approval are applied in the browser by `filterPosts` and kept in the address.

## Web app: composer, post page and Ready to post

The composer and the post page are one route (`/posts/new` and `/posts/:postId`). Its logic is in
`apps/web/src/composer/`: `model.ts` holds the pure functions (the shared caption and time, the
overrides, the caption counts, the label of the main button and the request for each account),
`summary.ts` the sentence about a whole post, and the components `ComposerForm`, `AccountPicker`,
`ImageStep`, `SharedCaption`, `SharedTime`, `AccountOverrides`, `ErrorSummary`, `StatusSection` and
`DeleteSection`. `pages/PostComposerPage.tsx` keeps the routes.

### Shared caption and time

A request has one entry for each account, each with its own caption and time (`SavePostRequest`
did not change). The form holds one caption, one time and, for an account that needs it, an
override of either. `buildVariantInputs` copies the shared values into the accounts without an
override and checks each time in the venture's time zone as before. An account that is publishing,
published or deleted is sent back exactly as the server holds it. When a post is opened,
`deriveShared` takes the value most of the changeable accounts have (a tie goes to the first
account's) and `overridesFor` makes an override of whatever differs, so saving without a change
sends what the post loaded with. The main button's label comes from `mainAction`: "Save draft",
"Schedule for N accounts", "Save" with a line when some have a time and some do not, or "Save for
approval" for a held post. A caption over a platform's limit is shown under the caption and at
the account. Only the server refuses it, as before (`cannot_schedule`).

A refused save puts each message at its field, summarises all of them at the top (the summary
takes focus and each link moves focus to its field) and opens "Change the caption or time for one
account" when an account has an override, a caption over its limit or an error. The recommended
times (decisions 144 to 153) sit in the "When" step. Choosing one sets the shared time when every
changeable account was offered it, and that account's own time otherwise.

### Post page

From the top: the title, one line about the venture, brand, campaign and code, the result banner,
"Status" (one sentence, the time zone once, a row for each account with its controls,
"Cancel all scheduled" with two or more scheduled accounts), "Edit" (the form) and "Delete". The
result banner (`ResultBanner`) follows every action: `role="status"` or `role="alert"`, a row for
each account where several were involved, Dismiss, and focus on it. A new post goes to its own
page, which shows the banner. "Cancel all scheduled" asks once, then sends the existing
`POST /variants/:id/cancel` for each scheduled account in turn and reports each.

"Delete" lists up to three levels: from one account, from chosen accounts (two or more published
accounts) and the whole post (the typed `DELETE` when `needsTypedDeleteConfirmation` says so).
Their requests and confirmations are the ones in "Deleting published posts".

### Ready to post

One row for each account of a post, oldest first, with the platform filter. Each row has Copy
caption, Open <platform>, Download image (or, for a video, Download video and Download cover image) and
Mark as posted, and a Details disclosure with the full caption, the image or the video (a player with
controls that loads nothing until it is used), the post address field and, read with `GET /posts/:id` when Details is first
opened, the check notes and the link. An overdue row says "Overdue by N days" or hours
(`overdueText`). After Mark as posted the row leaves the list, a banner says what was marked and
lists everything marked in the visit with Undo (`POST /variants/:id/undo-posted`), the counts
refresh, and focus moves to the next row's first button (or to the banner when none is left).

### Trends

A trend post (TikTok or Reels trend, such as "I'm only staying for one drink") needs the platform's
own trending sound, which only the TikTok or Instagram app can add: no API attaches one. So a trend
is never approved, scheduled or published by the app. Someone downloads it from `/trends`
(`pages/TrendsPage.tsx`), adds the sound in the app, uploads it there and marks each account as
posted.

- **Model.** `posts.kind` (`standard` or `trend`, default `standard`), `posts.trend_sound` (text, a
  name or a link) and `posts.trend_use_by` (`YYYY-MM-DD`), migration `0022_add_trend_posts`
  (additive; no data is changed, the owner switches posts himself).
- **Kept away from the engine.** `variantModeOf` (new last argument `trend`) and its SQL twin
  `postIsByHandForVariant` say `manual` for every variant of a trend post, so `variantIsAutomatic`
  never includes one: it is never due (`findDueVariantIds`), never claimed (`publishVariant`) and
  never missed (`failMissedVariants`). The app never gives one a time: `savePostIn` ignores the times
  sent for a trend and writes its accounts as drafts with no scheduled or planned time. Should a row
  get a time anyway, `markManualVariantsReady` leaves trend posts out (so it never reaches Ready to
  post) and `releaseTrendVariants`, the first step of `runTick` after recovery, puts any scheduled
  or ready variant of a trend back to a draft with no time. `publishNow` refuses a trend
  (`TREND_NOT_PUBLISHED`) and `publishPostNow` skips every account of one. `trends.test.ts` proves
  it with corrupted rows, as `import-handled.test.ts` does for handled accounts.
- **Approval.** A trend is always `not_needed`: `savePostIn` ignores `holdForApproval` for one,
  `approvePost` refuses anything not awaiting approval, and `listApprovals` also leaves trends out.
- **Posted.** The by-hand "marked as posted" record: `POST /variants/:id/mark-posted` accepts a
  trend's `draft` variant (it has no time, so it is never `ready_to_post`), with the optional
  address checked as for Ready to post, and sets `published` with no `external_post_id`.
  `undo-posted` returns it to a `draft` with no time (also for an account recorded as handled
  outside the app); the post stays a trend that needs no approval.
- **Where it shows.** Only on Trends, plus the Posts list (with a "Trend" tag) and search. Ready to
  post (`listReadyToPost`), the Calendar and Needs approval leave trends out. "Needs you" and the
  attention counts are unchanged; `AttentionCountsDto.openTrends` (trend posts not posted on every
  account, `countOpenTrends`) is only the number beside Trends in the navigation.
- **The list.** `GET /trends?workspaceId=` (`trends/service.ts`) answers every trend post in scope
  (at most 300, ids read with `inList`) with its video and cover or images (the same download
  addresses as Ready to post, `loadDownloads`), each account's own caption and whether it is
  posted. `pastUseBy` is worked out in each venture's own zone. The order (`sortTrends` in the
  contracts) is open trends newest first, then open ones past their use-by date, then done ones.
  A post is done when it has accounts and every one is posted (or marked deleted).
- **The page.** One card per trend: title (a link to the post), venture and brand, the player and
  Download video and cover (or the images, and Download all as a zip for several), the sound shown
  large (a link when it is an address, `trendSoundLink`), "Use by <date>" or "Past its use-by date
  (<date>)", check notes, and one box per account with its caption, Copy caption, Open <platform>,
  the optional post address and Mark as posted (or, once posted, the time, a link to the post and
  Undo). "Show" chooses To post (with a collapsed Done section under it) or Done. The venture is the
  top-bar switcher. No button on the page is signal-coloured.
- **Switching.** The composer has a Trend switch (`composer/TrendSection.tsx`) with the sound and
  use-by fields. On a saved post it asks first (`MAKE_TREND_CONFIRMATION`: "This post leaves the
  approval queue and the schedule. Someone posts it by hand from Trends.") and saves at once. For a
  trend the composer hides the shared time, the own times, the approval box and "Save and post
  now", and the main button is "Save trend". `savePostIn` applies the rules: becoming a trend is
  refused while any variant was published by the app (it holds a platform id, also once deleted),
  is publishing or processing, or failed `uncertain` (`trendSwitchProblem`, shared with the web,
  which disables the switch with the reason). Accounts posted by hand, or handled outside the app,
  stay posted. Every other account becomes a draft with no time and the post `not_needed`. Going
  back to a normal post sets it to `awaiting_approval` (planned times are worked out again as for
  any held post), and is refused while an account is marked as posted.
- **Import.** `PUT /import/posts/:key` takes `kind`, `trendSound` and `trendUseBy`; left out, each
  keeps what the post has, so the owner's switch is not undone by the next push. They are in the
  content hash only when a push sets one (`kind: "trend"`, a sound or a date), so no standard
  post's hash changes. A push that leaves `kind` out for the key of a trend draft is a trend
  (`withDraftTrend`, see Drafts > Trend drafts).
- **Not done.** The Posts list has no selection, so there is no bulk "Make trend"; the owner switches
  posts one at a time.

### Needs approval

`pages/NeedsApprovalPage.tsx` chooses the view: `?view=list` or `?state=rejected` show the list
(by week and day, "Approve all in this week", Rejected, Reopen); anything else shows
`pages/ApprovalQueue.tsx`, one post at a time. Both read `GET /approvals` once and filter by the
venture switcher in the browser.

- **Top.** "Post 3 of 112" and the venture (and the brand when its name differs), Previous, "See
  all as a list" and a closed "Keys" disclosure (hidden under 40rem, where there is no keyboard).
  The venture filter is the top-bar switcher; the page has no second one.
- **The post.** Title (an `h2` that takes focus when a new post is shown, so a screen reader reads
  it), Edit post, the image or the carousel (one large image, Previous image and Next image, swipe,
  and every image as a thumbnail button) or the video (`<video controls preload="metadata">` with
  the cover as poster), the caption (once when every account has the same one, otherwise with a
  "Caption for" choice of account), the check notes and the link.
- **Accounts.** One row each: platform and handle, who posts it as a tag ("App" for automatic, "You"
  for by hand; "Posted by:" is read out), and "When", a `datetime-local` in the venture's zone.
  `queueProblems` (`approvals.ts`) gives notes and problems. Notes do not stop Approve: "No time
  yet. It goes in the next free slot." and "This time has passed. It moves to the next free slot."
  Problems do: a time that is not a date, or the platform rule from `schedulingProblems` with an
  "Edit post" link. "Include accounts I post by hand" (on by default, kept in `localStorage` as
  `sp.approve.includeByHand`, shared with the Inbox) leaves the "You" accounts out when off: they
  say "Left out: you post this by hand. It stays a draft." and are not sent. A post whose accounts
  are all by hand keeps them (`accountsToApprove`). Accounts handled outside the app are one line,
  "Already posted: Facebook, Instagram" (or "Scheduled outside the app: …" while their time is
  ahead), with nothing to do on them.
- **Decisions.** A bar, sticky at the bottom of the screen (above the tab bar on a phone): Approve
  (the page's one signal-coloured button), Reject and Skip. Reject swaps the bar for "Reason
  (optional)", Reject post and Cancel (Escape). Approve first checks the account problems in the
  browser; with any, nothing is sent, the bar says "Not approved. Fix the problems first." and focus
  goes to the first field with a problem. Otherwise the accounts from `accountsToApprove` are
  approved, with the times that differ from the plan sent as `times` and `useNextFreeSlot: true`,
  so an account with no time or a past one gets its next free slot.
- **Optimistic.** A decision takes the post out of the queue and shows the next one at once; the
  request runs in the background. The status line says "Approved. 111 left." (or "Rejected. …",
  "Skipped.") with Undo for 8 seconds (`UNDO_MS`). A refused request puts the post back on screen
  with the reason. Undo waits for the request, then calls `POST /posts/:id/unapprove` (approve),
  `POST /posts/:id/reopen` (reject) or simply shows the post again (skip). Skip and the end of the
  queue wrap round to the first post (`nextInQueue`).
- **Keys.** A approve, R reject, S or the right arrow skip, the left arrow previous, E edit. They are
  ignored while typing in a field, on a video, in a dialog, or with Ctrl, Alt or Cmd, and are named
  on the buttons with `aria-keyshortcuts`.
- **Edit post.** Opens the composer with `{ returnTo: '/needs-approval?post=<id>' }` in the router
  state. After a successful save of an existing post the composer goes back there
  (`approvalReturnFromState` accepts only `/needs-approval` addresses), and its back link reads
  "Back to approval".
- **Empty.** "Nothing waiting for approval." (with "in <venture>" when filtered) and a link to the
  Calendar.

## Import API

The post generator (a separate tool) sends posts to the app through `/api/v1/import/*`. The routes
and rules are in [IMPORT-API.md](IMPORT-API.md); this is how they are built.

- **Keys.** An owner or admin of the organisation makes, lists and revokes import keys in the app
  (`apps/api/src/import/keys.ts`, table `import_keys`). A key is `sp_import_` and 32 random bytes
  (base64url). Only its SHA-256 is stored, the same way as a session token, plus the first 14
  characters to tell keys apart. The whole key is in the answer to the request that makes it, once.
  Revoking sets `revoked_at`, and the next request already fails.
- **Scopes** (`import/scopes.ts`). `import_keys.scope` is `drafts`, `build` or `full` (default `full`,
  so keys that existed before it keep working), chosen when the key is made and never changed. The
  scope list and the one-line explanations shown in the app are in `packages/contracts/src/imports.ts`.
  `importScope()` runs straight after `importAuth` on every import router, and checks the method and
  path against one table, `IMPORT_ROUTE_SCOPES`. A request outside the scope is 403 `key_scope`
  before any handler runs. A request that matches no row is allowed only for `full`, so a route
  added without a row is refused to scoped keys instead of open to them. A new import route needs
  a row in the table and a test in `import-scopes.test.ts`.
- **Authentication** (`import/auth.ts`). The routes are mounted in `app.ts` before the same-origin
  check and the cookie session, so neither runs for them, and the cookie is never read there. The
  key is found by its hash, so no secret is compared in code. A missing, unknown, revoked or
  malformed key is the same 401. Failed attempts are counted per `cf-connecting-ip` in memory (20 in
  15 minutes, like sign-in but wider); an address over the limit gets 429 before any lookup. No other
  route accepts a key: they read the cookie only.
- **Why they are open.** The paths are meant to sit behind a Cloudflare Access Bypass rule
  (see [DEPLOY.md](DEPLOY.md)), so everything on them is written for the open internet: a body
  size limit read as a counted stream (256 KiB JSON, 8 MB image), strict zod schemas that refuse
  unknown fields, errors with no detail, and answers that contain only what the caller sent, ids,
  outcomes and the names in `whoami`.
- **Posts.** `posts` has `source` (`composer` or `import`), `import_ref` (the caller's key, unique per
  organisation ignoring case), `content_hash` and `last_imported_at`. `import/service.ts` resolves
  the brand, accounts and image, fingerprints the result (`import/content-hash.ts`), and then
  creates or changes the post through `savePostIn`, the same function the composer uses, inside one
  transaction that also creates the campaign. So an imported post obeys every rule of a hand-made one:
  held for approval with its accounts as drafts, times as plans (`planned_at`, source `calculated`),
  nothing readable by the engine until the owner approves. The state rules are in
  [IMPORT-API.md](IMPORT-API.md#8-idempotency-and-state-rules).
- **Planned dates without schedule settings.** A `plannedDate` needs no saved settings: its times
  come from the workspace's posting times, saved or `DEFAULT_POSTING_TIMES` (`fillTimes` turns the
  slot into a day with `plannedDayOf`, and only a week and weekday need week 1). So the sheet's
  generator sends the date the sheet shows for each post, and a venture with no settings saved gets
  planned times with nothing set up. The import warns only when a week and weekday cannot become a
  date (no week 1), or when the day is in the past (the post keeps its day and gets no time; the
  owner types one when approving, as for any post without a time). A push whose only difference is
  the planned slot, where the post had no day in the app or the same day, gives the post its day
  without counting as new content (`onlyTheDayIsNew` in `import/service.ts`, decision 273): it
  answers `updated`, keeps the approval, the accounts and their times, does not move
  `last_imported_at`, works out the times of a post waiting for approval, and is never refused for
  a published account.
- **Video.** `POST /import/media/video/*` stores a video (`import/video-routes.ts`); `PUT /posts/:key`
  takes `videoAssetId` and `coverMediaAssetId`, checks their kinds (an image field never takes a video),
  puts the video and its SHA-256 and the cover's in the content hash, and saves them as a video post
  through `savePostIn`. A post that has no video hashes exactly as before.
- **Images.** `POST /import/media` takes JPEG or PNG. A PNG is decoded in the Worker (`media/png.ts`:
  the runtime's `DecompressionStream`, then row unfiltering, for all colour types and bit depths
  except interlaced) and encoded by `jpeg-js`, a pure JavaScript encoder, at quality 92 with no
  chroma subsampling. Alpha is flattened onto white. The upload stores the SHA-256 of the JPEG on
  `media_assets`, so the same image is one asset, and the post's fingerprint uses that hash rather
  than the asset's id. The asset has no post until a `PUT` attaches it, so the 24-hour clean-up of
  unused uploads applies.
- **Audit.** Every call is logged with `keyId`, `action`, `postKey` and `outcome` (`created`,
  `unchanged`, `refused_409`, and so on). Captions and keys are never logged.
- **Web.** The post DTOs carry `source`, `importRef` and `lastImportedAt`. `GET /posts/:id`, the
  posts list and the approval list include them. A page that shows "Imported" and when it last
  arrived reads those fields.

### Accounts handled outside the app (full keys)

The owner schedules and posts natively too (Meta Business Suite, LinkedIn, X, TikTok). Importing
those rows as normal posts would have the app post them again, so `PUT /import/posts/:key` takes an
optional `handledOutside: [{ platform, at, account? }]` (`import/schema.ts`, `import/handled.ts`).
The rules are in [IMPORT-API.md](IMPORT-API.md#already-handled-outside-the-app).

- **Representation: the by-hand "posted" record, plus a flag.** A handled account is a
  `publication_variants` row with `status = 'published'`, no `external_post_id`, `published_at = at`
  (which may be ahead), and the new column `handled_outside` (migration `0018_add_handled_outside`,
  boolean, default false). No new status, no parallel table: everything that reads "published by
  hand" (campaign counts, clean-up, taken times, the Calendar's `coalesce(published_at, ...)`) reads
  it without change. "Posted" against "scheduled outside the app" is decided when it is shown, by
  comparing `published_at` with now (`handledOutsideState` in the contracts), so nothing has to run
  when the time passes.
- **Never published.** The engine claims only `status = 'scheduled'` rows that are `variantIsAutomatic`.
  A handled row is `published`, so it is never due, and `variantPublishMode` (new last argument
  `handledOutside`), `variantModeOf` and the SQL twin `postIsByHandForVariant` all say `manual` for
  it, so even a corrupted row (scheduled and due) is not automatic and `publishVariant` skips it.
  `import-handled.test.ts` proves both, and that `markManualVariantsReady` never lists it.
- **Approval.** `approvePost` schedules `draft` variants only, so a handled account is untouched when
  the owner approves the rest. A post whose every account is handled is set to `not_needed`; adding
  an account, or "Undo", sets it to `awaiting_approval`. `savePostIn` ignores handled accounts when it
  decides that a post "has been published" (images may change, the post may be held), but still
  treats them as locked for caption and time (the import writes their caption itself).
- **Undo.** `POST /variants/:id/undo-posted` (`undoPosted`) is the existing by-hand undo. For a
  handled account it clears the flag and the time, makes the account a `draft`, sends the other
  scheduled accounts of the post back to drafts and sets the post to `awaiting_approval`.
- **Lists.** `GET /posts` leaves out "past" posts (every account handled outside, last time before the
  start of today in the venture's zone) unless `includePast=true`, and answers `hiddenPast`. This is
  in the query, before the per-venture cap of 200, so a long history cannot push live posts off the
  list. The Calendar gives each entry `handledOutside`, and the web groups those accounts in a row of
  their own so a post's app-posted accounts keep their own day.
- **Scope.** The route stays `build` and `full` in `IMPORT_ROUTE_SCOPES`; the handler refuses a
  non-empty `handledOutside` from any key that is not `full` (403 `key_scope`).

### Campaigns and external posts (full keys)

Two routes exist so a retired spreadsheet can be moved in. Both are `full`-only rows in
`IMPORT_ROUTE_SCOPES` (so `drafts` and `build` keys get 403 `key_scope`). The key-holder's side is in
[IMPORT-API.md](IMPORT-API.md#13-put-apiv1importcampaigns).

- **Campaigns.** `PUT /import/campaigns` (`import/campaigns.ts`) finds the campaign by brand and
  `lower(name)`. A new one goes through `createCampaign`, an existing one through `updateCampaign`
  (`campaigns/service.ts`, extracted from the `PATCH` route, which now calls it too), so the owner's
  rules apply: the dated-status rule, the period limits, the unique name. `createCampaign` takes a
  `NewCampaign` whose dates may be null, because a campaign without a period is allowed in the
  database; the dated-status rule applies only when it has dates. An omitted field is left as it is:
  only the fields that were sent and differ are passed to `updateCampaign`, and if none differ the
  answer is `unchanged` and nothing is written.
- **External posts.** Table `external_posts` (migration `0017_add_external_posts`): per organisation
  the key (unique ignoring case), the brand, `title`, `format`, `platforms` (JSON), `campaign_id`
  (nullable, `set null` on delete), `pillar`, `planned_date`, `note`. It has no variants and no
  `posts` row, and nothing that publishes, lists or counts posts reads it, so it is invisible to
  the scheduler, `/posts`, the calendar, approvals, ready to post, attention, search and campaign
  counts. `import/external-posts.ts` writes it with `PUT`, `DELETE` and `GET /import/external-posts`.
  A campaign that is not found is never created: the record is stored without one, with a warning.
- **One key space.** A code is used once across posts (`post_code`, `import_ref`), drafts and
  external posts. `assertNotExternalKey` runs when a draft or an imported post is made with a new key,
  and `saveExternalPost` checks posts and drafts, all with 409 `code_taken`. Keys already in use are
  not rechecked, and the owner's composer is not checked against external keys.
- **Context.** `import/context.ts` adds the keys to `codes`, the pillars to `pillars`, and the records
  to `recent` as `kind: 'external'` (`state: 'external'`), by `planned_date` when there is one, else
  by `created_at`, inside the same 28 days.

## Drafts

A draft is the generator's content script for one post, kept until a post is built from it. The
key-holder's side is in [DRAFTS-API.md](DRAFTS-API.md); this is how it is built and the owner's API
the web app uses.

- **Table.** `drafts` (`db/schema.ts`, migration `0013_add_drafts`): per organisation, the key unique
  ignoring case; the brand and workspace; `format`, `platform`, `also_post_to` (JSON); the campaign
  (an id; never created by a draft); the content script and the fields that go with it; `state`
  (`queued`, `building`, `built`, `failed`, `rejected`) and `revision`; `content_hash`; the claim
  columns the build step will use (`claim_token_hash`, `claimed_at`, `lease_expires_at`,
  `claimed_by`); `result_messages` (JSON); `post_id`; `rejected_note`; `created_by_key_id`.
- **One writer.** `drafts/service.ts` `saveDraft` is the only code that creates or changes a draft's
  content, for the generator (`PUT /import/drafts/:key`) and for the owner (`PATCH /drafts/:id`).
  It resolves the brand, finds the campaign (422 `unknown_campaign`), checks the content
  (`validateDraftContent`, 422 `invalid_content`), checks that no post of another origin has the key
  (409), then: new is created (limit 20 for each key in 24 hours, 429 `draft_limit`); the same
  `content_hash` is `unchanged`; changed is `updated` with `revision + 1`, the state `queued` (or
  `rejected` if it was), the claim cleared and the old result messages dropped, unless the linked
  post has a variant that reached a platform (409 `post_locked`). The linked post is `post_id`, or
  the imported post with the draft's key when the builder has made it but not reported yet.
- **The limit** counts `drafts` rows with this `created_by_key_id` and a `created_at` in the last 24
  hours. It is in the Durable Object's SQLite, so it survives restarts, and only the owner can
  delete a draft.
- **Context.** `import/context.ts` builds `GET /import/context` from brands, accounts, campaigns
  (`campaignStates`, so the period from posts counts, in the venture's time zone, finished ones
  left out), posts, drafts and
  `schedule_settings` (week and weekday become dates with `plannedDateOf`).
- **Scopes.** The routes have rows in `IMPORT_ROUTE_SCOPES` (`import/scopes.ts`): `PUT /drafts/:key`
  for `drafts` and `full`; `GET /drafts/:key` and `GET /context` for every scope.
- **Building** (`drafts/build.ts`; routes in `import/routes.ts`; scopes `build` and `full`).
  `claimDrafts` takes up to `limit` drafts that are `queued`, or `building` with
  `lease_expires_at` in the past, oldest first (`created_at`), optionally only the given keys. It is
  synchronous inside the Durable Object, so two claims cannot take the same draft. Each draft gets
  state `building`, a lease of 30 minutes, `claimed_by`, and a random token whose SHA-256 is
  `claim_token_hash`. `extendDraft` moves the lease to now plus 30 minutes. `recordResult` accepts
  `built` or `failed` if the token matches, the draft is `building`, the lease has not run out and
  `revision` is the draft's, else 409 `stale_claim`. `built` needs an imported post with the draft's
  key (422 `post_missing`) and sets `post_id`. The token hash is kept after a result, so the same
  result sent again is recognised and answered `200`; any change by the owner clears it
  (`NO_CLAIM`), so an old claim can never be accepted. `GET /import/drafts?state=` lists drafts
  (`queued` includes lapsed claims; at most 100). The draft key `claim` is refused
  (`draftKeySchema`), because `POST /drafts/claim` is a route beside `/drafts/:key`.
- **On a post.** `PostDto.draft` is `{ id, key, sources, resultMessages }` for a post that a draft
  is linked to (`drafts.post_id`), else null. `toPostDtos` fills it, so the post page, the posts
  lists and Needs approval all have it. It is optional in the type, like `source`.
- **Content check.** `validateDraftContent` and `parseDraftContent` are pure and in
  `packages/contracts/src/drafts.ts`, with the request schemas, so the web edit form can use them.
- **Trend drafts.** `drafts.kind` (`standard` or `trend`, default `standard`), `drafts.trend_sound`
  and `drafts.trend_use_by`, migration `0023_add_draft_trends` (additive). The request fields reuse
  `POST_KINDS`, `trendSoundSchema` and `trendUseBySchema` from `trends.ts`, so a draft accepts what
  `PUT /import/posts/:key` accepts. Left out, `kind` is `standard` (a draft write is the whole
  draft). They are in `contentHashOf` only when set (`draftTrendIsSet`: kind `trend`, or a sound or
  date), so no existing draft changes hash or revision. A trend skips `dateWarnings` and gets
  `TREND_SLOT_IGNORED_WARNING` instead when it has a planned day, which is kept. They are in
  `ImportDraftDto` (so in `GET /import/drafts/:key`, the builder list and the claim payload),
  `DraftDto` and `PATCH /drafts/:id`, and the context's `recent` items carry `postKind`,
  `trendSound` and `trendUseBy` for posts and drafts (the item's own `kind` is already
  `post`/`draft`/`external`). **The built post becomes a trend in two consistent ways:** the
  generator sends `kind`, `trendSound` and `trendUseBy` from the claimed draft on its
  `PUT /import/posts/:key`, and `importPost` itself runs the push through `withDraftTrend` first:
  when the push leaves `kind` out and a draft with the same key (ignoring case) is a trend, the
  push is taken as `kind: "trend"` with the draft's sound and date where the push leaves them out.
  So a builder from before trend drafts still makes a trend, and both builders give the same
  request and the same post hash. A `kind` the push sends wins, and a standard draft changes
  nothing, so the owner's own switch of a post to a trend is not undone by a rebuild. The switch
  goes through `savePostIn` like any import (trend rules, `trendSwitchProblem`), and
  `recordResult` is unchanged: the linked post is `not_needed` and on Trends. The Drafts page shows
  a "Trend" tag beside the title, "Sound to use" (a link when it is an address) and "Use by", says
  a planned day is "not used for a trend", and points a built trend to Trends; the edit form has a
  Trend switch with the two fields (a standard draft is sent with neither).
- **Drafts that need game footage.** `drafts.build_on` (`any` or `local`, default `any`), migration
  `0024_add_draft_build_on` (additive). `local` means only the owner's PC can build it: Wellyboot
  Games trends acted out with footage from Muck In, which the home-server builder (every 30 minutes,
  no game, no GPU) cannot make. `claimDrafts` adds `eq(drafts.buildOn, request.buildOn ?? 'any')`
  to the claimable filter, and `claimDraftsRequestSchema` defaults `buildOn` to `any`, so a builder
  that sends nothing (the home server's `pull.py`) never takes a `local` draft, even by key; the PC's
  `trend_build.py` claims with `buildOn: "local"`. The shots are a `Shots:` section of the content
  script, one item per shot, `start–end s: shot name — what happens` (`parseShot`, `draftShotsOf`
  in `packages/contracts/src/drafts.ts`). `validateDraftContent` takes `buildOn` and refuses
  `Shots:` on a format other than video, an empty or unreadable list, and a list on a draft that is
  not `local` (`SHOTS_NEED_LOCAL_MESSAGE`, field path `buildOn`). The shot name is checked only as
  letters, digits, `-` and `_`: the list of named camera shots lives in the game
  (`KNOWN_GAME_SHOTS` holds today's six, for documentation). `buildOn` enters `contentHashOf` only
  when it is `local`, so no existing draft changes hash or revision. It is in `ImportDraftDto`
  (`GET /import/drafts/:key`, the builder list, the claim), `DraftDto`, `PATCH /drafts/:id`
  (kept by `requestFromPatch` when left out) and the context's `recent` items (`any` for posts and
  external posts). The Drafts page shows a "Needs game footage" tag beside the title (with "Trend"
  in one `.draft-tags` group) and the shots to record. A `local` draft whose footage is missing is
  not failed: the PC's builder leaves it waiting (unclaimed, or its claim runs out).

### The owner's API

Behind `requireUser`, in `drafts/routes.ts`. Anyone who can see a workspace sees its drafts; every
change needs the right to approve posts there (organisation owner or admin, or workspace admin),
else `403`. A draft in a workspace the user cannot see is `404`, as is a bad id. Types are in
`@sp/contracts` (`drafts.ts`). Every answer with a draft has `DraftDto`.

| Route                             | Body                             | Answers                                                       |
| --------------------------------- | -------------------------------- | ------------------------------------------------------------- |
| `GET /api/v1/drafts`              | `?state=` `?brandId=`            | `DraftListDto`: `{ drafts: DraftDto[] }`, newest change first |
| `GET /api/v1/drafts/:id`          |                                  | `DraftResponse`: `{ draft }`                                  |
| `PATCH /api/v1/drafts/:id`        | `UpdateDraftRequest`             | `UpdateDraftResponse`: `{ outcome, draft, warnings }`         |
| `POST /api/v1/drafts/:id/reject`  | `RejectDraftRequest` `{ note? }` | `DraftResponse`                                               |
| `POST /api/v1/drafts/:id/reopen`  | none                             | `DraftResponse`                                               |
| `POST /api/v1/drafts/:id/requeue` | none                             | `DraftResponse`                                               |
| `DELETE /api/v1/drafts/:id`       |                                  | `DeleteDraftResponse`: `{ deleted: true, id }`                |

- `DraftDto` has `id`, `key`, `state`, `revision`, `workspaceId`, `workspaceName`, `brandId`,
  `brandName`, `title`, `format`, `platform`, `alsoPostTo`, `campaignId`, `campaignName`, `pillar`,
  `content`, `checkNotes`, `link`, `plannedWeek`, `plannedWeekday`, `plannedDate`, `music`,
  `sources` (`{ claim, source }[]`), `resultMessages` (`{ level: 'error' | 'warning', rule, detail }[]`),
  `rejectedNote`, `postId` and `postApprovalState` (link to `/posts/<postId>`), `claimedBy`,
  `leaseExpiresAt`, `createdByKeyName`, `canManage`, `createdAt` and `updatedAt`.
- **`PATCH`** takes any of `brandId`, `title`, `format`, `platform`, `alsoPostTo`, `campaign` (a name
  that must exist for the brand, or `null` for none), `pillar`, `content`, `checkNotes`, `link`,
  `plannedWeek` and `plannedWeekday` or `plannedDate` (the slot is replaced as a whole), `music`,
  `sources`; at least one. The change is the draft as it is with the patch on top, and goes through
  `saveDraft`, so it has the same answers as the generator's write: `outcome` is `updated` or
  `unchanged`; 422 `invalid_content` and `unknown_campaign`; 409 `post_locked`. A draft that is
  `built`, `failed` or `building` goes back to `queued` with `revision + 1`; a `rejected` one stays
  rejected. `400` for a bad value or a half-given slot. Moving to another brand needs the right in
  its workspace too.
- **`reject`** works for `queued`, `building`, `failed`, and `built` when its post is not approved
  (409 otherwise). It ends a build in progress, so a late result is refused. Rejecting a rejected
  draft is not an error and changes nothing.
- **`reopen`** is for `rejected` only (409 otherwise): back to `queued`, note cleared, revision
  unchanged.
- **`requeue`** is for `failed` and `built` only (409 otherwise; 409 `post_locked` if the post has
  gone out): `queued`, `revision + 1`, result messages cleared.
- **`DELETE`** is refused (409) when the draft has a post, or the builder has made one for its key.
  Deleting frees the key.
- The web path of a draft is `/drafts#<id>`.

### The screen

`/drafts` (`pages/DraftsPage.tsx`, the edit form in `components/DraftEditForm.tsx`) lists `GET /drafts`
in four sections, each hidden when empty: Could not be built, Waiting to be built (queued and
building), Built (links to `/posts/<postId>` with the post's approval state) and Rejected. Each
draft shows its facts, the content script in a pre-wrapped block, check notes and a Claim | Source
table, or "No sources given" in a boxed note. Actions by state: Edit (all), Reopen (rejected),
Build again (failed, built), Reject (not rejected), Delete (no post). Edit loads the workspace's
brands and campaigns, offers only the brand's campaigns, and checks with `updateDraftRequestSchema`
and `validateDraftContent` before `PATCH`. After each action the list is read again and the
attention numbers refresh. A link to `/drafts#<id>` scrolls to that draft.

### Campaign suggestions

The weekly drafting task writes content based on existing campaigns and never creates one. It may
**suggest** a campaign. A suggestion is a row in `campaign_suggestions`, not a campaign: it is not in
any campaign list, not in the context's `campaigns`, and a draft cannot name it (422
`unknown_campaign`). It becomes a campaign only when the owner approves it on the Campaigns screen.
The key-holder's side is in [DRAFTS-API.md](DRAFTS-API.md#11-suggesting-a-campaign).

- **Table.** `campaign_suggestions` (migration `0015_add_campaign_suggestions`): per organisation, the
  key unique ignoring case; the brand and workspace; `name`, `goal`, `audience`, `call_to_action`,
  `start_date`, `end_date` (both or neither), `reason`, `sources` (JSON); `state` (`suggested`,
  `approved`, `dismissed`); `campaign_id` (set on approval); `content_hash`; `created_by_key_id`.
  `(brand_id, lower(name))` is unique too, so a name is suggested once for a brand, whatever the key.
  Dismissed rows are kept, so the name is not suggested again.
- **One writer.** `campaigns/suggestions.ts` `saveSuggestion` handles `PUT /import/campaign-suggestions/:key`
  (scopes `drafts` and `full`, rows in `IMPORT_ROUTE_SCOPES`). By state of the key or of the name for the
  brand: dismissed gives outcome `dismissed` and approved gives `approved`, both changing nothing; a
  campaign of that name for the brand (ignoring case) gives `exists`, storing nothing; a new key is
  `created` unless the key has already created 2 rows in the last 24 hours (429 `suggestion_limit`,
  `Retry-After`; counted from `created_at` of rows with this `created_by_key_id`, so it survives
  restarts); a waiting one is `updated` or `unchanged` by `content_hash`.
- **Approval uses the normal campaign code.** `campaigns/service.ts` `createCampaign` is the one
  function that inserts a campaign, used by `POST /workspaces/:id/campaigns` and by approval. It
  checks the brand is in the workspace, the allowed statuses, and the unique name (409). Approval
  (`approveSuggestion`) merges the suggestion with the fields the owner sent, validates the result with
  `createCampaignRequestSchema` (a campaign needs both dates, 400 if not), and creates the campaign and
  marks the suggestion `approved` with `campaign_id` in one transaction, so a refusal leaves both as they
  were. Only a `suggested` row can be approved (409 otherwise).
- **Owner API** (`campaigns/suggestion-routes.ts`, behind `requireUser`). Anyone who can see a
  workspace sees its suggestions; approving and dismissing need the right to manage campaigns there
  (403), and a workspace the user cannot see is 404.

| Route                                           | Body                                       | Answers                                             |
| ----------------------------------------------- | ------------------------------------------ | --------------------------------------------------- |
| `GET /api/v1/campaign-suggestions`              | `?state=suggested`                         | `{ suggestions: CampaignSuggestionDto[] }`          |
| `POST /api/v1/campaign-suggestions/:id/approve` | optional campaign fields, except the brand | 201 `{ suggestion, campaign }`                      |
| `POST /api/v1/campaign-suggestions/:id/dismiss` | none                                       | `{ suggestion }`. Dismissing twice changes nothing. |

- **Context.** `import/context.ts` adds `campaignSuggestions: [{ key, name, state }]` to each brand,
  for `suggested` and `dismissed` rows.
- **Web.** The Campaigns page shows `SuggestedCampaigns` above the list only when there are
  suggestions. "Review and create" opens `CampaignForm` filled in (brand fixed); saving it calls
  approve with the form's fields. "Dismiss" asks first.

## API

Every error has the shape `{ "error": { "code", "message", "fields"? } }`.

| Route                                                                                                                                               | Answers                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/health`                                                                                                                                | The app is up.                                                                                                                                                                                                                                                         |
| `GET /api/v1/health/ready`                                                                                                                          | The database answers and a wake-up is pending. 503 if not.                                                                                                                                                                                                             |
| `GET /api/v1/oauth/meta/start`                                                                                                                      | Starts the organisation's Meta login. Redirects.                                                                                                                                                                                                                       |
| `GET /api/v1/oauth/meta/callback`                                                                                                                   | Ends the Meta login. Redirects.                                                                                                                                                                                                                                        |
| `GET /api/v1/organisations/:id/instagram`                                                                                                           | The login's state, every Instagram account and Facebook Page, with assignments.                                                                                                                                                                                        |
| `PUT /api/v1/organisations/:id/instagram/accounts/:id/assignment`                                                                                   | Assigns an Instagram account to a workspace and brand.                                                                                                                                                                                                                 |
| `DELETE /api/v1/organisations/:id/instagram/accounts/:id/assignment`                                                                                | Stops using an Instagram account.                                                                                                                                                                                                                                      |
| `PUT /api/v1/organisations/:id/facebook/pages/:id/assignment`                                                                                       | Assigns a Facebook Page to a workspace and brand.                                                                                                                                                                                                                      |
| `DELETE /api/v1/organisations/:id/facebook/pages/:id/assignment`                                                                                    | Stops using a Facebook Page.                                                                                                                                                                                                                                           |
| `POST /api/v1/organisations/:id/instagram/refresh`                                                                                                  | Reads the accounts and Pages from Meta again.                                                                                                                                                                                                                          |
| `DELETE /api/v1/organisations/:id/instagram/connection`                                                                                             | Deletes the stored login. Assignments are kept.                                                                                                                                                                                                                        |
| `PATCH /api/v1/accounts/:id`                                                                                                                        | Changes an account's profile address.                                                                                                                                                                                                                                  |
| `GET /api/v1/oauth/tiktok/start?accountId=`                                                                                                         | Starts one TikTok account's login. Redirects.                                                                                                                                                                                                                          |
| `GET /api/v1/oauth/tiktok/callback`                                                                                                                 | Ends the TikTok login. Redirects.                                                                                                                                                                                                                                      |
| `GET /api/v1/tiktok`                                                                                                                                | Whether TikTok can be connected (the secret is set) and whether the stand-in is used.                                                                                                                                                                                  |
| `GET /api/v1/accounts/:id/tiktok/creator-info`                                                                                                      | What TikTok says about the account now: name, visibility options, switches, longest video.                                                                                                                                                                             |
| `DELETE /api/v1/accounts/:id/tiktok`                                                                                                                | Revokes and forgets the login: the account is posted by hand again.                                                                                                                                                                                                    |
| `PUT /api/v1/accounts/:id/discord-webhook`                                                                                                          | Checks, encrypts and stores a Discord account's webhook. Managers only.                                                                                                                                                                                                |
| `DELETE /api/v1/accounts/:id/discord-webhook`                                                                                                       | Removes it: the account is posted by hand again. Refused while posts wait.                                                                                                                                                                                             |
| `GET /api/v1/workspaces/:id/campaigns`                                                                                                              | The workspace's campaigns with counts of posts.                                                                                                                                                                                                                        |
| `POST /api/v1/workspaces/:id/campaigns`                                                                                                             | Creates a campaign. Managers only.                                                                                                                                                                                                                                     |
| `GET /api/v1/campaigns/:id`                                                                                                                         | A campaign, its posts in schedule order and what deleting it would reach.                                                                                                                                                                                              |
| `PATCH /api/v1/campaigns/:id`                                                                                                                       | Changes a campaign. Managers only.                                                                                                                                                                                                                                     |
| `POST /api/v1/campaigns/:id/delete`                                                                                                                 | Deletes the campaign and its posts, one by one. Needs the name typed. Reports each post.                                                                                                                                                                               |
| `POST /api/v1/campaigns/:id/delete-keep-posts`                                                                                                      | Deletes the campaign and keeps its posts.                                                                                                                                                                                                                              |
| `GET`, `PUT /api/v1/workspaces/:id/schedule-settings`                                                                                               | Reads or saves the schedule settings. Managers only.                                                                                                                                                                                                                   |
| `POST /api/v1/campaigns/:id/plan`                                                                                                                   | Previews recommended times for a campaign's posts. Writes nothing.                                                                                                                                                                                                     |
| `POST /api/v1/workspaces/:id/plan`                                                                                                                  | The same for every post of the workspace.                                                                                                                                                                                                                              |
| `POST /api/v1/workspaces/:id/plan/apply`                                                                                                            | Stores accepted times, each on its own. Managers only.                                                                                                                                                                                                                 |
| `POST /api/v1/workspaces/:id/recommended-times`                                                                                                     | Recommended times and alternatives for the accounts of one post.                                                                                                                                                                                                       |
| `GET /api/v1/approvals`                                                                                                                             | Posts waiting for approval, or rejected (`?state=rejected`).                                                                                                                                                                                                           |
| `POST /api/v1/posts/:id/approve`                                                                                                                    | Approves a post and schedules its ticked accounts. With `useNextFreeSlot`, an account with no time or a past one gets the first free recommended time: inside the campaign's dates when it has them and they are not over, otherwise in the next 60 days.              |
| `POST /api/v1/posts/:id/reject`                                                                                                                     | Rejects a post that is waiting for approval.                                                                                                                                                                                                                           |
| `POST /api/v1/posts/:id/reopen`                                                                                                                     | Puts a rejected post back into approval.                                                                                                                                                                                                                               |
| `POST /api/v1/posts/:id/unapprove`                                                                                                                  | Takes back an approval ("Undo"). 409 unless approved and nothing has gone out.                                                                                                                                                                                         |
| `POST /api/v1/approvals/approve-many`                                                                                                               | Approves several posts, each on its own.                                                                                                                                                                                                                               |
| `GET /api/v1/ready-to-post`                                                                                                                         | Posts waiting to be made by hand, oldest first. `?workspaceId=` narrows it.                                                                                                                                                                                            |
| `GET /api/v1/publishing/summary`                                                                                                                    | Counts of accounts by status. `?workspaceId=` narrows it.                                                                                                                                                                                                              |
| `GET /api/v1/attention`                                                                                                                             | What needs the person: counts and newest items. `?workspaceId=` narrows it.                                                                                                                                                                                            |
| `GET /api/v1/search`                                                                                                                                | Posts, campaigns and accounts containing `?q=`. `?workspaceId=` narrows it.                                                                                                                                                                                            |
| `GET /api/v1/posts`                                                                                                                                 | Posts in every workspace the user can see. `?workspaceId=`, `?filter=`.                                                                                                                                                                                                |
| `GET /api/v1/accounts`                                                                                                                              | Accounts in every workspace the user can see. `?workspaceId=` narrows it.                                                                                                                                                                                              |
| `POST /api/v1/variants/:id/mark-posted`                                                                                                             | Marks a ready post as posted by hand.                                                                                                                                                                                                                                  |
| `POST /api/v1/variants/:id/undo-posted`                                                                                                             | Puts a post marked as posted back on the ready list.                                                                                                                                                                                                                   |
| `POST /api/v1/variants/:id/check`                                                                                                                   | Asks the platform whether a published post is still there. Changes nothing.                                                                                                                                                                                            |
| `POST /api/v1/variants/:id/delete-from-platform`                                                                                                    | Deletes a published post on its platform, then marks it deleted.                                                                                                                                                                                                       |
| `POST /api/v1/variants/:id/mark-deleted`                                                                                                            | Marks a published post as deleted, after asking the platform where it can.                                                                                                                                                                                             |
| `POST /api/v1/posts/:id/delete-from-accounts`                                                                                                       | Deletes the named (or every) published account's post from its platform. The post stays.                                                                                                                                                                               |
| `DELETE /api/v1/posts/:id`                                                                                                                          | Deletes a post, from the platforms first where the app can.                                                                                                                                                                                                            |
| `GET`, `POST /api/v1/organisations/:id/import-keys`                                                                                                 | Lists, or makes, import keys. The whole key is in the answer to the `POST` only. Owner or admin.                                                                                                                                                                       |
| `POST /api/v1/import-keys/:id/revoke`                                                                                                               | Revokes an import key at once. Owner or admin.                                                                                                                                                                                                                         |
| `GET /api/v1/import/context`, `PUT`, `GET /api/v1/import/drafts/:key`                                                                               | Context for the generator; writes and reads a draft. Import key. See [DRAFTS-API.md](DRAFTS-API.md).                                                                                                                                                                   |
| `GET /api/v1/import/drafts`, `POST /api/v1/import/drafts/claim`, `POST /api/v1/import/drafts/:key/extend`, `POST /api/v1/import/drafts/:key/result` | List, claim, extend and report drafts to build. Import key, `build` or `full`. See [DRAFTS-API.md](DRAFTS-API.md).                                                                                                                                                     |
| `GET /api/v1/drafts`, `GET`, `PATCH`, `DELETE /api/v1/drafts/:id`                                                                                   | Lists, reads, changes or deletes drafts. See "Drafts".                                                                                                                                                                                                                 |
| `POST /api/v1/drafts/:id/reject`, `reopen`, `requeue`                                                                                               | Rejects a draft, puts a rejected one back, or builds a failed or built one again.                                                                                                                                                                                      |
| `GET /api/v1/campaign-suggestions`, `POST /api/v1/campaign-suggestions/:id/approve`, `dismiss`                                                      | Lists campaign suggestions, makes a campaign from one, or dismisses it. See "Campaign suggestions".                                                                                                                                                                    |
| `PUT /api/v1/import/campaigns`, `PUT`, `DELETE /api/v1/import/external-posts/:key`, `GET /api/v1/import/external-posts`                             | Makes or changes a campaign; writes, deletes or lists external posts. `GET`, `PUT /api/v1/import/schedule-settings/:workspaceId` read and save a venture's schedule settings. Import key, `full` only. See [IMPORT-API.md](IMPORT-API.md#13-put-apiv1importcampaigns). |
| `/api/v1/import/*`                                                                                                                                  | The import API, for the generator, with an import key only. See [IMPORT-API.md](IMPORT-API.md).                                                                                                                                                                        |

## Not built yet

Refreshing Instagram connections automatically: when one expires, the account shows "Reconnect needed" and the user connects again.

Showing "Imported" and the last import time on the approval page and the post page. The API already
sends `source`, `importRef` and `lastImportedAt` with every post.

Learning recommended windows from the owner's own results. The app collects no engagement data yet.
The design is in `docs/POSTING-TIMES.md`.

A storage total for videos on the settings page. Videos are large, and nothing shows how much is
stored. Anything else about video that is open is in `docs/video-wiring-notes.md`.
