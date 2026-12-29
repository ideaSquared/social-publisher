# Set up YouTube

The app uploads videos (Shorts and normal videos) to a YouTube channel once that channel is
connected with its own Google login ("Connect YouTube" on the Accounts page). It can also test the
connection and delete videos it uploaded. Photo and text posts to YouTube, and every post to a
channel that is not connected, stay by hand.

Google's pages were read on 15 December 2026. Where a page did not say something, this guide says
**UNVERIFIED**.

## What is already done

- The Google Cloud project is in the **ideaSquared Google Workspace** organisation.
- The OAuth consent screen (Google Auth Platform > Audience) is **Internal**.
- The OAuth client is a **Web application** with exactly this authorised redirect URI:

  ```
  https://social.ideasquared.co.uk/api/v1/oauth/youtube/callback
  ```

- Its client ID is in `apps/api/wrangler.jsonc` as `YOUTUBE_CLIENT_ID` (public, not a secret):
  `298946239541-3hn2fsmuo7ag90rmdcngmtfklcd1huko.apps.googleusercontent.com`.
- Its client secret is the GitHub repository secret `YOUTUBE_CLIENT_SECRET`. The deploy stores it as
  a Worker secret (see [Deploying](../DEPLOY.md)).
- The YouTube channels are **Brand Accounts** owned by the same Workspace account that owns the
  project.

## Steps

1. **Turn on the API.** In the Google Cloud console, open the project, then **APIs & Services >
   Library**, search for **YouTube Data API v3** and press **Enable**. Without it every call fails and
   the Accounts page says Google did not complete the login. Do the same for **YouTube Analytics API**,
   which the Results page needs. Without that one posting still works, but no results arrive.
