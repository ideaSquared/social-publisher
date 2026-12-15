# Set up LinkedIn (company page and showcase pages)

Last checked: 2026-12-15 (Microsoft Learn's LinkedIn pages and LinkedIn's help centre).

The app can post to your LinkedIn company page and your three showcase pages by itself: text, one
image, several images (as one multi-image post) and videos. It is built and tested against a stand-in
LinkedIn. It starts working as soon as LinkedIn approves your app and you have done the steps below;
nothing else has to be built then.

**Until then nothing changes.** Every LinkedIn account stays posted by hand: when a post is due it shows
under **Ready to post** with the caption to copy, as now. The LinkedIn connection page says
"LinkedIn cannot be connected yet" until the Client ID and secret are set.

## What you need first

1. A LinkedIn **company page** for the organisation (`linkedin.com/company/ideasquared`), and you as its
   **super admin**. Only a page super admin can verify the app.
2. You as **super admin** of each showcase page too (`showcase/creatrgrid`, `showcase/adoptdontshopapp`,
   `showcase/wellybootgames`). A showcase page has its own admins. The app posts with the login of the
   LinkedIn member who connects it, so that member must be an admin of every page. A content admin can
   post, but LinkedIn's Images and Videos pages name only "ADMIN or DSC" for uploads, so use super admin.
3. A **business email address** on your company's domain (not Gmail or similar). LinkedIn verifies it,
   and says personal email addresses do not pass.
4. Your company's legal name, registered address, website and privacy policy address. LinkedIn says the
   Community Management API "is only available to registered legal organizations for commercial use
   cases only".

## 1. Create the LinkedIn app

1. Open <https://www.linkedin.com/developers/apps/new> while signed in to LinkedIn.
2. **App name**: for example `ideaSquared Social Publisher`. Do not use "LinkedIn", "Linked", "In" or
   "Microsoft" in the name or logo: LinkedIn refuses apps that do.
3. **LinkedIn Page**: choose the **company page** (ideaSquared), not a showcase page.
4. **Privacy policy URL**: your company's privacy policy.
5. **App logo**: a square logo of your own.
6. Tick the terms and press **Create app**.

Make this app for this purpose only. Do not add "Share on LinkedIn", "Sign In with LinkedIn" or any other
product to it: LinkedIn says to request the Community Management API "with new developer applications
that don't have access to other API products", and the request is greyed out on an app that has them.

## 2. Verify the app with the company page

1. In the app, open the **Settings** tab. Next to **LinkedIn Page**, press **Verify**. LinkedIn gives you
   a link.
2. Open the link while signed in as the company page's super admin and approve it. (A super admin has 30
   days to approve.)
3. Back on the Settings tab, check that the page shows as **Verified**.

LinkedIn's help: <https://www.linkedin.com/help/linkedin/answer/a548360/associate-an-app-with-a-linkedin-page>

## 3. Request the Community Management API

1. In the app, open the **Products** tab.
2. Next to **Community Management API**, press **Request access**.
3. Fill in the form. It asks for your business email (LinkedIn sends a code to it: check spam and
   promotions), your organisation's legal name, registered address, website and privacy policy, and your
   use case. Choose **Page Management** if the form offers use cases. Suggested words, which you should
   correct so they are true:

   > We are a UK registered company. We have built an internal tool, used only by our own staff, to
   > schedule and publish our own organic posts (text, images, multi-image posts and videos) to our own
   > LinkedIn company page and our three showcase pages. A super admin of those pages signs in through
   > LinkedIn's OAuth flow. The tool uses w_organization_social to upload images and videos and to create
   > and delete our posts, r_organization_social to check that a post was published (so it never posts
   > twice) and rw_organization_admin to list the pages the signed-in admin manages. It does not read or
   > store comments, reactions, followers or member profile data, and it is not used for advertising,
   > sales, recruiting, feeds or any other restricted use.

4. Submit.

