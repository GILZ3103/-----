---
name: deploy-check
description: Pre-deploy checklist and rollback for the school-shoes Worker. Use before any wrangler deploy, before applying a migration to remote D1, and during the v2 cutover. Covers ordering hazards that cause duplicate posts or a 500 on the live dashboard.
---

# Deploy check

Production is a live Facebook Page and, soon, a customer-facing WhatsApp number. A bad deploy is visible to customers.

## Before deploying

- [ ] **Committed.** `git status` clean. Production was once deployed from an uncommitted tree for two weeks with no git ancestor — don't repeat it.
- [ ] **Syntax check** — `node --check public/app.js` and `node --input-type=module -e "import('./src/index.js')"`
- [ ] **Tested locally** — `npm run dev`, exercise the changed routes
- [ ] **Migration applied to remote FIRST** if the new code reads a new table or column. Code deployed ahead of its schema throws on every request until the migration lands.
- [ ] **Secrets exist on this Worker.** They are per-Worker, not per-account. `wrangler secret list`.
- [ ] **Kill switches** — anything new that talks to customers ships `false`.

## Ordering, in one line

**Migration → deploy → enable.** Never deploy code that needs a table that isn't there; never enable a feature the moment it deploys.

## ⚠️ During the v2 rebuild: one cron, one database

Both Workers bind the **same D1**. If both have a `[triggers]` block, two schedulers tick the same data — duplicated sweeps, racing publisher claims, two generators fighting over the same idempotency keys.

The new Worker must have **no `[triggers]`** until cutover. At cutover:

1. Remove `[triggers]` from the **old** `wrangler.toml`, deploy old
2. Add `[triggers]` to the **new** one
3. Rename the new Worker to `school-shoes-fb-pipeline` — the public URL is referenced by the owner's shortcut **and** the Meta webhook
4. Deploy new

Never a moment with two.

## Deploy

```bash
wrangler deploy
```

## After deploying

- [ ] `curl https://<worker>.workers.dev/api/health` returns ok
- [ ] Log in to the dashboard — a broken SPA still serves a 200
- [ ] `wrangler tail` through one full tick (up to 5 min) if the scheduler changed
- [ ] Check Activity for `ALERT:` rows

## Rollback

```bash
wrangler deployments list
wrangler rollback [<version-id>]
```

Instant, and it does **not** revert D1. A migration that broke something must be reversed by hand — which is why migrations are additive and applied local-first.

## Current production state — verify before assuming

```bash
wrangler d1 execute school-shoes-db --remote --command \
  "SELECT key,value FROM settings WHERE key LIKE '%enabled'"
```

As of the last handover, generation and publishing were both **deliberately `false`** and one post sat `approved` awaiting publish. Don't "fix" that without asking — it was the owner's decision.

## Never

- Deploy straight to production without a local run
- Apply an untested migration to `--remote`
- Enable a customer-facing switch in the same step that deploys it
- Assume secrets carried over to a new Worker
