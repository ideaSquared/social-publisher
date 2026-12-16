# Postiz setup (publishing to TikTok)

Last checked: 2026-12-16. Postiz's pages used (all on docs.postiz.com): `public-api` (introduction,
authentication, rate limits, errors), `public-api/integrations/list`, `public-api/uploads/upload-file`,
`public-api/uploads/upload-from-url`, `public-api/posts/create`, `public-api/posts/list`,
`public-api/posts/delete`, `public-api/providers/tiktok`.

TikTok refused to approve this app's own TikTok app, and an app TikTok has not approved can post only
private videos. Postiz is a paid service whose TikTok app TikTok has approved. With Postiz, the app
publishes TikTok videos publicly through Postiz.

The app is built and tried against a stand-in Postiz only (`MOCK_PUBLISHING`). **Nothing has been sent
to the real Postiz.** The one public test post in step 6 is where the first real post may differ.

Read these first:

- Nothing about Postiz is shown in the app until the API key is saved (step 4) and deployed. Until
  then TikTok works exactly as before.
- A TikTok account linked to Postiz is published through Postiz. A TikTok account not linked to Postiz
  is not changed: it uses the app's own TikTok connection, or is posted by hand.
- Through Postiz, videos are **public to everyone**. Comments are on. Duet and stitch are off. You
  cannot change these per post.
- Postiz accepts **MP4 videos only**. A MOV cannot be scheduled to a TikTok account linked to Postiz.
- Photo and text posts to TikTok stay by hand.
- TikTok does not let apps delete posts. You delete a TikTok post in the TikTok app.
- The app does not test a TikTok account linked to Postiz: a test video would be public and could not
  be deleted by the app.

## 1. Start a Postiz trial on the Standard plan

1. Open <https://postiz.com/> and sign up.
2. Choose the **Standard** plan and start the trial.

## 2. Connect the 4 TikTok accounts in Postiz

Do this once for each of the 4 TikTok accounts.

1. In Postiz, add a channel and choose **TikTok**.
2. Log in to TikTok as that account and allow Postiz.
3. Check that the channel is in Postiz's list of channels and is not switched off.

## 3. Create the Postiz API key

1. In Postiz, open **Settings**.
2. Open the **Public API** section and copy the API key.

**Never paste the key into a chat, an email, an issue or a file in the repository.** It goes only into
GitHub, in step 4.

## 4. Save the key as a GitHub repository secret

1. In GitHub, open the repository's **Settings > Secrets and variables > Actions**.
2. Press **New repository secret**.
3. Name: `POSTIZ_API_KEY`. Value: the key from step 3. Press **Add secret**.
4. Deploy: merge a pull request into `main`, or re-run the latest CI run on `main`. The deploy stores
   the key as a secret of the Worker (the `worker-secrets` job).

The app uses Postiz's cloud address, `https://api.postiz.com/public/v1`. It is `POSTIZ_API_URL` in
`apps/api/wrangler.jsonc`. Change it only if you run Postiz yourself (then it is
`https://<your Postiz address>/api/public/v1`).

## 5. Link each TikTok account in the app

Do this once for each of the 4 TikTok accounts.

1. In the app, open **Accounts** and press the TikTok account.
2. Under **Connection**, find **Publish through Postiz**.
3. In the list, choose the Postiz channel that is this TikTok account. Press **Save**.
4. The panel now says "Postiz: linked to the channel <name>". The account's status says
   **Connected** and "Posts through Postiz".

To stop using Postiz for an account, choose **Do not use Postiz** and press **Save**. You cannot
change the link while a post to that account is scheduled or publishing.

## 6. Make one public test post

1. Make a new post with a short MP4 video, for one TikTok account linked to Postiz.
2. Write a caption that is fine to be public. Schedule it for a few minutes from now.
3. Wait. The post shows **Publishing** while Postiz sends it to TikTok. This can take a few minutes.
4. When it shows **Published**, open the link to the TikTok post and check the video is there and is
   public.
5. If it shows **Failed**, the reason is on the post. Postiz's own words are after "Postiz said:".

## Trends: Send to TikTok

For a trend post, a TikTok account linked to Postiz shows **Send to TikTok** on the Trends page
instead of **Copy caption** and **Open TikTok**.

1. Press **Send to TikTok**. Postiz puts the video and the caption in the account's TikTok inbox as a
   draft. Nothing is published yet.
2. On your phone: open TikTok, open the draft in your Inbox, tap **Add sound** and use the trend's
   sound, then post it.
3. In the app, press **Mark as posted**.

Finish the draft within 24 hours of sending it. TikTok deletes it after that. You can send it again;
TikTok allows 5 waiting drafts per account in 24 hours.

## Limits

- Postiz allows 100 new posts per hour on its cloud (90 when you run it yourself). Each scheduled
  video and each Send to TikTok is one. If Postiz says there were too many, the app tries again
  15 minutes later.
- Postiz takes request bodies up to 50 MB when creating a post. The video is uploaded separately
  first.

## If something goes wrong

| What the app says                                                                | What to do                                                                                   |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Postiz is not set up on the server: the Worker secret POSTIZ_API_KEY is not set. | Save the key in GitHub (step 4) and deploy.                                                  |
| Postiz refused the API key.                                                      | Create a new key in Postiz, save it in GitHub as `POSTIZ_API_KEY` again, and deploy.         |
| Postiz has no TikTok channel with that ID.                                       | The channel was removed in Postiz. Connect the TikTok account in Postiz again, then link it. |
| Postiz accepts only MP4 videos.                                                  | Export the video as MP4 and add it to the post again.                                        |
| Postiz could not publish the video to TikTok. Postiz said: ...                   | Read Postiz's reason. Fix it in Postiz or in the video, then make the post again.            |
| Postiz did not answer when the app asked it to create the post.                  | Check Postiz and the TikTok account. If the video is not there, make the post again.         |

Changing the key changes nothing stored in the app. The links stay.
