# TikTok integration: notes for the engineer who builds it

Status: **(A), (B) and (C) are built for video** (the connection, per account; the Direct Post provider;
the composer's TikTok section) and have been tried only against the stand-in TikTok. See ARCHITECTURE
"TikTok", decisions 235 to 245 and [setup/tiktok-app.md](setup/tiktok-app.md), which supersede the
plan below where they differ. Notably: the access token lasts 2 hours and the refresh token 180 days
(the notes below say so too; the brief for the build said 24 hours and 365 days); the login is per
account; videos are sent with `FILE_UPLOAD`; photos are not built; there is no per-account visibility
default (the guidelines forbid a preselected value). The token, refresh and revoke addresses that were
NOT CONFIRMED below are now confirmed (see the setup guide). Last checked 2026-12-15.

Page names below are on `https://developers.tiktok.com/doc/` unless a full address is given. "NOT
CONFIRMED" means the pages read did not say. "From memory" means not confirmed today.

## Facts (questions 2 to 10)

### Products, scopes, Direct Post and Upload (2)

- Add **Content Posting API** under **Add products**, then turn on **Direct Post** in its settings.
  `content-posting-api-get-started`
- `video.publish` is required for Direct Post (video and photo). `video.upload` is required for Upload
  (to drafts). `content-posting-api-reference-photo-post`, `content-posting-api-get-started-upload-content`
- Direct Post: "the content is posted without the user opening TikTok"; the user sets caption, privacy
  and interaction settings in the app. Upload: TikTok sends an inbox notification and the user finishes
  the post in TikTok. At most 5 unposted drafts per user per 24 hours (`spam_risk_too_many_pending_share`).
  `content-posting-api-get-started`, `content-posting-api-get-started-upload-content`
- NOT CONFIRMED: whether Login Kit must be added as a product, and whether `user.info.basic` is needed.
  `video.publish` was documented as the only required scope for posting.

### Video (3)

- Flow: `POST https://open.tiktokapis.com/v2/post/publish/creator_info/query/` (scope `video.publish`,
  20 per minute per token, no body); then `POST .../v2/post/publish/video/init/` (6 per minute per
  token); then upload; then `POST .../v2/post/publish/status/fetch/` (30 per minute per token).
  `content-posting-api-reference-query-creator-info`, `content-posting-api-reference-direct-post`,
  `content-posting-api-reference-get-video-status`
- Creator info returns `creator_nickname`, `creator_username`, `creator_avatar_url` (expires in 2
  hours), `privacy_level_options`, `comment_disabled`, `duet_disabled`, `stitch_disabled` and
  `max_video_post_duration_sec`. Some errors come back as HTTP 200 with the error in the body, so always
  read `error.code`. `content-posting-api-reference-query-creator-info`
- Init body: `post_info` (`privacy_level` required and must be one of the creator's options; `title` up
  to 2,200 UTF-16 runes; `disable_duet`, `disable_stitch`, `disable_comment`; `video_cover_timestamp_ms`;
  `brand_content_toggle` and `brand_organic_toggle` both required; `is_aigc`) and `source_info`
  (`source` = `FILE_UPLOAD` or `PULL_FROM_URL`). Privacy values: `PUBLIC_TO_EVERYONE`,
  `MUTUAL_FOLLOW_FRIENDS`, `FOLLOWER_OF_CREATOR`, `SELF_ONLY`. `content-posting-api-reference-direct-post`
- `FILE_UPLOAD`: init with `video_size`, `chunk_size`, `total_chunk_count`; response has `publish_id` and
  `upload_url` (valid 1 hour). Send chunks in order with `PUT` to `upload_url` with `Content-Type`,
  `Content-Length` and `Content-Range: bytes FIRST-LAST/TOTAL`. Minimum chunk 5 MB; a video under 5 MB is
  one chunk; leftover bytes are added to the last chunk; replies are 206 then 201. A video of 64 MB or
  less can be one chunk. `content-posting-api-media-transfer-guide`, `content-posting-api-get-started`
- NOT CONFIRMED: the maximum chunk size and chunk count. The transfer page links to
  `content-posting-api-reference-send-video-file#chunk_restrictions`, which was not opened. The Direct
  Post page's example does not add up (5 chunks of 10,000,000 against a size of 50,000,123).
- `PULL_FROM_URL`: TikTok downloads at once; the address must be HTTPS, must not redirect (any 3xx makes
  it invalid), must stay available during the download (1 hour timeout), and its domain or prefix must be
  verified. A sample video that needs no verification exists for tests.
  `content-posting-api-media-transfer-guide`
- Media limits: MP4 (recommended), WebM or MOV; H.264 (recommended), H.265, VP8 or VP9; 23 to 60 fps;
  360 to 4096 pixels on each side; up to 10 minutes (all creators 3 minutes, some 5 or 10; use
  `max_video_post_duration_sec`); up to 4 GB. `content-posting-api-media-requirements`
- Status values: `PROCESSING_UPLOAD`, `PROCESSING_DOWNLOAD`, `SEND_TO_USER_INBOX`, `PUBLISH_COMPLETE`,
  `FAILED` with `fail_reason` (for example `file_format_check_failed`, `duration_check_failed`,
  `video_pull_failed`, `spam_risk`). `publicaly_available_post_id` (spelt so) is returned only after the
  post is public and has passed moderation. `content-posting-api-reference-get-video-status`

### Photo (4)

- Yes. `POST https://open.tiktokapis.com/v2/post/publish/content/init/` with `media_type: PHOTO`,
  `post_mode: DIRECT_POST` (or `MEDIA_UPLOAD` for drafts), 6 per minute per token.
  `content-posting-api-reference-photo-post`
- Up to 35 images; `photo_cover_index` (zero-based) required; `title` up to 90 UTF-16 runes;
  `description` up to 4,000; `privacy_level`, `disable_comment`, `auto_add_music`, and both brand toggles
  as for video. Photos can only be sent with `PULL_FROM_URL`. `content-posting-api-reference-photo-post`
- Formats: WebP or JPEG, up to 20 MB each, "up to 1080p". `content-posting-api-media-requirements`
- Each URL must be public, HTTPS, not redirect, and its domain or URL prefix must be verified for the
  app. `content-posting-api-media-transfer-guide`
- Verification: in the app page, **URL properties**, then **Verify properties**; a domain is verified
  with a signature string in a DNS record; a URL prefix (`https://` + host + path + `/`, host not an IP
  address) is verified by uploading a signature file. A prefix covers only addresses beginning with it.
  `content-posting-api-media-transfer-guide`, `getting-started-create-an-app`
- So `https://social.ideasquared.co.uk/media/<key>` qualifies if the prefix
  `https://social.ideasquared.co.uk/media/` is verified, and `/media/<key>` returns the image directly
  with no redirect (it does today, with no sign-in: see ARCHITECTURE "Images"). Check that Cloudflare
  Access does not cover `/media/`.
- NOT CONFIRMED: whether the signature file must sit at a specific path under the prefix. The pages read
  said only "upload it to your URL". A prefix on the Worker needs a route that serves that file.
- NOT CONFIRMED: the minimum number of photos (one is assumed) and the maximum pixel size.

### Audit and UX rules (5)

- Unaudited: "every direct post is restricted to private viewing"; error
  `unaudited_client_can_only_post_to_private_accounts`; up to 5 users can post in 24 hours; every
  account must be private at posting. To make a post public later, the owner sets the account public and
  then each post to "Everyone". `content-posting-api-get-started`, `content-sharing-guidelines`
- Audit request: <https://developers.tiktok.com/application/content-posting-api> (needs login; returned
  401 to an unauthenticated fetch). TikTok "checks that your app complies with the TikTok for Developers
  Terms of Service". NOT CONFIRMED: the duration and the written criteria beyond the UX page.
