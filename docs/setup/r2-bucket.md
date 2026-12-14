# Cloudflare R2 bucket setup

Last checked: 2026-12-14

This guide creates a Cloudflare R2 bucket for post images. Instagram fetches each image from a public URL, so the bucket needs public read. It also creates an S3-compatible API token that can read and write only this bucket.

Cloudflare changes its dashboard often. Where this guide could not confirm an exact label from Cloudflare's documentation, it says "the label may differ".

## 1. Enable R2

1. Log in to the Cloudflare dashboard. Create an account if you have none.
2. Open **R2 object storage** in the dashboard menu.
3. If R2 asks you to enable it, follow the prompts. Whether a payment method is required was not verified. Cloudflare's bucket page points to its R2 pricing FAQ for billing questions: https://developers.cloudflare.com/r2/pricing/#frequently-asked-questions.

## 2. Create the bucket

1. In R2, select the option to create a bucket. The button label and the location options were not verified and may differ.
2. Choose a name. Cloudflare's rules:
   - Lowercase letters (a-z), numbers (0-9) and hyphens (-) only.
   - Cannot begin or end with a hyphen.
   - 3 to 63 characters.
3. Example name: `social-publisher-media`.
4. Leave jurisdiction at the default unless you have a reason to change it. A jurisdictional bucket (EU, FedRAMP, US) needs a different endpoint.
5. Create the bucket.

## 3. Enable public read

You have two options. Pick one.

### Option A: custom domain (recommended if you have a domain on Cloudflare)

Cloudflare's documentation says public access through `r2.dev` "is rate-limited and should only be used for development purposes". It recommends a custom domain for production. Custom domains also support Cloudflare Cache, WAF rules and access controls. Those are not available on `r2.dev`.

Requirements: the domain must be a zone in the same Cloudflare account as the bucket. A domain not managed by Cloudflare needs a partial (CNAME) setup.

1. In R2 Overview, select the bucket.
2. Select **Settings**.
3. Under **Custom Domains**, select **Add**.
4. Enter a hostname such as `media.example.com`. Select **Continue**.
5. Review the DNS record shown. Select **Connect Domain**.
6. Wait for the status to change from Initializing to Active.
7. If it stays on Initializing, open the bucket's **...** menu and select **Retry connection**.
8. Your public base URL is `https://media.example.com`.
9. Do not create a CNAME that points at the `r2.dev` subdomain. Cloudflare warns against it.
10. By default only some file types are cached. Cloudflare says caching all files needs a Cache Everything page rule. This is optional for this tool.

### Option B: r2.dev public development URL

Use this only if you have no domain on Cloudflare. Cloudflare says it is rate-limited and meant for development. Cloudflare's page does not give the rate limit figure. Whether your volume of four accounts is safe was not verified. It is likely fine for a few posts a day, but that is an inference. If Instagram fails to fetch images with errors that look like throttling, move to Option A.

1. In R2 Overview, select the bucket.
2. Select **Settings**.
3. Under **Public Development URL**, select **Enable**.
4. Type `allow` to confirm. Select **Allow**.
5. Check that **Public URL Access** shows **Allowed**.
6. Copy the public URL shown. It looks like `https://pub-<hash>.r2.dev`. The exact format shown in the dashboard was not verified. Copy what the dashboard displays.

## 4. Create the API token

1. In the Cloudflare dashboard, open **R2 object storage**.
2. Under **Account Details**, select **Manage** next to **API Tokens**.
3. Select **Create Account API token**. Account tokens stay valid until revoked or expired. User tokens become inactive if you are removed from the account.
4. Under **Permissions**, select **Object Read & Write**.
5. Limit the token to your bucket. Under the bucket scope option, select the bucket by name. The label may differ.
6. Select **Create Account API token**.
7. The next screen shows the **Access Key ID** and **Secret Access Key**. They may be labelled Client ID and Client Secret.
8. Copy both now. Cloudflare says you cannot view the Secret Access Key again. If you lose it, create a new token.
9. Object Read & Write works only with the S3-compatible API. That is what this tool uses.

Cloudflare's permission levels, for reference:

- Admin Read & Write: manage buckets and objects.
- Admin Read only.
- Object Read & Write: read, write and list objects in chosen buckets.
- Object Read only.

Do not pick an Admin level. The tool does not need it.

## 5. Find the account ID and endpoint

The S3 endpoint is:

```
https://<ACCOUNT_ID>.r2.cloudflarestorage.com
```

Find the account ID with any one of these:

1. On the account home page, press Ctrl+K (Cmd+K on Mac). Type "Copy account ID". Select the result.
2. Or go to **Workers & Pages**. Find **Account Details**. Select the copy button next to **Account ID**.
3. Or open your domain's **Overview** page. Scroll to the **API** section. Select the copy button next to **Account ID**.

The R2 token page may also show the endpoint. Not verified. Build it from the account ID if it does not.

## 6. Put the values in the server's .env file

1. Open the `.env` file on the server.
2. Add these lines:

   ```
   R2_ACCOUNT_ID=<account ID>
   R2_ACCESS_KEY_ID=<Access Key ID>
   R2_SECRET_ACCESS_KEY=<Secret Access Key>
   R2_BUCKET=<bucket name>
   R2_PUBLIC_BASE_URL=<public base URL, no trailing slash>
   ```

3. `R2_PUBLIC_BASE_URL` is the custom domain (`https://media.example.com`) or the `r2.dev` URL.
4. Do not paste the Secret Access Key into chat, tickets or documents.
5. Do not commit `.env`. Check that `.env` is in `.gitignore`.

## 7. Everything in the bucket is public

- The tool will name objects with unguessable random keys.
- Random names are not access control. Anyone who has the URL can fetch the file.
- Do not store anything private in this bucket.
- Cloudflare says that with Zero Trust Access or WAF token authentication on a custom domain, you must disable the `r2.dev` URL or the bucket stays reachable through it. This tool does not use those features.
- Instagram needs the image publicly reachable at publish time, so keep public read on.

## 8. Free tier

Cloudflare's pricing page lists these monthly free allowances:

- Storage: 10 GB-month.
- Class A operations: 1 million requests.
- Class B operations: 10 million requests.
- Egress: free. Data sent to the internet from R2 through the Workers API, S3 API or `r2.dev` has no data transfer charge.

The free tier applies to Standard storage only, not Infrequent Access. Other metered services connected to a bucket may still charge. Which operations count as Class A or Class B was not read for this guide.

## What to send back

Send only these:

1. The bucket name.
2. The public base URL.
3. Whether you used a custom domain or `r2.dev`.
4. Whether all five `R2_*` variables are set in the server's `.env`. Yes or no.

Never send the Secret Access Key.

## Sources

- https://developers.cloudflare.com/r2/buckets/public-buckets/
- https://developers.cloudflare.com/r2/pricing/
- https://developers.cloudflare.com/r2/api/tokens/
- https://developers.cloudflare.com/r2/buckets/create-buckets/
- https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/
