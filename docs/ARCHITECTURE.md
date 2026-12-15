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

| Status     | A campaign with dates                         | A campaign without dates (older) |
| ---------- | --------------------------------------------- | -------------------------------- |
| `planned`  | Today is before the start date.               | Set by hand. The default.        |
| `active`   | Today is from the start date to the end date. | Set by hand.                     |
| `paused`   | Set by hand, and shown until the end date.    | Set by hand.                     |
| `finished` | Today is after the end date.                  | Set by hand.                     |

`effectiveCampaignStatus` in `packages/contracts/src/campaigns.ts` decides it, from the stored status,
the dates and today's date in the workspace's time zone. The stored `status` column of a dated
campaign only records `paused` or not, so the API accepts `paused` and `active` for it and refuses
`planned` and `finished`. The DTO carries the status in effect, `statusSource` (`dates` or `manual`)
and `paused`. The status is a note for the owner. It starts and stops nothing.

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

A post has an ordered list of images: the `post_media` table holds `(post_id, media_asset_id,
position)`, with position 0 the cover. Migration 0010 copies every existing post's single image to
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
- Reading code uses `media/post-media.ts` (`loadPostMedia`, `setPostMedia`, `coverImages`).
- Several images: the web composer has a list with Move earlier, Move later, Replace and Remove
  buttons for each image (no drag), uploads files one at a time in the order chosen, keeps a failed
  file as a row that can be tried again, and shows who will post the carousel. The list state is
  `composer/useImageSlots.ts`.
- The calendar, This week, the posts list and the approval page show the first image where they
  show one, and "n images" from two. Search results and the campaign timeline show no image.

### Carousels, videos and by hand

Format: with two or more images the effective format is `carousel`, whatever was chosen
(`effectivePostFormat(format, imageCount)`), except `video`. A post with one image is a card (or
the format chosen), exactly as before. Stored `format` is unchanged.

Per platform, `PLATFORM_RULES[...]` has `maxImages` and `multiImagePublishing`. The app sends
several images to Instagram, Facebook (linked) and Discord (linked): `multiImagePublishing` is true
only for them. Everywhere else a post with several images is by hand, and **Ready to post** and
the post page list each image to download and offer a zip.

### Carousels and videos are posted by hand

This section describes the rule as it now stands. A video, and a carousel with fewer than two
images stored, cannot be sent. Every account of such a post is therefore **by hand**, whatever the
account's own mode, and so is every account whose platform cannot send several images: when
it is due it becomes "Ready to post", and the files are uploaded on the platform by hand. The
composer, the approval page and the Ready to post page say so in one sentence.

There is one predicate. In contracts, `variantPublishMode(accountMode, format, platform, imageCount)`
returns `manual` for a video, for a carousel with fewer than two images, and for two or more
images on a platform without `multiImagePublishing`, and the account's mode otherwise. The SQL
twins count `post_media` rows in a correlated sub-select. A variant the app has already published
(it has an `externalPostId`) follows its account alone, so what the app can ask or delete does not
change when the images are cleaned up. The API has `variantModeOf` for code that has the
rows, and `variantIsAutomatic(db)` and `variantIsManual(db)` as database conditions (in
`apps/api/src/accounts/publish-mode.ts`). They are used by the engine's queries, so a due carousel
variant is made ready and never claimed, retried or counted as missed; by "Save and post now"; by
the ready list, "Mark as posted" and "Undo", which accept Instagram only for such posts; by the post
DTOs (`VariantDto.publishMode`, `removal`) and by the web app. `schedulingProblems` takes the
post's images and format. A video or empty carousel is not asked for an image. With several images
each is checked for shape (the message names it) and the count against the platform's `maxImages`
(X: 4).

## Schedule settings

Per workspace, for managers only (`GET` and `PUT /api/v1/workspaces/:id/schedule-settings`, a 403 for
anyone else), stored in `schedule_settings`. They hold two things.

**The plan calendar**: the Monday week 1 starts on and an optional break (a Monday and a whole number
of weeks). It decides which date a planned week and weekday is, and nothing else. A week and weekday
are counted from the week 1 Monday; a date on or after the break start moves later by the length of
the break; a fixed date is never moved. `plannedDateOf` and its inverse `dayInPlan` are in
`packages/contracts/src/schedule.ts`. Without a saved week 1, a week and weekday have no date.