2. **Check the scopes.** In **Google Auth Platform > Data access**, add the scope
   `https://www.googleapis.com/auth/youtube.force-ssl` ("See, edit, and permanently delete your YouTube
   videos, ratings, comments and captions"). For results, also add
   `https://www.googleapis.com/auth/yt-analytics.readonly` and
   `https://www.googleapis.com/auth/youtube.readonly`, which only read. An Internal app
   does not need Google's verification for them
   ([Unverified apps](https://support.google.com/cloud/answer/7454865): "Internal apps ... you don't
   need to go through verification").
3. **Deploy.** Merge to `main`. Check that the deploy's `worker-secrets` job ran the step "Store the
   YouTube client secret". Until both the ID and the secret are on the Worker, the Accounts page says
   "The YouTube client ID or client secret is not set on the server" and YouTube stays by hand.
4. **Add the account in the app** if it is not there yet: Accounts > Add account, platform YouTube,
   the channel's @handle (for example `wellybootgames`).
5. **Connect it.** On the Accounts page press **Connect YouTube** at the top (or on the account's row),
   then the link for the account. Google opens:
   1. Sign in with the **Workspace account that owns the Brand Accounts**.
   2. Google asks which account or channel to use. **Choose the channel's Brand Account** (for
      example "Wellyboot Games"), not the Workspace account itself. The Workspace account has no
      channel, so choosing it ends with "That Google account has no YouTube channel".
   3. Allow the permissions and tick every YouTube box if Google shows them. A channel connected
      before results were added needs **Reconnect YouTube** once.

   The app reads the channel with `channels.list?mine=true`, stores its ID, name and @handle, and
   shows "connected to the channel ...". One channel can be connected to one account only.

6. **Test it.** Press **Test** on the row (or "Test all connected accounts"; YouTube is ticked by
   default). The app uploads a 4 second test video as **private**, checks YouTube has it, deletes it
   and checks it is gone. It uses one of the day's 100 uploads.
7. **Post.** In the composer, choose the YouTube account and a video. The YouTube section asks for
   the title, visibility, whether it is **made for kids** (required: there is no default), category,
   tags and whether to tell subscribers. It says whether YouTube will treat the video as a Short.

Repeat steps 4 to 6 for each channel.

### Does choosing the Brand Account work with an Internal app?

- Google documents that a Brand Account can authorise an app's scopes itself: "A Brand Account may
  authorize scopes requested by your project's OAuth clients if a specified test user manages the
  Brand Account" ([Audience](https://support.google.com/cloud/answer/15549945), written for External
  apps in Testing).
- `channels.list` with `mine=true` returns "channels owned by the authenticated user"
  ([channels.list](https://developers.google.com/youtube/v3/docs/channels/list)), and the
  authorisation guide calls it "the authenticated user's YouTube channel"
  ([Implement authorization](https://developers.google.com/youtube/v3/guides/authentication)). When
  the Brand Account is the identity chosen at consent, that is the Brand Account's channel.
- **UNVERIFIED:** no Google page says that the account chooser lists the Brand Accounts of a
  Workspace account for an **Internal** app, or that an Internal app admits a Brand Account (the
  Audience page says Internal limits authorisation "to members of the organization", and an
  `org_internal` error is shown to anyone outside it). The first connection answers this: if it
  works, nothing else is needed. If Google shows "Error 403: org_internal" after you choose the Brand
  Account, use the fallback below.
- If the chooser shows no Brand Account, check
  [myaccount.google.com/brandaccounts](https://myaccount.google.com/brandaccounts) while signed in to
  the Workspace account: the channel must be listed there, with that account as Owner or Manager
  ([Manage a Brand Account](https://support.google.com/accounts/answer/7001996),
  [Change channel owners and managers](https://support.google.com/youtube/answer/4628007)).

## Fallback: a channel the Internal app cannot reach

Use this only if step 5 fails for a channel (for example `org_internal`, or the channel is on a
personal Google account rather than a Brand Account).

- **A personal Google account cannot log in to an Internal app.** "Internal ... limit authorization
  requests to members of the organization ... An org_internal authorization error is displayed when
  authorization is requested from users outside the Google Cloud project's parent."
  ([Audience](https://support.google.com/cloud/answer/15549945))
- **YouTube Studio channel permissions do not help.** Making a Workspace account a Manager in YouTube
  Studio > Settings > Permissions does not give it the channel through the API: "Channel permissions
  don't support some parts of YouTube just yet ... invited users can't access: ... YouTube APIs"
  ([Channel permissions](https://support.google.com/youtube/answer/9481328)).
- **Option A: move the channel to a Brand Account** that the Workspace account owns or manages, then
  connect as in step 5. A channel on a personal account can have its managers changed but, to move
  ownership, it has to become a Brand Account channel
  ([Change channel owners and managers](https://support.google.com/youtube/answer/4628007)).
- **Option B: make the app External.** In **Google Auth Platform > Audience**, change the user type to
  **External** and press **Publish app** ("In production"). Any Google account can then log in, after
  Google's "unverified app" warning (Advanced > Go to ...), and at most 100 users can ever do so until
  the app is verified ([Unverified apps](https://support.google.com/cloud/answer/7454865)). Do not
  leave it in **Testing**: "A Google Cloud Platform project with an OAuth consent screen configured
  for an external user type and a publishing status of "Testing" is issued a refresh token expiring in
  7 days" ([OAuth 2.0](https://developers.google.com/identity/protocols/oauth2#expiration)), and the
  app would ask for a reconnection every week.
- A **Personal** user type also exists, but "once a project is configured with a user type of
  Personal, it cannot be changed to External or Internal, and existing External or Internal
  applications cannot be switched to Personal", and it admits only the account that created it. It
  would need a new project and a new client ID.

## Private videos

- From 28 July 2020 YouTube locked videos uploaded by unaudited API projects created after that date
  as private. **That lock was lifted on 2 November 2026**: "Videos uploaded through the videos.insert
  method from unverified API projects are no longer restricted to private viewing mode"
  ([revision history](https://developers.google.com/youtube/v3/revision_history)). The same entry adds
  "Certain uploads might default to private based on creator account settings".
- So no audit is needed for public uploads. The app still never assumes: after each upload it reads
  `status.privacyStatus` back from YouTube. If YouTube reports private when public or unlisted was
  asked for, the post is published with the note "YouTube reports this video as private, although the
  app asked for public. YouTube did not say why. ..." and how to fix it.
- The API Compliance Audit (also how to ask for more quota) is requested at
  [support.google.com/youtube/contact/yt_api_form](https://support.google.com/youtube/contact/yt_api_form),
  linked from the [Developer Policies](https://developers.google.com/youtube/terms/developer-policies).

## Quota

From [Quota costs](https://developers.google.com/youtube/v3/determine_quota_cost): "Projects that
enable the YouTube Data API have a default quota allocation of 100 `search.list` calls, 100
`videos.insert` calls, and 10,000 units per day combined for all other endpoints." Uploads have their
own bucket since 1 June 2026. "Daily quotas reset at midnight Pacific Time (PT)", about 08:00 in the
UK.

| Call                 | Cost                   | Used for                        |
| -------------------- | ---------------------- | ------------------------------- |
| `videos.insert`      | 1 of 100 uploads a day | each post, each connection test |
| `videos.list`        | 1 unit                 | checks while processing, exists |
| `videos.delete`      | 50 units               | deleting a post, every test     |
| `thumbnails.set`     | 50 units               | a post with a cover image       |
| `channels.list`      | 1 unit                 | connecting, recovery            |
| `playlistItems.list` | 1 unit                 | recovery after a lost upload    |

So the limit in practice is 100 uploads (posts plus tests) a day across every channel. When Google
answers `quotaExceeded` the post says "YouTube says this app has used up its daily allowance (the
quota). It resets at midnight Pacific time ..." and is tried again after the reset.

## Limits of the app

- Videos up to 500 MiB (the app's own limit for every platform; YouTube allows 256 GiB). The upload is
  resumable, in chunks of 8 MiB (32 x 256 KiB), at most 16 chunks per run, so the largest video takes
  63 chunks over 4 runs, and only one chunk is in memory at a time.
- A Short is "up to 3 minutes long" and vertical
  ([YouTube Shorts](https://support.google.com/youtube/answer/10059070)). The composer says "YouTube
  will most likely treat this as a Short" for a vertical or square video of up to 3 minutes. Whether
  YouTube treats a square video as a Short is **UNVERIFIED**; YouTube decides, and the app sends no
  `#Shorts` tag.
- Made for kids: "If you are uploading a Made for Kids video ... you must designate the YouTube Data
  API Service Made for Kids parameter as "true"" ([Developer
  Policies](https://developers.google.com/youtube/terms/developer-policies)). The app therefore has
  no default and will not schedule until it is answered.
- A video YouTube is still processing after 30 minutes is marked "uncertain" (it may still appear);
  check YouTube Studio. The app never uploads it a second time.

## When something goes wrong

| What you see                                                                    | What to do                                                                                 |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The YouTube client ID or client secret is not set on the server                 | Set `YOUTUBE_CLIENT_SECRET` in GitHub and deploy.                                          |
| Google refused the app's own YouTube client ID or secret                        | The secret in GitHub does not match the client ID. Copy it again from Credentials; deploy. |
| That Google account has no YouTube channel                                      | Connect again and choose the Brand Account, not the Workspace account.                     |
| Error 403: org_internal (on Google's page)                                      | That login is outside the organisation. See the fallback.                                  |
| That YouTube channel is already connected to another account                    | Each channel can be connected to one account. Disconnect it there first.                   |
| Google no longer accepts this connection. Connect this account to YouTube again | The login was revoked or expired. Press Reconnect YouTube.                                 |
| YouTube says this app has used up its daily allowance                           | Nothing to do: it tries again after midnight Pacific time.                                 |
| YouTube reports this video as private, although the app asked for public        | Check the video in YouTube Studio; change it there.                                        |

Changing `YOUTUBE_CLIENT_SECRET` makes the stored logins unreadable (it derives their encryption key):
each channel then shows "Connect this account to YouTube again".

Disconnecting asks Google to revoke the login and deletes it. It does not delete the channel or its
videos.
