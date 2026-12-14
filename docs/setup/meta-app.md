# Meta app setup (Instagram API with Facebook Login)

Last checked: 2026-12-14

This guide creates a Meta developer app that can publish single-image posts to your own Instagram accounts. It uses Instagram API with Facebook Login. The app stays in development mode. There is no App Review.

Meta changes its dashboard often. Where this guide could not confirm an exact button or menu label from Meta's documentation, it says "the label may differ". Follow the intent, not the exact words.

## Why no App Review is needed

- Meta has two access levels for permissions: Standard Access and Advanced Access.
- Permissions with Standard Access can only be requested from app users who have a role on the app.
- Advanced Access needs App Review.
- This tool only serves accounts you own. You will be an Administrator of the app. So Standard Access is enough.
- The publishing documentation lists Standard Access or Advanced Access as valid for this API.

## What you need before you start

1. A personal Facebook account. This will be the app Administrator.
2. Four Instagram accounts that are Professional (Business or Creator).
3. Four Facebook Pages. Each Instagram account must be connected to a Page.
4. Your Facebook account must be able to perform tasks on each of those Pages. Meta's guide says the developer must be able to perform Tasks on the Page. In practice, be an admin of each Page.
5. The hostname where this tool will run, for example `social.example.home`. It must have a valid HTTPS certificate.

## 1. Check each Instagram account

Do this for all four accounts.

1. Confirm the account is Professional (Business or Creator). Meta says the API "cannot access Instagram consumer accounts". A personal account will not work.
2. Confirm the account is connected to a Facebook Page. Meta requires this but does not describe how to link one. The menu names inside the Instagram app and Facebook Page settings change. Look in the Instagram app's account settings for a "Page" or "Connected accounts" entry. The label may differ.
3. Confirm you can manage that Page with the Facebook account you will use for the app.
4. Check whether any Page asks for Page Publishing Authorization (PPA). If a Page requires it, publishing fails until PPA is complete. Meta says you cannot tell in advance whether a Page requires it. Meta recommends completing it early if it is offered. How to complete it is not covered by the documentation read for this guide.

## 2. Register as a Meta developer

1. Go to https://developers.facebook.com/.
2. Log in with the Facebook account that will own the app.
3. Register as a developer when prompted. Follow the prompts. The exact screens and labels were not verified and may differ.

## 3. Create the app

1. Go to https://developers.facebook.com/apps/creation/.
2. Enter an app name and a contact email address. Select **Next**.
3. On the use case screen, select the Instagram use case. Its name in Meta's documentation is **Manage messaging & content on Instagram**. The label may differ. You cannot remove a use case after the app is created.
4. If that use case is not listed, select **Other**. The later steps may then differ.
5. On the business screen, choose **I don't want to connect a business portfolio yet.** Meta says a portfolio is required only if the app accesses data you do not own or manage. You own all four accounts. If a portfolio is forced, create one.
6. Review any requirements shown. Select **Next**.
7. On the overview screen, select **Go to dashboard**.

## 4. Set up the Instagram use case with Facebook Login

Meta's use case page offers two setups. You may add only one per app.

- API setup with Instagram Login. Do not pick this one.
- API setup with Facebook Login. Pick this one.

Steps:

1. In the App Dashboard, select **Dashboard** in the left menu.
2. Select the Instagram use case to customise. The button text in Meta's documentation is **Customize the Manage messaging and content on Instagram use case**.
3. In the left menu, select **API setup with Facebook Login**.
4. For content management, select **Add all required permissions**.
5. Check the permission list (next section).
6. Do not submit for App Review. Skip any "Ready to test" or "Go to app review" prompts that are only needed for review.

## 5. Permissions the app requests

Meta's use case page says "Add all required permissions" adds these for content management:

- `business_management`
- `instagram_basic`
- `instagram_content_publishing` (spelled this way on the use case page)
- `pages_read_engagement`
- `pages_show_list`

Meta's content publishing page lists the Facebook Login permissions as `instagram_basic`, `instagram_content_publish` and `pages_read_engagement`. It adds `ads_management` and `ads_read` only if the user has a Business Manager role on the Page.

The spelling differs between the two Meta pages: `instagram_content_publishing` against `instagram_content_publish`. Which one the OAuth dialog actually accepts was not verified. Use the name that the dashboard shows for your app. If the OAuth request fails with an invalid scope error, try the other spelling.

Meta's getting-started page says login needs at least `instagram_basic` and `pages_show_list`.

Request this set in the login flow:

- `instagram_basic`
- `instagram_content_publish` (see the spelling note above)
- `pages_show_list`
- `pages_read_engagement`
- `business_management`, only if the login or Page lookup fails without it. Meta adds it by default for this use case. Whether publishing needs it was not verified.

To add more later, select **Permissions and features** in the left menu. The label may differ.

## 6. Add the Facebook Login product and the redirect URI

Meta's getting-started page says to add the Facebook Login product and leave the settings at their defaults. It says to enter a redirect URI under Valid OAuth redirect URIs only if you implement login manually. This tool implements login itself, so you must enter one.

1. In the App Dashboard, find Facebook Login. Meta's manual-flow page gives the path as **Products > Facebook Login > Settings**. In newer dashboards this may sit inside the use case instead. The label may differ.
2. Find **Valid OAuth redirect URIs** under **Client OAuth Settings**.
3. Enter this value, replacing the placeholder with your real hostname:

   ```
   https://<your-app-hostname>/api/v1/oauth/meta/callback
   ```

