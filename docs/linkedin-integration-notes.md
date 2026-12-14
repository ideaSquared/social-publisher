# LinkedIn integration: notes for the engineer who wires it in

Status: the client (`apps/api/src/linkedin/client.ts`) and provider
(`apps/api/src/publishing/linkedin-provider.ts`) are written and tested against a fake LinkedIn
(`apps/api/test/fake-linkedin.ts`). They are **not registered anywhere**: `PLATFORM_RULES.linkedin` is
still `publishMode: 'manual'`, there is no schema, no OAuth route and no web page. The owner's steps
and the researched facts, with addresses and the UNVERIFIED list, are in
[setup/linkedin-app.md](setup/linkedin-app.md). Read that first. Do not start this until LinkedIn has
approved the Community Management API for the app.

## What exists

- `createLinkedInClient({ fetch })`: one place for LinkedIn calls. It sends `Linkedin-Version`
  (`LINKEDIN_VERSION`, the only place it is set), `X-Restli-Protocol-Version: 2.0.0` and the bearer
  token. It has 15 s timeouts (45 s for the image upload), never logs, scrubs tokens from error text,
  and refuses to send the token to an upload address that is not on `linkedin.com`.
  `classifyLinkedInError` gives `token`, `permission`, `rate_limit`, `transient` or `rejected`. Methods:
  `createPost`, `getPost`, `recentPosts`, `deletePost`, `initializeImageUpload`, `uploadImage`,
  `imageStatus`, `administeredOrganisations`.
