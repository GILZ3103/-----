# Doctrine

**Read this before changing anything. Every rule below is a mistake someone already paid for.**

The code in this repo looks wrong in places. Most of those places are deliberate. This file is the reason why — it is the single most valuable thing being handed over, because it is the only part that cannot be recovered by reading the source.

A rule earns its place here by having **cost something**. If you find yourself about to "clean up" one of these, the cleanup has already been tried.

---

## 1. Group posting is manual, and must stay manual

**Meta deleted the Groups API in April 2024** — `publish_to_groups`, the group endpoints, all third-party access — specifically to stop automated group posting. There is no compliant programmatic path.

Driving a logged-in browser session to fake one violates Facebook's ToS and risks a permanent ban of the account, the Page, **and the System User token this entire pipeline depends on**.

So the pipeline automates everything *around* the post and a human does the paste. `group_posts` rows are queued automatically; only `POST /api/group-posts/:id/posted` — a human confirming — advances the cooldown.

> **If you "fix" this, you lose the Page.**

## 2. The image prompt is sent verbatim

Nothing is appended, stripped, or rewritten between the operator's prompt box and the image model.

Two guards used to exist. Both were removed for making things *worse*:

- A `PRODUCT_TERMS` regex deleted words in place, turning *"a child running on wet concrete"* into *"a running on wet concrete"* — a broken sentence handed to the model.
- `"No text, no logos, no products, no people"` was appended to the **positive** prompt. Diffusion models have no negation there, so naming those things made them **more** likely, not less. `flux-1-schnell` has no `negative_prompt` parameter at all, so the guard never worked in the first place.

The atmosphere-only policy lives where it can actually hold: in the *draft* (`artdirection.js`) and in the operator's review before generating.

## 3. The cron never generates images

`checkImageDue` runs in the scheduler tick and only ever **flags** a folder as stale. Posts keep the previous image until the operator approves a new prompt in the dashboard.

It lives in the scheduler, not inside generation, because staleness is a **calendar fact** — it must elapse even when AI generation is off or failing.

The trade-off is explicit: ignore the review badge and the image simply gets older. That is the cost of the guarantee that nothing is ever generated unattended.

## 4. The WhatsApp model classifies. It never composes.

Replies are `wa_facts` rows an operator typed, sent **verbatim**. Two independent conditions must both hold before a character is sent: the classified intent is known, **and** an active `wa_facts` row exists for it with non-empty text.

This is not caution for its own sake:

- A **misclassifying** model sends the wrong *known* fact. Recoverable, logged in `wa_messages`, and the customer just clarifies.
- A **composing** model eventually invents an MOQ or a price — a written commercial commitment to a wholesale buyer.

Only the first failure mode is survivable, so the second is made structurally impossible rather than merely discouraged.

## 5. `buildSystemPrompt` must stay byte-identical across calls

DeepSeek's context cache costs **$0.0028/M** against **$0.14/M** on a miss — a 50× difference on a brand voice running to several thousand characters.

Photo captions used to be interpolated into the system prompt. That changed the prefix on every single post and threw the saving away silently — nothing failed, it just cost 50× more.

**Anything variable belongs in the user message**, after the cached prefix. Same rule applies to the WhatsApp intent list: it sits in the system prompt because it changes only when an operator edits the corpus; the customer's message goes in the user message because it changes every call.

## 6. Batch work goes to `ctx.waitUntil`

Photo captioning used to run inline on upload. A 20-photo upload became 20 sequential model calls inside one request — slow enough to hit the Worker CPU limit.

It now runs in the background after the upload responds, with `analyzed_at` as the guard against re-analyzing.

**Workers are request-scoped.** Any loop over an unbounded collection that calls an external API belongs in `waitUntil`, or it will eventually trip the limit.

## 7. All timestamps are UTC ISO-8601

`new Date().toISOString()` — with the `T` and the `Z`.

**Never compare against SQLite's `datetime('now')`.** Its space-separated format sorts incorrectly against ISO `T` strings. Bind a JS-computed `nowIso` instead.