- Caps after the audit: about 15 posts per day per creator account, shared across all API clients; a
  24-hour active-creator cap per client based on the audit application. `content-sharing-guidelines`
  The error codes `spam_risk_too_many_posts` and `reached_active_user_cap` are the signals.
- UX rules (`content-sharing-guidelines`). **The composer would have to implement all of these for
  TikTok accounts**:
  1. Show the creator's nickname; fetch creator info every time the posting page renders.
  2. Title editable, including any preset text and hashtags.
  3. Privacy dropdown with only the options creator info returns, and **no option preselected**.
  4. Allow Comment, Duet and Stitch checkboxes, **none checked by default**; grey out any the creator has
     disabled; for photo posts show only Allow Comment.
  5. A commercial-content toggle, off by default. On: checkboxes "Your brand" and "Branded content". The
     post is then labelled "Promotional content" or "Paid partnership". With neither ticked the publish
     button is disabled with a notice. Branded content cannot be private.
  6. Consent text before the publish button, linking TikTok's Music Usage Confirmation, and the Branded
     Content Policy when "Branded content" is ticked.
  7. A preview; no watermark or logo added; nothing sent to TikTok before explicit consent.
  8. A notice that processing may take a few minutes; status shown by polling or webhook.
  9. For video, check duration against `max_video_post_duration_sec` before posting; stop if creator info
     says the creator cannot post now.