4. Save the change.

Rules from Meta's documentation:

- The redirect URI must match an entry in the list exactly, including all parameters. Only the `state` parameter value is ignored.
- Strict Mode is required for all apps. It enforces exact matching.
- The **Enforce HTTPS** setting requires HTTPS for OAuth redirects. It is on by default for apps created since March 2018. Use HTTPS.
- The token exchange must use the same redirect URI as the login request.

The hostname does not need to be reachable from the internet. Only your browser follows the redirect. Your browser must be able to reach the hostname, so open the tool from a device on your home network. That this works with a private hostname is an inference from how OAuth redirects work. Meta's pages read for this guide do not state it.

## 7. Add yourself and check your role

1. You are the Administrator by default.
2. If an Instagram account is owned by a different Facebook user, that person needs a role on the app. Add them under the **Roles** section of the App Dashboard. Meta says they must be a registered Meta developer for Administrator, Developer or Analytics roles. Testers can be regular users.
3. Meta says Administrators, Developers and Testers can grant the app any permission while it is in development.

## 8. Find the App ID and App Secret

1. In the App Dashboard, open the app's basic settings. Meta's documentation read for this guide does not name the page. It is usually **App settings > Basic**. The label may differ.
2. Copy the **App ID**.
3. Select **Show** next to **App secret**. Meta may ask for your Facebook password. Copy the secret.

The dashboard also shows an "Instagram app ID" and "Instagram app secret" under the Instagram Login setup. Those are for the other login type. Do not use them. Use the Facebook app ID and app secret.

## 9. Put the values in the server's .env file

1. Open the `.env` file on the server.
2. Add these lines:

   ```
   META_APP_ID=<the App ID>
   META_APP_SECRET=<the App Secret>
   ```

3. Save the file.
4. Do not paste the App Secret into chat, tickets or documents.
5. Do not commit `.env`. Check that `.env` is in `.gitignore`.
6. Meta says the app secret must never appear in client-side code. It is used only in server-to-server calls.
7. If the secret leaks, reset it in the App Dashboard and update `.env`.

## 10. Known limits

Stated only where Meta's documentation says so.

- **Publishing rate limit.** Meta's content publishing page says accounts are limited to 100 API-published posts within a 24-hour moving period. A carousel counts as one post. The limit is enforced on `POST /<IG_ID>/media_publish`. The same page also says "50 published posts within a 24-hour period" in its carousel section. Meta does not reconcile the two numbers. Plan for the lower figure to be safe. You can check current usage with `GET /<IG_ID>/content_publishing_limit`. The response fields were not documented on the page.
- **Image format.** JPEG is the only supported image format. MPO and JPS are not supported. Convert PNG and other formats to JPEG before upload.
- **Image URL.** The image must be on a publicly accessible server when the publish attempt is made. That is why images are stored in a public R2 bucket.
- **File size and single-image aspect ratio.** The page read does not state limits for either. Not verified.
- **Container status.** Meta recommends checking container status once per minute, for no more than 5 minutes.
- **Short-lived tokens.** Default user tokens last hours.
- **Long-lived user tokens.** They last about 60 days. You get one by exchanging a short-lived token on the server with `grant_type=fb_exchange_token`, the App ID and the App Secret. You cannot exchange an expired token. The user must log in again.
- **Long-lived Page tokens.** Meta says a long-lived Page token has no fixed expiry. It can be invalidated under certain conditions, covered in Meta's error-handling documentation, which was not read for this guide. You get Page tokens by calling `GET /{user-id}/accounts` with a long-lived user token. The user needs a role on the Page.
- **Refresh.** Meta's automatic refresh applies to its SDKs and native apps, not to a custom server flow. For this tool, plan to ask you to log in again if a token becomes invalid.
- **Do not reuse one token across several clients.** Meta advises this against sharing one long-lived token across multiple web clients.

## 11. Test once it is built

This is how the tool finds each Instagram account. It follows Meta's getting-started page.

1. Log in through the tool. It receives a user access token.
2. It calls `GET /me/accounts`. This returns Pages where you have the `MANAGE`, `CREATE_CONTENT`, `MODERATE` or `ADVERTISE` task. Each Page includes an `access_token` and an `id`.
3. It calls `GET /{page-id}?fields=instagram_business_account`. The result is the Instagram account ID.
4. If a Page is missing from step 2, or `instagram_business_account` is empty, the account is not linked to the Page or you lack a task on the Page. Go back to section 1.

## What to send back

Send only these:

1. Confirmation that the Meta app exists.
2. The exact redirect hostname you chose, for example `social.example.home`.
3. For each of the four Instagram accounts: whether it is Professional and whether it is linked to a Page. Yes or no is enough.
4. Whether `META_APP_ID` and `META_APP_SECRET` are set in the server's `.env`. Yes or no.

Never send the App Secret.

## Sources

- https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/
- https://developers.facebook.com/docs/instagram-platform/content-publishing/
- https://developers.facebook.com/documentation/instagram-platform/content-publishing
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/get-started
- https://developers.facebook.com/documentation/development/create-an-app/instagram-use-case
- https://developers.facebook.com/docs/development/create-an-app/
- https://developers.facebook.com/docs/development/build-and-test/app-roles/
- https://developers.facebook.com/docs/graph-api/overview/access-levels/
- https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow/
- https://developers.facebook.com/docs/facebook-login/security/
- https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived/