What LinkedIn checks for this first level (the **Development tier**): an approved use case, a verified
business email address, a verified organisation, a verified website and domain, and that the app is
verified by the LinkedIn Page of the same organisation
(<https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review>).

How long it takes is not published anywhere official (UNVERIFIED). Plan for days to weeks.

**If LinkedIn refuses, you cannot apply again with the same app**: "review the qualifications, create a
new app, and submit a new Development tier access request form." Send me LinkedIn's reason before you
make a new app.

### What the Development tier allows

The Development tier is enough for four pages: "500 API calls per app and 100 per member per 24 hours",
no BATCH_GET calls (the app makes none), no webhooks, and "You must complete your integration and testing
within twelve months of receiving the API access"
(<https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access>). A text post is about three
calls, an image post about six, a ten-image post about thirty, and a connection test about eight. If you
post more than a dozen LinkedIn posts a day, or after twelve months, ask for the **Standard tier** (the
form appears under **Products** once Development is approved). It needs a downloadable screen recording
of the app: the LinkedIn login, posting to a page, and for comments and member data, which this app does
not have, say so in the recording ("If your application doesn't include certain functionality ... please
just note that in your recording"). Whether LinkedIn grants the Standard tier to an internal tool is
UNVERIFIED.

## 4. Add the redirect URL

Once the product shows as approved:

1. Open the app's **Auth** tab.
2. Under **OAuth 2.0 settings**, press the pencil next to **Authorized redirect URLs for your app**, add
   exactly this, and press **Update**:

   ```
   https://social.ideasquared.co.uk/api/v1/oauth/linkedin/callback
   ```

3. On the same tab, under **OAuth 2.0 scopes**, check that `w_organization_social`,
   `r_organization_social` and `rw_organization_admin` are listed. If one is missing, the product is not
   approved yet; the app will say "LinkedIn did not give this app permission" when you connect.

## 5. Give the app the Client ID and secret

| Name                     | Where it is on the Auth tab | Secret? | Where it goes                                                                   |
| ------------------------ | --------------------------- | ------- | ------------------------------------------------------------------------------- |
| `LINKEDIN_CLIENT_ID`     | **Client ID**               | No      | Send it to me in chat. It goes in `vars` in `apps/api/wrangler.jsonc`.          |
| `LINKEDIN_CLIENT_SECRET` | **Primary Client Secret**   | **Yes** | The GitHub repository secret `LINKEDIN_CLIENT_SECRET`. **Never send it to me.** |

1. Copy the **Client ID** and send it to me. It is public: it is in the login address.
2. Press the eye next to **Primary Client Secret** and copy it.
3. In GitHub, open the repository's **Settings > Secrets and variables > Actions > New repository
   secret**. Name: `LINKEDIN_CLIENT_SECRET`. Value: the secret. Press **Add secret**.
4. Deploy (merge to `main`, or re-run the latest CI run on `main`). The deploy stores the secret as a
   Worker secret. See [Deploying](../DEPLOY.md).

Never paste the secret into chat, a ticket, a document or the repository. If it leaks, press **Generate a
new Client Secret** on the Auth tab, put the new one in the GitHub secret, deploy, and connect LinkedIn
again.

## 6. Connect LinkedIn in the app

1. In the app, open **Accounts** and press **Connect LinkedIn** (top right, with Connect Meta). This opens
   the LinkedIn connection page.
2. Press **Connect LinkedIn**. Log in to LinkedIn as the super admin of the company page and the
   showcase pages, and press **Allow**.
3. You come back to the LinkedIn connection page. It lists the pages the login administers. Each LinkedIn
   account in the app whose page address or handle is the page's name in its address (for example
   `creatrgrid` for `linkedin.com/showcase/creatrgrid`) is linked to that page already.
4. For each page, check **Linked to**. To change it, choose the LinkedIn account in **Link to** and press
   **Save**. Choose **Not linked** to stop the app posting to that page.
5. Go back to **Accounts** and press **Test all connected accounts**. The LinkedIn pages are ticked. Each
   test posts a "Connection test" image to the page for a moment, checks it, deletes it and checks it is
   gone. A test post is public for a few seconds.