- This conflicts with the app's model, where a post has one caption shared by accounts, scheduled in
  advance, and the engine posts without the owner present. NOT CONFIRMED: whether TikTok accepts these
  choices being made when the post is composed and scheduled, not at the moment of posting. The guidance
  reads as if the user is at the screen. Ask TikTok in the audit form or support before building.

### OAuth (6)

- Authorise: `https://www.tiktok.com/v2/auth/authorize/` with `client_key`, `response_type=code`,
  `scope` (comma-separated), `redirect_uri`, `state`. The reply has `code`, `scopes` and `state`, or
  `error` and `error_description`. PKCE is not mentioned for web. Redirect URI: HTTPS, absolute, no
  query, no `#`, under 512 characters, at most 10. `login-kit-web`
- Access token lasts 2 hours (`expires_in`); refresh token 180 days (`refresh_expires_in`); a refresh
  returns a **different** refresh token that must be stored each time; tokens are server-side only.
  `oauth-user-access-token-management`
- NOT CONFIRMED: the token, refresh and revoke endpoint addresses and parameters. The pages that hold
  them (`tiktok-api-v2-get-user-access-token`, `-refresh-user-access-token`, `-revoke-user-access-token`)
  returned 404, and the management page links elsewhere. From memory, not confirmed today:
  `POST https://open.tiktokapis.com/v2/oauth/token/`, form-encoded, `client_key`, `client_secret`,
  `code`, `grant_type`, `redirect_uri`. Read the real page before writing the client.
- The server revokes the access token when the user disconnects the app (same management page).

### Rate limits (7)

- Per user access token per minute: creator info 20, video init 6, photo init 6, status 30.
  Daily: about 15 posts per creator account; 5 pending drafts. Errors above. NOT CONFIRMED: app-wide
  limits. Pages cited in 3 and 4 and `content-sharing-guidelines`.

### Reading back and deleting (8)

- Status fetch with the `publish_id` says whether a post is complete and gives post IDs once public.
  The `publish_id` is the recovery key: save it as a checkpoint straight after init. NOT CONFIRMED: how
  long a `publish_id` stays valid. `content-posting-api-reference-get-video-status`
- Public address: not documented on the pages read. From memory, not confirmed today:
  `https://www.tiktok.com/@<username>/video/<id>`, with the username from creator info.
- Deleting: no delete endpoint was found on the pages read. NOT CONFIRMED. Assume `remove` returns
  `delete_by_hand` until a page shows otherwise. There is a cancel for a pull-from-URL task, best effort
  (`content-posting-api-media-transfer-guide`).