**Posting times** (`times`, the `posting_times` column), per platform group (LinkedIn, X, Facebook
with Instagram, TikTok, YouTube, Discord):

- up to 8 **recommended windows**: days of the week, a start and end time in the workspace's time
  zone, and a preference from 1 to 3 (3 is the strongest);
- **limits per account**: most posts a day, most posts a week (Monday to Sunday), and the shortest
  gap in minutes between two posts.

Posting times are the one place that decides a time of day. They replaced a first time of day and a
gap per group.

| `timesSource`       | The workspace's posting times are                                                         |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `defaults`          | `DEFAULT_POSTING_TIMES`: nothing has been saved. Seeded from `docs/POSTING-TIMES.md`.     |
| `previous_settings` | Made from a first time and gap saved earlier (`postingTimesFromLegacySlots`): one window  |
|                     | on every day from that first time for an hour, preference 3; the gap is the shortest gap. |
| `saved`             | What the owner saved.                                                                     |

The old `slots` column is kept and no longer decides anything. A request that still sends `slots` is
refused. Saving the settings changes no post's time.

## Recommended times

`planPosts` in `packages/contracts/src/recommend.ts` is the one function that works out a time. It is
pure: `now` is an input, and the same inputs give the same answer whatever the order of the accounts
or of the times already taken.

**Rules for a time on an account.** It is in the future; it is inside a recommended window of the
account's platform group (candidate times are every 15 minutes from a window's start); it is at least
the shortest gap, in real minutes, from every other post on that account in any campaign or none; and
the account's posts that day and that week stay within the limits. "Other posts" are published times,
scheduled times and the planned times of posts waiting for approval (`loadTakenTimes`); rejected,
failed and cancelled ones do not count.

**One post, one day.** The accounts of a post in one platform group share one time. A post goes out
on one day on all its accounts where possible, each group in its own best window. An account that
cannot fit that day gets its nearest day that fits, and its reason says so.

**Which day.**

- A post with its own planned day (a week and weekday, or a fixed date) keeps it. It gets the best
  window time that day; if none fits, a time outside the windows that respects the gap, with the
  reason. The daily and weekly limits are then warnings. A planned day outside the campaign's period
  is a warning too, and is not moved. A planned day in the past gets no time.
- A campaign's other posts are spread over the days left in its period (from today or the start date,
  whichever is later, to the end date) by the campaign's pacing: `even`; `front_loaded` (positions
  follow the square of the even position); or `phases` (teaser, launch, sustain and last call take
  25%, 15%, 45% and 15% of the days and 20%, 30%, 30% and 20% of the posts). Each post has a target
  day. Within a tolerance of half the average spacing, the day where every account fits and the
  preferences add up highest is taken; otherwise the nearest day where most accounts fit.
- A post with no planned day, in no campaign with dates, gets no time and the reason.

**Clock changes.** Windows are wall-clock times. A time skipped when the clocks go forward is not
offered, a time repeated when they go back is its first occurrence, gaps are measured in real
minutes, and days and weeks are counted by the local date.

**The answer.** For each account: the recommended time, up to two alternatives, and for each a reason
in words, such as "Tuesday 22 December 14:00: recommended window for LinkedIn (Tuesday 14:00–17:00,
preference 3 of 3); 6 days after the previous post on this account; post 2 of 5, even pacing". When
nothing fits, the reason gives counts: days with no window, days at the daily limit, days in a week at
the weekly limit, and days where every time is past or too close to another post.

### When a time is stored

A time the app worked out is stored on the variant as `planned_at` with the source `calculated`; a
time typed by hand has the source `manual`.

The app stores a time by itself in two cases only (`recalculateCalculatedTimes` and
`recalculatePostTimes` in `apps/api/src/schedule/service.ts`):

1. an account of a post held for approval that has a planned day and no time gets one;
2. when a save changes a held post's own planned day, that post's calculated times are worked out
   again for the new day.

Nothing else changes a stored time: not saving the settings, not changing a campaign's dates, not
attaching a post to a campaign, not saving another post. Those are offered as a **plan**
(`apps/api/src/plans`):

- `POST /api/v1/campaigns/:id/plan` and `POST /api/v1/workspaces/:id/plan` return a preview and write
  nothing. A row is one account: its current time, the proposed time, the reason, the alternatives,
  any problems, and what accepting does. A plan holds draft accounts with no time and, with
  `recalculate: true`, times the app calculated earlier. Times typed by hand, scheduled or published
  are only counted (`leftAlone`).
