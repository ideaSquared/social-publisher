# TikTok app setup (Content Posting API)

Last checked: 2026-12-15. TikTok's pages used (all on developers.tiktok.com/doc/):
`getting-started-create-an-app`, `add-a-sandbox`, `login-kit-web`, `oauth-get-a-user-access-token`,
`oauth-refresh-a-user-access-token`, `oauth-revoke-a-user-access-token`,
`oauth-user-access-token-management`, `tiktok-api-v2-get-user-info`,
`content-posting-api-get-started`, `content-posting-api-reference-direct-post`,
`content-posting-api-reference-query-creator-info`, `content-posting-api-reference-send-video-file`,
`content-posting-api-reference-get-video-status`, `content-posting-api-media-transfer-guide`,
`content-posting-api-media-requirements`, `content-sharing-guidelines`.

This guide connects TikTok accounts to the app so it can **post videos** to them with TikTok's Direct
Post. It is built and tried against a stand-in TikTok only (`MOCK_PUBLISHING`). **Nothing has been sent
to the real TikTok.** Every point marked UNVERIFIED below is where the first real post may differ.

TikTok refused to approve this app for public posts. To post publicly, link each TikTok account to
Postiz instead: see [Set up Postiz](postiz.md). A TikTok account linked to Postiz is published through
Postiz, whether or not it is also connected here.

Read these first:

- TikTok has no organisation-wide login. **Each TikTok account is connected on its own**, from its
  page under **Accounts**: **Connect TikTok**. One TikTok login is one account.
- Until TikTok passes the app in its **audit**, every post is **private** (visible only to the
  account). The Accounts page and the composer say so. The sandbox is the same.
- The app posts **videos only**. Photo and text posts, and accounts that are not connected, are posted
  by hand under **Ready to post**.
- TikTok does not let apps delete posts. You delete a TikTok post in the TikTok app.
- Without the secret `TIKTOK_CLIENT_SECRET` the Accounts page says "The TikTok client secret is not set
  on the server" and TikTok stays by hand.

## What you need first

1. A TikTok account for each account you want to connect, and its login.
2. A business email address for the developer account.
3. The company name, a square logo (1024 x 1024 pixels, JPEG or PNG, up to 5 MB), the company website
   address, and the addresses of its terms of service and privacy policy pages.

## 1. Register as a developer and create the app (done: the app exists)

You already have an app with a **Sandbox** client key (`sbawn6fudl2hklwso6`, in
`apps/api/wrangler.jsonc`). If you ever need to start again:

1. Open <https://developers.tiktok.com/>, sign up, and create an **organisation**.
2. **Manage apps**, **Connect an app**, fill in the name, icon, description, platform **Web**, website,
   terms of service and privacy policy addresses.

## 2. Products and scopes

On the app page (in **Sandbox**, then again in **Production** when you submit):

1. **Add products**: add **Login Kit** and **Content Posting API**.
2. In the Content Posting API settings, turn on **Direct Post**. Without it TikTok puts the video in the
   account's drafts instead, and the app reports that.
3. The scopes the app asks for are `user.info.basic` and `video.publish`. It does not ask for
   `video.upload` (drafts). Content Posting API adds `video.publish`; Login Kit adds `user.info.basic`.
4. Click **Apply changes** (the sandbox page says changes take effect only then).

## 3. The redirect address

In the Login Kit settings add this redirect URI exactly, with nothing after it:

```
https://social.ideasquared.co.uk/api/v1/oauth/tiktok/callback
```

TikTok's rules: HTTPS, absolute, no query, no `#`, under 512 characters, at most 10. The address is
already outside Cloudflare Access (`/api/v1/oauth/*` has a Bypass, see [Deploying](../DEPLOY.md)). The
two routes under it check the app's own sign-in, so only a signed-in owner or admin of the account's
venture can connect.

## 4. The secret

1. On the app page, under **Credentials**, reveal the **Client secret** (of the Sandbox, while you are
   in the sandbox).
2. In the GitHub repository open **Settings > Secrets and variables > Actions > New repository secret**.
   Name it `TIKTOK_CLIENT_SECRET` and paste the value.
3. Merge any pull request to `main` (or re-run the last run). The deploy workflow's `worker-secrets`
   job stores it as the Worker secret `TIKTOK_CLIENT_SECRET`, the same way as `META_APP_SECRET`. If the
   GitHub secret is not set that step is skipped and nothing fails.

