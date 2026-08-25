# School Shoes FB Pipeline

A single-admin Facebook posting pipeline for a Malaysian school-shoe retailer, running on Cloudflare Workers.

## Stack

- **Cloudflare Workers** + **Hono 4** (ESM, `nodejs_compat`), **Wrangler 4**.
- **D1** binding `DB` (database `school-shoes-db`) — see `schema.sql`.
- **R2** binding `IMAGES` (bucket `school-shoes-images`) — post images, served back through the Worker (no public bucket needed).
- **Assets** binding `ASSETS` — `./public` served as an SPA (vanilla HTML/CSS/JS, no framework, no build step).
- Auth: self-rolled HMAC-SHA256 signed cookie (`src/auth.js`), with a DB-backed epoch (`settings.session_epoch`) for server-side logout/revocation.

### Secrets (`wrangler secret put <NAME>`, never committed)

| Secret | Required | Purpose |
|---|---|---|
| `ADMIN_PASSWORD` | yes | Dashboard login |
| `SESSION_SECRET` | yes | Signs session cookies |
| `FB_PAGE_ID` | yes | Target Facebook Page |
| `FB_PAGE_ACCESS_TOKEN` | yes | System User token — never expires (see `FACEBOOK_SETUP.md`) |
| `DEEPSEEK_API_KEY` | no | AI copy generation; quiet no-op when unset |
| `GEMINI_API_KEY` | no | Nano Banana Pro image generation; falls back to Workers AI when unset |
| `TELEGRAM_BOT_TOKEN` | no | Alert delivery via Telegram |
| `TELEGRAM_CHAT_ID` | no | Which chat receives alerts |
| `HEALTHCHECK_URL` | no | Healthchecks.io ping URL (dead-man's switch) |

The three optional ones are **no-ops when unset** — local dev and tests behave identically without them.

## File map

| File | Purpose |
|---|---|
| `src/index.js` | Hono app — all HTTP routes, auth middleware, `scheduled()` export |
| `src/scheduler.js` | Cron tick engine — sweeps, auto-approve, publisher, `buildPublishPayload` |
| `src/generator.js` | AI post generation (`generateFromTemplates`) + evergreen fallback (`ensureDailyPost`) + folder rotation (`resolveActiveFolder`) + image-staleness flag (`checkImageDue`) |
| `src/facebook.js` | Graph API wrapper — `publishToFacebook` (text / single photo / multi-photo), `checkFacebookStatus` |
| `src/deepseek.js` | DeepSeek copy generation (OpenAI-compatible, JSON mode) |
| `src/imagegen.js` | Workers AI atmosphere images → R2, product-photo LRU rotation |
| `src/alerts.js` | Telegram alerts + Healthchecks heartbeat; best-effort, no-ops when unconfigured |
| `migrations/` | Additive `.sql` migrations applied on top of a live DB (`schema.sql` is the fresh-install version) |
| `src/whatsapp.js` | WhatsApp Cloud API wrapper — send, `X-Hub-Signature-256` verification, webhook parsing |
| `src/enquiry.js` | The WhatsApp confidence gate — intent classification, fact lookup, answer-vs-escalate |
| `src/util.js` | Shared time/DB helpers (MYT conversion, settings loader, run_log writer) |
| `src/auth.js` | Session token issue/verify, cookie parsing |
| `public/` | Dashboard SPA — `index.html`, `app.js`, `style.css` |
| `schema.sql` | D1 schema — run via `npm run db:init:local` / `db:init:remote` |

## Post lifecycle

```
draft ──> generating ──> pending_review ──┬─> approved ──> posting ──> posted
               │                          │                    │
               └──> failed <──────────────┴─> rejected         └──> failed
```

Three hard invariants (enforced in `src/index.js` and `src/scheduler.js` — never bypass them):

1. Only `approved` posts publish (manual publish can override with `{force:true}`, which is an explicit human decision, not a bug).
2. A row with `fb_post_id` set is **never** published again.
3. Retries go up to `max_attempts` (default 3), then the row is marked `failed` and an `ALERT:`-prefixed `run_log` row is written.

## The automation tick (`src/scheduler.js`, cron `*/5 * * * *`)

Runs in this order every 5 minutes:

1. **Stuck-post sweep** — `posting` rows idle >10 min (with no `fb_post_id`) are reset to `approved`. Rows that have exhausted `max_attempts` are marked `failed`.
2. **Auto-approve sweep** — `pending_review` rows past `auto_approve_at` become `approved` (`approved_by='auto'`). Runs even when publishing is paused.
3. **Publisher tick** — up to 3 due (`approved`, `scheduled_for <= now`, `fb_post_id IS NULL`, `attempts < max_attempts`) posts are claimed atomically and published. Skipped (logged as `noop`) when `settings.publishing_enabled != 'true'`.
4. **Evergreen fallback** (`src/generator.js`) — if a day has no scheduled post, the least-recently-used active `evergreen` row (respecting `cooldown_days`) is turned into a `pending_review` post. Gated on `settings.generation_enabled`.
5. **Group fan-out** — queues approved/posted posts to eligible Facebook groups for manual posting (see "Facebook Groups" below). Gated on `settings.group_fanout_enabled`.
6. **Token watchdog** — once per MYT day (tracked via `settings.last_token_check`), calls `checkFacebookStatus`. A *configured* token that stops working raises an `ALERT:` row + Telegram message. An unconfigured Facebook (local dev) logs a `noop` and stays quiet.
7. **Heartbeat** — pings `HEALTHCHECK_URL` only if the whole tick succeeded.

A manual tick can be forced without waiting for cron: `POST /api/scheduler/tick` (auth-gated).

## AI content generation

`generateFromTemplates` (`src/generator.js`) writes the daily post. Runs in the tick **before** the evergreen fallback — evergreen only fires if AI generation didn't produce a post, so the page never goes silent either way.

**Copy** — DeepSeek, OpenAI-compatible endpoint, JSON mode.
- Model IDs: **`deepseek-v4-flash`** (default) / `deepseek-v4-pro`. `deepseek-chat` and `deepseek-reasoner` were **retired 2026-07-24** — do not use them.
- JSON mode requires the word "json" *and* a worked example in the prompt, and can return empty content; both are handled in `src/deepseek.js`.
- Brand voice lives in **`settings.brand_voice_prompt`**, not in source — editable from the dashboard without a deploy, and keeps copy content out of the repo.

**Model routing** — chosen per task, not one model everywhere:
| Task | Model | Why |
|---|---|---|
| Post copy | `deepseek-v4-pro` | The copy is the product. ~$0.51/yr vs $0.16/yr for flash — not a tradeoff worth making. |
| Art-direction draft | `deepseek-v4-flash` | ~80 tokens out, hand-edited by the operator. Pro tokens on a draft that gets rewritten is waste. |
| Photo caption | `@cf/llava-hf/llava-1.5-7b-hf` | Free, one line, once per photo. |
| Image | `gemini-3-pro-image-preview` | Quality is the point; ~4 images/month. |

**Prompt caching**: `buildSystemPrompt` must stay byte-identical across calls — cached input is $0.0028/M against $0.14/M on a miss. Anything variable (photo captions, campaign occasion) belongs in the **user** message, never interpolated into the system prompt. Putting captions in the system prompt silently invalidated the cache on every post.

**Image generation is gated on human review — nothing is ever generated unattended.**
- The prompt lives in `photo_folders.art_direction` and is **sent verbatim**: no stripping, no appended boilerplate, no rewriting. Two earlier guards were removed because they made things worse — a regex that deleted product words mid-sentence ("a child running on wet concrete" → "a running on wet concrete"), and negatives appended to the *positive* prompt, which in diffusion models summons what it names.
- The cron **never generates**. `checkImageDue` (scheduler tick, not inside generation — staleness is a calendar fact) flags the folder and drafts a starting prompt; posts keep the previous image until the operator approves a new one in the prompt popup.
- `src/nanobanana.js` is primary; Workers AI `flux-1-schnell` (steps 8, seeded) is the automatic fallback so a post never loses its image. A Gemini *safety refusal* is NOT retried on the fallback — that's the operator's prompt to fix.
- The trade-off: ignore the review badge and the image simply stays older. That's the cost of the guarantee.

**Images** — 3 per post: 1 AI-generated + 2 real product photos.
- The AI image is **atmosphere only** — never shoes, products, people, or logos. `src/imagegen.js` strips product terms from the prompt rather than trusting the instruction. An AI-invented shoe on a shop selling real shoes is fake product imagery.
- Generated via Nano Banana Pro (`src/nanobanana.js`) with Workers AI `flux-1-schnell` as the automatic fallback, stored in R2, **scoped to the active folder**, and reused for `ai_image_reuse_days` (default 7).
- **In production today `GEMINI_API_KEY` is unset**, so every image ever produced has come from the free flux fallback. The "primary" engine has never actually run.
- How prompts are *drafted* is governed by `settings.image_rulebook`, editable in AI Hub (migration 008) — it never reaches the final prompt. `settings.image_seed` fixes the seed for reproducibility, but is currently honoured **only** on the Workers AI path.
- Product photos come from the **active folder** only, picked least-recently-used so pairs don't repeat.
- Ordering lives in `post_media` (`position` 0 = AI image). `posts.image_url` is the legacy single-image path, still honoured for old rows.

**Photo folders + exclusive rotation** (`photo_folders`)
- Photos live in folders. Ticking `is_enrolled` puts a folder in the rotation.
- **One folder is active at a time.** It supplies every post for `folder_rotation_days` (default 14), then the next enrolled folder by `sort_order` takes over, wrapping.
- `resolveActiveFolder` runs in the **scheduler tick**, not inside generation — the fortnight is a calendar fact and must elapse even when AI generation is off or failing. The scheduler passes the result down; `/api/generate` resolves it itself.
- Tracked in `settings.active_folder_id` / `active_folder_since`.

**Campaigns + 次数** (`campaigns`)
- A campaign is an occasion plus a date range. While today falls inside it, its `occasion` is injected into the DeepSeek user message; outside, the default voice applies. Most recent `starts_on` wins when two overlap.
- `post_times_local` (e.g. `"08:00,19:00"`) sets **posts per day** — the count of times IS the frequency. Falls back to `settings.post_times_local`.
- Each slot has its own idempotency key `${mytDate}:${time}:ai:auto`, so N slots means N guarded posts rather than one.

**Photo captioning** (`src/vision.js`)
- `@cf/llava-hf/llava-1.5-7b-hf` writes a one-line caption per photo, feeding the copywriter.
- Runs **once per photo, in the background after the upload responds** (`ctx.waitUntil`). Inline captioning made a 20-photo upload 20 sequential model calls in one request — slow enough to hit the Worker time limit. `analyzed_at` is the guard against ever re-analyzing.

**Degradation is deliberate**: image generation failing still creates the post (copy is the valuable part); an unconfigured key or empty brand voice logs a **quiet noop**, not an alert, because a 5-minute tick would otherwise bury the activity log in identical rows.

Manual trigger: `POST /api/generate` (the dashboard's ✨ Generate button) — bypasses the once-per-day guard with a unique idempotency key.

## Facebook Groups — why posting is manual

**Meta deprecated the entire Groups API in April 2024** (`publish_to_groups`, group endpoints, all third-party access), specifically to stop automated group posting. There is no compliant programmatic path to publish into a group, and driving a logged-in browser session to fake one violates Facebook's ToS and risks a permanent ban of the account, the Page, and the System User this pipeline depends on.

So the pipeline automates everything *around* the post, and a human does the paste:

| Table | Role |
|---|---|
| `fb_groups` | Registry — name, URL, member count, per-group `posting_notes` (rules), `cooldown_days`, LRU tracking |
| `group_posts` | One row per (post, group) = one intended manual post. `queued` → `posted` / `skipped` |

- **Fan-out** (`fanOutToGroups`, step 5 of the tick) queues each approved/posted post to every active group that's off cooldown. `UNIQUE(post_id, group_id)` makes it idempotent — the same guard role `posts.idempotency_key` plays for the Page publisher. Gated on `settings.group_fanout_enabled`.
- **Cooldown advances only on `POST /api/group-posts/:id/posted`** — that's the human confirming they actually posted. Nothing else moves `fb_groups.last_posted_at`, so an unworked queue never silently ages out.
- Group rotation reuses the evergreen LRU + cooldown query shape (`src/generator.js`).

The console is the **Dashboard**, not the Groups page — Groups is a pure registry (add/edit/remove, cooldowns, rules). Every queued group post shows as a row in the Dashboard's merged action list, alongside posts awaiting review; clicking one opens a popup with copy text → open group → paste → mark done. A row whose MYT queue day has passed without being marked posted moves into a separate "uncompleted postings" section (`group_posts.overdue`, computed in `/api/group-queue` and `/api/dashboard` by comparing `date(created_at, '+8 hours')` against today) — same row, never duplicated, until it's posted or explicitly skipped.

## WhatsApp customer agent

Answers inbound customer enquiries automatically, and escalates anything it cannot place into a CRM-style queue worked from the Dashboard.

**Transport is the official Meta Cloud API** (`src/whatsapp.js`). Unofficial clients — Baileys, `whatsapp-web.js`, and the tools built on them — were rejected twice over: they need a **persistent socket**, which a request-scoped Worker cannot hold at all, and they are a ToS violation with documented account bans. This pipeline already depends on a Facebook Page and a System User token it cannot afford to lose. Same reasoning that keeps group posting manual.

**The invariant that defines this subsystem:**

> The model classifies intent. It never writes the answer.

Replies are `wa_facts` rows an operator typed, sent **verbatim**. Two independent conditions must both hold before a character is sent — the classified intent is known, **and** an active `wa_facts` row exists for it with non-empty text. Everything else escalates.

This is not caution for its own sake. A misclassifying model sends the wrong *known* fact: recoverable, logged in `wa_messages`, and the customer just clarifies. A model allowed to compose eventually invents an MOQ or a price — a written commercial commitment to a wholesale buyer. Only the first failure mode is survivable, so the second is made structurally impossible rather than merely discouraged.

| Table | Role |
|---|---|
| `wa_facts` | The answer corpus. Operator-editable in the WhatsApp tab, so pricing never lives in the repo — same reasoning as `brand_voice_prompt` |
| `wa_contacts` | One row per phone number |
| `wa_messages` | Full transcript. `wa_message_id` is UNIQUE — the idempotency guard |
| `wa_enquiries` | The escalation queue — `pending` → `answered` / `dismissed`, shaped on `group_posts` |

**Three invariants**, mirroring the pipeline's existing three:

1. The agent never states a fact absent from `wa_facts`.
2. A message is answered at most once, keyed on `wa_message_id` — **Meta retries webhook deliveries**, so this plays the guard role `posts.fb_post_id` plays for the publisher.
3. Escalation works even when auto-reply is off — mirroring how the auto-approve sweep runs while publishing is paused.

**The webhook** (`POST /api/whatsapp/webhook`) is the only unauthenticated route in the app. It is listed in `PUBLIC_PATHS` (`src/index.js`) — an exact-match Set rather than a `/api/public/*` prefix, because a wildcard silently exposes whatever a later edit mounts beneath it. It verifies `X-Hub-Signature-256` over the **raw body before any parse**: re-serialising a parsed object changes key order and whitespace, and the HMAC would never match again. Work is handed to `ctx.waitUntil` so the handler responds well inside Meta's ~20s window.

**Classification** runs on `deepseek-v4-flash` — it emits one label, not prose. The intent list lives in the **system** prompt (changes only when an operator edits the corpus) and the customer's message in the **user** message (changes every call), so the context cache survives. Off-list answers are downgraded to `unknown`, which escalates.

**Both kill switches default to `false`.** `whatsapp_enabled` ignores inbound entirely (returns 200 so Meta stops retrying); `whatsapp_auto_reply_enabled` records and escalates without replying.

⚠️ **Meta ends the free 24-hour service window on 1 Oct 2026** — customer-initiated replies become billable per-message. The agent's running cost changes on that date.

## Alerting architecture

Three layers, because each catches what the others structurally cannot:

| Layer | Catches | Where |
|---|---|---|
| `run_log` rows (`ALERT:` prefix) | Anything the tick itself observed | Dashboard Activity view, `workflow-monitor` agent |
| Telegram push | Same events, but *pushed* so 3am failures aren't invisible | `src/alerts.js` → `sendAlert` |
| Healthchecks.io | **The Worker not running at all** — code that never executes can't log that it didn't | `src/alerts.js` → `pingHealthcheck` |

Rules:
- **Alerts are best-effort and must never break publishing.** Every call in `src/alerts.js` swallows its own errors. A dead bot token is an annoyance, not an outage.
- **Alert on transitions, not states.** Telegram fires once when a post is *permanently* failed (retries exhausted), never per retry — otherwise a broken token would send a message every 5 minutes.
- The heartbeat is deliberately the **last** statement in `runScheduledTick`, so any throw upstream skips it and trips the external switch.

## Timezone convention

**Everything is stored as UTC ISO-8601 with `T`/`Z`** (`new Date().toISOString()`). Never compare against SQLite's `datetime('now')` — its space-separated format sorts incorrectly against ISO `T` strings. Bind a JS-computed `nowIso` instead.

Display is in **Asia/Kuala_Lumpur (MYT, fixed UTC+8, no DST)** — see `mytDateOf` / `mytLocalTimeToUtcIso` in `src/util.js`. The dashboard's `scheduled_for` field assumes the browser is in Malaysia (uses local browser time, not a forced timezone).

## Settings (`settings` table — `GET`/`PUT /api/settings`)

| key | meaning |
|---|---|
| `publishing_enabled` | kill switch for the cron publisher (`'true'`/`'false'`); manual "Post now" always bypasses it |
| `generation_enabled` | kill switch for the evergreen fallback |
| `group_fanout_enabled` | kill switch for queueing posts into the group posting console |
| `ai_generation_enabled` | kill switch for AI copy generation (evergreen still covers the day) |
| `post_times_local` | comma-separated slots, e.g. `08:00,19:00` — **the count is the posts-per-day** |
| `folder_rotation_days` | how long one photo folder stays active (default 14) |
| `active_folder_id` / `active_folder_since` | **not user-facing** — current rotation state |
| `brand_voice_prompt` | the system prompt the copywriter works from; edited in AI Hub, not in source |
| `post_time_local` | default daily publish time, `HH:MM`, MYT |
| `auto_approve_hours` | grace window before `pending_review` → `approved` |
| `alert_email` | reserved — email delivery not implemented; Telegram (`src/alerts.js`) is the push channel instead |
| `current_season` | reserved for future template/generation logic |
| `whatsapp_enabled` | master kill switch for the WhatsApp agent — off ignores inbound entirely |
| `whatsapp_auto_reply_enabled` | off records and escalates every message without replying |
| `session_epoch` | **not user-facing** — internal auth revocation counter, excluded from the settings API |
| `last_token_check` | **not user-facing** — MYT date of the last Facebook token check, so it runs once daily instead of every tick |

## Content generation

`generateFromTemplates()` is implemented and runs daily in production. Copy content itself still does **not** belong in this repo — brand voice lives in `settings.brand_voice_prompt`, editable from AI Hub without a deploy. The `products` and `templates` tables remain unused by any code.

## Commands

```bash
npm run dev                                                  # wrangler dev, local D1 + R2
npm run db:init:local / db:init:remote                       # apply schema.sql
wrangler d1 execute school-shoes-db --local --command "..."  # ad-hoc query (local)
wrangler d1 execute school-shoes-db --remote --command "..." # ad-hoc query (production)
wrangler tail                                                 # live production logs
wrangler dev --test-scheduled                                 # then: curl "http://localhost:8787/__scheduled?cron=*%2F5+*+*+*+*"
```

## Known limitations

- If a Facebook publish succeeds but the DB write crashes immediately after, the stuck-post sweep can re-queue and duplicate-post that row. Rare (narrow window), not automatically detected — check `workflow-monitor`'s output against the actual Page if a stuck-recovery ever fires.
- No email alerting — `alert_email` is reserved but unused.
- Evergreen fallback posts are text-only (no image) until template-driven generation exists.
- `products`, `templates` tables have no code touching them yet.