- `POST /api/v1/workspaces/:id/plan/apply` (managers) takes rows of an account and a time. For a post
  held for approval it sets the planned time and schedules nothing: approval schedules. For a post
  that needs no approval it schedules the account, with the checks of a normal save. A row the owner
  edited is stored as typed by hand. Each row is decided on its own and reported.
- `POST /api/v1/workspaces/:id/recommended-times` answers for one post, saved or not: the
  recommendation and alternatives for each of its accounts. It first lays out the whole campaign
  afresh; if that gives exactly the times a saved post already has, those are the answer, so a post
  that took its times from an accepted plan is told it already has the recommended time. Otherwise
  every time another post has is kept fixed and the post is placed around them, as a campaign plan
  without `recalculate` would place it. A post whose planned day is outside its campaign's period is
  offered a time inside the period; asking changes nothing.

### Where recommended times are shown

- **Campaign page.** A timeline of the campaign's posts by week and day across the period, a warning
  listing each post with a time outside the period, and "Recommend times for this campaign's posts",
  which opens the plan review (`PlanReview`): one block per account with the current time, the
  proposed time (editable), the reason, what accepting does, any problem and the other times. The
  owner accepts the ticked rows or discards the plan. A row whose time was edited is stored as typed
  by hand.
- **Composer and approval page** (`RecommendedSlots`): for a post in a campaign or with a planned
  day, each account shows its recommended time with the reason and up to two other times. A button
  puts a time into that account's time field. Nothing changes until a button is pressed, so a typed
  time is never overwritten.
- **Schedule tab.** After a save, "See what the new settings would change" opens the same review for
  the whole workspace with `recalculate: true`.

"Move to the next free slot" on approval uses the same function over the next 60 days: the nearest
day whose window has the strongest preference, then the first free time in it.

## Approval

`posts.approval_state` is `not_needed` (the default, and what the composer makes), `awaiting_approval`,
`approved` or `rejected`. Awaiting and rejected posts are **held**.

### How a held post is kept

A held post's variants are `draft`, with no `scheduled_at`. The time planned for each account is in
`publication_variants.planned_at`. The engine only reads `scheduled` variants, so nothing in it can see
a held post: it cannot be made ready, claimed, retried or published, it does not wake the scheduler,
and the summary and ready list do not count it. Everything that could schedule a variant checks the
state as well: "Publish now" on a variant is a 409, and "Save and post now" skips every account with the
reason. Saving a held post keeps it held and keeps the times as plans, with no check that a time is in
the future. Only the calendar reads `planned_at`, and only for `awaiting_approval`.

### Putting a post into approval, and out

The composer's "Needs approval before it is scheduled" box sends `holdForApproval`. `true` makes the
post `awaiting_approval` (reopening a rejected one, and turning an approved one back), and its
scheduled accounts become drafts with their times as plans. `false` takes it out of approval and
schedules it as saved, with the usual checks. Leaving it out keeps the state. Putting a post into
approval is refused once an account is published or being published. Posts will later also arrive
through an import and wait here.

### The Needs approval page

`GET /api/v1/approvals?state=awaiting_approval|rejected` lists posts in every workspace the user can
see, in the order they would go out. The page groups them by week and then day. Each card shows the
brand, campaign, code, format, pillar, planned slot and link, the image, the notes to check before
posting in a box of their own, and for each account the caption with its character count, the
problems the platform's rules give (`schedulingProblems`), and the time (which can be edited). The
menu shows how many posts are waiting (`awaitingApproval` in the publishing summary, in posts).

| Action                | Route                                 | Does                                                                                           |
| --------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Approve               | `POST /api/v1/posts/:id/approve`      | Schedules every ticked account (`variantIds`, default all) at its planned time or `times[id]`. |
| Reject                | `POST /api/v1/posts/:id/reject`       | `{ reason? }`. Keeps the post held. It shows under "Rejected".                                 |
| Reopen                | `POST /api/v1/posts/:id/reopen`       | A rejected post goes back to "Needs approval".                                                 |
| Approve all in a week | `POST /api/v1/approvals/approve-many` | Each post on its own. One that cannot be approved is reported and the rest go ahead.           |

- All of them need manage rights on the post's workspace, 403 for an editor and 404 for anyone who
  cannot see the workspace. Approving, rejecting and reopening record who and when
  (`approval_decided_by`, `approval_decided_at`, and the reason in `approval_note`).