Never paste the secret into chat, a ticket, a document or the repository. The client key is public and
is in `apps/api/wrangler.jsonc` (`TIKTOK_CLIENT_KEY`).

## 5. Sandbox: add yourself as a target user

TikTok's sandbox page: **Sandbox settings**, **Target users**, **Add account**, log in to the TikTok
account and agree to the terms. Up to 10 accounts, which must be accounts you own. They can take up to
an hour to appear. Only target users can log in to a sandbox app.

UNVERIFIED (not stated on the pages read): whether the account has to be a private account; whether a
sandbox can post with Direct Post at all. The sandbox page says only "Sandbox mode does not offer
access to Content Posting API for public videos". If TikTok refuses, the post fails with a message that
says why (see "When a post fails"), and you can tell me which.

## 6. Domain verification

**Not needed for the way the app uploads (the default).** The app sends the video to TikTok itself in
chunks (`FILE_UPLOAD`). TikTok's other method, `PULL_FROM_URL`, makes TikTok download the video from
`https://social.ideasquared.co.uk/media/<key>.mp4`, and needs that address verified. Both are built; the
default is the one that needs no steps from you. To switch, set the Worker variable
`TIKTOK_UPLOAD_METHOD` to `PULL_FROM_URL` after verifying:

1. On the app page open **URL properties**, then **Verify properties**.
2. Either verify the **domain** `social.ideasquared.co.uk` (TikTok gives a signature string for a DNS
   record on the domain), or the **URL prefix** `https://social.ideasquared.co.uk/media/` (TikTok gives a
   signature file to upload).
3. For the file route: set the Worker variables `TIKTOK_VERIFICATION_FILENAME` (the file's name, for
   example `tiktokAbCd1234.txt`) and `TIKTOK_VERIFICATION_CONTENT` (its exact content). The Worker then
   answers `/<filename>` with it. Add a Cloudflare Access Bypass for that path as well. UNVERIFIED: where
   TikTok looks for the file (the pages say "upload it to your URL"). If it must be inside the prefix,
   tell me and the path will be changed.

## 7. Show it in the demo video

TikTok's app review asks for a demo video of the whole flow (up to 5 files, 50 MB each). Record the
sandbox. Show, in order:

1. Sign in to the app and open **Accounts**. Open the TikTok account. It says "TikTok: not connected".
2. Press **Connect TikTok**. TikTok's login and permission page appears (**Login with TikTok**: show
   the permissions it asks for). Log in as the target user and agree.
3. You are back on **Accounts**: "TikTok is connected" and "TikTok: connected as @name". It says
   "Sandbox: posts are private".
4. Press **New post**, choose the venture and brand, tick the TikTok account, choose **Video** and
   choose a video. Show the **TikTok settings** part of the post: your TikTok name, the **Who can
   view this video** list with nothing chosen, the three interaction boxes unticked (the ones the
   account has off are greyed out), **Disclose commercial content** switched off (switch it on once to
   show **Your brand** and **Branded content** and the label), the **preview**, and the line "By posting,
   you agree to TikTok's Music Usage Confirmation".
5. Choose **Only me**, tick the consent box, write a caption, and press **Save and post now**, then
   confirm. The post page says the video is being processed, then **Published**.
6. Open the TikTok app on the phone: the video is there, private.

### The quickest check of the sandbox: "Test this account"

Before the demo, **Accounts**, the TikTok account, **Test** posts a 4 second private video ("Connection
test") through the same path as a real post, with **Only me**, comments, Duet and Stitch off and no
commercial content. The confirmation shows your TikTok name (read from TikTok), the video and the line
"By posting, you agree to TikTok's Music Usage Confirmation", which you must tick. The steps are
Posting, Processing at TikTok, Published. **The app cannot delete TikTok posts**, so the test ends
"passed" with a reminder: open the TikTok app, delete the test video, then press **I have deleted
it**. Until you do, the account cannot be tested again, and it is not ticked by default in **Test all
connected accounts**. A test counts toward TikTok's daily cap on API posts. UNVERIFIED against the
real API: that the sandbox accepts the upload, and that a 4 second video is long enough (TikTok
documents no minimum).

## 8. Submit for review and the audit

1. App review: on the app page open **App review**, explain how each product and scope is used,
   upload the demo video, **Save**, **Submit for review**. TikTok gives no duration.
2. Content Posting API audit: <https://developers.tiktok.com/application/content-posting-api> (needs
   login). Until it passes, posts are private. OPEN: ask in the form whether TikTok accepts posting
   settings chosen when a post is composed and sent later unattended; the guidelines read as if the
   person is at the screen. If not, TikTok posts can only be sent with **Save and post now**.