From then on, posts to a linked LinkedIn account are posted by the app at their time. Posts already
scheduled to it are included.

## Every 60 days: reconnect

LinkedIn's login lasts 60 days. LinkedIn gives a refresh token only to some apps; if yours gets one, the
LinkedIn page says so and the app renews the login itself for a year. Otherwise, from seven days before
the end, the Accounts page, the LinkedIn page and This week say "Reconnect before <date>". Press
**Reconnect LinkedIn** on the LinkedIn page; if you are still signed in to LinkedIn it takes one click.
The links between pages and accounts stay. If the login ends first, LinkedIn posts fail with "LinkedIn no
longer accepts the login" until you reconnect, and the accounts show "Needs reconnection".

## What the app does when something fails

| What happens                                               | What you see                                                                                          |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Client ID or secret not set                                | "LinkedIn cannot be connected yet ..." on the LinkedIn page. Everything stays by hand.                |
| You cancel the LinkedIn login                              | "The LinkedIn login was cancelled ... Nothing was changed."                                           |
| The product is not approved, or a scope is missing         | "LinkedIn did not give this app permission to post as your pages ..."                                 |
| The member is not an admin of any page                     | "... is not a super admin or content admin of any page, so nothing was connected."                    |
| The login ended or LinkedIn revoked it                     | Accounts "Needs reconnection"; due posts fail with "Press Reconnect LinkedIn ...".                    |
| LinkedIn refuses one page (the member lost the admin role) | That account "Needs reconnection" with "LinkedIn refused to let the app post to this page ...".       |
| LinkedIn refuses the post (too long, bad media)            | The post fails with "LinkedIn refused this post:" and LinkedIn's own words.                           |
| LinkedIn is busy or limits the app (429)                   | The post is tried again later (an hour later for a limit).                                            |
| The answer to the post is lost                             | The app looks for the post on the page; it never sends it twice. If it cannot tell: "Unknown result". |
| A video is still being processed                           | The app waits and checks again, for up to 30 minutes.                                                 |

## Disconnect

On the LinkedIn page, press **Disconnect LinkedIn**. The app forgets the login and every LinkedIn account
goes back to being posted by hand. Nothing is deleted on LinkedIn. To remove the app from LinkedIn too,
open LinkedIn's **Settings > Data privacy > Permitted services** (UNVERIFIED: LinkedIn documents no way
for this kind of app to revoke a login itself).

## Facts and what is not confirmed

Everything under "Confirmed" is from an official page, read on 2026-12-15. Everything under "Not
confirmed" is **UNVERIFIED**.

### Confirmed

- **Posting as a page needs the Community Management API**: `w_organization_social` "Post, comment, and
  like posts on behalf of an organization. Restricted to organizations where the authenticated member has
  one of the following company page roles: ADMINISTRATOR, DIRECT_SPONSORED_CONTENT_POSTER, CONTENT_ADMIN";
  `r_organization_social` reads the page's posts.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api>
- **Listing the pages**: `GET /rest/organizationAcls?q=roleAssignee` (`rw_organization_admin`), roles
  ADMINISTRATOR, CONTENT_ADMINISTRATOR and others, states APPROVED and others.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role>
- **Showcase pages are organizations**: "Organization URNs are in the format `urn:li:organization:{id}`
  and represent LinkedIn Company Pages or LinkedIn Showcase Pages"; `primaryOrganizationType` is BRAND;
  `urn:li:organizationBrand:XXX` "is mapped to" `urn:li:organization:XXX`.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api>
- **Approval**: Development tier, then Standard tier; what is reviewed; a refused app cannot reapply.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review>
- **OAuth**: authorise at `https://www.linkedin.com/oauth/v2/authorization`, exchange at
  `POST https://www.linkedin.com/oauth/v2/accessToken`; "all access tokens are issued with a 60-day
  lifespan"; re-authorising skips the consent screen while the member is signed in and the token has not
  expired; changing the scopes invalidates earlier tokens; the redirect URL must be HTTPS and absolute.
  <https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow>