- Approving is all or nothing for one post. It is refused with a 422 `cannot_schedule` and a message
  for each account (path `variants.<variantId>`) if an account has no time, a time in the past, or
  breaks a platform rule. `useNextFreeSlot: true` moves accounts whose time is in the past to the next
  free recommended time (see "Recommended times") instead, and a time can be changed by hand with `times`. Accounts
  that are not ticked stay drafts with their planned times. The scheduler is woken afterwards.
- A post can only be approved while `awaiting_approval`. Approving twice, or approving a rejected or
  unreviewed post, is a 409.
- "Approve all in this week" first asks, listing how many posts will be approved and how many cannot
  be and why, and offers to move times that have passed to the next free slot.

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

Each platform has a `publishMode` in `PLATFORM_RULES`: `automatic` (Instagram), `manual` (X,
LinkedIn, TikTok and YouTube) or `either` (Facebook and Discord). An account's own mode is only ever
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
undoes. Nothing else unlinks it. A linked account whose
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

Only Instagram has a hashtag limit (30) and image shape limit, and only Instagram needs an image.
With several images the shape rule is applied to each image and the message names it. `maxImages`
is 20 for Instagram and LinkedIn, 10 for Facebook and Discord, 35 for TikTok, 4 for X and unknown
for YouTube; it is checked only for a post with two or more images. A post holds at most 10.
A Facebook Page post with no image is a text post.
The post model keeps one optional JPEG for every account, so TikTok and YouTube cards on the Ready
to post page say that the app stores images only and the video is added on the platform by hand.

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

| `removal`    | When                                                                                                                | The app can                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `api`        | Facebook linked to a Page, or Discord with a webhook, and the app holds the post's ID                               | Check, and delete on Facebook or Discord |
| `check_only` | Instagram, and the app holds the post's ID                                                                          | Check. The owner deletes it              |
| `by_hand`    | Every other platform, a Facebook or Discord account that is not linked, and any post the app did not publish itself | Nothing. The owner says it is deleted    |

Provider capabilities are optional. `remove(request)` answers `removed`, `already_gone`,
`not_supported`, `not_connected`, `retry` or `failed` (the last three with a message).
`exists(request)` answers `exists`, `gone` or `unknown` (with a message). The Facebook adapter
implements both, with the same login and Page token handling and error classification as
publishing, and never logs a token. The Discord adapter implements both with the account's
webhook (see "The Discord adapter"). The Instagram adapter implements `exists` only. The stand-in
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

Built as foundations: a video can be uploaded, checked, stored and played back, and the functions that
publish it as an Instagram or Facebook reel exist and are tested. **No post can use a video yet** and
no provider calls the reel functions. `docs/video-wiring-notes.md` lists what the next step must do.

### Storage and upload protocol

- A video is a `media_assets` row with `kind = 'video'` (images have `kind = 'image'`), plus
  `duration_ms`, `video_codec`, `has_audio`, `fast_start` and an optional `cover_media_asset_id`
  (an image of the same workspace). `file_size`, `mime_type`, `width` and `height` are the columns
  images already use; `width` and `height` are the size as shown, after rotation. Migration
  `0010_add_video_assets.sql` is additive.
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
- A finished video that no post uses is removed by the existing `cleanUpMedia`, **with the same query
  as images** (not attached to any post by `posts.media_asset_id`, older than 24 hours). A cover is an
  image that no post uses, so `cleanUpMedia` leaves an image alone while a video names it as its
  cover. When videos can be attached to posts through the new post-media relation, that query
  (and the 30-day rule) must change: see `docs/video-wiring-notes.md`.

### Meta reels (not wired)

`publishing/meta-video.ts` holds `publishInstagramReel`, `publishFacebookReel`, `recover...`,
`...ReelExists` and `remove...` as plain functions. They take the Graph client, a token, the public
video address, the caption, an optional cover address and the usual `checkpoint` and
`saveCheckpoint`, and return the providers' outcomes plus `in_progress`, which means "processing is
not finished: call again after `retryAfterMs` with the saved checkpoint, do not count it as an
attempt". Errors are mapped with `classifyGraphError`. The rules are the image providers': a checkpoint
before each step that can make the post public, an unclear publish settled by asking the platform,
`uncertain` only when it cannot be asked. Instagram: container with `media_type=REELS`, poll
`status_code`, `media_publish`. Facebook: `video_reels` `start`, the `file_url` header on
`rupload.facebook.com`, `finish` with `video_state=PUBLISHED`, poll the video's `status`. Instagram
reels cannot be deleted from here (no `instagram_manage_contents`); Facebook deletion is UNVERIFIED.
Research and unverified points are in `docs/setup/meta-app.md`, "Video reels".

