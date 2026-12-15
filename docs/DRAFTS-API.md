# Drafts API

For whoever writes the drafting step of the post generator. A draft is the generator's content
script for one post: the words, the format and where it goes. The app builds a post from each draft
on its own, and that post then waits for the owner's approval, as every imported post does.

A key that holds a draft can do three things with it: write it, change it by writing it again, and
read it back. It can never publish, approve, schedule or delete anything.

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
7. [Errors](#7-errors)
8. [Limits](#8-limits)
9. [An example in shell](#9-an-example-in-shell)

## 1. Which key to use

The owner makes the key in the app: **System status > Import keys**, and chooses its scope.

| Scope    | May do                                                                                  |
| -------- | --------------------------------------------------------------------------------------- |
| `drafts` | Read `GET /whoami`, `GET /context` and `GET /drafts/:key`, and write drafts with `PUT`. |
| `build`  | Read those three, and build posts. It cannot write drafts.                              |
| `full`   | Everything.                                                                             |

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
          "state": "awaiting_approval"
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
- `pillars` is every pillar used by a post or draft of the brand.
- `recent` is what was created in the last 28 days, or planned for a date in the last 28 days or
  later. `kind` is `post` or `draft`. For a post `state` is its approval state; for a draft it is
  the draft's state. `plannedDate` is null when the item has no plan, or when its plan is a week
  and weekday and the venture has no week 1 start.
- `codes` is every post code and draft key already used for the brand, so you can choose the next
  number that is free.
- `scheduleWeek1Start` is the Monday that week 1 starts on, or null when the owner has not set the
  schedule. Use it to turn a week and weekday into a date.

## 3. `PUT /api/v1/import/drafts/:key`

Writes one draft. The key is yours to choose: letters, numbers, hyphens and underscores, starting
with a letter or number, at most 40 characters, and not case-sensitive. It becomes the post code of
the post built from the draft. `Content-Type: application/json`, at most 256 KiB.

Unknown fields are refused. The body describes the whole draft: a field you leave out is empty.

| Field                              | Rules                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| `brand` or `brandId`               | One of them. The name is matched as in [IMPORT-API.md](IMPORT-API.md#9-matching-rules).          |
| `title`                            | 1 to 120 characters. Never published.                                                            |
| `format`                           | `text`, `card`, `carousel` or `video`.                                                           |
| `platform`                         | The main platform, as the sheet writes it: `Instagram`, `X`, `LinkedIn`.                         |
| `alsoPostTo`                       | Optional list of other platforms. The main platform is ignored if it is repeated here.           |
| `campaign`                         | Optional. The name of a campaign that **already exists** for the brand. A draft never makes one. |
| `pillar`                           | Optional, up to 100 characters.                                                                  |
| `content`                          | 1 to 20,000 characters. See [the content script](#4-the-content-script).                         |
| `checkNotes`                       | Optional, up to 5,000 characters: what the owner should check before approving.                  |
| `link`                             | Optional `https` address, up to 500 characters.                                                  |
| `plannedWeek` and `plannedWeekday` | Both, or neither. 1 to 7 for the weekday, 1 for Monday.                                          |
| `plannedDate`                      | `YYYY-MM-DD`. Use this or a week and weekday, not both.                                          |
| `music`                            | Optional, up to 200 characters.                                                                  |
| `sources`                          | Optional, up to 30 of `{ "claim", "source" }`, each up to 500 characters.                        |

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
- `warnings` says what does not stop the draft being kept, such as a platform the brand has no
  account for.
- `webPath` is where the owner can see the draft in the app.

## 4. The content script

`content` is the generator's own script for the post. The app reads it by its headings. A heading
is one of the words below at the start of a line, followed by a colon. Anything else is text under
the heading above it. A list item starts with `-`, `*`, a bullet, or a number followed by `.` or `)`.

| Heading                 | Meaning                                                         |
| ----------------------- | --------------------------------------------------------------- |
| `Hook:`                 | The opening of a video.                                         |
| `Beats:`                | A list: what happens in a video.                                |
| `Slides:`               | A list: one item for each slide of a carousel.                  |
| `Caption:`              | The words to post.                                              |
| `Caption for LinkedIn:` | The words to post on that platform instead of the main caption. |
| `Stat:` and `Label:`    | A card's big figure and what it measures.                       |
| `Quote:`                | A card's quotation.                                             |

What each format needs. Every problem is reported at once, so you can fix them together.

- **video:** a `Hook:`, a `Beats:` list with at least one item, and a `Caption:`.
- **carousel:** a `Slides:` list with at least one slide, each with something to say, and a
  `Caption:`. A leading `Slide 3:` label is allowed and does not count as the slide's words.
- **card:** text before the first heading, or a `Quote:`, or a `Stat:` with a `Label:`; and a
  `Caption:`.
- **text:** some text.
- A draft whose `platform` or `alsoPostTo` includes Instagram cannot be `text`, because Instagram
  needs a picture or a video.

Content that does not fit is refused with `422` and `invalid_content`, and nothing is saved. The
answer has one entry in `fields` for each problem, all with the path `content`.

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
`sources`). `post` is null until a post has been built. `404` when no draft has that key.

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

## 7. Errors

The shape is the one in [IMPORT-API.md](IMPORT-API.md#10-errors). These are the ones drafts add.

| Status | `code`              | When                                                                                          |
| ------ | ------------------- | --------------------------------------------------------------------------------------------- |
| 400    | `validation_failed` | The body is not valid: not JSON, an unknown or missing field, a bad value or key.             |
| 403    | `key_scope`         | The key's scope does not allow this request.                                                  |
| 404    | `not_found`         | No draft has that key (`GET`).                                                                |
| 409    | `post_locked`       | The draft's post has gone out, so the draft cannot change.                                    |
| 409    | `conflict`          | A post that was not built from this draft already has the key.                                |
| 422    | `validation_failed` | The brand cannot be matched.                                                                  |
| 422    | `unknown_campaign`  | The campaign does not exist for that brand. Nothing is created.                               |
| 422    | `invalid_content`   | The content does not fit its format. `fields` lists each problem.                             |
| 429    | `draft_limit`       | The key has made 20 drafts in the last 24 hours. `Retry-After` says how many seconds to wait. |

## 8. Limits

- 20 new drafts for each key in any 24 hours. Writing a draft that already exists does not count.
  The count is kept by the app, so it is the same after the app restarts.
- 256 KiB for a request body.
- Content up to 20,000 characters, 30 sources, 100 result messages.

## 9. An example in shell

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