- **Refresh tokens**: valid a year, not extended by use; refused with 400 `invalid_request` when invalid,
  expired or revoked. <https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens>
- **Versions**: header `LinkedIn-Version: YYYYMM`, each version supported "for a minimum of one year";
  202601 is sunset on 2027-01-15. The app uses 202611, the newest on 2026-12-15.
  <https://learn.microsoft.com/en-us/linkedin/marketing/versioning>
- **Posts**: `POST /rest/posts`, the ID in `x-restli-id` (`urn:li:share:` or `urn:li:ugcPost:`); find by
  author (`q=author`, at most 100, `sortBy=CREATED`); `DELETE /rest/posts/{urn}` returns 204 and "Post
  deletions are idempotent"; errors 401, 403, 409 (retry), 422, 429, 500, 503 (retry). Organic posts may
  be text, images, videos, documents, articles, multi-image and polls; carousels are sponsored only.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api>
- **Several images**: `content.multiImage.images`, "minimum of 2 images and maximum of 20 images",
  organic only; JPG, GIF and PNG under 36,152,320 pixels.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api>
- **Images**: `POST /rest/images?action=initializeUpload` gives `uploadUrl` and the image URN; status
  AVAILABLE, PROCESSING, WAITING_UPLOAD or PROCESSING_FAILED.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api>
- **Videos**: MP4, "Three seconds to 30 minutes", "Between 75kb and 500MB"; `initializeUpload` with
  `fileSizeBytes` gives `uploadInstructions` (4 MiB parts, each with its own address, expiring after
  about 30 days, 401 once expired); each part is PUT and its ETag kept; `finalizeUpload` with the ETags in
  order; then the video's status.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api>
- **Documents** (PDF, PPT, DOC up to 100 MB and 300 pages) are uploaded the same way. The app does not
  send documents: it stores images and videos only.
  <https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/documents-api>
- **Rate limits** are per day, per app and per member, reset at midnight UTC, and Standard tier limits
  "are not published"; the app's **Analytics** tab shows them.
  <https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits>

### Not confirmed (UNVERIFIED)

1. How long approval takes, and whether an internal tool for your own pages is approved. No official page
   says.
2. Whether this app will get refresh tokens ("a limited set of partners" on one page, "all approved
   Marketing Developer Platform (MDP) partners" on another). The app works either way.
3. Whether the image upload address wants the bearer token. The Images API page sends this step to the
   older Assets API page, which sends it. The app sends it, only to `linkedin.com` addresses. Video parts
   are sent without it, as the Videos API example does.
4. Whether a content admin (not a super admin) may upload images and videos ("ADMIN or DSC permissions").
5. Which permission deleting needs. The app assumes `w_organization_social`; a refusal is shown and the
   post is deleted by hand.
6. How LinkedIn answers a sunset version. The app shows LinkedIn's words; raise `LINKEDIN_VERSION` in
   `apps/api/src/linkedin/client.ts` at least once a year.
7. Whether `https://www.linkedin.com/feed/update/<urn>/` works for a `urn:li:share:` post (it is
   documented for `urn:li:ugcPost:`).
8. Whether a post may have empty text when it carries an image or video. The app allows it; LinkedIn
   would refuse it in its own words.
9. How `#` followed by `_` behaves in the escaped text, for example `#my_tag`.
10. Whether "500MB" for videos means 500,000,000 bytes or 500 MiB. The app's own limit is 500 MiB.

## Checks after the first real connection

1. On the LinkedIn page, check the four pages and that each is linked to the right account.
2. Run **Test all connected accounts** and check each test passes.
3. Post one real text post, one multi-image post and one short video to one showcase page, and open each
   in a private window while signed out. Check the text, hashtags and line breaks.
4. Tell me whether the LinkedIn page says LinkedIn gave a refresh token.
