# Meta app setup (Instagram and Facebook Pages)

Last checked: 2026-12-14 (Meta's pages), code written the same day

This guide sets up a Meta developer app that can publish to your own Instagram accounts and
Facebook Pages through one Meta login. The app in this repository uses it: the **Meta accounts**
page has a **Connect Meta** button, and the Instagram and Facebook adapters publish through Meta's
Graph API. The connection is for the whole organisation: you log in once, and then assign each
Instagram account and each Facebook Page to a workspace and brand. Facebook Pages need three more
permissions than Instagram: see [Facebook Pages](#facebook-pages) below, which is the part to do if
you already have Instagram working.

**Status of the code.** The login, the account assignment and publishing are built and tested against
a fake Meta. Instagram has been run against a real Meta app. **Facebook Pages have not**: nothing in
the Facebook part has been tried against real Meta. Every point
below marked "unverified" is an assumption taken from Meta's documentation, or a guess where the
documentation was silent. The first real connection will confirm or correct them.

Meta changes its dashboard often. Where this guide could not confirm an exact label from Meta's
documentation, it says "the label may differ".

## What Unified login is

- Meta's documentation says it "is recommended for new integrations" and that new Instagram API
  features are released only for this setup.
- It is only offered to apps owned by a business portfolio. The setup tab does not appear otherwise.
- You sign in with either Instagram or Facebook, choose the portfolio and the Instagram account to
  share, and approve the permissions.
- The Instagram account does not need to be linked to a Facebook Page.
- It uses the Meta app ID and app secret, not the separate "Instagram app ID" and secret that the
  dashboard also shows.

## What you need first

1. A Meta developer account.
2. A Meta app owned by your business portfolio, with the Instagram use case added.
3. Your Instagram accounts as Professional accounts (Business or Creator), in that portfolio.
4. Nothing else. The redirect address below can be saved before the app is deployed.

## 1. Create a configuration

1. In the App Dashboard, open the Instagram use case and select **API setup with Unified login**.
   The label may differ.
2. Create a configuration.
3. Permissions: keep `instagram_basic` and `instagram_content_publish`, and add
   **`instagram_manage_contents`** if you want the app to delete Instagram posts itself (see "Let
   the app delete Instagram posts" below). The default set also includes
   `instagram_manage_messages`, `instagram_manage_comments`, `ads_management` and `ads_read`. This
   app uses none of those, so remove them if the dashboard allows it.
4. Token expiration: the configuration lets you choose. Pick the longest option offered.
5. Redirect URL: enter this exactly:

   ```
   https://social.ideasquared.co.uk/api/v1/oauth/meta/callback
   ```

   It must be HTTPS, and Meta's documentation says the address the app sends must match the one
   saved here.

6. Save, and note the **configuration ID**. It is not a secret.

## 2. Find the app ID and app secret

1. Open the app's basic settings. This is usually **App settings > Basic**. The label may differ.
2. Copy the **App ID**.
3. Reveal and copy the **App secret**. Meta may ask for your password.

Do not use the "Instagram app ID" or "Instagram app secret".

## 3. Give the values to the app

| Name              | Value              | Secret? | Where it is set                                                           |
| ----------------- | ------------------ | ------- | ------------------------------------------------------------------------- |
| `META_APP_ID`     | `1178866044543681` | No      | `vars` in `apps/api/wrangler.jsonc`. Already done.                        |
| `META_CONFIG_ID`  | `2003164810643876` | No      | `vars` in `apps/api/wrangler.jsonc`. Already done.                        |
| `META_APP_SECRET` | The App secret     | Yes     | The GitHub secret `META_APP_SECRET`, or `wrangler secret put` (see below) |

Add the GitHub repository secret `META_APP_SECRET` (see [Deploying](../DEPLOY.md)). The next deploy
stores it as a Worker secret. Or set it by hand:

```bash
pnpm --filter @sp/api exec wrangler secret put META_APP_SECRET
```

For local use, put it in `apps/api/.dev.vars`, which is never committed. Never paste it into chat, a
ticket or a document, and never commit it.

The secret also derives the key that encrypts stored tokens. If you change the app secret, every
connected account shows "Reconnect needed" and has to be connected again.

## 4. Connect and assign accounts

Only an organisation owner or admin can do this. The page is **Meta accounts** in the menu. (It was called Instagram accounts, and the old address still works.)

1. Open **Meta accounts** and press **Connect Meta**.
2. Meta's login opens. Sign in, choose the business portfolio and the Instagram accounts to share,
   and approve the permissions. You do this once for the whole organisation.
3. Meta sends you back to the Meta accounts page, which lists every account Meta shared, and
   shows the login as **Connected**, with an expiry date if Meta gave one.
4. For each account you want to publish to, choose a workspace and then a brand, and press **Save**.
   - If the workspace already has an Instagram account with the same handle (added by hand), it is
     linked to the Meta account. No second copy is made.
   - Choosing another workspace or brand later moves the account.
   - **Do not use** stops a workspace using the account. It stays listed and can be assigned again.
   - An account with scheduled or publishing posts cannot be moved or stopped: the page says how
     many posts, and you cancel them or wait for them to be published first. An account that drafts
     or past posts still use cannot be moved to another brand either, because posts may only target
     accounts of their own brand.
5. The workspace page shows each assigned account as **Connected**, with the expiry date if Meta
   gave one.

Other actions on the page:

- **Refresh accounts** reads the list from Meta again with the stored login. Accounts you shared
  since appear. An account Meta no longer returns is marked **No longer available from Meta**, and
  the account assigned to it shows **Reconnect needed**. Nothing is deleted.
- **Reconnect Meta** logs in again. It updates the same connection and keeps every
  assignment, matching accounts by Instagram's own ID. Share the new accounts in the login if you
  want them listed.
- **Disconnect** deletes the stored login. It stops publishing for every account on it. The list of
  accounts and their assignments are kept, and connecting again restores them.

If the sign-in is refused or cancelled, or the secret is missing, the page shows what happened.

### While the app is in development mode

Meta's pages say that in development mode you need an admin role on the app, and that the Instagram
account must be invited as an **Instagram Tester** and the invitation accepted on Instagram (web:
**Settings > Website permissions > Apps and websites > Tester invites**). They also say test users
are not supported. If connecting works but publishing is refused with a permissions error, check
this first. Whether Unified login requires the Tester role for your own accounts was **not
verified**.

### Local development

Meta's documentation says the redirect address must be HTTPS and must match the one saved with the
configuration. The app builds the address from the address you open it at, so a local address
(`http://localhost:8787/api/v1/oauth/meta/callback`) is sent to Meta unless you add it to the
configuration. Whether Meta accepts a `localhost` address in development mode is **unverified**.
The simplest test is on the deployed address.

## Facebook Pages

The app can publish to Facebook Pages through the same login. A Facebook account in a brand that is
not linked to a Page is still posted to by hand, exactly as before. A linked one is published by the
app.

### What you do

Meta's documentation (v27.0) says posting to a Page needs `pages_manage_posts`,
`pages_read_engagement` and `pages_show_list`. Add them to the login configuration:

1. In the App Dashboard, open the Facebook Login for Business configuration that the app uses
   (the configuration ID is `META_CONFIG_ID` in `apps/api/wrangler.jsonc`). The label may differ.
2. Add the permissions `pages_manage_posts`, `pages_read_engagement` and `pages_show_list`. Keep
   the Instagram permissions that are already there.
3. Save the configuration. If Meta will not let you change a configuration that is in use, create a
   new one with all of those permissions, copy its ID, and change `META_CONFIG_ID` in
   `apps/api/wrangler.jsonc`, then deploy. The redirect address is the same as before.
4. In the app, open **Meta accounts** and press **Reconnect Meta**. In Meta's dialog, choose the
   Pages to share as well as the Instagram accounts, and approve the permissions. (An existing login
   does not gain permissions by itself. It has to be made again.)
5. Back on the Meta accounts page, the **Facebook Pages** section lists the Pages. For each one you
   want to publish to, choose a workspace and a brand and press **Save**.
   - If that brand already has a Facebook account with the same name (capitals are ignored), it is
     linked. Otherwise one is created. Its profile address becomes the Page's address.
   - From then on that account is published to by the app and no longer appears under Ready to
     post. Scheduled posts for it that were due to be made by hand are published by the app instead.
   - **Do not use** unlinks it: the account stays, and goes back to being posted by hand. A Page with
     scheduled or publishing posts cannot be moved or unassigned, and a Page that drafts or past
     posts use cannot be moved to another brand, as for Instagram.
6. **Refresh accounts** reads the Pages again. A Page Meta no longer returns is marked **No longer
   available from Meta**, and the account assigned to it shows **Reconnect needed**.

If the section says "Facebook Pages are not available: the Meta login does not include the Page
permissions", the login was made without them (or Meta refused the listing). It shows Meta's own
message. Nothing else is affected: Instagram carries on working. Do step 2 to 4.

A linked Page whose login is disconnected, expired or lacks a permission shows **Reconnect needed**
or **Not connected**, and its posts fail with "not connected". They are never turned into by-hand
posts. Reconnect to fix it.

### Check after the first real post

Meta's own text is: "Any data generated while an app is in Development mode, such as test posts,
can only be seen by role users." A post made by an app in Development mode may therefore be visible
only to people with a role on the app. After the first real post, open its **View the post on
Facebook** link in a logged-out browser (a private window). If it is not visible, the app needs to
be switched to Live mode in the App Dashboard. What that requires for these permissions (such as App
Review) was not checked. This is the first thing to look at if the post is not public.

### What the app calls

- Listing: `GET /me/accounts?fields=id,name,link,username&limit=100`, following Meta's paging
  cursor. No Page token is requested.
- Page token, for each publish attempt: `GET /<page-id>?fields=access_token` with the login token.
  It is used once and not stored.
- Photo post: `POST /<page-id>/photos` with `url` (the full public https address of the image) and
  `caption`. Meta says `message` is deprecated there, so it is not sent. The answer holds `id` and
  `post_id`; `post_id` is kept as the post's ID.
- Text post: `POST /<page-id>/feed` with `message`.
- Address: `GET /<post-id>?fields=permalink_url`, otherwise `https://www.facebook.com/<post-id>`.
- After an unclear result: `GET /<page-id>/published_posts?fields=id,message,created_time,permalink_url&limit=25`,
  matching on the caption and the time. There is no way to send a post safely twice, so if the post
  cannot be found or ruled out the post is marked **uncertain**, and you check the Page yourself.
- Images are JPEG, at most 8 MB in this app (Meta's limit is 10 MB). The image address must be
  reachable without signing in, as for Instagram.

### Unverified assumptions for Facebook

None of this has been run against real Meta. The first real connection and post will confirm or
correct it.

1. **The token can list Pages.** The configuration may issue a system-user token (see below). Whether
   `/me/accounts` works with it was not verified. If it returns nothing or fails, the section shows
   an empty list or the permission message, and no Page can be assigned. If that happens, say so:
   the app would then need a different way to find the Pages.
2. **A Page token can be fetched, or is not needed.** `GET /<page-id>?fields=access_token` with the
   login token is the normal source. If Meta does not return a token, or refuses the question, the
   app uses the login token itself for the post. Whether that works for posting was not verified.
3. **Page tokens from this login do not expire.** Meta says this for a long-lived user token. The
   app does not rely on it, because it asks again for each post.
4. **Permission error codes.** Codes 10 and 200 to 299 (including 283) are treated as a missing
   permission, 190 and 102 as a bad login, 4, 17, 32, 341, 613 and 80001 as rate limits, 1 and 2 and
   server errors as temporary, 368 (temporarily blocked) and 324 (bad image) and 100 (invalid
   parameter) as a refusal that shows Meta's message. The code lists were taken from Meta's error
   reference as given, and not all were tested.
5. **A photo post's caption is the post's `message`** in `published_posts`. If it is not, a photo
   post whose result was unclear is marked uncertain instead of being found, which is the safe
   outcome, but means more manual checking.
6. **`published_posts` is up to date** a few seconds after posting. The app looks twice, a few
   seconds apart, before deciding a post did not go out.
7. **Posts are visible to the public.** While the app is in Development mode, probably not: see
   "Check after the first real post".
8. **Which Page task is needed.** A person managing the Page needs a role that can create content.
   This was not verified for a system user.

## How the connection works, and what is unverified

What Meta's documentation states (read on the date at the top):

- The login dialog takes `config_id` instead of `scope`. A configuration that returns a system-user
  token needs `response_type=code`, and the server exchanges the code at
  `GET /v27.0/oauth/access_token` with the app ID, app secret and code.
- With Unified login, the exchanged token is a Business Integration System User access token that
  belongs to the business portfolio, not the person who logged in. `/me` is the system user, so the
  granted Instagram accounts are read from `GET /me/assigned_instagram_accounts?fields=id,username`.
- Publishing is `POST /<id>/media`, `GET /<container>?fields=status_code`, then
  `POST /<id>/media_publish` with `creation_id`. The status can be `IN_PROGRESS`, `FINISHED`,
  `ERROR`, `EXPIRED` or `PUBLISHED`.
- A long-lived user token lasts about 60 days (`fb_exchange_token`), while a system-user token
  defaults to never expiring, with a 60 day option when it is created through the token management API.

What the app assumes, **unverified**:

1. **The exchange response.** Meta's page shows only the request. The app expects `access_token` and
   an optional `expires_in` (seconds). With no `expires_in` it treats the token as having no known
   expiry and shows no expiry date.
2. **The upgrade to a long-lived token.** The `fb_exchange_token` page describes user tokens, and
   the Unified login pages describe a system-user token that may not need it. The app only tries the
   upgrade when the first response says the token lasts under 24 hours, and keeps the original
   token if the upgrade fails.
3. **Listing accounts.** If `/me/assigned_instagram_accounts` fails or returns nothing, the app
   also tries `/me/accounts?fields=name,instagram_business_account{id,username}`, the Facebook Login
   form. Whether a configuration can return a user token that works this way was not verified.
4. **Page tokens (Instagram).** Meta's content publishing table lists a Page access token for Facebook
   Login and a system-user token for Unified login. The Instagram adapter publishes with the one
   token from the login and never fetches Page tokens. If publishing is refused for a token reason
   on an account reached through the Facebook Login fallback, that is the first thing to look at.
   The Facebook adapter does fetch a Page token: see Facebook Pages above.
5. **Token in the request.** The token is sent as the `access_token` parameter (in the query for
   GET, in the form body for POST), which is Meta's long-standing form. The `Authorization` header
   was not tried.
6. **Error codes.** The app treats 190 and 102 as a bad token; 10 and 200 to 299 as a missing
   permission; 4, 17, 32, 613 and the 80001 to 80014 range as rate limits; 1, 2, `is_transient` and
   HTTP 5xx as temporary. Meta's error code reference was not read in full, so a code may be
   classified differently than Meta intends. Anything else is shown as a refusal with Meta's own message.
7. **The limit endpoint.** The app reads `data[0].quota_usage` and `data[0].config.quota_total`
   from `GET /<id>/content_publishing_limit?fields=config,quota_usage`. Meta's publishing page does
   not list the fields. If they are missing the limit is not enforced by the app, and Meta's own
   refusal is handled as a rate limit.
8. **Finding the post after an unclear publish.** After a timeout the app asks for the container's
   `status_code`; `PUBLISHED` means it went out. It then looks for the post in the account's last 25
   posts by caption and time, to get the post's own ID. If it finds none, it records the container
   ID as the post ID.
9. **The permalink.** `GET /<media-id>?fields=permalink` is a long-standing field and is used to show
   the link to the post. It is not on the pages read.
10. **Image address.** Meta fetches the image from `https://social.ideasquared.co.uk/media/...`, so
    the Access bypass for `/media/*` in the deploy guide must be in place.

## What could not be confirmed from Meta's documentation

- **How long the token lasts and how it is refreshed.** The documentation says it depends on the
  configuration, and that refresh uses the "Business Integration System User Access Token Management
  API", which was not read for this guide. The app does not refresh tokens: it records the expiry
  when Meta states it, and shows "Reconnect needed" once it has passed or Meta refuses the token.
- **That no App Review is needed for your own accounts.** The documentation says Standard Access is
  for testing with people who have a role on the app. It does not say in so many words that
  publishing to your own accounts works at that level. The first real connection will show it. No
  App Review has been started or is assumed to be needed.
- **Business Verification.** Meta's overview says it is required for Advanced Access. The Unified
  login pages do not mention it for an app that only serves its owner.
- **Whether the access level changes anything about who can see the posts.**

## Deleting posts

Researched on 14 December 2026 from Meta's documentation (v27.0 era). What was read, and what was
not:

**Instagram.** The `IG Media` reference
(https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media),
re-read on 15 December 2026, documents `DELETE /<IG_MEDIA_ID>` ("Delete Instagram Media") in its
Deleting section. It lists `instagram_basic` and **`instagram_manage_contents`**, needs a token with
access to the Page connected to the Instagram professional account, and applies to the Instagram
API with Facebook Login. It supports non-ad posts, Stories, Reels and whole carousels (not single
carousel items). The success answer holds `success` and `deleted_id`. The permissions page says
`instagram_content_publish` "does not cover deletion" and that `instagram_manage_contents` is the
permission for deleting an Instagram post, story or reel. Meta's December 2025 developer blog
(https://developers.facebook.com/blog/post/2025/12/03/instragram-api-updates/) announces the
deleting endpoint for posts, stories and reels.

**UNVERIFIED: DELETE or POST.** The Deleting section is inconsistent: its heading and cURL example
say `curl -i -X DELETE`, but its Request Syntax block says
`POST https://graph.facebook.com/<API_VERSION>/<IG_MEDIA_ID>`. The app sends `DELETE
/<IG_MEDIA_ID>` (the heading, the example, and how Facebook deletes work in the same API). If Meta
answers that with "unsupported request" on a real account, change the one constant
`INSTAGRAM_DELETE_METHOD` in `apps/api/src/publishing/instagram-provider.ts` to `'POST'`; nothing
else changes. **Also UNVERIFIED:** the exact error Meta returns when the permission is missing. The
app reads error codes 10, 3 and 200 to 299 as "no permission". Error 100 with subcode 33 can mean
"gone" or "no permission", so the app then asks `GET /<media>?fields=id`: if the post can be read,
the delete was refused (no permission); if it cannot, the post is gone.

The app now **tries** to delete Instagram posts (a test of an account, "Delete from Instagram", and
deleting a whole post). Without the permission Meta refuses, and the app says: "Instagram has not
given this app permission to delete posts. Add `instagram_manage_contents` to the Meta login
configuration and reconnect." The login is **not** marked as needing to be connected again for
this: it works, it only lacks a permission. You then delete the post on Instagram and use
**Mark as deleted**, which stays available. The app remembers what the last attempt learned (works,
refused, or not tried since the login was made) and shows it on the Instagram and Facebook
connection page and before a test starts. Making the login again clears it.

### Let the app delete Instagram posts

1. In the Meta App Dashboard, open the Instagram use case, then **API setup with Unified login**,
   and open the configuration the app uses (the one whose ID is `META_CONFIG_ID`).
2. In its permissions, add `instagram_manage_contents`. Keep `instagram_basic` and
   `instagram_content_publish`. Save the configuration. Its ID does not change.
3. In Social Publisher, open **Accounts**, then **Connect Instagram and Facebook**, and press
   **Reconnect Meta**. Approve the new permission when Meta asks. The existing logins, assignments
   and history are kept.
4. Back on **Accounts**, press **Test this account** on an Instagram account. It posts a labelled
   test post, checks it, deletes it and checks it is gone. If it says the test post is gone, the
   permission works. If it says the app has no permission, step 2 did not take effect: check that
   the configuration you saved is the one in `META_CONFIG_ID`, then reconnect again.
5. In development mode Meta may not ask for app review for your own accounts. For other people's
   accounts, `instagram_manage_contents` needs Advanced Access through App Review. Not needed for
   an app that only serves its owner.

**Facebook Pages.** The Page post reference documents `DELETE /<page-post-id>` (example path
`/<page-id>_<post-id>`), no parameters, answering `{success}`. Its error list is 100, 200, 368,
190 and 80001. It names no permission for this call, and says "Only select developers can perform
this operation using the API", which was not explained. Meta's permissions page lists
`pages_manage_posts` as the permission that "creates, edits, and deletes posts, photos, and videos
on a Facebook Page", with `pages_read_engagement` and `pages_show_list`. The app deletes with the
Page token, as it posts.

**Photo posts.** The Photo reference documents `DELETE /<photo-id>` only, with a Page access token
(it names `publish_pages`, an old permission name). It does not mention `post_id` for deleting. The
app stores the feed post's `post_id`, which is what Facebook shows, and deletes that.
**UNVERIFIED:** whether `DELETE /<post_id>` of a photo post also removes the photo. If it does not,
the post is gone from the Page feed, and the photo may remain in the Page's photos. Check after the
first real delete.

**Checking that a post still exists.** The app asks `GET /<id>?fields=id`. It treats error code 100
with subcode 33 as "gone". **UNVERIFIED:** Meta's error reference does not list subcode 33, and
searches found it described only as the general "Unsupported get request. Object with ID does not
exist, cannot be loaded due to missing permissions, or does not support this operation". That means
a missing permission can look the same as a deleted post. Any other error is treated as "could not
be asked", never as "gone". If this proves unreliable on a real account, the effect is that a
post may show "could not be checked" where "gone" was expected, or in the worst case that a
post the Page token cannot read is taken as gone. Check after the first real delete on each platform.

**Also unverified:** that deleting an already-deleted Facebook post answers 100 with subcode 33
(the app counts that as success, and so does any later check that says gone); and that the Page
token from `GET /<page>?fields=access_token` is accepted for deleting (as for posting).

## Video reels (researched 15 December 2026, in the providers, never tried against Meta)

Read before the video foundations were built; the providers now send videos as reels. "UNVERIFIED"
means the page read did not say, or was inconsistent, and **nothing here has been tried against
Meta**: no reel has been sent to a real account. The functions are in
`apps/api/src/publishing/meta-video.ts` and are called by the Instagram and Facebook providers.

### What is verified and what is not

Verified, by tests against a stand-in for Meta that follows Meta's pages: the order of the calls,
what is saved before each step, what the app does when an answer is lost at each step, how errors map
to outcomes, that a reel is never started or published twice, and that a reel still being processed
is waited for up to 30 minutes (docs/ARCHITECTURE.md, "A reel the platform is still processing").

**Not verified**, and the first thing to look at on the first real reel:

- That a reel is accepted at all with the permissions the app has (Standard or Advanced Access, and
  whether Page Publishing Authorization or two-factor sign-in apply to your Pages).
- **The finish phase of a Facebook reel.** Meta's page writes the value as `finish` in the list and
  `complete` in one sentence. The app sends `finish`. If Meta answers that the phase is not valid,
  pass `finishPhase: 'complete'` where the Facebook provider is created (`apps/api/src/index.ts`).
  What happens if `finish` is refused: the reel is `rejected` with Meta's message, and nothing is
  published.
- That Meta's fetcher reads the video from this site: the Range, header and robots.txt behaviour
  (see below), and that a Cloudflare Access Bypass for `/robots.txt` is needed or not.
- That a Facebook reel can be deleted with `DELETE /<video-id>`.
- How long processing takes. The app waits up to 30 minutes in total.
- The exact thresholds of every limit below, and what Meta does with a shape that is not 9:16.
- That `permalink_url` is returned for a reel; the address `https://www.facebook.com/reel/<id>` is a
  guess used when it is not.

**No new Meta permission is expected.** Reels use `instagram_basic` and `instagram_content_publish`,
and `pages_show_list`, `pages_read_engagement` and `pages_manage_posts`, which the app already
requests (below). The Meta login configuration does not change. If the first reel is refused for a
missing permission, the account shows "Reconnect needed" with Meta's message, and nothing is
published.

### Permissions: nothing new to add

- **Instagram reels** need `instagram_basic` and `instagram_content_publish`, which the app already
  requests. A Facebook Login for Business login also needs `pages_read_engagement`, which it has.
  **No new permission.** Pages that need Page Publishing Authorization cannot publish until it is done,
  and a login that needs two-factor authentication must have completed it.
- **Facebook Page reels** need `pages_show_list`, `pages_read_engagement` and `pages_manage_posts`, and
  a Page access token from a person who can perform the `CREATE_CONTENT` task on the Page. The app
  already requests all three, so **no new permission and no change to the Meta login configuration**.
  The Page videos reference does not mention `publish_video`. Whether the app's current Standard or
  Advanced Access covers video is UNVERIFIED, like the rest of publishing (see above).

### Instagram reels

- `POST /<ig-user-id>/media` with `media_type=REELS`, `video_url` (a public https address Meta
  fetches), `caption` (up to 2,200 characters, 30 hashtags, 20 tags), `cover_url` (a public image
  address; wins over `thumb_offset`), `thumb_offset` (milliseconds of the frame to use, default 0),
  `share_to_feed` (`true` shows the reel in Feed and Reels; neither value guarantees the Reels tab) and
  optionally `audio_name`, `collaborators`, `upload_type=resumable`.
- Then poll `GET /<container-id>?fields=status_code`: `IN_PROGRESS`, `FINISHED`, `ERROR`, `EXPIRED`
  (not published within 24 hours), `PUBLISHED`. Meta recommends once a minute for no more than 5
  minutes. Typical processing time is not documented (UNVERIFIED); the functions return `in_progress`
  after a few checks, and the engine asks again about a minute later, for up to 30 minutes in all,
  and then fails the post as "gave up" (nothing was published).
- Then `POST /<ig-user-id>/media_publish` with `creation_id`. Video uploads are asynchronous: a
  container id does not mean the upload worked.
- **Specs** (the Instagram media reference): MOV or MP4, no edit lists, **the `moov` atom at the front
  of the file**; HEVC or H.264, progressive scan, closed GOP, 4:2:0; AAC audio up to 48 kHz, mono or
  stereo (128 kbps); 23 to 60 frames per second; at most 1920 pixels across; aspect ratio from 0.01:1
  to 10:1 (9:16 recommended); video bitrate at most 25 Mbps; **3 seconds to 15 minutes**; **at most
  300 MB**. The app warns about an index at the end, a codec other than H.264 or H.265, length and
  shape; it does not check the other items.
- **Limits:** 100 API-published posts in a moving 24 hours, enforced on `media_publish` (the carousel
  section of the same page says 50: unclear, plan for 50); 400 containers in 24 hours.
  `GET /<ig-user-id>/content_publishing_limit` reports usage, and the functions check it.
- **What Meta needs from the host of `video_url`:** the page says only "We cURL media used in
  publishing attempts" and that the file must be publicly reachable when the attempt is made. Range
  support and particular headers are not mentioned (UNVERIFIED). This app serves ranges, a correct
  `Content-Type` and `Content-Length`, with no redirect and no sign-in.
- **Resumable upload** (`upload_type=resumable`, then a POST of the file to
  `https://rupload.facebook.com/ig-api-upload/<version>/<container-id>` with
  `Authorization: OAuth <token>`, and `offset` and `file_size` headers or a `file_url` header) is for a
  file that is not on a public server, and the page says it is only for apps that have implemented
  Facebook Login for Business. It is not needed here, because every video is on a public address.
- Errors: the page lists no reel-specific codes. A container that fails reports its reason in `status`,
  which the functions show as the failure message.
- Deleting: the app tries `DELETE /<media>`, which needs `instagram_manage_contents`. See "Deleting posts".

### Facebook Page reels

- `POST /<page-id>/video_reels` with `upload_phase=start` returns a `video_id` and an `upload_url`.
  Send the video to `rupload.facebook.com/video-upload/<video-id>` with `Authorization: OAuth <Page
token>` and either the bytes (`offset`, `file_size`) or, for a hosted file, a **`file_url` header**:
  the functions use the hosted-file form with this app's public address. A hosted file's host must let
  the `facebookexternalhit/1.1` user agent through its `robots.txt`, and Meta CDN (fbcdn) addresses are
  refused. This site now serves `/robots.txt` (`apps/web/public/robots.txt`): it allows
  `facebookexternalhit` to fetch `/media/` and disallows everything else for every crawler. **With
  Cloudflare Access in front, `/robots.txt` also needs a Bypass rule**, because it is outside
  `/media/*` (docs/DEPLOY.md, section 5). Until it exists, Meta's fetcher gets the Access login page
  instead of the file, and **Facebook Reels may fail** (UNVERIFIED how Meta treats a robots.txt it
  cannot read). Instagram is not documented to read robots.txt.
- `GET /<video-id>?fields=status` returns `video_status` (`uploading`, `upload_complete`, `processing`,
  `ready`, `error`, `expired`, `upload_failed`) and three phases: `uploading_phase`, `processing_phase`
  and `publishing_phase` (with `publish_status`: `draft`, `scheduled`, `published`, `error`).
- Then `POST /<page-id>/video_reels` with `video_id`, `upload_phase=finish`, `video_state=PUBLISHED` and
  `description` (hashtags allowed; optional `title`, `is_ai_generated`, `scheduled_publish_time`). The
  page writes the value as `finish` in the list and as `complete` in one sentence, and `completed` and
  `complete` for the status values: **UNVERIFIED**. The functions use `finish` and take the other
  spelling as one option.
- **Specs:** MP4 recommended; 9:16; 1080 x 1920 recommended, 540 x 960 minimum; 24 to 60 fps, fixed,
  progressive; **3 to 90 seconds** (a Page story reel: 60); H.264 or H.265 (VP9 and AV1 also supported),
  4:2:0, closed GOP of 2 to 5 seconds; AAC-LC, 48 kHz, stereo, 128 kbps or more. **File size is not
  stated.**
- **Limit:** 30 API-published reels per Page in a moving 24 hours.
- **Errors:** `1363040` unsupported aspect ratio, `1363127` resolution, `1363128` duration, `1363129`
  frame rate; upload errors `OffsetInvalidError`, `PartialRequestError`, `ProcessingFailedError`. The
  functions pass Meta's own text through.
- **Telling whether a publish went out when the answer was lost:** read the video's `status`. A
  `publishing_phase.publish_status` of `published` means it did. `processing_phase` or
  `publishing_phase` in progress or complete means the `finish` request arrived. Both `not_started`
  means it did not. The functions never send `finish` again.
- **Deleting:** the reels page has no deletion section. The Page videos page says a video cannot be
  deleted through that endpoint and points to the Video node, whose reference page is for an API removed
  after v3.2. `DELETE /<video-id>` with the Page token is what the functions try, and it is UNVERIFIED.
  If it is refused, the person deletes the reel on Facebook.
- **Reel's address:** `https://www.facebook.com/reel/<video-id>` is a guess (UNVERIFIED), used only when
  the `permalink_url` field is not returned.
- **Cover:** the pages read list no cover image address for a Page reel, so the app sends none to
  Facebook (Facebook uses a frame of the video). The cover is used on Instagram (`cover_url`),
  in a Discord message, and for the by-hand downloads.

### Which Facebook route for short vertical videos

Use **`video_reels`**. It is the documented way to publish a Reel, with published 9:16 specs and a
status to poll. `POST /<page-id>/videos` with `file_url` is simpler (one call, no phases) and needs the
same permissions, but it makes an ordinary video post: Meta's page gives no size or length limit for
it, and nothing says it is distributed as a Reel (UNVERIFIED). It remains a fallback for a video that
does not meet the reel specs.

### Discord

A webhook can attach a file: `multipart/form-data` with `files[n]` fields and a `payload_json` field
(<https://docs.discord.com/developers/resources/webhook>). Discord's reference says "The default limit
is 20 MiB for all users", per file, and does not state a limit for the whole request. One third-party
source says 25 MiB for the request: UNVERIFIED. A short video of tens of megabytes may be over 20 MiB.
Whether Discord shows a posted link to an `.mp4` as an inline player is **not documented**, and no
source was found (UNVERIFIED). **What the app does:** a video under 20 MiB is attached to the message,
streamed from storage with a request body of known length (never held in memory); a video of 20 MiB
or more is posted as its public `/media/<key>.mp4` address in the message, with the cover as the
picture. Look at how both show in a test channel. A failure to read Discord's answer is `uncertain`
and is never retried: a webhook cannot be asked whether a message arrived.

## Limits worth knowing

From Meta's content publishing page:

- **Posts per day.** One section says an account is limited to 100 API-published posts in a moving
  24-hour period. The carousel section of the same page says 50. Plan for 50.
- **Image format.** JPEG only.
- **Image address.** The image must be on a publicly accessible server when the post is published.
  The app serves images at `/media/...` for this reason.
- **Checking an upload.** Meta recommends checking a container's status once a minute, for no more
  than five minutes.

## Carousels and multi-photo posts

Researched on 15 December 2026 from Meta's and Discord's own pages. No new Meta permission is
needed: the app still asks for `instagram_basic`, `instagram_content_publish` and the Page
permissions it already has. Anything marked UNVERIFIED has not been tried on a real account, and
the app does the most defensible thing.

**Instagram carousel** (https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
and https://developers.facebook.com/docs/instagram-platform/content-publishing):

- Steps: one container for each image (`POST /<ig-user>/media` with `image_url` and
  `is_carousel_item=true`), then one parent container (`media_type=CAROUSEL`, `children=<id>,<id>`,
  `caption`), then `POST /<ig-user>/media_publish` with the parent as `creation_id`.
- Limit: up to 20 items. The page does not mention the older limit of 10, so the app allows 20 for
  Instagram. A post in this app holds at most 10 images, because a Discord message holds 10.
- Items take no `caption` of their own, so the caption goes on the parent only.
- Shape: each image must be between 4:5 and 1.91:1, as for one image. Meta says all images are
  cropped to the shape of the first, which defaults to 1:1. The composer says so when the shapes
  differ. UNVERIFIED: what exactly happens to an image that is outside the range when the first is
  inside it. The app refuses any image outside the range when scheduling.
- Status: `GET /<container>?fields=status_code` gives `FINISHED`, `IN_PROGRESS`, `ERROR`, `EXPIRED`
  or `PUBLISHED`. Meta recommends checking once a minute for at most five minutes. A container
  that is not published within 24 hours expires, which is how long a saved container stays
  reusable.
- Publishing limit: a carousel counts as one post. The page says both 100 and 50 posts in 24 hours;
  the app plans for 50 and reads `content_publishing_limit` as before.
- Errors: Meta lists no carousel-specific errors, so every error goes through the same mapping as a
  single image (invalid token, missing permission, rate limit, temporary error, rejected content).

**Facebook Page multi-photo post** (https://developers.facebook.com/docs/graph-api/reference/page/photos/):

- Each photo is uploaded unpublished: `POST /<page>/photos` with `url` and `published=false`. The
  answer holds the photo `id`. Meta says unpublished photos are kept for about 24 hours.
- One post then attaches them: `POST /<page>/feed` with `message` and
  `attached_media[0]={"media_fbid":"<id>"}`, `attached_media[1]=...`. It answers with the post ID.
- Limit: Meta's reference states none. A third-party guide says 4 photos, which is not Meta's
  statement. UNVERIFIED. The app sends at most 10.
- Deleting: `DELETE /<post-id>` deletes the post. UNVERIFIED whether the photos then stay in the
  Page's photo library. The app therefore deletes the recorded photo IDs after the post, one at a
  time, and ignores a photo that cannot be deleted. If Facebook refuses those deletes, the photos
  may remain on the Page, without the post.
- Checking after an unclear publish: `GET /<page>/published_posts` matched on the message and the
  time, as for a text or one-photo post. A post made of photos may read back with the caption in a
  different place (UNVERIFIED), in which case the check says "cannot tell" rather than guessing,
  and the result is "uncertain", never a second post.

**Discord** (https://docs.discord.com/developers/resources/webhook and
https://docs.discord.com/developers/resources/message):

- A message holds up to 10 embeds, and each embed can have an `image`. The app sends one embed for
  each image, with no `url` on the embeds. They show one under another.
- Discord's page says embeds are de-duplicated by URL and only the first is shown when several
  share one. A community habit of giving the embeds the same `url` to make a gallery is therefore
  not used. UNVERIFIED either way. Attachments would need the file bytes to be sent, which the app
  does not do.
- `allowed_mentions` stays `{ "parse": [] }`.

## Sources

- https://developers.facebook.com/docs/instagram-platform/overview
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions
- https://developers.facebook.com/docs/instagram-platform/content-publishing
- https://developers.facebook.com/docs/facebook-login/facebook-login-for-business
- https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived
- https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media
- https://developers.facebook.com/blog/post/2025/12/03/instragram-api-updates/
- https://developers.facebook.com/docs/graph-api/reference/page-post/
- https://developers.facebook.com/docs/graph-api/reference/photo/
- https://developers.facebook.com/docs/permissions/
- https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
- https://developers.facebook.com/docs/graph-api/reference/page/photos/
- https://docs.discord.com/developers/resources/webhook
- https://docs.discord.com/developers/resources/message
- https://developers.facebook.com/docs/graph-api/guides/error-handling/
- https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/content-publishing
- https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media
- https://developers.facebook.com/docs/video-api/guides/reels-publishing/
- https://developers.facebook.com/docs/graph-api/reference/page/videos/
- https://developers.facebook.com/docs/graph-api/reference/video/
- https://docs.discord.com/developers/resources/webhook
- https://docs.discord.com/developers/reference

The Facebook Page details (endpoints, fields, permissions and error codes) were supplied from Meta's
v27.0 documentation by the owner. They were not re-read for this guide.