- `createLinkedInProvider({ client, credentials, fetch, logger, reportProblem? })`: a `SocialProvider`
  for `linkedin`. `credentials(accountId)` returns `{ organisationUrn, accessToken, expiresAt? }` or
  `{ kind: 'not_connected', message }`. It downloads the image from `request.image.url` with `fetch`,
  uploads it, saves `{ stage: 'image_uploaded', imageUrn }`, waits for `AVAILABLE`, saves
  `{ stage: 'publishing', ... }`, then posts. After the post it saves `{ stage: 'created', postId }`
  (best effort). Recovery reads the post by ID when known, otherwise the organisation's recent posts.
  Image posts are matched by image URN, text posts by text (after undoing LinkedIn's escaping).
- Provider outcomes follow `facebook-provider.ts`: nothing is retried after the public call starts;
  429 and 4xx are definite refusals; 5xx, 409, timeouts and network errors are checked against the
  page before anything is retried; `uncertain` only when the page cannot be read or other posts since
  the attempt began make the answer unclear.

## What to build

### Schema (mirroring the Meta design)

New migration, never editing earlier ones.

| Table                    | Holds                                                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `linkedin_connections`   | One LinkedIn login for an organisation: `organisation_id`, encrypted access token, encrypted refresh token (nullable), `expires_at`, `refresh_expires_at` (nullable), `scope`, `status`, `connected_at`, `last_synced_at`. Index on `organisation_id`.                                                                                               |
| `linkedin_organisations` | Every organisation the login administers: `connection_id` (cascade), `organisation_id` (the number in `urn:li:organization:N`), `name`, `vanity_name`, `kind` (`company` or `showcase`, from `primaryOrganizationType` `BRAND`), first and last seen, `unavailable_since`. Unique on `(connection_id, organisation_id)`. Never deleted, as for Meta. |
| `linkedin_oauth_states`  | As `meta_oauth_states`: hashed state, user, organisation, expiry.                                                                                                                                                                                                                                                                                    |
| `social_accounts`        | Add nullable `linkedin_connection_id` (set null on delete). The existing `platform_account_id` holds the organisation number. Its uniqueness is already per platform. Linked means `linkedin_connection_id` is set, as `meta_connection_id` is for Meta.                                                                                             |

Token encryption: reuse `meta/token-crypto.ts` with the connection ID as additional data, keyed from
`LINKEDIN_CLIENT_SECRET` (not the Meta secret). A changed secret makes every LinkedIn login unreadable
and shows "Reconnect needed", exactly as for Meta. Store the refresh token the same way, if one is issued.
Do not store anything else from LinkedIn (member data, comments): the restricted-use page limits it.

### Wiring

1. `PLATFORM_RULES.linkedin.publishMode` becomes `either`, as for Facebook: linked accounts are published
   by the app, unlinked ones by hand. Check `docs/ARCHITECTURE.md` "Publishing mode" for what else keys off
   it (the by-hand list, the calendar, validation).
2. `apps/api/src/index.ts` and `app.ts`: build the client, then register the provider for `linkedin`, with
   a `credentials` function that reads `social_accounts` joined to `linkedin_connections`, decrypts, and
   returns `not_connected` for an unlinked, `not_connected` or `needs_attention` account. Pass
   `reportProblem` to mark the whole connection `needs_attention` on `token`, and only the account on
   `permission`, as `facebook-provider.ts` does.
3. Image address: `request.image.url` must be fetchable from the Worker. For Meta it has to be public; here
   it only has to be reachable by the Worker, so check whether `publiclyReachable` should still gate
   LinkedIn (the provider currently ignores it).
4. Config: `LINKEDIN_CLIENT_ID` as a `vars` entry, `LINKEDIN_CLIENT_SECRET` as a Worker secret and in the
   deploy workflow, as for `META_APP_SECRET`.

### OAuth routes (outside Cloudflare Access, checking the session themselves)

- `GET /api/v1/oauth/linkedin/start`: owner or admin only. Store a single-use `state` (hash only, bound to
  user and organisation, 10 minutes), redirect to
  `https://www.linkedin.com/oauth/v2/authorization` with `response_type=code`, `client_id`,
  `redirect_uri` (built from the request origin, which must match the registered
  `https://social.ideasquared.co.uk/api/v1/oauth/linkedin/callback` exactly), `state` and
  `scope=rw_organization_admin w_organization_social r_organization_social`.
- `GET /api/v1/oauth/linkedin/callback`: check the session, use up the state, exchange the code at
  `POST https://www.linkedin.com/oauth/v2/accessToken` (form-encoded, secret in the body, never in a URL or
  log), store the encrypted token and expiry (`expires_in` is seconds, 60 days) and any refresh token, call
  `client.administeredOrganisations`, upsert `linkedin_organisations`, redirect to a LinkedIn accounts page
  with a result word from a fixed list (as `META_RESULTS`). Nothing from LinkedIn goes into the address.
  Handle `error=user_cancelled_login` and `user_cancelled_authorize` as results.
- An assign route and page mirroring the Meta accounts page: choose workspace and brand per organisation,
  link or create the `social_accounts` row, refuse a move while posts are scheduled.
- Refresh and disconnect routes: refresh re-reads the organisations. Disconnect deletes the stored tokens.

### Token expiry and refresh

The access token lasts **60 days**. Refresh tokens are "for a limited set of partners", so whether this app
gets one is unknown until the first real connection: check the callback response for `refresh_token`.

- With a refresh token (valid a year, not extended by use): refresh when fewer than 7 days remain, via
  `grant_type=refresh_token`, using the cron that already drives the scheduler. Store the new token and
  `expires_in`. When the refresh token is within 14 days of its end, or a refresh fails with 400
  `invalid_request`, mark the connection `needs_attention`. Never loop on a failing refresh.
- Without one: the connection must be remade by the owner every 60 days. LinkedIn skips the consent screen
  when the owner is still signed in to LinkedIn and the old token has not expired, so reconnecting early is
  one click. Show the expiry date on the page, as for Meta, warn from 14 days before it, and treat a token
  past `expires_at` as `needs_attention` without anything having to change it. `credentials` already
  returns `not_connected` for an expired `expiresAt`.
- Changing the requested scopes invalidates earlier tokens (LinkedIn says so), so the scope list should be
  fixed before the first real connection.

### Version maintenance

`LINKEDIN_VERSION` is `202611`. LinkedIn supports each monthly version for at least a year, then returns an
error. Add a yearly reminder to raise it, run the tests, and read LinkedIn's changelog
(<https://learn.microsoft.com/en-us/linkedin/marketing/integrations/recent-changes>) for the Posts, Images and
Organization APIs. A sunset version would make every post fail as `rejected`, so also check the version on
each deploy.

## Open questions

1. Will LinkedIn approve this use case, and how long will it take? Not answerable from official pages.
2. Does the development tier issue refresh tokens? See above.
3. The 12-month development-tier deadline: would the standard tier be needed, and could a screen recording
   of this tool pass, given it shows no comments or member data? Does a 500-calls-per-day limit matter?
   Posting uses about four calls per image post plus recovery reads, so it should not.
4. Does the app's page association (company page) cover posting to showcase pages, or does the logging-in
   member's own role on each showcase page decide it? And how are showcase pages listed by
   `organizationAcls`?
5. What does a sunset `Linkedin-Version` return? Make the provider recognise it and say so plainly.
6. Does `#` plus `_`, or an escaped `_`, inside a hashtag post as the owner expects? The escaping rule in
   `toLittleText` should be checked with one real post of each kind (plain, hashtag, brackets, `@`).
7. Does LinkedIn read the image URN back unchanged in `content.media.id`? Recovery depends on it. If not,
   image posts will often be `uncertain` after an unclear failure, which is the safe result.
8. Is post deletion allowed with `w_organization_social`? The provider does not delete, but the client can.
9. Should `publiclyReachable` gate LinkedIn images, as it does for Meta?
10. First real post checklist: open it logged out in a private window, check the text and hashtags, and
    check the address `https://www.linkedin.com/feed/update/<urn>/` works for a `urn:li:share:` ID.