- Webhooks for status exist (`content-posting-api-get-started-upload-content`); the event page address
  tried returned 404. Polling is enough.

### Sandbox (9)

- A **Sandbox** mode with a toggle on the app page exists; URL verification is only required there for
  the Content Posting API. `getting-started-create-an-app`
- Unaudited posts to your own account are the documented test path (`content-posting-api-get-started`).
  NOT CONFIRMED: which accounts can be used in sandbox.

### Account type and region (10)

- NOT CONFIRMED. The pages read gave no rule on personal or business accounts and nothing on the UK or
  Europe, except `creator_info` showing private-account options differ. Treat as unknown.

## What to build, in order

Sizes: small (under a day), medium (days), large (about a week or more).

### (A) Video in the app: large

Today: one JPEG per post, 8 MB (`MEDIA_MAX_BYTES`), converted in the browser, stored in R2, served at
`/media/<key>`.

1. **Upload path.** A Worker cannot take a big video through itself: the request body limit is 100 MB on
   Free and Pro, 200 MB on Business, and 128 MB of memory per isolate; Cloudflare says to stream and keep
   large data in R2
   (<https://developers.cloudflare.com/workers/platform/limits/>). Options from Cloudflare:
   - R2 **presigned URLs** (PUT, expiry up to 7 days, on `<ACCOUNT_ID>.r2.cloudflarestorage.com`, not a
     custom domain; the Workers binding cannot create them, use `aws4fetch`; set CORS on the bucket for
     browser use). <https://developers.cloudflare.com/r2/api/s3/presigned-urls/>
   - R2 **multipart** through the Workers binding (`createMultipartUpload`, `uploadPart`, `complete`,
     `abort`): parts of at least 5 MiB except the last, up to 10,000 parts, 5 GiB per part, 5 TiB per
     object; incomplete uploads abort after 7 days.
     <https://developers.cloudflare.com/r2/objects/multipart-objects/>

   Recommended: browser sends 8 MiB parts to the Worker, which calls `uploadPart`. This keeps the Worker's
   session check, needs no R2 API keys, and each request stays far under the body limit. Presigned PUT
   needs an R2 access key and secret.

2. **Model.** Replace the single image with a post `media` list: one image, or one video, or several
   images (kinds not mixed). Add `media_assets` (key, kind, mime, bytes, width, height, duration,
   position) and a migration; keep reading the old image column until moved. Contracts, `variantPublishMode`
   (decision 119) and `schedulingProblems` change: video stops forcing by-hand for accounts whose
   provider can send it.
3. **Limits per platform** (a table in contracts): TikTok video 4 GB, 10 minutes, MP4/MOV/WebM, H.264, 23 to
   60 fps, 360 to 4096 pixels; TikTok photos 35, JPEG/WebP, 20 MB; Facebook Reel 3 to 90 seconds, 9:16;
   Instagram Reel (limits NOT CONFIRMED, see D). The browser reads duration, size and size in pixels
   from the file; it cannot check codecs reliably. The codec check would be reported by TikTok as
   `file_format_check_failed`.
4. **Cleanup.** Reuse the rules in ARCHITECTURE "Images" (unused after 24 hours, 30 days after the last
   publish) and add aborting of unfinished multipart uploads. A video can be large: add a storage total to
   the settings page.
5. **Composer.** Video chooser, preview (`<video controls>`), progress bar and cancel, a thumbnail still,
   the platform limits shown beside the file. By-hand flow: a **Download video** button on Ready to post,
   served from `/media/<key>` with `Content-Disposition: attachment`, supporting range requests.
6. Check `/media/` serves ranges and large bodies from R2 by streaming, not buffering.

### (B) TikTok connection: medium

1. Migration (never edit earlier ones): `tiktok_connections` (per login: organisation, encrypted access
   and refresh tokens, `expires_at`, `refresh_expires_at`, scope, status, `open_id`), `tiktok_oauth_states`
   (as `meta_oauth_states`), `social_accounts.tiktok_connection_id`. TikTok gives one account per login
   (unlike Meta), so there is no list of assignable accounts: the connection creates or links the
   `social_accounts` row.
2. Token encryption: reuse `meta/token-crypto.ts`, keyed from `TIKTOK_CLIENT_SECRET`.
3. Routes outside Cloudflare Access: `GET /api/v1/oauth/tiktok/start` and `/callback`, as for LinkedIn
   (single-use hashed state, result words from a fixed list, nothing from TikTok in the address).
4. Refresh on the existing scheduler cron: the access token lasts 2 hours, so refresh when under 30
   minutes remain, store the new refresh token each time, and mark the connection `needs_attention` on
   failure or when the refresh token is within 14 days of its 180-day end. Never loop on failure.
5. **Connect TikTok** page under Accounts, with venture and brand assignment as for Meta.
6. Config: `TIKTOK_CLIENT_KEY` in `vars`, `TIKTOK_CLIENT_SECRET` as a Worker secret and deploy-workflow entry.

### (C) TikTok provider: large

1. `tiktok/client.ts`: creator info, init video, upload chunks, init photo, status. Same shape as
   `linkedin/client.ts`: timeouts, no logging, tokens scrubbed. Read `error.code` on HTTP 200.
2. Provider: query creator info; check `privacy_level` against options, duration against the maximum;
   photo: `PULL_FROM_URL` of `/media/` addresses; video: `FILE_UPLOAD` from R2 in chunks (the Worker reads
   R2 ranges and PUTs them), or `PULL_FROM_URL` from `/media/` (simpler, needs the same prefix verified
   and no redirects). Save `{ stage: 'initialised', publishId }` as a checkpoint, then poll status
   (cron, not a long wait: the Worker must not hold a request for minutes).
3. Outcomes, following `facebook-provider.ts`: 400 `invalid_param`, `privacy_level_option_mismatch`,
   `unaudited_client_can_only_post_to_private_accounts`, `url_ownership_unverified`: `rejected`;
   `access_token_invalid`, `scope_not_authorized`, banned: `not_connected` or `rejected`;
   `rate_limit_exceeded`, `reached_active_user_cap`, `spam_risk_too_many_posts`: `retry` (with a long
   delay); 5xx and timeouts after init: recover with the `publish_id`, else `uncertain`. `PUBLISH_COMPLETE`:
   `published`, with `externalPostId` the `publish_id` until `publicaly_available_post_id` is present.
   `FAILED`: `rejected` with the `fail_reason`. A status of `PUBLISH_COMPLETE` is not proof the post
   is public: moderation may delay the ID.
4. `PublishRequest` needs media (image, images, video) and a `tiktok` options object (privacy level,
   interaction flags, commercial-content flags, consent given). Add to the contract and the checkpoint.
5. Composer fields from the UX rules above, per TikTok account on the post, with no defaults for privacy,
   so a scheduled TikTok variant cannot be saved without them. See the open question about scheduling.
6. `remove`: `delete_by_hand` until a delete endpoint is found. `exists`: absent.

### (D) Meta reels: medium, on top of (A)

Instagram (`developers.facebook.com/docs/instagram-platform/content-publishing/`, read 2026-12-15):

- `POST /<IG_ID>/media` with `media_type=REELS` and `video_url` (a public address Instagram fetches),
  then `POST /<IG_ID>/media_publish` with `creation_id`. Large or local files: `upload_type=resumable`
  and upload to `rupload.facebook.com/ig-api-upload/<VERSION>/<CONTAINER_ID>`, only for apps using
  Facebook Login for Business. Status: `GET /<CONTAINER_ID>?fields=status_code`
  (`EXPIRED`, `ERROR`, `FINISHED`, `IN_PROGRESS`, `PUBLISHED`), poll about once a minute for up to 5
  minutes.
- Permissions: `instagram_basic` and `instagram_content_publish` (Facebook Login for Business or Unified
  Login); Facebook Login for Business also needs `pages_read_engagement`. The app already requests
  `instagram_basic` and `instagram_content_publish` (see `docs/setup/meta-app.md`), so **no new
  permission** for Instagram reels. Pages needing Page Publishing Authorization cannot publish until it
  is done.
- Limit: 100 API-published posts per 24 hours (the page also says 50 in another place; unclear).
- NOT CONFIRMED: video specs (codec, duration, size, aspect ratio) for Instagram reels: the pages read
  did not list them.

Facebook Page (`developers.facebook.com/docs/video-api/guides/reels-publishing/`, read 2026-12-15):

- `POST /{page-id}/video_reels` with `upload_phase=start` returns `video_id` and `upload_url`; upload to
  `rupload.facebook.com/video-upload/{video-id}` (local bytes with `offset` and `file_size` headers, or a
  hosted file with a `file_url` header; the host must allow user agent `facebookexternalhit/1.1`); then
  `upload_phase=finish` with `video_state` DRAFT, SCHEDULED or PUBLISHED. The page also says "complete"
  in one place, which conflicts: check on the first real call. Status: `GET /{video-id}?fields=status`.
- Specs: MP4, 3 to 90 seconds, 9:16 (ratios between 16:9 and 9:16 accepted per the error codes), 1080 x
  1920 recommended, 540 x 960 minimum, 24 to 60 fps, H.264 or H.265, AAC audio. File size not stated.
- Permissions: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, and a Page token from a
  user with the `CREATE_CONTENT` task. The app already requests all three: **no new permission**.
  Limit: 30 API-published reels per Page per 24 hours.

What reels add on top of (A): the same stored video, a Meta provider path (container or `video_reels`),
a status poll by cron, the specs table, and `variantPublishMode` letting `reel` or `video` posts be
automatic for linked Meta accounts. Meta's host fetch needs the public `/media/` address (works for
`video_url`). App Review for the existing permissions covers video: NOT CONFIRMED, check
`docs/setup/meta-app.md` for the app's review status.

