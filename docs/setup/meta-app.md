# Meta app setup (Instagram API with Unified login)

Last checked: 2026-12-14

This guide sets up a Meta developer app that can publish to your own Instagram accounts, using
Meta's Unified login. The app in this repository does not use it yet: the Instagram adapter is the
next milestone. Doing this now means the adapter can be tested as soon as it is written.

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
4. The app deployed, so you know its address. See [Deploying to Cloudflare](../DEPLOY.md).

## 1. Create a configuration

1. In the App Dashboard, open the Instagram use case and select **API setup with Unified login**.
   The label may differ.
2. Create a configuration.
3. Permissions: keep `instagram_basic` and `instagram_content_publish`. The default set also includes
   `instagram_manage_messages`, `instagram_manage_comments`, `ads_management` and `ads_read`. This
   app uses none of those, so remove them if the dashboard allows it.
4. Token expiration: the configuration lets you choose. Pick the longest option offered.
5. Redirect URL: enter this, with the app's real address:

   ```
   https://YOUR-ADDRESS/api/v1/oauth/meta/callback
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

These are set once the Instagram adapter exists. They will be:

| Name              | Value                | Secret? |
| ----------------- | -------------------- | ------- |
| `META_APP_ID`     | The App ID           | No      |
| `META_CONFIG_ID`  | The configuration ID | No      |
| `META_APP_SECRET` | The App secret       | Yes     |

The secret is set with `wrangler secret put META_APP_SECRET`. Never paste it into chat, a ticket or
a document, and never commit it.

## What could not be confirmed from Meta's documentation

- **How long the token lasts and how it is refreshed.** The documentation says it depends on the
  configuration, and that refresh uses the "Business Integration System User Access Token Management
  API", which was not read for this guide.
- **That no App Review is needed for your own accounts.** The documentation says Standard Access is
  for testing with people who have a role on the app. It does not say in so many words that
  publishing to your own accounts works at that level. The first real sign-in will show it.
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

## What to send back

1. The app's address.
2. The configuration ID.
3. Whether `instagram_basic` and `instagram_content_publish` are in the configuration.

Never send the App secret.

## Sources

- https://developers.facebook.com/docs/instagram-platform/overview
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions
- https://developers.facebook.com/docs/instagram-platform/content-publishing
