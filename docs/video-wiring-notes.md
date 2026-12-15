# Video: what remains

The video work is built and wired: upload in parts, validation, storage, range serving, attaching a
video and its cover to a post, the per-platform rules, Instagram and Facebook reels, Discord
attachments and links, the `in_progress` outcome in the engine, downloads for by-hand accounts, clean-up
and the import API. See ARCHITECTURE, "Video" and "A video of a post", and decisions 195 to 213. This
file lists only what is still open.

## Never tried against the real services

Nothing has been sent to Meta or Discord. Every point below is UNVERIFIED; the reasoning is in
`docs/setup/meta-app.md`, "Video reels". Look at these on the first real reel, in this order:

1. **Facebook Reels and `/robots.txt`.** With Cloudflare Access in front, `/robots.txt` needs a Bypass
   rule (docs/DEPLOY.md, section 5). Without it, Facebook Reels may fail. Add it before the first reel.
2. The `finish` phase value of a Facebook reel (`finish` or `complete`). The app sends `finish`; pass
   `finishPhase: 'complete'` to `createFacebookProvider` in `apps/api/src/index.ts` if Meta refuses it.
3. Whether the app's access level lets it publish video at all, and whether any Page needs Page
   Publishing Authorization.
4. Whether Meta's fetcher needs more from `/media/<key>.mp4` than the app gives (byte ranges, a correct
   `Content-Type` and `Content-Length`, no redirect, no sign-in). Meta says only "We cURL media".
5. How long Meta takes to process a reel. The app waits up to 30 minutes (`MAX_PROCESSING_MS`).
6. Deleting a Facebook reel with `DELETE /<video-id>`, and the address of a reel when `permalink_url`
   is not returned.
7. Discord: whether it counts the whole request or the file against 20 MiB, and how an attached video
   and a linked video look in the channel.

## Not built

- **A storage total** for videos on the settings page. Videos are large, and nothing shows how much is
  stored. (Clean-up removes them 24 hours after upload if unused, and 30 days after the last account
  published.)
- **Daily limits.** Instagram's `content_publishing_limit` is checked before a reel; Facebook has no
  usage endpoint (30 API-published reels per Page in 24 hours), so nothing counts them in the app.
- **A Facebook cover.** The pages read list no cover address for a Page reel, so none is sent.
- **A named download.** `Content-Disposition` is not sent for `/media/*.mp4`, so a download is named by
  the link's `download` attribute (the file's own name).
- **Real-environment checks** of the upload itself: the zone's request body limit (the plan is unknown;
  8 MiB parts fit all plans), R2's `uploadPart` through `FixedLengthStream` (tested with the local R2
  simulator and `wrangler dev` with a 26 MB file, not with real R2), and the CPU time of verifying the
  SHA-256 of a 500 MB file on `complete` (not measured; the Free plan's 10 ms CPU per request would not
  be enough).
- **A cancel for a reel being processed.** It cannot be cancelled, published again or edited (409)
  because the platform may publish it by itself. If a reel is stuck, it fails by itself within 30
  minutes.
- **TikTok** is sent videos by the app once an account is connected (ARCHITECTURE, "TikTok"); it has not
  been tried against the real TikTok. **YouTube, X and LinkedIn** are posted by hand. Their limits are not
  checked: they were not researched.
