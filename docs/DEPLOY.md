# Deploying to Cloudflare

This has not been done yet. These are the steps, written from Cloudflare's documentation and the
project's configuration. Step 1 to 4 are done once.

You need the Workers paid plan, because the app uses a SQLite Durable Object with more storage than
the free plan allows, and Wrangler signed in to your account (`pnpm --filter @sp/api exec wrangler login`).

## 1. Create the image bucket

```bash
pnpm --filter @sp/api exec wrangler r2 bucket create social-publisher-media
```

The bucket stays private. The app serves the images itself.

## 2. Choose the address

By default the app is at `social-publisher.<your-subdomain>.workers.dev`.

To use your own domain, which must be in the same Cloudflare account, add this to
`apps/api/wrangler.jsonc`:

```jsonc
"routes": [{ "pattern": "social.example.com", "custom_domain": true }]
```

## 3. Deploy

```bash
pnpm run deploy
```

This builds the web app and uploads the Worker.

## 4. Set the secret and create your account

Make a long random value and store it as the set-up token:

```bash
pnpm --filter @sp/api exec wrangler secret put SETUP_TOKEN
```

Then create the organisation, its four workspaces and your account. Replace the address, token,
email, name and password (at least 12 characters):

```bash
curl -X POST https://YOUR-ADDRESS/api/v1/setup/owner \
  -H "Authorization: Bearer YOUR_SETUP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","name":"Your Name","password":"a-long-password"}'
```

Once you can sign in, you can remove the token so the set-up routes stop existing:

```bash
pnpm --filter @sp/api exec wrangler secret delete SETUP_TOKEN
```

Set it again if you ever need to change a forgotten password with `POST /api/v1/setup/password`.

## 5. Later deploys

```bash
pnpm run deploy
```

Data is kept. Database changes are applied when the app next starts.

## Putting Cloudflare Access in front

The app is on the public internet. Cloudflare Access can require a Cloudflare sign-in before anyone
reaches the app's own sign-in page. If you add it, leave these paths open, or publishing and
connecting accounts will not work:

- `/media/*`: Instagram fetches images from here.
- `/api/v1/oauth/*`: Meta sends you back here after you connect an account (arrives with the
  Instagram adapter).

## Trying it without real accounts

Set `MOCK_PUBLISHING` to `"true"` in the `vars` of `apps/api/wrangler.jsonc` and deploy. Posts then
go to a stand-in that keeps them in memory. Set it back to `"false"` before connecting real accounts.
