# TikTok app setup (Content Posting API)

Last checked: 2026-12-15. Pages used (all on developers.tiktok.com/doc/):
`getting-started-create-an-app`, `content-posting-api-get-started`,
`content-posting-api-reference-direct-post`, `content-posting-api-reference-photo-post`,
`content-posting-api-reference-query-creator-info`, `content-posting-api-media-transfer-guide`,
`content-posting-api-media-requirements`, `content-sharing-guidelines`, `login-kit-web`,
`oauth-user-access-token-management`.

This guide sets up a TikTok developer app that could publish to your own TikTok accounts. **Nothing in
the app uses it yet.** There is no TikTok code, no connect button and no video storage. TikTok is still
posted by hand (see [While review is pending](#while-review-is-pending)). Doing this guide now only
starts TikTok's review, which has no stated duration.

Read [Facts and what is not confirmed](#facts-and-what-is-not-confirmed) before you start. The most
important points:

- Until TikTok passes the app in its Content Posting API audit, every post made by the app is private
  (visible only to the account owner). Source: `content-posting-api-get-started`.
- The app's posting screen will have to follow TikTok's rules (privacy choice with no default, comment
  and commercial-content settings, consent text). The composer does not have these yet.

## What you need first

1. A TikTok account for each account you want to connect, and its login. You log in to each one in turn
   during connection.
2. A business email address for the developer account.
3. The company name, a square logo (1024 x 1024 pixels, JPEG or PNG, up to 5 MB), the website address
   of the company, and the addresses of its terms of service and privacy policy pages. TikTok requires
   these for review.
4. A short screen recording (up to 50 MB, up to 5 files) of the app's posting screen. TikTok asks for a
   demo video showing the whole flow. This cannot be made until the posting screen is built, so
   submitting for audit waits for that (see section 7).

## 1. Register as a developer

1. Open <https://developers.tiktok.com/> and press the sign-up button. (The label may differ.)
2. Sign up with your email and log in.
3. Create an **organisation** for the company, or join one. TikTok says this is "strongly recommended"
   and that registering an app under an individual account is "not recommended for real app
   integrations".

## 2. Create the app

1. Press your profile icon, then **Manage apps**, then **Connect an app**.
2. Choose the organisation as the app owner and press **Confirm**.
3. Fill in the app page:
   1. App icon: your logo (1024 x 1024 pixels, JPEG or PNG, up to 5 MB).
   2. App name: for example `IdeaSquared Social Publisher`. It is shown to users.
   3. Category: choose the closest. The label may differ.
   4. Description: shown to users on TikTok's authorisation page. Suggested wording, to be corrected to
      be true: "An internal tool for our own staff to schedule and publish our own organic posts to our
      own TikTok accounts."
   5. Platforms: tick **Web**. Enter the company website address.
   6. Terms of service URL and privacy policy URL: enter your company's pages.
4. Under **Credentials**, you will later find the **Client key** and **Client secret** (section 8).

## 3. Add products and scopes

1. In the **Products** section, press **Add products**.
2. Add **Login Kit**. (TikTok's pages say a user access token is needed. Whether Login Kit must be added
   as a product was not stated, but it is where the login flow is documented.)
3. Add **Content Posting API**.
4. In the Content Posting API settings, turn on **Direct Post**. (The label may differ.)
5. Ask for these scopes, and no others:
   - `video.publish` (posts directly to the account, videos and photos).
   - `user.info.basic` is listed in TikTok's Login Kit page as an example scope. Whether the app needs it
     was not confirmed. Ask for it only if TikTok's form requires a login scope.

`video.upload` (send to the account's drafts) is not needed for direct posting. Do not request it unless
you decide to use drafts.

## 4. Verify the web address

TikTok downloads photos from an address you give it, so the address must be verified for the app.

1. On the app page, press **URL properties**.
2. Check you are in **Production** mode, then press **Verify properties**.
3. Choose **URL prefix** and enter `https://social.ideasquared.co.uk/media/`. The prefix format is
   `https://` + host + path + `/`. TikTok says a prefix covers only addresses that start with exactly
   that text.
4. Download the signature file TikTok gives you and send it to me. I will put it on the site. You then
   press **Verify**. (For a whole domain, TikTok instead gives a signature string for a DNS record. The
   file route is the one to use here.)
5. Also verify the terms of service, privacy policy and website addresses from step 2.3, where TikTok
   asks. TikTok says these are required before review for apps created after 9 September 2024.

Videos sent by upload to TikTok do not need this. Photos do.

## 5. Add the redirect address

1. In the Login Kit settings, add this redirect URI exactly:

   ```
   https://social.ideasquared.co.uk/api/v1/oauth/tiktok/callback
   ```

   TikTok's rules: HTTPS, absolute, no query parameters, no `#`, under 512 characters, at most 10 per
   app.

## 6. Test in sandbox

1. Switch the app page from **Production** to **Sandbox** with the toggle.
2. TikTok's pages say a sandbox lets you test without submitting for review, and that URL verification
   is needed there only for the Content Posting API. They do not say which TikTok accounts can be used
   in a sandbox or how to add them. **NOT CONFIRMED.** Look for a target-user or tester list on the
   sandbox page and tell me what it offers.
3. Nothing can be tested until the app is built. This step is for later.

## 7. Submit for review and audit

There are two separate reviews. TikTok's pages do not give a duration for either.

1. App review: on the app page, open **App review**. Explain how each product and scope is used.
   Upload at least one demo video of the whole flow (up to 5 videos, each up to 50 MB). Press **Save**,
   then **Submit for review**.
2. Content Posting API audit: request it at
   <https://developers.tiktok.com/application/content-posting-api> (this page needs login). It checks
   the app against TikTok's terms. Until it passes, posts are private.
3. Do not submit until the app has a posting screen that follows TikTok's rules and the demo video
   shows it. Tell me when you are ready and I will confirm what is built.

## 8. Send back the values

| Name                   | Value             | Secret? | Where it goes                                                                 |
| ---------------------- | ----------------- | ------- | ----------------------------------------------------------------------------- |
| `TIKTOK_CLIENT_KEY`    | The Client key    | No      | Send it to me in chat. It goes in `vars` in `apps/api/wrangler.jsonc`.        |
| `TIKTOK_CLIENT_SECRET` | The Client secret | **Yes** | The GitHub repository secret `TIKTOK_CLIENT_SECRET`. **Never send it to me.** |

1. On the app page, under **Credentials**, copy the **Client key**.
2. Reveal the **Client secret** and copy it.
3. In the GitHub repository, open **Settings > Secrets and variables > Actions > New repository secret**.
   Name it `TIKTOK_CLIENT_SECRET` and paste the value. The deploy workflow will store it as a Worker
   secret once the integration is built (see [Deploying](../DEPLOY.md)).

Never paste the secret into chat, a ticket, a document or the repository.

## While review is pending

Nothing changes. TikTok accounts stay in **by-hand** mode: the post appears under **Ready to post** at
its scheduled time, and you post it on TikTok yourself. Even after the app is built, posts made before
the audit passes would be private, so by hand stays the better choice until the audit passes.

## Facts and what is not confirmed

Confirmed items are from TikTok pages read on 2026-12-15, at the addresses above. Full list with
addresses is in [../tiktok-integration-notes.md](../tiktok-integration-notes.md).

### Confirmed

- App icon 1024 x 1024 pixels, JPEG or PNG, up to 5 MB; client key and secret are under **Credentials**;
  review needs a demo video (up to 5, 50 MB each); review statuses are Draft, In review, Live, Not
  approved. `getting-started-create-an-app`
- Unaudited apps can post only to private accounts, and every direct post is private. Up to 5 users can
  post per 24 hours; the account must be private at the time of posting. `content-posting-api-get-started`,
  `content-sharing-guidelines`
- Redirect URI rules and the authorisation address. `login-kit-web`

### Not confirmed

1. How long app review or the audit takes.
2. Which accounts can be used in sandbox, and how they are added.
3. Whether `user.info.basic` or Login Kit as a product is required alongside `video.publish`.
4. Whether any rule applies to accounts in the UK or Europe, and whether an account must be personal or
   business. The pages read did not say. Nothing is known to block either.
5. Whether TikTok accepts an internal tool for the company's own accounts. The pages describe apps for
   users in general.
6. The exact current button labels. They are given as the pages name them and "the label may differ".