Display is Asia/Kuala_Lumpur (fixed UTC+8, no DST) — see `mytDateOf` / `mytLocalTimeToUtcIso` in `src/util.js`.

## 8. DeepSeek model IDs

`deepseek-chat` and `deepseek-reasoner` were **retired 2026-07-24**. Do not use them.

Current: **`deepseek-v4-flash`** and **`deepseek-v4-pro`**.

Routing is per task, not one model everywhere: post copy uses `pro` (the copy is the product; ~$0.51/yr vs $0.16/yr — not a trade-off worth making), while art-direction drafts and WhatsApp intent classification use `flash` (short output, hand-edited or single-label).

**v4 models spend reasoning tokens against `max_tokens` before emitting anything.** At 300 the reasoning consumed the entire allowance and content came back empty every time — which left a folder's prompt box blank for three days. Give generous headroom; you are billed on tokens used, not the ceiling.

## 9. Public routes are an exact-match Set, never a prefix

`PUBLIC_PATHS` in `src/index.js` lists every route that bypasses the session cookie.

A `/api/public/*` prefix was rejected: a wildcard **silently exposes whatever a later edit happens to mount beneath it**. Adding a path to an explicit Set is a visible, reviewable decision.

The WhatsApp webhook is unauthenticated by necessity — Meta calls it — but it is not unprotected. It verifies `X-Hub-Signature-256` over the **raw body before any parse**: re-serialising a parsed object changes key order and whitespace, and the HMAC would never match again.

## 10. Kill switches default to off

`whatsapp_enabled` and `whatsapp_auto_reply_enabled` both ship `false`. No agent starts talking to customers because a migration ran.

The same discipline elsewhere: the auto-approve sweep runs even while publishing is paused, and WhatsApp escalation works even while auto-reply is off. **Turning off the automation must never turn off the human's ability to see what needs doing.**

## 11. Idempotency guards, one per subsystem

Each is the thing standing between a retry and a duplicate that reaches a customer:

| Subsystem | Guard | Against |
|---|---|---|
| Page publisher | `posts.fb_post_id` — a row with one is never published again | Re-publishing after a crash |
| Generation | `posts.idempotency_key` = `${mytDate}:${time}:ai:auto` | Two posts for one slot |
| Group fan-out | `UNIQUE(post_id, group_id)` | Queueing the same paste twice |
| WhatsApp | `UNIQUE wa_messages.wa_message_id` | **Meta retries webhook deliveries** — without this, a retry answers the same customer twice |

## 12. Degradation is deliberate, and quiet where it should be

Image generation failing still creates the post — the copy is the valuable part. An unconfigured API key or an empty brand voice logs a **quiet `noop`**, not an alert, because a 5-minute tick would otherwise bury the activity log in identical rows.

**Alert on transitions, not states.** Telegram fires once when a post is *permanently* failed (retries exhausted), never per retry — otherwise a broken token sends a message every five minutes.

---

## Known-wrong things (do not mistake these for doctrine)

These are genuine defects, documented so nobody assumes they are intentional:

- **`GEMINI_API_KEY` has never been set in production.** The documented "primary" image engine has never run once; all 3 images ever produced came from the free `flux-1-schnell` fallback at 8 steps. This is why image quality is poor — not the model choice.
- **`image_seed` is honoured only on the Workers AI path.** `nanobanana.js` sends no seed, so the setting silently does nothing whenever Gemini is the engine.
- **`image_provider` is never read by any code.** It exists in `schema.sql`, `migrations/006`, and `SETTINGS_WHITELIST`, but `generateFromPrompt` always tries Gemini first regardless.
- **`checkImageDue` only ever sees the active folder**, so a folder rotating in can be cold.
- **`TELEGRAM_BOT_TOKEN` and `HEALTHCHECK_URL` are unset**, leaving 2 of the 3 alerting layers inert. This is why five DeepSeek failures in August went unnoticed for a week.
- **`products` and `templates` tables have no code touching them.**
- **The stuck-post sweep has a narrow duplicate-post window**: if a Facebook publish succeeds but the DB write crashes immediately after, the row can be re-queued and posted twice. Rare, and not automatically detected.
