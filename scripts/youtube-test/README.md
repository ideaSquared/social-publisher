# YouTube upload test

## 1. What this is for

This script answers two questions before any YouTube feature is built:

1. Can a video uploaded through the YouTube Data API from your own, unaudited Google Cloud project be `unlisted` or `public`, or does YouTube force it to `private`? YouTube's developer pages say this restriction was lifted in November 2026, but a Help page still says otherwise.
2. Does the Google refresh token keep working days later, without logging in again?

The script changes nothing in the app. It uses only Node (version 22 or later) and has no dependencies, so there is no install step. Run all commands from the repository root.

## 2. Google Cloud setup

1. Go to <https://console.cloud.google.com/> and create a new project (for example "youtube-api-test").
2. Open APIs & Services, then Library. Search for **YouTube Data API v3** and click Enable.
3. Configure the OAuth consent screen (in newer consoles this is called Google Auth Platform, under Branding, Audience and Data Access). Enter an app name and your email address where asked, then choose the audience:
   - Choose **Internal** only if the Google account that owns the YouTube channel is a member of your own Google Workspace organisation.
   - Otherwise choose **External**. After creating it, set the publishing status to **In production**, not Testing. In Testing mode, logins expire after 7 days, which would make the refresh-token test meaningless.
   - Google may offer a "Personal" or single-user option. This has not been verified here. If your console shows it, choose it.
4. With publishing status "In production" and no verification, the login screen will show an "unverified app" or "Google hasn't verified this app" warning. This is expected. Click **Advanced**, then **Go to (app name) (unsafe)**. You are the only user, and the app is your own.
5. Add the two scopes (Data Access, or Scopes on the consent screen):
   - `https://www.googleapis.com/auth/youtube.upload`
   - `https://www.googleapis.com/auth/youtube.readonly`
6. Open APIs & Services, then Credentials. Click Create credentials, then OAuth client ID. Set Application type to **Desktop app** and create it.
7. Download the JSON file for that client. Save it as `scripts/youtube-test/client.json`.

## 3. Log in

Run:

```
node scripts/youtube-test/youtube-test.mjs login
```

The script prints a URL and tries to open it in your browser. Choose the Google account, or the Brand Account, that owns the YouTube channel, and approve the access. When the terminal prints "Login OK", check that the channel name listed under "This login can upload to" is the channel you intend to test with. If it prints a warning that there is no channel, run `login` again and choose a different account or Brand Account.

## 4. Upload a test video

Use a short video file (a few seconds is enough). Run:

```
node scripts/youtube-test/youtube-test.mjs upload path/to/video.mp4
```

The default privacy is `unlisted`. You can request another with `--privacy public` or `--privacy private`, and set a title with `--title "..."`.

The script prints "REFRESH OK" if the stored login was accepted, then the video link, then a verdict. Read the line starting with `RESULT:`:

- "RESULT: YouTube forced this video to private. The lock still applies to this project." means the restriction is still in force.
- "RESULT: The video is unlisted as requested. The lock does not apply." means it is not.

Also open the printed link in a private (incognito) browser window where you are not signed in to Google, and confirm that an unlisted video plays.

## 5. Check the login again later

Three or more days after `login`, and again after eight days, run:

```
node scripts/youtube-test/youtube-test.mjs check
```

This refreshes the login first and then re-reads the video. If the output starts with "REFRESH FAILED" and shows `invalid_grant`, the login has expired or been revoked. Note the date. If it prints "REFRESH OK", the refresh token still works.

## 6. What to report back

- The `RESULT:` line from step 4.
- The channel name shown at login.
- Whether `check` still worked after 8 days (REFRESH OK or REFRESH FAILED, and the error if it failed).

Do not paste the contents of `client.json` or `.tokens.json` anywhere. Both are listed in `.gitignore` so they cannot be committed.

## 7. Clean up

1. Delete the test video in YouTube Studio (Content, select the video, Delete forever).
2. Delete `scripts/youtube-test/client.json` and `scripts/youtube-test/.tokens.json`.
3. Revoke the app's access at <https://myaccount.google.com/permissions>: select the app, then "Delete all connections".
4. Optionally delete the Google Cloud project.
