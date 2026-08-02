# Facebook setup — from zero to a non-expiring Page Access Token

This site posts to your Facebook **Page** (not your personal profile) using the
Graph API. It needs two secrets: `FB_PAGE_ID` and `FB_PAGE_ACCESS_TOKEN`.
Nobody but you can do these dashboard clicks — this is the walkthrough.

## Which kind of token to use

This pipeline runs **unattended** — a cron job publishes at 08:00 MYT with
nobody watching. That makes token durability the single most important choice
here, so use a **System User token** from Meta Business Manager:

| | System User token (use this) | Long-lived Page token (the old way) |
|---|---|---|
| Expiry | **Never expires** | ~60 days, and only "effectively" indefinite |
| Tied to | A Business asset, not a person | Your personal admin account |
| Dies when | The System User or Page assignment is removed | You change your password, lose Page admin, or re-auth |
| Setup | A few more clicks, once | Slightly quicker |

The old approach is documented at the bottom as a fallback, but the System User
route is what Meta itself recommends for long-running server automation, and it
removes a recurring maintenance chore you *will* eventually forget.

---

## 1. Create a Meta App

1. Go to https://developers.facebook.com/apps and log in with the Facebook
   account that administers your Page.
2. Click **Create App** → choose type **"Business"** → give it any name
   (e.g. "School Shoes Pipeline").
3. Note the **App ID** and **App Secret** from **Settings → Basic** — you'll
   need them when generating the token.

## 2. Set up a System User in Business Manager

1. Go to https://business.facebook.com/settings — if you don't have a Business
   portfolio yet, create one and **claim your Page** into it
   (Accounts → Pages → Add).
2. Also add your app: **Accounts → Apps → Add** → select the app from step 1.
3. Go to **Users → System Users** → **Add**.
   - Name it something like `school-shoes-poster`.
   - Role: **Employee** is sufficient (Admin is not required to post).
4. With the System User selected, click **Assign Assets**:
   - Assign your **Page**, with the **Manage Page** / full-control toggle
     enabled (this is what grants posting rights).
   - Assign your **App** too.

## 3. Generate the token

1. Still on the System User, click **Generate New Token**.
2. Select your app from step 1.
3. Token expiration: **Never**.
4. Tick these permissions:
   - `pages_show_list`
   - `pages_read_engagement`
   - `pages_manage_posts`
5. Click **Generate Token** and **copy it immediately** — Meta shows it exactly
   once. This is your `FB_PAGE_ACCESS_TOKEN`.

## 4. Get your Page ID

Open the **Graph API Explorer**
(https://developers.facebook.com/tools/explorer/), paste the System User token
into the Access Token field, query `me/accounts`, and **Submit**. Your Page's
`"id"` in the response is your `FB_PAGE_ID`.

(Your Page ID is also visible under **Business Settings → Accounts → Pages**.)

## 5. Put the secrets into this project

Never put real tokens in `wrangler.toml` or commit them. Use Wrangler secrets,
which are encrypted and only live on Cloudflare:

```
npx wrangler secret put FB_PAGE_ID
npx wrangler secret put FB_PAGE_ACCESS_TOKEN
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put SESSION_SECRET
```

Each command prompts you to paste the value. Use a strong, unique
`ADMIN_PASSWORD` (this gates the dashboard and the publish button) and a random
`SESSION_SECRET` (e.g. `openssl rand -hex 32`).

For **local development only**, values live in `.dev.vars`. The checked-in
placeholder password is not safe for production — production values come from
`wrangler secret put`, and `.dev.vars` is gitignored and never deployed.

### Optional: alerting secrets

The pipeline can notify you when something breaks unattended. Both are
optional — everything no-ops silently when they're unset:

```
npx wrangler secret put TELEGRAM_BOT_TOKEN   # from @BotFather
npx wrangler secret put TELEGRAM_CHAT_ID     # your chat id
npx wrangler secret put HEALTHCHECK_URL      # healthchecks.io ping URL
```

See `CLAUDE.md` for what each one does.

## 6. Verify it's connected

Once deployed (or in `wrangler dev` with real values in `.dev.vars`), open the
dashboard — the badge in the header calls `GET /api/facebook/status` and shows
`✓ Connected to Page "<name>"`, or the specific error if something's off.

The scheduler also re-checks this **once per day** on its own and raises an
`ALERT:` run-log row (plus a Telegram message, if configured) if a
previously-working token stops working.

## Notes / gotchas

- The Page (not you personally) must have posting enabled and not be
  restricted/under review.
- If `pages_manage_posts` wasn't granted, posts fail with an `OAuthException` —
  re-generate the token with that permission ticked.
- A System User token doesn't expire, but it **can** still be revoked: removing
  the System User, un-assigning the Page, or app restrictions will kill it.
  That's what the daily token check catches.
- Photo posts are sent as raw bytes directly to `/{page-id}/photos` as multipart
  `source`, so you do **not** need a public image URL or a public R2 bucket.
  (The pipeline currently posts text-only by default; images are only attached
  when you add one manually in the dashboard.)

---

## Fallback: long-lived Page token (only if Business Manager isn't an option)

1. In **Graph API Explorer**, select your app, click **Generate Access Token**,
   and grant `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`.
2. Exchange that short-lived **User** token for a long-lived one:
   ```
   https://graph.facebook.com/v21.0/oauth/access_token?
     grant_type=fb_exchange_token&
     client_id=<YOUR_APP_ID>&
     client_secret=<YOUR_APP_SECRET>&
     fb_exchange_token=<YOUR_SHORT_LIVED_USER_TOKEN>
   ```
3. Query `me/accounts` **using that long-lived user token** — the Page token
   returned this time is the durable one. Its `"id"` is `FB_PAGE_ID`.

This token lasts ~60 days and survives longer only while you remain a Page
admin with a valid session. Set a calendar reminder to rotate it, and keep the
daily token check enabled so you find out before your customers do.
