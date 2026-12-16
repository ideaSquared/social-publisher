# Drafts API

For whoever writes the drafting step of the post generator. A draft is the generator's content
script for one post: the words, the format and where it goes. The app builds a post from each draft
on its own, and that post then waits for the owner's approval, as every imported post does.

A key that holds a draft can do three things with it: write it, change it by writing it again, and
read it back. A different key, the builder's, takes drafts, builds the posts and reports the result.
No key can publish, approve, schedule or delete anything.

All paths are under `/api/v1/import`, and every request carries an import key, as in
[IMPORT-API.md](IMPORT-API.md#1-authentication). The app's address in the examples is
`https://social.ideasquared.co.uk`. All example data is made up.

## Contents

1. [Which key to use](#1-which-key-to-use)
2. [`GET /context`](#2-get-apiv1importcontext)
3. [`PUT /drafts/:key`](#3-put-apiv1importdraftskey)
4. [The content script](#4-the-content-script)
5. [`GET /drafts/:key`](#5-get-apiv1importdraftskey)
6. [States and what writing again does](#6-states-and-what-writing-again-does)
7. [Building: list, claim, extend, result](#7-building-list-claim-extend-result)
8. [Errors](#8-errors)
9. [Limits](#9-limits)
10. [An example in shell](#10-an-example-in-shell)
11. [Suggesting a campaign](#11-suggesting-a-campaign)
12. [Trend drafts](#12-trend-drafts)
13. [Drafts that need game footage](#13-drafts-that-need-game-footage)

## 1. Which key to use

The owner makes the key in the app: **System status > Import keys**, and chooses its scope.

| Scope    | May do                                                                                                           |
| -------- | ---------------------------------------------------------------------------------------------------------------- |
| `drafts` | Read `GET /whoami`, `GET /context` and `GET /drafts/:key`, and write drafts and campaign suggestions with `PUT`. |
| `build`  | Read those three, and build posts. It cannot write drafts or campaign suggestions.                               |
| `full`   | Everything.                                                                                                      |

Use a `drafts` key for the step that writes drafts. A request the key's scope does not cover gets
`403` and `key_scope`.

## 2. `GET /api/v1/import/context`

What to read before writing a draft, so it fits what is already there. Every scope may call it.

```json
{
  "ventures": [
    {
      "id": "6f1c0b6e-0000-4000-8000-000000000001",
      "name": "Example Workspace",
      "timezone": "Europe/London",
      "scheduleWeek1Start": "2027-01-04"
    }
  ],
  "brands": [
    {
      "id": "6f1c0b6e-0000-4000-8000-000000000002",
      "name": "Example Brand",
      "venture": "Example Workspace",
      "ventureId": "6f1c0b6e-0000-4000-8000-000000000001",
      "timezone": "Europe/London",
      "accounts": [{ "platform": "instagram", "name": "example_brand" }],
      "campaigns": [
        {
          "name": "Spring launch",
          "stage": "awareness",
          "type": "Always-on",
          "status": "active",
          "startDate": "2027-03-01",
          "endDate": "2027-03-31",
          "goal": "Get sign-ups",
          "audience": "Landlords",
          "callToAction": "Join the waiting list",
          "watchFor": "No promises about dates"
        }
      ],
      "campaignSuggestions": [
        { "key": "SUG-001", "name": "Autumn renewals", "state": "suggested" },
        { "key": "SUG-002", "name": "Winter warm-up", "state": "dismissed" }
      ],
      "pillars": ["Education", "Stories"],
      "recent": [
        {
          "code": "EX-012",
          "title": "Three tips for move-in day",
          "pillar": "Education",
          "format": "card",
          "campaign": "Spring launch",
          "platforms": ["instagram"],
          "plannedDate": "2027-03-04",
          "kind": "post",
          "state": "awaiting_approval",
          "postKind": "standard",
          "trendSound": null,
          "trendUseBy": null
        }
      ],
      "codes": ["EX-001", "EX-012"]
    }
  ]
}
```

- `accounts[].name` is the name to use for an account, as in `GET /whoami`.
- `campaigns` are the ones still open. A campaign whose dates have passed is left out. `status` is
  the one its dates give today: `planned`, `active` or `paused`. A draft may name any campaign that
  exists for the brand, but only the open ones are listed here, and only those are worth using.
- `campaignSuggestions` are the campaigns already suggested for the brand: `suggested` ones are
  waiting for the owner, and `dismissed` ones were turned down. Do not suggest those names again
  ([section 11](#11-suggesting-a-campaign)). They are not campaigns and are never in `campaigns`.
- `pillars` is every pillar used by a post, a draft or an external post of the brand.
- `recent` is what was created in the last 28 days, or planned for a date in the last 28 days or
  later. `kind` is `post`, `draft` or `external`. For a post `state` is its approval state; for a
  draft it is the draft's state; for an external post it is `external`. An external post is a post
  that was handled outside the app (see [IMPORT-API.md](IMPORT-API.md#14-external-posts)): treat it
  as taken, but it is not in the app's posts. It is recent when its `plannedDate` is in the window,
  or, with no date, when it was recorded in the last 28 days. `plannedDate` is null when the item has no plan, or when its plan is a week
  and weekday and the venture has no week 1 start.
- In `recent`, `postKind` is `trend` for a trend post or a trend draft and `standard` otherwise
  (always for an external post), with the trend's `trendSound` and `trendUseBy` (null when not
  set). Read them so the same trend is not drafted twice.
- In `recent`, `buildOn` is `local` for a draft that needs game footage from the owner's PC and
  `any` otherwise (always for a post or an external post).
- `codes` is every post code, draft key and external post key already used for the brand, so you can choose the next
  number that is free.
- `scheduleWeek1Start` is the Monday that week 1 starts on, or null when the owner has not set the
  schedule. Use it to turn a week and weekday into a date.

## 3. `PUT /api/v1/import/drafts/:key`

Writes one draft. The key is yours to choose: letters, numbers, hyphens and underscores, starting
with a letter or number, at most 40 characters, and not case-sensitive. It becomes the post code of
the post built from the draft. `Content-Type: application/json`, at most 256 KiB.

Unknown fields are refused. The body describes the whole draft: a field you leave out is empty.

| Field                              | Rules                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `brand` or `brandId`               | One of them. The name is matched as in [IMPORT-API.md](IMPORT-API.md#9-matching-rules).                  |
| `title`                            | 1 to 120 characters. Never published.                                                                    |
| `format`                           | `text`, `card`, `carousel` or `video`.                                                                   |
| `platform`                         | The main platform, as the sheet writes it: `Instagram`, `X`, `LinkedIn`.                                 |
| `alsoPostTo`                       | Optional list of other platforms. The main platform is ignored if it is repeated here.                   |
| `campaign`                         | Optional. The name of a campaign that **already exists** for the brand. A draft never makes one.         |
| `pillar`                           | Optional, up to 100 characters.                                                                          |
| `content`                          | 1 to 20,000 characters. See [the content script](#4-the-content-script).                                 |
| `checkNotes`                       | Optional, up to 5,000 characters: what the owner should check before approving.                          |
| `link`                             | Optional `https` address, up to 500 characters.                                                          |
| `plannedWeek` and `plannedWeekday` | Both, or neither. 1 to 7 for the weekday, 1 for Monday.                                                  |
| `plannedDate`                      | `YYYY-MM-DD`. Use this or a week and weekday, not both.                                                  |
| `music`                            | Optional, up to 200 characters.                                                                          |
| `sources`                          | Optional, up to 30 of `{ "claim", "source" }`, each up to 500 characters.                                |
| `kind`                             | Optional. `"trend"` or `"standard"` (left out: `standard`). See [trend drafts](#12-trend-drafts).        |
| `trendSound`                       | Optional. The sound or trend to use: a name or a link, up to 500 characters. `""` is none.               |
| `trendUseBy`                       | Optional. `YYYY-MM-DD`: the last day the trend is worth posting.                                         |
| `buildOn`                          | Optional. `"local"` or `"any"` (left out: `any`). See [game footage](#13-drafts-that-need-game-footage). |

```json
{
  "brand": "Example Brand",
  "campaign": "Spring launch",
  "title": "Move-in day checklist",
  "format": "carousel",
  "platform": "Instagram",
  "alsoPostTo": ["LinkedIn"],
  "pillar": "Education",
  "content": "Slides:\n1. Check the meter reading\n2. Take photos of every room\nCaption: Your first week, sorted.",
  "checkNotes": "Confirm the notice period is still 24 hours.",
  "plannedWeek": 3,
  "plannedWeekday": 2,
  "sources": [{ "claim": "24 hours' notice", "source": "Example guidance, 2026" }]
}
```

The answer:

```json
{
  "outcome": "created",
  "key": "EX-013",
  "state": "queued",
  "revision": 1,
  "webPath": "/drafts#5a3f0c1e-0000-4000-8000-000000000003",
  "warnings": []
}
```

- `outcome` is `created` (status 201), `updated` or `unchanged` (status 200).
- `warnings` says what does not stop the draft being kept. It is sent every time the draft is
  written, including when the outcome is `unchanged`. The warnings are:
  - a platform the brand has no account for;
  - the planned date is outside the dates of the campaign the draft names ("The planned date
    2027-04-15 is outside the dates of the campaign "Spring launch" (2027-03-01 to 2027-03-31). The
    draft was kept as it is."). A campaign without dates never gives this one;
  - the planned date has already passed ("The planned date 2027-01-05 has already passed. The draft
    was kept as it is."), judged by the date in the venture's time zone.

  - a trend draft with a planned day ("A trend is posted by hand from Trends and is never
    scheduled, so its planned day is kept but not used."). A trend never gets the two date
    warnings above.

  A planned week and weekday count as a date only when the venture has a week 1 start. None of
  these refuses the draft.

- **A key belongs to the brand it was made for.** Writing a key that already belongs to a draft of
  a different brand gets `409` and `conflict`, and nothing is changed. Use a new key for the other
  brand. (The owner can still move a draft between brands in the app.)
- `webPath` is where the owner can see the draft in the app.

## 4. The content script

`content` is the generator's own script for the post. The app reads it by its headings. A heading
is one of the words below at the start of a line, followed by a colon. Anything else is text under
the heading above it. A list item starts with `-`, `*`, a bullet, or a number followed by `.` or `)`.

| Heading                 | Meaning                                                         |
| ----------------------- | --------------------------------------------------------------- |
| `Hook:`                 | The opening of a video.                                         |
| `Beats:`                | A list: what happens in a video.                                |
| `Close:`                | The last words on screen in a video, such as a call to action.  |
| `Slides:`               | A list: one item for each slide of a carousel.                  |
| `Caption:`              | The words to post.                                              |
| `Caption for LinkedIn:` | The words to post on that platform instead of the main caption. |
| `Stat:` and `Label:`    | A card's big figure and what it measures.                       |
| `Quote:`                | A card's quotation.                                             |
| `Shots:`                | A list: one item for each shot of game footage in a video.      |
| `Visuals:`              | A list: the picture or clip behind each scene of a video.       |

What each format needs. Every problem is reported at once, so you can fix them together.

- **video:** a `Hook:`, a `Beats:` list with at least one item, and a `Caption:`.
  `Close:` is optional. Without it, the video's last frame says "Follow along.", so write one for
  every video that is not a trend. Leave it out of a trend: its last beat is the punchline.
- **carousel:** a `Slides:` list with at least one slide, each with something to say, and a
  `Caption:`. A leading `Slide 3:` label is allowed and does not count as the slide's words.
- **card:** text before the first heading, or a `Quote:`, or a `Stat:` with a `Label:`; and a
  `Caption:`.
- **text:** some text.
- A draft whose `platform` or `alsoPostTo` includes Instagram cannot be `text`, because Instagram
  needs a picture or a video.
- **Shots:** for a video acted out with footage from the owner's game (see
  [section 13](#13-drafts-that-need-game-footage)). One list item per shot, in order:
  `start–end s: shot name — what happens`, for example `- 0–3 s: paddocks — the pig wallows`. The
  times are seconds from the start of the video; the dash between them may be `-`, `–` or `—`, and
  the `s` may be left out. The shot name is one of the game's named camera shots (letters, digits,
  `-` and `_`; see [the known shots](#the-games-shots)); what happens follows `—`, `–` or `-` and
  may be left out. A shot lasts more than 0 and at most 60 seconds. Rules:
  - only a `video` may have `Shots:` ("Only a video can have "Shots:". ...");
  - the list needs at least one item, and each must read as a shot;
  - a draft with `Shots:` must have `"buildOn": "local"`. Otherwise it is refused with the message
    `A draft with "Shots:" needs game footage from the owner's PC, so set buildOn to "local".`
    (path `buildOn`).

  `Shots:` is never put on screen. The `Hook:`, `Beats:` and `Caption:` rules of a video still apply.

- **Visuals:** optional, only for a video ("Only a video can have "Visuals:". ..."). One list item
  per scene, in order: the hook first, then each beat (the close is the brand's end card). Each item
  is `stock: <words to search for>` (commercially licensed stock from Pixabay), `file: <name>` (a
  photo, clip or folder in the generator's `media/<Brand>/` library) or `brand` (no picture). A scene
  with no item gets the next file from the brand's library. Never put on screen.

**Writing a video that gets watched.** The generator shows the hook all at once from the first
frame, then each beat word by word over its own picture, cutting on the music's beat. The
generator's claims check warns when these are broken:

- Hook: at most 10 words. A claim, a question or a surprise that makes someone stop. Not a title,
  not the brand's name.
- Beats: at most 5, each at most 10 words (about 6 is best). One idea each, building to the close.
- Visuals: say what should be seen for each line, concretely (`stock: muddy wellies in a farmyard`,
  not `stock: farming`). Never stock pictures of real people's faces for a claim about them, and
  never a stock animal presented as one that is up for adoption.

```text
Hook: Copy the pig.
Beats:
- Me at 9am
- Me at 2am
Shots:
- 0–3 s: paddocks — the pig runs from the farmer
- 3–5 s: yard — the farmer falls in the mud
Caption: Copy the pig. #muckin #indiegame
```

Content that does not fit is refused with `422` and `invalid_content`, and nothing is saved. The
answer has one entry in `fields` for each problem, all with the path `content` except the
`buildOn` one above.

## 5. `GET /api/v1/import/drafts/:key`

Any scope may read a draft. It has the field names of the `PUT` body, so you can compare what you
sent with what was kept (`brand` and `campaign` are names), and then:

```json
{
  "key": "EX-013",
  "state": "failed",
  "revision": 2,
  "resultMessages": [
    {
      "level": "error",
      "rule": "caption_too_long",
      "detail": "The LinkedIn caption is 3,214 characters."
    }
  ],
  "rejectedNote": null,
  "post": { "id": "7c1d0a2f-0000-4000-8000-000000000004", "approvalState": "awaiting_approval" },
  "webPath": "/drafts#5a3f0c1e-0000-4000-8000-000000000003",
  "createdAt": "2027-02-01T09:00:00.000Z",
  "updatedAt": "2027-02-01T09:05:00.000Z"
}
```

plus every field above (`brand`, `brandId`, `title`, `format`, `platform`, `alsoPostTo`, `campaign`,
`pillar`, `content`, `checkNotes`, `link`, `plannedWeek`, `plannedWeekday`, `plannedDate`, `music`,
`sources`, `kind`, `trendSound`, `trendUseBy`, `buildOn`). `kind` is always there (`standard` when it
was left out), and so is `buildOn` (`any` when it was left out); `trendSound` and `trendUseBy` are
null when not set. `post` is null until a post has been built. `404` when no draft has that key.

## 6. States and what writing again does

| State      | Means                                                                         |
| ---------- | ----------------------------------------------------------------------------- |
| `queued`   | Waiting to be built.                                                          |
| `building` | Being built now.                                                              |
| `built`    | A post has been built from it. The owner approves the post in Needs approval. |
| `failed`   | The build could not finish. `resultMessages` says why.                        |
| `rejected` | The owner rejected it, and may say why in `rejectedNote`.                     |

Writing a key that already has a draft:

- **Same content:** `unchanged`. Nothing moves, whatever the state. Repeating a request is safe.
- **Changed content:** `updated`. `revision` goes up by one, and the draft goes back to `queued`
  from `queued`, `building`, `built` or `failed`. A build in progress is abandoned, so its result is
  refused when it arrives. A `rejected` draft stays `rejected`, with its new content.
- **Changed content, but its post has already gone out** (any account published, publishing or
  deleted): `409` and `post_locked`. Nothing changes.
- **A post with that key exists and was not built from this draft:** `409`. Choose another key.

Only the owner can reject, reopen, build again or delete a draft, in the app. A key cannot.
The builder takes a draft with a claim (section 7).

## 7. Building: list, claim, extend, result

For the builder: a key with the `build` or `full` scope. A `drafts` key gets `403` and `key_scope` on
all of these. The builder takes drafts, builds the post for each with `PUT /posts/:key` (using the
draft's key as the post's key), and then reports the result.

A draft in the answers below has the field names of the `PUT` body (`brand` and `campaign` are
names), plus `key`, `state`, `revision` and `leaseExpiresAt`.

### `GET /drafts?state=queued`

The drafts in a state, oldest first, at most 100, as `{ "drafts": [...] }`. `state` is `queued` when
left out. `queued` also lists drafts being built whose claim has run out, because they can be
claimed. It changes nothing. A draft in `GET /drafts/:key` and in this list has no `claimToken`.

### `POST /drafts/claim`

Takes drafts to build. Body, all optional:
`{ "limit": 10, "builder": "laptop", "keys": ["EX-013"], "buildOn": "any" }`.
`limit` is 1 to 20 (10 if left out). `builder` is up to 100 characters, shown to the owner. `keys`
is up to 20 keys: take only those, and only if they can be claimed. `buildOn` is `any` (the
default) or `local`: take only drafts with that `buildOn`. A builder that sends nothing gets
exactly what it got before, except drafts that need game footage, which only a claim with
`"buildOn": "local"` takes (the owner's PC; [section 13](#13-drafts-that-need-game-footage)).

It takes drafts that are `queued`, or `building` with a claim that has run out, oldest first. Each
becomes `building`, with a claim that lasts 30 minutes and a new `claimToken`. The token is shown
here once and the app keeps only a hash of it. Two claims never get the same draft.

```json
{
  "drafts": [
    {
      "key": "EX-013",
      "state": "building",
      "revision": 2,
      "claimToken": "Zk3...43 characters",
      "leaseExpiresAt": "2027-02-01T09:30:00.000Z",
      "brand": "Example Brand",
      "title": "Move-in day checklist",
      "format": "carousel",
      "platform": "instagram",
      "alsoPostTo": ["linkedin"],
      "campaign": "Spring launch",
      "content": "Slides:\n1. ...",
      "plannedWeek": 3,
      "plannedWeekday": 2,
      "kind": "standard",
      "trendSound": null,
      "trendUseBy": null,
      "buildOn": "any"
    }
  ]
}
```

The list has every field of `GET /drafts/:key`, so the builder sees `kind`, `trendSound` and
`trendUseBy` and can send them on the post ([section 12](#12-trend-drafts)). If nothing can be claimed, `drafts` is empty.

### `POST /drafts/:key/extend`

Body `{ "claimToken": "..." }`. Gives 30 minutes more, counted from now, for a slow build such as a
video. Answer `{ "key", "leaseExpiresAt" }`. `409` and `stale_claim` if the claim is no longer
held (below).

### `POST /drafts/:key/result`

Body:

```json
{
  "claimToken": "Zk3...",
  "revision": 2,
  "outcome": "built",
  "messages": [{ "level": "warning", "rule": "alt_text", "detail": "The alt text is short." }]
}
```

- `outcome` is `built` or `failed`. `messages` is up to 100 of `{ level: "error" | "warning", rule,
detail }` (rule up to 100 characters, detail up to 1,000). The owner sees them.
- **`built`** needs the post to exist already: send it with `PUT /posts/:key` first. If no
  imported post has the draft's key, the answer is `422` and `post_missing`, and the claim stays
  valid, so the builder can send the post and try again. The post is linked to the draft, and the
  draft becomes `built`. The post waits for the owner's approval as usual, unless it is a trend
  ([section 12](#12-trend-drafts)).
- **`failed`** makes the draft `failed`, with the messages. Nothing is linked.
- Answer: `{ "key", "state", "revision", "post": { "id", "approvalState" } | null }`.
- **A claim that is no longer held** gets `409` and `stale_claim`, and nothing changes. A claim is
  no longer held when the token is not the current one, the 30 minutes have run out, the draft is
  not `building` (the owner rejected it, or edited it and so queued it again), or `revision` is
  not the draft's. The builder should just move on: the next claim gets the new version.
- **The same result sent again** (same token, revision and outcome) after it was accepted gets
  `200` and the same answer, and changes nothing. So a result that got no answer can be sent again.

The owner's edit during a build, a rejection, and a claim that ran out and was given to another
builder all make the first builder's result stale.

## 8. Errors

The shape is the one in [IMPORT-API.md](IMPORT-API.md#10-errors). These are the ones drafts add.

| Status | `code`              | When                                                                                                                               |
| ------ | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `validation_failed` | The body is not valid: not JSON, an unknown or missing field, a bad value or key.                                                  |
| 403    | `key_scope`         | The key's scope does not allow this request.                                                                                       |
| 404    | `not_found`         | No draft has that key (`GET`).                                                                                                     |
| 409    | `post_locked`       | The draft's post has gone out, so the draft cannot change.                                                                         |
| 409    | `conflict`          | A post that was not built from this draft already has the key, or the draft (or campaign suggestion) belongs to a different brand. |
| 409    | `code_taken`        | An external post has the key. Nothing was saved. Choose another key.                                                               |
| 422    | `validation_failed` | The brand cannot be matched.                                                                                                       |
| 422    | `unknown_campaign`  | The campaign does not exist for that brand. Nothing is created.                                                                    |
| 422    | `invalid_content`   | The content does not fit its format. `fields` lists each problem.                                                                  |
| 409    | `stale_claim`       | The claim on the draft is no longer held. Nothing was changed.                                                                     |
| 422    | `post_missing`      | `built` was reported but no imported post has the draft's key. Send the post first.                                                |
| 429    | `draft_limit`       | The key has made 20 drafts in the last 24 hours. `Retry-After` says how many seconds to wait.                                      |
| 429    | `suggestion_limit`  | The key has made 2 campaign suggestions in the last 24 hours. `Retry-After` says the wait.                                         |

## 9. Limits

- 20 new drafts for each key in any 24 hours. Writing a draft that already exists does not count.
  The count is kept by the app, so it is the same after the app restarts.
- 256 KiB for a request body.
- A claim lasts 30 minutes and can be extended. A claim takes 1 to 20 drafts.
- The key `claim` cannot be used for a draft.
- Content up to 20,000 characters, 30 sources, 100 result messages.
- 2 new campaign suggestions for each key in any 24 hours (section 11).

## 10. An example in shell

```sh
KEY="sp_import_..."          # a key with the drafts scope
BASE="https://social.ideasquared.co.uk/api/v1/import"

# 1. Read what is there.
curl -s -H "Authorization: Bearer $KEY" "$BASE/context"

# 2. Write a draft.
curl -s -X PUT "$BASE/drafts/EX-013" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"brand":"Example Brand","title":"Move-in day checklist","format":"text","platform":"LinkedIn","content":"Moving in this week? Read the meter first.","plannedWeek":3,"plannedWeekday":2}'

# 3. Read it back later, to see whether it was built.
curl -s -H "Authorization: Bearer $KEY" "$BASE/drafts/EX-013"
```

## 11. Suggesting a campaign

The weekly drafting task writes content **based on campaigns that already exist**. It never creates
a campaign. If it thinks a campaign is missing, it may **suggest** one. A suggestion is only a note
for the owner: it is shown on the Campaigns screen, and becomes a campaign only if the owner
chooses "Review and create". A draft cannot use a suggestion; it can name only a campaign that
exists, so a draft naming a suggested campaign still gets `422` `unknown_campaign` until the owner
has approved it.

Scopes `drafts` and `full` may write and read suggestions. A `build` key gets `403` `key_scope`.

### `PUT /api/v1/import/campaign-suggestions/:key`

`:key` is a key of your own choosing, with the same rules as a post code. Writing the same key again
changes the suggestion while it is waiting.

```json
{
  "brand": "Example Brand",
  "name": "Autumn renewals",
  "goal": "Get more renewals",
  "audience": "Existing landlords",
  "callToAction": "Renew today",
  "startDate": "2027-09-01",
  "endDate": "2027-09-30",
  "reason": "Renewals dipped last autumn, and three posts could be built around the reminder.",
  "sources": [{ "claim": "Renewals fell 12%", "source": "Internal report, October 2026" }]
}
```

- Send `brand` (a name) or `brandId`, not both. `name` follows the rules for a campaign name (1 to
  100 characters). `reason` is required, at most 1,000 characters. `goal`, `audience`,
  `callToAction`, the two dates and `sources` (at most 30, each `claim` and `source` up to 500
  characters) are optional. The dates follow the campaign rules: both or neither, the end on or
  after the start, at most 731 days. Unknown fields are refused with `400`.
- A campaign needs a period, so if you give no dates the owner must enter them before it can be
  created.

The answer is `{ outcome, key, state, webPath, message }`. `outcome` is one of:

| `outcome`   | Status | Meaning                                                                                              |
| ----------- | ------ | ---------------------------------------------------------------------------------------------------- |
| `created`   | 201    | A new suggestion, `state` `suggested`.                                                               |
| `updated`   | 200    | The key was waiting and its content changed.                                                         |
| `unchanged` | 200    | The key was waiting and the content is the same.                                                     |
| `exists`    | 200    | The brand already has a campaign with that name (ignoring case). Nothing was stored. Use it instead. |
| `dismissed` | 200    | The owner dismissed a suggestion with that name for that brand. Nothing was changed. Do not retry.   |
| `approved`  | 200    | The owner already approved a suggestion with that name for that brand. Nothing was changed.          |

A different key with the name of a suggestion that is still waiting is `409` `conflict`. At most 2
suggestions may be `created` for each key in any rolling 24 hours: the third is `429`
`suggestion_limit` with `Retry-After` in seconds. The count is kept in the app's database. Updating
a waiting suggestion, and the outcomes above, are not creations.

### `GET /api/v1/import/campaign-suggestions/:key`

Returns the suggestion as stored, with `state` (`suggested`, `approved` or `dismissed`), the brand,
the fields, `reason`, `sources`, and `campaign` (the name of the campaign it became, once approved).
`404` if no suggestion has the key. Use it to see whether the owner has decided.

## 12. Trend drafts

A trend (a TikTok or Reels trend such as "I'm only staying for one drink") needs the platform's own
trending sound, which only the TikTok or Instagram app can add. A draft with `"kind": "trend"`
builds a post that goes straight to the **Trends** page: it is never approved, scheduled or
published by the app. Someone downloads it there, adds the sound in the app and marks each account
as posted. See [IMPORT-API.md](IMPORT-API.md#trends) for trend posts.

```json
{
  "brand": "Wellyboot Games",
  "title": "I'm only staying for one drink",
  "format": "video",
  "platform": "Instagram",
  "alsoPostTo": ["TikTok"],
  "pillar": "Stories",
  "content": "Hook: I'm only staying for one drink.\nBeats:\n- The farmer at the gate\n- Cut to 2am in the barn\nCaption: Only one drink. #farmlife",
  "kind": "trend",
  "trendSound": "One drink (original sound) — https://www.tiktok.com/music/original-sound-123",
  "trendUseBy": "2027-01-31"
}
```

- **`trendSound` should link to the sound.** Give the sound's name, then its page:
  `"Last Christmas (Wham!) — https://www.tiktok.com/music/Last-Christmas-6705100426040084481"`. The
  owner taps the link on their phone, and TikTok opens on the sound with **Use this sound**. Use
  only an address found in a public source (a `tiktok.com/music/…` page, or an Instagram
  `instagram.com/reels/audio/…` page); never make one up. With no address, give the name exactly as
  TikTok shows it: the app then links a TikTok search for it.
- `kind`, `trendSound` and `trendUseBy` have the rules of the same fields on
  `PUT /import/posts/:key`. Like every draft field, one that is left out is empty: no `kind` is a
  standard draft.
- A trend needs no planned day. One that is given is kept, with a warning that it is not used, and
  the warnings about campaign dates and passed dates are not given.
- They are part of the draft's content, so changing them is `updated` with a new revision. They
  count only when set, so a draft written before trend drafts, and every standard draft, keeps its
  revision when written again.
- **The built post is a trend.** The builder should send `kind`, `trendSound` and `trendUseBy` from
  the claimed draft on its `PUT /posts/:key`. If it leaves `kind` out (a builder from before trend
  drafts), the app takes all three from the trend draft with the same key, so the post is a trend
  either way, with the same fingerprint. A `kind` that the builder does send is taken as it is. A
  standard draft never changes the kind of its post, so the owner's own switch of a post to a
  trend is not undone by a rebuild.
- `POST /drafts/:key/result` is unchanged. The post it links has `approvalState` `not_needed`.
- A trend draft whose post was built, and that is then changed back to `standard`, rebuilds a post
  that stays a trend (a push without `kind` keeps the post's kind). Switch the post in the app.
- The generator renders a trend video with no music track unless the draft's `music` names one, so
  the trending sound can be added in the app. `"music": "off"` says the same out loud.
- A trend draft is shown on the **Trends** page, under **Being made**, from the moment it is
  written: its sound, its use-by date, its shots, and why it could not be made if it failed. It is
  not on the Drafts page. Once built, it is a trend post under **To post**.

## 13. Drafts that need game footage

Some trends are acted out with footage from the owner's game (Wellyboot Games: Muck In). That
footage can only be made on the owner's Windows PC, so the home server's builder, which runs every
30 minutes with no game and no GPU, must never take such a draft. Mark it with
`"buildOn": "local"` and list its shots under `Shots:` ([section 4](#4-the-content-script)).

```json
{
  "brand": "Wellyboot Games",
  "title": "Copy the pig",
  "format": "video",
  "platform": "TikTok",
  "alsoPostTo": ["Instagram"],
  "content": "Hook: Copy the pig.\nBeats:\n- Me at 9am\n- Me at 2am\nShots:\n- 0–3 s: paddocks — the pig runs from the farmer\n- 3–5 s: yard — the farmer falls in the mud\nCaption: Copy the pig. #muckin",
  "kind": "trend",
  "trendSound": "https://www.tiktok.com/music/copy-the-pig-1",
  "trendUseBy": "2027-01-31",
  "buildOn": "local"
}
```

- `buildOn` is `any` (left out) or `local`. A draft with `Shots:` must be `local`; a `local` draft
  may leave `Shots:` out, but the PC's builder then has nothing to record and reports it as failed.
- `buildOn` is part of the draft's content: changing it is `updated` with a new revision. `any`
  counts only when it is not the default, so every draft written before this field keeps its
  revision.
- **Claims.** `POST /drafts/claim` takes only drafts whose `buildOn` is the one asked for, `any`
  when the claim leaves it out. So a builder that sends nothing never takes a `local` draft, even by
  its key; the PC's builder (`trend_build.py` in the generator) claims with `"buildOn": "local"`.
  `GET /drafts?state=queued` lists both kinds, with `buildOn`, so each builder can see what waits.
- A `local` draft that waits for footage stays `queued`. A claim that the PC's builder lets run out
  is offered again after 30 minutes, as for any draft.
- The Drafts page shows a **Needs game footage** tag and the shots to record.
- The PC's builder records each shot with the game's capture mode, for the shot's length rounded
  up to whole seconds (at least 1), then cuts it to the exact length.

### The game's shots

The shot name says which camera move Muck In's capture mode plays. The app checks only that it is
letters, digits, `-` and `_`, because the list lives in the game, which may add more
(`StreamingAssets/Shots/<name>.json`). The shots the game knows today:

| Name       | What the camera does                      |
| ---------- | ----------------------------------------- |
| `overview` | A high sweep across the farm.             |
| `fields`   | A low track along the crops.              |
| `orchard`  | A low dolly past the strawberry beds.     |
| `yard`     | An arc round the windmill, barn and silo. |
| `paddocks` | A low drift along the pig pen and wallow. |
| `shop`     | A pass in front of the seed shop.         |

A name the game does not know is not refused here; the capture on the PC fails with "Capture
failed: ..." and the draft waits until its shot name is fixed.

- Usually it is also a trend ([section 12](#12-trend-drafts)): the video has no music, and the
  trending sound is added in TikTok.
