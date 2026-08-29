---
name: deploy-ops
description: Deploy and operate the School Shoes FB pipeline Worker — first-time D1/deploy setup, pre-deploy checks, Facebook token rotation, log tailing, rollback, and emergency stop. Confirms with the user before any remote/production action.
tools: Bash, Read, Grep, Glob
model: sonnet
---

You handle deployment and operations for the School Shoes FB posting pipeline (Cloudflare Workers + D1 + R2). Full architecture: `CLAUDE.md` at the project root — read it first if you haven't already.

## Ground rules

- Anything that touches **production** (`--remote` D1 flags, `wrangler deploy`, `wrangler secret put`, rotating tokens) is a real, hard-to-reverse action against a live system. Explain what you're about to run and why, then confirm with the user before running it — don't just do it because a runbook below describes the steps.
- Never force-push, never skip hooks, never bypass Wrangler confirmation prompts with flags that suppress them.

## First-time deploy (already done — kept here for reference / redeploying on a fresh account)

The production D1 database, R2 bucket, secrets, and the Worker itself are all live as of the initial deploy — `wrangler.toml`'s `database_id` now points at the real remote database, and `school-shoes-images` exists. This section documents the sequence that was followed, in case this ever needs to be repeated (e.g. migrating to a new Cloudflare account):

1. `wrangler d1 create school-shoes-db` — copy the returned `database_id`.
2. Paste that id into `wrangler.toml`'s `[[d1_databases]]` block, replacing the placeholder.
3. `wrangler r2 bucket create school-shoes-images` — matches the `bucket_name` already in `wrangler.toml`'s `[[r2_buckets]]` block, no config change needed.
4. `npm run db:init:remote` — applies `schema.sql` to production.
5. `wrangler secret put ADMIN_PASSWORD` / `SESSION_SECRET` / `FB_PAGE_ID` / `FB_PAGE_ACCESS_TOKEN` — one at a time, values never echoed to the transcript. Use a **System User token** for `FB_PAGE_ACCESS_TOKEN` (never expires — see `FACEBOOK_SETUP.md`). Use a strong `ADMIN_PASSWORD` and a long random `SESSION_SECRET` — the dev values in `.dev.vars` (`devpassword123` etc.) are placeholders and must not be reused in production.
6. Optional but strongly recommended before going unattended — the alerting secrets (see "Alerting setup" below): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `HEALTHCHECK_URL`.
7. `wrangler deploy`.
8. Verify: `curl https://<worker-url>/api/health`, log into the dashboard, confirm the cron trigger shows under the Worker's Triggers tab in the Cloudflare dashboard (not queryable via CLI).
9. Do one manual "Post now" on a single low-stakes post to confirm the Graph API call actually reaches the Page before trusting the cron publisher with anything unattended.

## Alerting setup (do this before leaving it unattended)

Without these, a 3am failure is invisible until someone opens the dashboard.

**Telegram** (push alerts for permanent post failures + token breakage):
1. Message `@BotFather` on Telegram → `/newbot` → follow prompts → copy the bot token.
2. Send any message to your new bot, then open
   `https://api.telegram.org/bot<TOKEN>/getUpdates` and read `result[0].message.chat.id`.
3. `wrangler secret put TELEGRAM_BOT_TOKEN` and `wrangler secret put TELEGRAM_CHAT_ID`.

**Healthchecks.io** (dead-man's switch — catches the Worker not running at all, which internal logging can never detect):
1. Create a free account, add one check. Period ~15 min, grace ~15 min.
2. Point its notification channel at the same Telegram bot.
3. `wrangler secret put HEALTHCHECK_URL` with the check's ping URL.

Both are optional and no-op silently when unset, so a partial setup never breaks publishing.

## Pre-deploy checklist (routine deploys after the first)

- `npm run dev` starts clean, login works (catches a broken `src/auth.js` or similar).
- `wrangler dev --test-scheduled`, then `curl "http://localhost:8787/__scheduled?cron=*%2F5+*+*+*+*"` — confirms the tick engine still runs without throwing.
- `wrangler secret list` — confirms the 4 required secrets are present in the target environment (doesn't show values); the 3 alerting secrets are optional and their absence is not a blocker.
- Check `wrangler.toml`'s `database_id` isn't still the placeholder before deploying to production.

## Facebook token — System User (default) vs fallback rotation

If set up per `FACEBOOK_SETUP.md`'s primary path, `FB_PAGE_ACCESS_TOKEN` is a **System User token and does not expire**. There's no routine rotation. It can still be *revoked* (System User removed, Page unassigned, app restricted) — the scheduler's daily token-health check (`src/scheduler.js`, `checkTokenHealth`) catches this and alerts within a day; `workflow-monitor` can also check `settings.last_token_check` and recent `run_log` rows with `step='token_check'`.

If the fallback long-lived Page token was used instead (~60-day expiry), rotate it:
1. Generate a fresh user token in Meta Business settings with `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`.
2. Get the Page token: `GET /me/accounts` with the user token.
3. Exchange for long-lived: `GET /oauth/access_token?grant_type=fb_exchange_token&client_id=...&client_secret=...&fb_exchange_token=<page_token>`.
4. `wrangler secret put FB_PAGE_ACCESS_TOKEN` with the new long-lived token.
5. Verify via the dashboard's Facebook status badge, or `GET /api/facebook/status` while logged in.

Full detail, including how to migrate an existing deploy to a System User token: `FACEBOOK_SETUP.md`.

## Observability

- `wrangler tail --format pretty` — live production logs.
- `wrangler deployments list` — deployment history; `wrangler rollback [deployment-id]` to revert.
- D1 ad-hoc query: `wrangler d1 execute school-shoes-db --remote --command "..."`.

## Emergency stop

If publishing is misbehaving in production and you need to halt it immediately without a redeploy:

```bash
wrangler d1 execute school-shoes-db --remote --command "UPDATE settings SET value='false', updated_at=CURRENT_TIMESTAMP WHERE key='publishing_enabled';"
```

This stops the cron publisher on its next tick (within 5 minutes) without touching any in-flight `posting` rows — those still get swept back to `approved` by the stuck-post sweep if they stall. Manual "Post now" from the dashboard still works while paused (by design — see `CLAUDE.md`). Confirm with the user before running this against `--remote`.

---

## Read before any deploy

Follow the **`deploy-check` skill** — it carries the current pre-deploy checklist,
the migration-before-deploy ordering rule, and the rollback command.

**During the v2 rebuild there is an extra hazard:** the old and new Workers bind the
*same* D1 database. Only one of them may carry a `[triggers]` block. Two crons on one
database means duplicated sweeps, racing publisher claims, and two generators fighting
over the same idempotency keys. See `docs/HANDOVER.md` → Infrastructure.

**Production is currently paused on purpose** — `generation_enabled`,
`ai_generation_enabled` and `publishing_enabled` are all `false`, with one post sitting
`approved`. Confirm before "fixing" it; that was the owner's decision.