## 9. Switching to production later

1. In the developer portal switch the toggle from **Sandbox** to **Production**, import the sandbox
   settings into the **Draft** (**Draft**, **Import**), add the same products and the redirect address,
   and submit.
2. When TikTok approves, copy the production **Client key** and **Client secret**.
3. Replace `TIKTOK_CLIENT_KEY` in `apps/api/wrangler.jsonc` (send me the key and I will change it) and
   the GitHub secret `TIKTOK_CLIENT_SECRET`, and deploy.
4. Open each TikTok account under **Accounts** and press **Reconnect TikTok**. (The stored logins were
   made for the sandbox and are encrypted with the old secret, so each account shows "Reconnection
   needed" until you do.)

Nothing else changes in the app.

## When a post fails

The post page says what happened, in words. The common ones:

| TikTok says                                             | The app says                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------ |
| `unaudited_client_can_only_post_to_private_accounts`    | Not audited: private account only, "Only me". Make the account private.  |
| `privacy_level_option_mismatch`                         | The visibility is not offered now. Choose again.                         |
| `spam_risk_too_many_posts`                              | The daily cap of about 15 API posts was reached. Choose a time tomorrow. |
| `reached_active_user_cap`                               | The app's daily number of posting accounts was reached. Tomorrow.        |
| `access_token_invalid`, refresh refused, `auth_removed` | The account needs "Reconnection needed": press Reconnect TikTok.         |
| `file_format_check_failed`, `duration_check_failed`     | Export an MP4 or MOV with H.264; keep to the account's longest video.    |
| `url_ownership_unverified` (`PULL_FROM_URL` only)       | Verify the address, section 6.                                           |

A video that TikTok is still processing after 30 minutes is marked "may have been published": check the
TikTok account before posting it again. The app never sends a video twice.

## Facts and what is not confirmed

Confirmed on the pages named above (read 2026-12-15):

- Authorize: `https://www.tiktok.com/v2/auth/authorize/` with `client_key`, `response_type=code`,
  `scope` (comma separated), `redirect_uri`, `state`. No PKCE for web (`code_verifier` is "required for
  mobile and desktop apps").
- Token: `POST https://open.tiktokapis.com/v2/oauth/token/`, form encoded; the access token lasts 2
  hours, the refresh token 180 days, and a refresh returns a different refresh token. Revoke:
  `POST https://open.tiktokapis.com/v2/oauth/revoke/`.
- Creator info (`POST /v2/post/publish/creator_info/query/`), init (`/v2/post/publish/video/init/`) and
  status (`/v2/post/publish/status/fetch/`); chunk rules (5 to 64 MB, last up to 128 MB, 1 to 1,000,
  in order, `Content-Range`, 206 then 201); `SELF_ONLY` for unaudited clients; at most 5 users in 24
  hours; the posting UX rules.

UNVERIFIED (no page said, or it has not been tried):

1. Whether a sandbox can post with Direct Post, and which visibility options a sandbox account is
   offered (the app reads them and shows what TikTok says).
2. Whether the target account must be private.
3. The post's public address (`https://www.tiktok.com/@name/video/<id>`) and when TikTok gives the
   post's own ID (`publicaly_available_post_id`, which can be missing at first; the app then keeps the
   `publish_id`).
4. Whether TikTok extends the refresh token's life when it is refreshed.
5. Where a URL-prefix signature file must be served.
6. Whether TikTok accepts settings chosen at compose time and posting later (section 8).
7. How long review and audit take, and whether TikTok accepts an internal tool for the company's own
   accounts; whether an account must be personal or business, or in the UK.
8. The addresses of TikTok's Music Usage Confirmation and Branded Content Policy pages (the app links
   `https://www.tiktok.com/legal/page/global/music-usage-confirmation/en` and
   `https://www.tiktok.com/legal/page/global/bc-policy/en` from memory).

More notes and the plan this was built from: [../tiktok-integration-notes.md](../tiktok-integration-notes.md).