## Open questions

1. Does TikTok accept the audit with posting settings chosen at compose time and posting later unattended?
   If not, the unattended engine cannot satisfy the UX rules, and TikTok would use Upload (drafts) at best.
2. How long do the app review and the audit take, and will TikTok accept an internal tool for the company's
   own accounts?
3. Token, refresh and revoke endpoint details (404 pages).
4. Signature-file location for a URL prefix.
5. Public address and post ID format; is there a delete endpoint?
6. Which accounts work in sandbox? Do UK/EU accounts or business accounts differ?
7. Maximum chunk size and count.
8. Instagram reel specs.
9. Is Upload (drafts) enough? It needs `video.upload`, avoids most of the UX rules in the app (the owner
   finishes in TikTok) but the pages read do not say whether the UX rules still apply to it. NOT CONFIRMED.

## Recommended order

1. **Apply for the developer app and audit path first (no code, small).** The review time is unknown, and
   the demo video needs a posting screen, so the owner should start registration and URL verification now.
2. **(A) video upload and model, large.** It is useful alone: the by-hand flow gets a **Download video**
   button, previews and per-platform checks, and Facebook and Instagram reels (D) then become a medium
   follow-on that needs no new Meta permissions. No TikTok approval is needed for any of it.
3. **(B) TikTok connection, medium.** Needs the developer app only. Can be tested in sandbox.
4. **(C) photo flow first, then video flow.** Photos need no video storage or chunking, only the verified
   `/media/` prefix, so a photo-only provider is the smallest thing TikTok can use. But until the audit
   passes every post is private, so photo-only is for testing and the audit demo, not for real use.
5. **Audit.** Submit once the posting screen exists and the demo video shows it.
6. **(D) Meta reels** after (A), as the owner decides: it is independent of TikTok.