### Web

`VideoUpload` (`apps/web/src/components/VideoUpload.tsx`) is built and tested but mounted in no page.
It checks the file in the browser (type, size, and length and shape through a `<video>` element), sends
parts one at a time with progress, retries a failed part three times with a growing wait, pauses and
resumes, remembers the upload in `localStorage` so choosing the same file after a reload sends only
the missing parts, cancels, plays the stored file with the native player (which seeks through the
range support above), and picks a cover through the existing image upload. The Content Security Policy
in `apps/web/public/_headers` gained `media-src 'self' blob:` (the `blob:` is for the length check).

## Web app: navigation and layout

The web app is React with react-router. Everything below is in `apps/web/src`.

**Shell.** `components/Shell.tsx` draws a skip link, a sticky 56px top bar and the page. The top bar holds the mark and "Social Publisher" as one link to `/`, the venture switcher, the search button, the "New post" link (hidden on `/posts/new` and `/posts/:postId`, where the composer's own Save is the one signal-coloured button) and the user menu (who is signed in, the theme choice, a link to System, Sign out). From 64rem wide the eight sections are a sidebar. Below that they are a bottom tab bar (This week, Calendar, Posts, Ready to post, More); "More" opens a sheet with all eight sections and System. Only one `Main` navigation is rendered at a time (`useMediaQuery`). After moving to another page focus moves to `<main>`, unless the address has a hash.

**Routes.** All inside the shell, after sign-in.

| Address                                                                  | Page                                                                                                              |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `/`                                                                      | This week                                                                                                         |
| `/calendar`                                                              | Calendar of all ventures, or of the chosen venture with a brand filter                                            |
| `/posts`, `?filter=`                                                     | Posts list (`GET /posts`)                                                                                         |
| `/posts/new`, `/posts/:postId`                                           | Composer. The venture is the chosen one, the only one, one picked first, or the post's own                        |
| `/needs-approval`, `/ready-to-post`                                      | As before, filtered by the chosen venture                                                                         |
| `/campaigns`, `/campaigns/:campaignId`                                   | Campaigns grouped by venture; one campaign                                                                        |
| `/accounts`, `?status=needs_attention`, `?account=<id>`, `?add=1`        | All accounts (`GET /accounts`); the one place accounts are managed: Manage opens an account's panel under its row |
| `/accounts/meta`, `/accounts/add`                                        | Instagram and Facebook connection; add accounts from a list                                                       |
| `/ventures`, `/ventures/:workspaceId`, `/ventures/:workspaceId/schedule` | Ventures; one venture's settings and brands with a count of accounts; schedule settings                           |
| `/system`                                                                | System status                                                                                                     |

Old addresses redirect with `replace` and keep the query string and hash: `/workspaces` to `/ventures`; `/workspaces/:id` to `/ventures/:id`; `/workspaces/:id/calendar|posts|posts/new|campaigns` to `/calendar|/posts|/posts/new|/campaigns` with `?venture=:id`; `/workspaces/:id/posts/:postId` to `/posts/:postId`; `/workspaces/:id/campaigns/:campaignId` to `/campaigns/:campaignId`; `/workspaces/:id/schedule` to `/ventures/:id/schedule`; `/meta-accounts` and `/instagram-accounts` to `/accounts/meta` (the `meta` result parameter survives); `/add-accounts` to `/accounts/add`.

**Venture filter.** `VentureProvider` (`venture.tsx`) reads `listWorkspaces` once and exposes `useVenture()`. The choice is in `sessionStorage` (`sp-venture`). `?venture=<id>` or `?venture=all` wins and is then removed with `replace`; an unknown id means "All ventures". Pages render only once the list is read, so they never ask for the wrong venture first. A filtered page says "Showing <venture> only." with a "Show all ventures" button. Pages that need one venture's data (`useWorkspace()`) get it from `WorkspaceProvider`, resolved from the address, the post or the campaign.

**Attention.** `AttentionProvider` (`attention.tsx`) reads `GET /attention?workspaceId=` after the ventures are known, every 60 seconds, when the venture changes and on `refresh()`. A failed read keeps the last answer. It feeds the counts in the navigation and the "Needs you" list on This week.

**Accounts page.** `pages/AccountsPage.tsx` holds the table, the "Add an account" form and one open panel. The open account is `?account=<id>`; `components/AccountControls.tsx` holds the panel (`AccountPanel`: status in words, profile address, Discord webhook, reconnection help, delete), the add form (venture, then brand, never defaulted when a venture has several) and the connection chips. An account that the venture filter or the status filter hides is still shown in its panel, with a note naming its venture when that differs; the page then reads `GET /accounts` once more without a venture to find it. Closing returns focus to the row's Manage button. `/ventures/:id#account-<id>` redirects to `/accounts?account=<id>` (`OldAccountAddress` in `redirects.tsx`).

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

### Calendar and Posts list

- `components/Calendar.tsx` groups each day's entries with `groupEntriesByPost` (`thisWeek.ts`) and
  draws each row with `PostBox` (`components/PostBox.tsx`), which This week's status words share
  through `RowStatus`. Venture stripe colours come from `ventureColour` and the `--venture-1..4` tokens.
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
caption, Open <platform>, Download image and Mark as posted, and a Details disclosure with the full
caption, the image, the post address field and, read with `GET /posts/:id` when Details is first
opened, the check notes and the link. An overdue row says "Overdue by N days" or hours
(`overdueText`). After Mark as posted the row leaves the list, a banner says what was marked and
lists everything marked in the visit with Undo (`POST /variants/:id/undo-posted`), the counts
refresh, and focus moves to the next row's first button (or to the banner when none is left).

## Import API

The post generator (a separate tool) sends posts to the app through `/api/v1/import/*`. The routes
and rules are in [IMPORT-API.md](IMPORT-API.md); this is how they are built.

- **Keys.** An owner or admin of the organisation makes, lists and revokes import keys in the app
  (`apps/api/src/import/keys.ts`, table `import_keys`). A key is `sp_import_` and 32 random bytes
  (base64url). Only its SHA-256 is stored, the same way as a session token, plus the first 14
  characters to tell keys apart. The whole key is in the answer to the request that makes it, once.
  Revoking sets `revoked_at`, and the next request already fails.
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

## API

Every error has the shape `{ "error": { "code", "message", "fields"? } }`.

| Route                                                                | Answers                                                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /api/v1/health`                                                 | The app is up.                                                                                   |
| `GET /api/v1/health/ready`                                           | The database answers and a wake-up is pending. 503 if not.                                       |
| `GET /api/v1/oauth/meta/start`                                       | Starts the organisation's Meta login. Redirects.                                                 |
| `GET /api/v1/oauth/meta/callback`                                    | Ends the Meta login. Redirects.                                                                  |
| `GET /api/v1/organisations/:id/instagram`                            | The login's state, every Instagram account and Facebook Page, with assignments.                  |
| `PUT /api/v1/organisations/:id/instagram/accounts/:id/assignment`    | Assigns an Instagram account to a workspace and brand.                                           |
| `DELETE /api/v1/organisations/:id/instagram/accounts/:id/assignment` | Stops using an Instagram account.                                                                |
| `PUT /api/v1/organisations/:id/facebook/pages/:id/assignment`        | Assigns a Facebook Page to a workspace and brand.                                                |
| `DELETE /api/v1/organisations/:id/facebook/pages/:id/assignment`     | Stops using a Facebook Page.                                                                     |
| `POST /api/v1/organisations/:id/instagram/refresh`                   | Reads the accounts and Pages from Meta again.                                                    |
| `DELETE /api/v1/organisations/:id/instagram/connection`              | Deletes the stored login. Assignments are kept.                                                  |
| `PATCH /api/v1/accounts/:id`                                         | Changes an account's profile address.                                                            |
| `PUT /api/v1/accounts/:id/discord-webhook`                           | Checks, encrypts and stores a Discord account's webhook. Managers only.                          |
| `DELETE /api/v1/accounts/:id/discord-webhook`                        | Removes it: the account is posted by hand again. Refused while posts wait.                       |
| `GET /api/v1/workspaces/:id/campaigns`                               | The workspace's campaigns with counts of posts.                                                  |
| `POST /api/v1/workspaces/:id/campaigns`                              | Creates a campaign. Managers only.                                                               |
| `GET /api/v1/campaigns/:id`                                          | A campaign, its posts in schedule order and what deleting it would reach.                        |
| `PATCH /api/v1/campaigns/:id`                                        | Changes a campaign. Managers only.                                                               |
| `POST /api/v1/campaigns/:id/delete`                                  | Deletes the campaign and its posts, one by one. Needs the name typed. Reports each post.         |
| `POST /api/v1/campaigns/:id/delete-keep-posts`                       | Deletes the campaign and keeps its posts.                                                        |
| `GET`, `PUT /api/v1/workspaces/:id/schedule-settings`                | Reads or saves the schedule settings. Managers only.                                             |
| `POST /api/v1/campaigns/:id/plan`                                    | Previews recommended times for a campaign's posts. Writes nothing.                               |
| `POST /api/v1/workspaces/:id/plan`                                   | The same for every post of the workspace.                                                        |
| `POST /api/v1/workspaces/:id/plan/apply`                             | Stores accepted times, each on its own. Managers only.                                           |
| `POST /api/v1/workspaces/:id/recommended-times`                      | Recommended times and alternatives for the accounts of one post.                                 |
| `GET /api/v1/approvals`                                              | Posts waiting for approval, or rejected (`?state=rejected`).                                     |
| `POST /api/v1/posts/:id/approve`                                     | Approves a post and schedules its ticked accounts.                                               |
| `POST /api/v1/posts/:id/reject`                                      | Rejects a post that is waiting for approval.                                                     |
| `POST /api/v1/posts/:id/reopen`                                      | Puts a rejected post back into approval.                                                         |
| `POST /api/v1/approvals/approve-many`                                | Approves several posts, each on its own.                                                         |
| `GET /api/v1/ready-to-post`                                          | Posts waiting to be made by hand, oldest first. `?workspaceId=` narrows it.                      |
| `GET /api/v1/publishing/summary`                                     | Counts of accounts by status. `?workspaceId=` narrows it.                                        |
| `GET /api/v1/attention`                                              | What needs the person: counts and newest items. `?workspaceId=` narrows it.                      |
| `GET /api/v1/search`                                                 | Posts, campaigns and accounts containing `?q=`. `?workspaceId=` narrows it.                      |
| `GET /api/v1/posts`                                                  | Posts in every workspace the user can see. `?workspaceId=`, `?filter=`.                          |
| `GET /api/v1/accounts`                                               | Accounts in every workspace the user can see. `?workspaceId=` narrows it.                        |
| `POST /api/v1/variants/:id/mark-posted`                              | Marks a ready post as posted by hand.                                                            |
| `POST /api/v1/variants/:id/undo-posted`                              | Puts a post marked as posted back on the ready list.                                             |
| `POST /api/v1/variants/:id/check`                                    | Asks the platform whether a published post is still there. Changes nothing.                      |
| `POST /api/v1/variants/:id/delete-from-platform`                     | Deletes a published post on its platform, then marks it deleted.                                 |
| `POST /api/v1/variants/:id/mark-deleted`                             | Marks a published post as deleted, after asking the platform where it can.                       |
| `POST /api/v1/posts/:id/delete-from-accounts`                        | Deletes the named (or every) published account's post from its platform. The post stays.         |
| `DELETE /api/v1/posts/:id`                                           | Deletes a post, from the platforms first where the app can.                                      |
| `GET`, `POST /api/v1/organisations/:id/import-keys`                  | Lists, or makes, import keys. The whole key is in the answer to the `POST` only. Owner or admin. |
| `POST /api/v1/import-keys/:id/revoke`                                | Revokes an import key at once. Owner or admin.                                                   |
| `/api/v1/import/*`                                                   | The import API, for the generator, with an import key only. See [IMPORT-API.md](IMPORT-API.md).  |

## Not built yet

Refreshing Instagram connections automatically: when one expires, the account shows "Reconnect needed" and the user connects again.

Showing "Imported" and the last import time on the approval page and the post page. The API already
sends `source`, `importRef` and `lastImportedAt` with every post.

Sending video files through the import API.

Learning recommended windows from the owner's own results. The app collects no engagement data yet.
The design is in `docs/POSTING-TIMES.md`.

Attaching stored videos to posts (the video foundations are in "Video"), and publishing them. Until then their posts are made by hand: see "Carousels and videos are
posted by hand".
