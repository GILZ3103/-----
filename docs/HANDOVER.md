# Handover

**Start here.** This repo is being retired as an active codebase and kept as the **reference implementation** for a rebuild in a new repo.

Nothing here is thrown away. The rebuild ports this system's logic and doctrine into a structure that can be understood after a week away — which this one cannot, for reasons measured below.

---

## What this system is

A single-admin content and customer-messaging pipeline for **Pasaraya Lokking**, a family-run shoe shop in Ipoh, Perak (21 Jalan Dato' Tahwil Azhar, Taman Jubilee). School shoes, sports shoes, bags and luggage; retail via Shopee/Lazada/TikTok and walk-in, now expanding into **wholesale** — other retailers, school clubs, nursing colleges.

Everything runs as **one Cloudflare Worker** on a `*/5 * * * *` cron: Hono routing, D1 for data, R2 for images, a vanilla-JS SPA from `public/`. No build step, no framework, no server.

**Three subsystems:**

| | State |
|---|---|
| **Facebook posting pipeline** | Built and proven — 27 posts published. Currently paused. |
| **Facebook Groups fan-out** | Built, deliberately semi-manual (see `DOCTRINE.md` §1) |
| **WhatsApp customer agent** | Code complete, tested, **not deployed** — waiting on credentials |

## Why it is being rebuilt

Not a platform problem. The measurement:

| Symptom | Cause |
|---|---|
| "I don't understand it anymore after a few days away" | **`src/index.js` is 1,472 lines and `public/app.js` is 1,763** — together **52% of the whole codebase** |
| "No customised agents or skills" | 3 agents, all read-only, all covering the Facebook pipeline only. No `.claude/skills/` existed at all. |

Everything else — `src/util.js` at 34 lines through `src/generator.js` at 417 — is already well-sized and ports cleanly. **Two files are the problem.**

A move to Supabase + local storage was considered and rejected: it would have added a second stack to learn while the 1,472-line file stayed exactly as it was. The rebuild stays on Cloudflare.

## Reading order

1. **`docs/DOCTRINE.md`** — the rules that must survive the rebuild. Read before changing anything.
2. **`docs/ARCHITECTURE.md`** — how the current system actually works, subsystem by subsystem.
3. **`docs/REBUILD-PLAN.md`** — the target structure and the order to port in.
4. **`docs/BRAND-STRATEGY.md`** — the brand positioning and copy templates behind `settings.brand_voice_prompt`. Not architecture, but it explains why the posts read as they do.
5. **`CLAUDE.md`** (root) — the full original architecture notes, including reasoning not repeated in the above.
6. **`DASHBOARD.md`** (root) — the shop owner's manual. Becomes `docs/OPERATIONS.md` in the new repo.
7. **`FACEBOOK_SETUP.md`** (root) — token setup and rotation.

`docs/templates/` holds ready-to-copy scaffolding for the new repo. `.claude/agents/` and `.claude/skills/` are written to be copied across as-is.

## Current live state — read before touching production

The system is **deliberately paused**, not broken:

| Setting | State | Why |
|---|---|---|
| `generation_enabled` | **false** | Owner asked to stop token spend |
| `ai_generation_enabled` | **false** | Same |
| `publishing_enabled` | **false** | Owner's call |
| `group_fanout_enabled` | true | Costs nothing |

One post sits `approved` with no `fb_post_id` — it will publish the moment `publishing_enabled` goes true. That is intended, not a bug.

**Live data:** 27 posts published · 13 product photos · 1 photo folder · 1 Facebook group · 3 AI images.

## Infrastructure — the new repo does NOT need a new Cloudflare account

A repo is source code. The account holds the infrastructure. One account holds many Workers.

| Asset | In the rebuild |
|---|---|
| D1 `school-shoes-db` (`45f63d9d-c5d3-458b-bafe-d79f26cfb420`) | **Same database.** Both Workers bind it by id |
| R2 `school-shoes-images` | **Same bucket** |
| Facebook Page + System User token | **Unchanged** |
| Worker name | **New** (e.g. `school-shoes-v2`) so both can run side by side |
| Secrets | **Re-set on the new Worker** — secrets are per-Worker, not per-account |

A second account would force migrating the database, re-uploading every image, re-issuing every token and re-registering the Meta webhook, for no benefit.

Use the **same `SESSION_SECRET` value** on both Workers, so one login cookie works against either — that is what makes route-by-route parity testing practical.

### ⚠️ Two Workers, one cron

The new Worker must have **no `[triggers]` block** until cutover. Two schedulers ticking the same database means duplicated sweeps, racing publisher claims, and two generators fighting over the same idempotency keys.

At cutover: remove the trigger from the old `wrangler.toml`, add it to the new one, deploy old-then-new so there is never a moment with two.

### ⚠️ Keep the final Worker name identical

At cutover, rename the new Worker to `school-shoes-fb-pipeline`. The public URL is referenced by the owner's desktop shortcut **and** by the WhatsApp webhook registered with Meta. Changing it means re-registering.

## Git state

`main` is **3 commits ahead and 1 behind `origin/main`** — they have diverged and were never pushed. The remote has a `Create README.md` commit that local does not. Reconcile before relying on the GitHub copy as the handover source.

```
b117953  WhatsApp dashboard surfaces + docs
787aa79  WhatsApp customer enquiry agent (backend)
b6b9d6f  Snapshot of the deployed production state
0850255  first commit
```

`b6b9d6f` matters: before it, **production had no git ancestor** — the live Worker had been deployed from an uncommitted tree since 10 Aug.

## Out of scope — do not build

**Automated comment spam.** An agent posting promotional comments on third-party posts, or scripted comments under the shop's own posts to simulate interest, was requested and declined. It violates Meta and TikTok terms, and Meta's inauthentic-behaviour enforcement reaches linked assets — the same Business Portfolio holds the Page and the System User token the entire pipeline depends on.

The legitimate substitute, when it comes back into scope, is auto-replying to **real** comments using the same fact-gated design as the WhatsApp agent.

## The real bottleneck is not code

The `wa_facts` table has 13 rows, all blank and inactive. Until an operator writes MOQ, tier pricing, size runs, lead time, delivery coverage and payment terms, the WhatsApp agent escalates every message and is a logging system with extra steps.

**Those same facts block the website's `/borong` page.** One spreadsheet unblocks two workstreams — and it needs the shop owner, not a developer. No amount of rebuilding substitutes for it.

## Also outstanding

- WABA number was expected the weekend of 29–30 Aug 2026; the Meta **test number** can unblock development before it arrives
- `TELEGRAM_BOT_TOKEN` and `HEALTHCHECK_URL` unset — 2 of 3 alerting layers dead
- `migrations/009_whatsapp.sql` is applied to **local D1 only**, never remote
- Image generation is parked. See the "known-wrong things" list in `DOCTRINE.md` — the cause is an unset key, not the model choice
- `website/` is a complete, self-contained brief for a marketing website, to be handed to an external developer. Explicitly fenced off from this Worker.
