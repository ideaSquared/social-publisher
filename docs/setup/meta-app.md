# Meta app setup (Instagram API with Unified login)

Last checked: 2026-12-14 (Meta's pages), code written the same day

This guide sets up a Meta developer app that can publish to your own Instagram accounts, using
Meta's Unified login. The app in this repository now uses it: the **Instagram accounts** page has a
**Connect Instagram** button, and the Instagram adapter publishes through Meta's Graph API. The
connection is for the whole organisation: you log in once, and then assign each Instagram account to
a workspace and brand.

**Status of the code.** The login, the account assignment and publishing are built and tested against
a fake Meta. They have not been run against a real Meta app or a real Instagram account. Every point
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
3. Permissions: keep `instagram_basic` and `instagram_content_publish`. The default set also includes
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
| `META_CONFIG_ID`  | `1189785186925074` | No      | `vars` in `apps/api/wrangler.jsonc`. Already done.                        |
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

Only an organisation owner or admin can do this. The page is **Instagram accounts** in the menu.

1. Open **Instagram accounts** and press **Connect Instagram**.
2. Meta's login opens. Sign in, choose the business portfolio and the Instagram accounts to share,
   and approve the permissions. You do this once for the whole organisation.
3. Meta sends you back to the Instagram accounts page, which lists every account Meta shared, and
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
- **Reconnect Instagram** logs in again. It updates the same connection and keeps every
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
4. **Page tokens.** Meta's content publishing table lists a Page access token for Facebook Login and
   a system-user token for Unified login. The app publishes with the one token from the login and
   never fetches Page tokens. If publishing is refused for a token reason on an account reached
   through the Facebook Login fallback, that is the first thing to look at.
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

## Limits worth knowing

From Meta's content publishing page:

- **Posts per day.** One section says an account is limited to 100 API-published posts in a moving
  24-hour period. The carousel section of the same page says 50. Plan for 50.
- **Image format.** JPEG only.
- **Image address.** The image must be on a publicly accessible server when the post is published.
  The app serves images at `/media/...` for this reason.
- **Checking an upload.** Meta recommends checking a container's status once a minute, for no more
  than five minutes.

## Sources

- https://developers.facebook.com/docs/instagram-platform/overview
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions
- https://developers.facebook.com/docs/instagram-platform/content-publishing
- https://developers.facebook.com/docs/facebook-login/facebook-login-for-business
- https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived
