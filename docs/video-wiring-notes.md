# Video: what the wiring step must do

The video foundations are built (see ARCHITECTURE, "Video"): upload in parts, validation, storage,
range serving, clean-up, the import endpoints, the Meta reel functions, and the `VideoUpload`
component. **Nothing is attached to a post and nothing publishes a video.** This is the list for the
step that does that. It assumes the carousel work (an ordered `post_media` relation) has landed.

## 1. Data: attach videos to posts

- Add a video as an item of the post-media relation: a post is one video (with its cover), or one or
  more images, never mixed. The video's `media_assets` row (`kind = 'video'`) is what is attached.
  The cover is `media_assets.cover_media_asset_id`: carry it into the post's DTO (`VideoAssetDto` in
  `packages/contracts/src/video.ts` already has `cover`, `warnings`, `durationMs`, `fastStart`).
- **Close the hole until then:** today `POST /posts` accepts any media asset id of the workspace, so a
  caller could attach a video as if it were an image through `posts.media_asset_id`. Reject
  `kind = 'video'` there (in `apps/api/src/posts/**`, which the video work did not touch).
- Posts with a video count as `format: 'video'` (existing format list), so decide how `reel` and
  `video` relate.

## 2. Per-platform video rules and the publish-mode predicate

- Put the rules in the platform rules table: Instagram reel 3 s to 15 min, 300 MB, index at the start,
  H.264 or H.265; Facebook reel 3 to 90 s, 9:16, 540 x 960 minimum, 24 to 60 fps; TikTok up to 10
  minutes (all creators 3 min), 4 GB, MP4/MOV/WebM, 23 to 60 fps, 360 to 4096 px; X and LinkedIn
  limits (not researched here). The facts are in `docs/setup/meta-app.md` ("Video reels") and
  `docs/tiktok-integration-notes.md`. The stored columns give duration, size, codec, `fastStart` and
  `hasAudio`; frame rate is not read, so it cannot be checked.
- `variantPublishMode`: a video stops forcing by-hand for an account whose provider can send it
  (Instagram and Facebook once wired), and stays by-hand for TikTok, YouTube, X and LinkedIn.
- Treat `VideoAssetDto.warnings` as warnings in the composer, and the per-platform rules as the errors.

## 3. Providers

- Instagram and Facebook providers: when the variant's media is a video, call `publishInstagramReel`
  or `publishFacebookReel` from `apps/api/src/publishing/meta-video.ts`, passing the provider's own
  token (the Facebook Page token from `accessFor`), the public address from `publicMedia`, the caption,
  and the cover's public address. The functions return the usual outcomes plus:
  - `not_connected` with `reason: 'token' | 'permission'`: run the provider's `needsReconnect` or
    `needsPermission` side effect, as for images.
  - **`in_progress`**: new. The engine must handle it: keep the checkpoint (a `retry` clears it), set
    the variant back to `scheduled` with `nextAttemptAt = now + retryAfterMs`, and **do not count it
    as an attempt**. When the variant is due again, call `publish` with the saved checkpoint: the
    function carries on without creating a second container or video. `isResumableReelCheckpoint`
    says whether a checkpoint can be carried on.
  - Interrupted attempts: `recoverInstagramReel` and `recoverFacebookReel` answer for the
    `publishing`, `finishing` and `processing` stages; a reel still processing is reported as
    `uncertain` with a message to check the Page. The wiring may route interrupted `processing`
    variants back to `publish` instead.
- `remove`/`exists`: use `instagramReelExists`, `facebookReelExists`, `removeFacebookReel`. Instagram
  reels have no remove (`removeInstagramReel` is `not_supported`).
- `Checkpoint` values are strings only: the functions already comply.
- Facebook: add `apps/web/public/robots.txt` allowing `facebookexternalhit` (UNVERIFIED need, see
  meta-app.md), and verify `finish` against a real Page: the `upload_phase` value (`finish` or
  `complete`) is a one-line option, `facebookFinishPhase`.
- Daily limits (Instagram 50 to 100, Facebook 30 per Page) apply: the Instagram function checks
  `content_publishing_limit`; Facebook has no usage endpoint, so count in the app.
- The mock provider needs a video path too.
- Discord: attach the file when under 20 MiB, otherwise post the public address (see meta-app.md).

## 4. By-hand posting

Ready to post must offer **Download video** for TikTok, YouTube, X and LinkedIn accounts: a link to
`/media/<key>.mp4` (same origin, so `<a download>` works; it supports ranges), the cover image, the
caption and the link to open the platform. Consider storing the file name in R2 custom metadata and
sending `Content-Disposition` for a named download.

## 5. Composer

Mount `VideoUpload` (`apps/web/src/components/VideoUpload.tsx`, props `workspaceId`, `initial`,
`onChange(video | null)`) in the media section of the composer, next to the image and carousel
choices, so that choosing a video clears images and the reverse. Save the video's id with the post.
The component replaces the file only in its own state: "Remove video" does not delete on the server.
Show the per-platform video rules beside it.

## 6. Clean-up

`cleanUpMedia` decides a video is unused with the **old** query: no `posts.media_asset_id` points at
it. When videos are attached through the post-media relation that query must also check the relation,
for both videos and their covers (a cover is attached through the video, not a post), or an attached
video is deleted after 24 hours. The 30-day rule after publishing (`PUBLISHED_RETENTION_MS`) must
cover the video, the cover, and every post that uses them. Videos can be large: add a storage total
to the settings page.

## 7. Generator push

The generator's push step, from `docs/IMPORT-API.md` section 12: per post with a video, send the cover
with `POST /media`, then the video with `POST /media/video/start` (SHA-256 declared, same bytes are
recognised), parts, `complete`. Then `PUT /posts/:key` needs a field for the video's `mediaAssetId`
and the cover, which does not exist yet. The import post endpoint and `imports.ts` contract change
with the carousel work: decide the field names there. A stored video that is not attached within 24
hours is removed, so send the post soon after.

## 8. Things to look at on first real use

- The body limit of the real zone (the plan is unknown; 8 MiB parts fit all plans).
- Real R2 behaviour of `uploadPart` through `FixedLengthStream` (tested with the local R2 simulator
  and `wrangler dev` with a 26 MB file, not with real R2).
- The CPU time of verifying a 500 MB file's SHA-256 on `complete` (not measured; a Worker on the Free
  plan has 10 ms of CPU per request, which would not be enough).
- Instagram needs the host to serve the file; Meta's expectations of Range and headers are
  undocumented (see meta-app.md).
