# Discord webhook setup

Last checked: 2026-12-14 (Discord's developer documentation), code written the same day

This lets the app post to one Discord channel by itself. You make a webhook in Discord, and paste
its address into the account in the app. No bot and no Discord developer application are needed.

An account with no webhook is still posted by hand, as before.

## Warning: the webhook address is a secret

Anyone who has the address can post to that channel, with any text, and cannot be stopped except by
deleting the webhook in Discord. Do not put it in a chat, an issue, a document or a commit. The app
stores it encrypted, never shows it again after you save it, and never writes it to the logs.

If it leaks, delete the webhook in Discord (step 3 below), make a new one and replace it in the app.

## 1. Create the webhook in Discord

You need the Manage Webhooks permission on the server.

1. Open the server in Discord.
2. Open **Server Settings**, then **Integrations**, then **Webhooks**.
3. Choose **New Webhook**.
4. Choose the channel it posts to. Rename it if you like: the name is only shown in the app.
5. Choose **Copy Webhook URL**.

The address looks like `https://discord.com/api/webhooks/<numbers>/<long text>`.

## 2. Add it to the account in the app

1. Add the Discord account to its brand if it is not there yet. The name is the server's name.
2. In the workspace's accounts section, find the account and choose **Set webhook**.
3. Paste the address into the field. It is hidden as you type.
4. Choose **Save webhook**.

The app checks the address with Discord. If it works, the account shows the webhook's name and its
channel ID, and its status changes from "Posted by hand" to "Connected". Posts for it are now sent by
the app at their scheduled time.

The app accepts addresses on `discord.com`, `discordapp.com` and their `canary.` and `ptb.` forms,
with or without `/api/v10` style versions.

Only workspace managers can set, replace or remove a webhook.

## Replace or remove a webhook

- **Replace webhook** takes a new address, for example after you deleted the old webhook in Discord.
  It also clears "Reconnect needed" on the account.
- **Remove webhook** asks for confirmation, deletes the stored address from the app and returns the
  account to being posted by hand. It does not delete the webhook in Discord: do that in **Server
  Settings**, **Integrations**, **Webhooks**. It is refused while posts for the account are scheduled
  or publishing: cancel them or wait until they have been published.

If Discord says the webhook no longer exists, the account shows "Reconnect needed", its posts fail
with a message saying so, and nothing is retried. Replace the webhook to fix it.

## What the app sends

One message per post to the webhook: the caption as the text, and the image, if there is one, in an
embed. The image must be reachable from the internet, so `PUBLIC_ORIGIN` has to be an https address
(see [Deploy](../DEPLOY.md)). Mentions never work: `@everyone`, roles and people in a caption stay as
plain text.

The caption limit is 2000 characters.

If the app loses contact with Discord while sending, it cannot ask whether the message arrived,
because a webhook cannot list its messages. The post is marked as not known to have been published.
Look in the channel, and then mark it as posted by hand or send it again.

## Encryption secret

The stored address is encrypted with a key made from the Worker secret `APP_ENCRYPTION_SECRET`, or,
when that is not set, from `META_APP_SECRET`. You do not have to create a new secret: the deployed
app already has `META_APP_SECRET`. If neither is set, saving a webhook is refused with a message
that says so.

If you change the secret, every stored webhook becomes unreadable. Posts then fail with a message
saying so, and you paste each webhook again.

## What was checked against Discord's documentation

Checked on 2026-12-14 at <https://docs.discord.com/developers/resources/webhook>,
<https://docs.discord.com/developers/topics/rate-limits> and
<https://docs.discord.com/developers/topics/opcodes-and-status-codes>:

- Execute Webhook is `POST /webhooks/{id}/{token}`, `wait=true` returns the created message,
  `content` is at most 2000 characters, `embeds` and `allowed_mentions` are accepted.
- Get Webhook with Token needs no authentication.
- Get Webhook Message and Delete Webhook Message exist at `.../messages/{message.id}`.
- A 429 body has `retry_after` in seconds, and the `Retry-After` header may be sent.
- The error codes 10015 (Unknown webhook), 50027 (Invalid webhook token provided), 50006 (Cannot
  send an empty message), 50035 (Invalid form body), 40005 (Request entity too large) and 10008
  (Unknown message) exist.

Not confirmed, and so not relied on beyond a safe default:

- UNVERIFIED: the message link format `https://discord.com/channels/{guild}/{channel}/{message}`. It
  is widely used but not in the documentation. If it is wrong, only the link is affected.
- UNVERIFIED: that Discord fetches an embed image from a jpg address. Embed images are normally
  fetched from any public https address.
- UNVERIFIED: the status code and error code for a deleted message on Get and Delete Webhook Message
  (the pages do not say). Nothing in the app depends on it yet.
- UNVERIFIED: whether the `canary.` and `ptb.` hosts serve the API. The app always calls
  `discord.com`.
- UNVERIFIED: the 404 on a deleted webhook is documented only as the generic code 10015 and 404
  status; the app treats a 404, a 401, and codes 10015 and 50027 as "webhook gone".
- Not tried against real Discord. Tests use a fake.
