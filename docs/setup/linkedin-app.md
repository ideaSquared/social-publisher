# LinkedIn app setup (company page and showcase pages)

Last checked: 2026-12-14 (Microsoft Learn's LinkedIn pages and LinkedIn's help centre), code written the same day

This guide sets up a LinkedIn developer app that can publish to your own LinkedIn company page and
showcase pages. **Nothing in the app uses it yet.** The provider and API client are written and
tested against a fake LinkedIn (`apps/api/src/linkedin`, `apps/api/src/publishing/linkedin-provider.ts`),
but they are not wired in, there is no LinkedIn connect button, and LinkedIn is still posted by hand
(see [While approval is pending](#while-approval-is-pending)).

Read the [Facts and what is not confirmed](#facts-and-what-is-not-confirmed) section before you
apply. The most important point: **LinkedIn has to approve the app before it can post, and nothing on
LinkedIn's official pages says how long that takes or how an internal tool for your own pages is
judged.**

## What you need first

1. A LinkedIn **company page** for the organisation, and you as its **super admin**. (Only a page super
   admin can approve the app.)
2. Admin rights on each of the three showcase pages, from the account you will log in with. (A showcase
   page is administered separately from its parent. This is the account whose token the app will use.)
3. A **business email address** on your company's domain (not Gmail or similar). LinkedIn sends a
   verification email to it, and says personal email addresses do not pass.
4. Your company's legal name, registered address and website, and the address of your privacy policy.
   LinkedIn says its Community Management API "is only available to registered legal organizations
   for commercial use cases only".
5. Nothing else. The redirect address below can be saved before anything is deployed.

## 1. Create the app

1. Open <https://www.linkedin.com/developers/apps/new> while signed in to LinkedIn.
2. App name: for example `IdeaSquared Social Publisher`. Do not use "LinkedIn", "Linked" or "In" in the
   name or logo: LinkedIn rejects applications that include any part of its names or logos.
3. LinkedIn Page: choose the **company page** (not a showcase page). This starts the association.
4. Privacy policy URL: the address of your company's privacy policy.
5. App logo: upload a square logo of your own.
6. Accept the terms and press **Create app**.

Create this app **for this purpose only**. LinkedIn says the Community Management API request is
unavailable (the option is greyed out) on an app that already has other API products, so do not add
"Share on LinkedIn", "Sign In with LinkedIn" or any other product to this app.

## 2. Verify the app with the company page

1. In the new app, open the **Settings** tab. Under **LinkedIn Page**, press **Verify**. LinkedIn gives
   you a link. (The label may differ.)
2. Send that link to the page's super admin. If that is you, open it yourself and approve it. LinkedIn
   says the super admin has 30 days to approve the request.
3. Come back to the app's Settings tab and check that the page shows as verified.

LinkedIn's instructions: <https://www.linkedin.com/help/linkedin/answer/a548360/associate-an-app-with-a-linkedin-page>

## 3. Request the product

1. In the app, open the **Products** tab.
2. Find **Community Management API** and press **Request access**. (If the button is greyed out, see the
   note at the end of step 1.)
3. Fill in the access form. It asks for your business email (which it then verifies), your organisation's
   legal name, registered address, website, privacy policy, and your use case. Suggested wording for the
   use case, which you should correct to be true:

   > We are a UK registered company. We are building an internal tool, used only by our own
   > administrators, to schedule and publish our own organic posts (text, and a single JPEG image with a
   > caption) to our own LinkedIn company page and our three showcase pages. Our staff sign in to
   > LinkedIn as administrators of those pages and approve access through the OAuth flow. The tool uses
   > w_organization_social to create and delete posts, r_organization_social to check that a post was
   > made, and rw_organization_admin to list the pages the signed-in administrator manages. It does not
   > read or store comments, reactions or member profile data. It is not used for advertising, sales,
   > recruiting, feeds or any other use listed as restricted.

   Choose the **Page Management** use case if the form offers a choice. Do not claim analytics or
   engagement features that the tool does not have.

4. Submit. LinkedIn reviews the form. It checks the use case, the business email, the organisation, the
   organisation's website and domain, and that the app is verified by the page.
5. Tell me when you submit. Do not apply twice: see the next paragraph.

**If it is refused, you cannot apply again with the same app.** LinkedIn says to "review the
qualifications, create a new app, and submit a new Development tier access request form". If you are
refused, send me LinkedIn's reason before creating a new app.

## 4. Add the redirect address

Once the product is approved:

1. In the app, open the **Auth** tab.
2. Under **OAuth 2.0 settings**, add this redirect URL exactly:

   ```
   https://social.ideasquared.co.uk/api/v1/oauth/linkedin/callback
   ```

   It must be HTTPS, absolute, and without a `#`. LinkedIn ignores any query parameters on it.

3. Check the **OAuth 2.0 scopes** list on the same tab. It should include `w_organization_social`,
   `r_organization_social` and `rw_organization_admin`.

## 5. Send back the values

| Name                     | Value         | Secret? | Where it goes                                                                   |
| ------------------------ | ------------- | ------- | ------------------------------------------------------------------------------- |
| `LINKEDIN_CLIENT_ID`     | The Client ID | No      | Send it to me in chat. It goes in `vars` in `apps/api/wrangler.jsonc`.          |
| `LINKEDIN_CLIENT_SECRET` | The secret    | **Yes** | The GitHub repository secret `LINKEDIN_CLIENT_SECRET`. **Never send it to me.** |

1. On the **Auth** tab, copy the **Client ID**. It is public.
2. Press the eye or **Show** icon to reveal the **Primary Client Secret** and copy it.
3. In the GitHub repository, open **Settings > Secrets and variables > Actions > New repository secret**.
   Name it `LINKEDIN_CLIENT_SECRET` and paste the value. The deploy workflow will store it as a Worker
   secret once the integration is wired in (see [Deploying](../DEPLOY.md)).

Never paste the secret into chat, a ticket, a document or the repository. LinkedIn's own warning: do not
share it, put it in a URL or post it in chat. If it leaks, press **Generate a new Client Secret** on the
Auth tab.

## While approval is pending

Nothing changes. LinkedIn accounts stay in **by-hand** mode (`publishMode: 'manual'`): the post appears
under **Ready to post** at its scheduled time, with the caption to copy and a link to open LinkedIn, as
it does today. Approval does not need a deploy to start: nothing here is switched on until the
integration is wired in.

## Facts and what is not confirmed

Everything under "Confirmed" is from an official LinkedIn page, read on 2026-12-14. The address is
given for each. Everything under "Not confirmed" is **UNVERIFIED**: the official pages were silent or
unclear, and it has not been tried against real LinkedIn.

### Confirmed

- **Posting as an organisation needs the Community Management API.** Its permissions include
  `w_organization_social` ("Post, comment, and like posts on your organization's behalf"),
  `r_organization_social`, `rw_organization_admin` and `w_member_social`. The member who logs in must
  hold the page role ADMINISTRATOR, DIRECT_SPONSORED_CONTENT_POSTER or CONTENT_ADMIN for
  `w_organization_social` and `r_organization_social`, and ADMINISTRATOR for `rw_organization_admin`.
  <https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access>,
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api>
- **Share on LinkedIn (`w_member_social`)** is documented only with a person as the author
  (`urn:li:person:...`) and "Required to create a LinkedIn post on behalf of the authenticated member".
  <https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin>
- **Approval is a review, in two tiers.** Development tier: "Initial approval with limited API call
  volume". Standard tier: "Full access requiring upgrade from Development Tier".
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview>
- **The development tier is reviewed for**: approved use case, verified business email address, verified
  organisation, verified organisation website and domain, and the app verified by the LinkedIn Page of
  the same organisation. A rejected app cannot reapply: create a new app.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review>
- **Registered legal organisations only**: "our Community Management APIs are only available to
  registered legal organizations for commercial use cases only", and personal email addresses "won't
  pass the vetting process". Same page.
- **Development tier limits**: 500 API calls per app and 100 per member per 24 hours; BATCH_GET calls are
  not allowed; webhook push notifications are disabled; "You must complete your integration and testing
  within twelve months of receiving the API access". Standard tier has "No restrictions".
  <https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access>
- **The standard tier needs** a completed access form, test credentials and a screen recording that
  demonstrates the OAuth flow, posting to the page, and (if the app has them) comments and member data.
  "If your application doesn't include certain functionality ... please just note that in your
  recording". Same app review page. LinkedIn also says "a partner might not be upgraded even if they
  meet these minimum requirements" (increasing access page).
- **The request option is greyed out on an app with other products**: "Only request Community Management
  API Development Tier access with new developer applications that don't have access to other API
  products."
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview>
- **OAuth**: authorise at `https://www.linkedin.com/oauth/v2/authorization`
  (`response_type=code`, `client_id`, `redirect_uri`, `state`, `scope`); exchange at
  `POST https://www.linkedin.com/oauth/v2/accessToken` (`grant_type=authorization_code`, `code`,
  `client_id`, `client_secret`, `redirect_uri`). The code lives 30 minutes. "Currently, all access tokens
  are issued with a 60-day lifespan." The redirect URL must be HTTPS and absolute, ignores parameters and
  cannot contain `#`. A changed set of scopes invalidates earlier tokens.
  <https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow>
- **Refreshing**: "To protect members' data, LinkedIn does not generate long-lived access tokens." Re-doing
  the authorisation skips the consent screen if the member is still logged in to LinkedIn and the current
  token has not expired. "Programmatic refresh tokens are available for a limited set of partners." Where
  enabled: the access token lasts 60 days, the refresh token a year, using a refresh token does not extend
  its life, and refreshing is `POST /oauth/v2/accessToken` with `grant_type=refresh_token`. LinkedIn may
  revoke either token at any time.
  <https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow>,
  <https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens>
- **Creating a post**: `POST https://api.linkedin.com/rest/posts` with headers `Linkedin-Version: YYYYMM`
  and `X-Restli-Protocol-Version: 2.0.0`, and a body with `author` (`urn:li:organization:{id}`),
  `commentary`, `visibility: PUBLIC`, `distribution.feedDistribution: MAIN_FEED`,
  `lifecycleState: PUBLISHED`, and for an image `content.media.id` (`urn:li:image:...`). It returns 201
  and the post ID (`urn:li:share:...` or `urn:li:ugcPost:...`) in the `x-restli-id` response header.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api>
- **Images**: `POST /rest/images?action=initializeUpload` with `initializeUploadRequest.owner` returns
  `uploadUrl` and `image` (the URN). The bytes are then sent to the `uploadUrl` with PUT. LinkedIn takes
  the bytes, not an address to fetch. Images must have fewer than 36,152,320 pixels. Status is read from
  `GET /rest/images/{urn}` (`AVAILABLE`, `PROCESSING`, `WAITING_UPLOAD`, `PROCESSING_FAILED`).
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api>
- **Reading and deleting posts**: `GET /rest/posts/{urn}`; `GET /rest/posts?q=author&author={urn}`
  (default 10, at most 100 per page, newest first by default) needs `r_organization_social`;
  `DELETE /rest/posts/{urn}` returns 204 and is idempotent. Post states are DRAFT, PUBLISHED,
  PUBLISH_REQUESTED and PUBLISH_FAILED.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api>
- **Which pages a member administers**:
  `GET /rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED`.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role>
- **Showcase pages are separate organisations with their own IDs.** "Organization URNs ... represent
  LinkedIn Company Pages or LinkedIn Showcase Pages", `primaryOrganizationType` is `BRAND` for a showcase
  page, and `urn:li:organizationBrand:XXX` "is mapped to" `urn:li:organization:XXX`. Showcase pages of a
  company are listed with `GET /rest/organizations?q=parentOrganization&parent={urn}`.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api>
- **Errors**: 401 (empty or missing token), 403 ACCESS_DENIED (permission or role), 409 write conflict
  (retry), 422 unprocessable, 429 rate limited, 500 and 503 (retry). Same Posts API page. Rate limits are
  daily, per app and per member, reset at midnight UTC, and "Standard rate limits are not published": they
  are shown on the app's **Analytics** tab in the Developer Portal for endpoints already called.
  <https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits>
- **Versions**: monthly releases, each "supported and stable for a minimum of one year before sunset". Every
  call must send `Linkedin-Version`; a missing or sunset version returns an error. Marketing version
  202601 is to be sunset on 2027-01-15. The latest version on 2026-12-14 was 202611, which this code uses.
  <https://learn.microsoft.com/en-us/linkedin/marketing/versioning>
- **Restricted uses**: no social-feed use (showing page posts elsewhere), and no advertising, sales or
  recruiting use of member data. Member social activity data may be stored for 48 hours only. This tool
  needs none of that.
  <https://learn.microsoft.com/en-us/linkedin/marketing/restricted-use-cases>
- **Post text uses a reserved-character format** (`little`): `| { } @ [ ] ( ) < > # \ * _ ~` must be
  escaped with a backslash to appear as typed. The provider does this.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format>

### Not confirmed (UNVERIFIED)

1. **How an internal tool for your own pages is treated.** The official pages describe the API as for
   managing pages "for clients" and for "registered legal organizations for commercial use cases". They do
   not say whether a company posting to its own pages through its own tool qualifies, or is refused. The
   "Page Management" use case reads as a fit, but no page says so.
2. **How long the development-tier review takes**, and how often it is approved. No official page gives a
   time or a rate. Plan for weeks, not days.
3. **Whether this app can get programmatic refresh tokens.** One page says they are for "a limited set of
   partners", the other that they are for "all approved Marketing Developer Platform (MDP) partners".
   Whether the Community Management API in the development tier includes them was not stated. Check the
   token response on the first connection for `refresh_token`. Without one, the founder must reconnect
   LinkedIn at least every 60 days.
4. **The caption limit of 3,000 characters.** The Posts API says only that an over-long `commentary`
   returns FIELD_LENGTH_TOO_LONG. The repository's existing 3,000 comes from elsewhere. The image size in
   bytes is not stated either (the code allows 8 MB, as for the other platforms). JPEG and PNG are the
   formats the Assets API page names, and the Images API page also lists GIF.
5. **The public address of a post.** `https://www.linkedin.com/feed/update/urn:li:ugcPost:<id>/` is
   documented for `ugcPost` IDs. The code uses the same form for `urn:li:share:<id>` IDs, which is
   assumed to work.
6. **Whether the image upload address needs the bearer token.** The Images API page points to the older
   Assets API page for this step, which says it does for images. The code sends it, only to linkedin.com
   addresses.
7. **Whether the page role is enough for a showcase page** when the app is associated with the parent
   company page, and whether `organizationAcls` lists showcase pages as `urn:li:organization:` or
   `urn:li:organizationBrand:` (the code accepts both).
8. **Which permission deletion needs.** The Posts API page does not name one. The code assumes
   `w_organization_social`.
9. **How LinkedIn answers a sunset version.** The page says "an error response is returned". The status
   was not found. The code treats an unlisted 4xx as a refusal (the post is not made, with LinkedIn's
   message shown).
10. **Whether a duplicate post can be prevented.** No idempotency key is documented for the Posts API, so
    the provider checks the page's recent posts after an unclear failure and marks the post "uncertain"
    when it cannot tell.
11. **How `#` and `_` in hashtags behave** in the escaped text format, for example `#my_tag`.
12. **How the standard tier is judged for an internal tool.** The recording asks for features such as
    showing member comments that this tool will not have.

## If LinkedIn refuses

Keep LinkedIn posted by hand. That is how it works now and nothing is lost. Other routes, none of
which has been researched on an official page: LinkedIn's own scheduling in the page admin tools, or a
scheduling product that LinkedIn has already approved. Neither can be driven from this app.
