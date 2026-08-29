# Architecture — and how to port it

This is a **porting map**, not a rewrite of `CLAUDE.md`. For each file: what it does, what it depends on, and what to watch for when moving it.

`CLAUDE.md` at the root holds the fuller reasoning. `DOCTRINE.md` holds the rules that must not be broken.

---

## The whole system in one paragraph

A cron fires every 5 minutes. It sweeps stuck posts, auto-approves anything past its grace window, publishes up to 3 due posts to a Facebook Page, rotates the active photo folder, flags stale images for human review, generates tomorrow's post with DeepSeek, falls back to an evergreen post if that failed, queues approved posts to Facebook groups for a human to paste, checks the Facebook token once a day, and pings a dead-man's switch if all of that succeeded. Separately, an HTTP surface serves a single-admin dashboard and one unauthenticated webhook for inbound WhatsApp.

## Current file inventory

| File | Lines | Role | Port as |
|---|---:|---|---|
| `src/index.js` | **1,472** | Every HTTP route, auth middleware, `scheduled()` export | **Split** → `routes/*` + `index.js` assembly |
| `src/generator.js` | 417 | AI post generation, evergreen fallback, folder rotation, image-staleness flag | `domain/generator.js` — consider splitting rotation out |
| `src/scheduler.js` | 297 | The tick engine, in order | `domain/scheduler.js` |
| `src/enquiry.js` | 278 | WhatsApp confidence gate | `domain/enquiry.js` |
| `src/deepseek.js` | 169 | Copy generation, OpenAI-compatible JSON mode | `services/deepseek.js` |
| `src/whatsapp.js` | 166 | Cloud API wrapper, signature verification | `services/whatsapp.js` |
| `src/artdirection.js` | 159 | Drafts image prompts from brand voice | `services/artdirection.js` |
| `src/imagegen.js` | 145 | Image generation + R2 + photo LRU | **Split** → `services/imagegen.js` + `domain/photos.js` |
| `src/facebook.js` | 131 | Graph API wrapper | `services/facebook.js` |
| `src/nanobanana.js` | 80 | Gemini image engine | `services/nanobanana.js` |
| `src/auth.js` | 71 | Session token issue/verify, cookie parsing | `lib/auth.js` |
| `src/vision.js` | 46 | Photo captioning (llava) | `services/vision.js` |
| `src/alerts.js` | 46 | Telegram + Healthchecks, best-effort | `services/alerts.js` |
| `src/util.js` | 34 | MYT time, settings loader, run_log writer | **Split** → `lib/time.js` + `lib/db.js` + `lib/log.js` |
| `public/app.js` | **1,763** | The entire SPA | **Split** → `js/app.js` + `js/views/*` + `js/lib/*` |
| `public/index.html` | 491 | All markup, every modal | Split per view where practical |
| `public/style.css` | 361 | All styles | Fine as-is, or split by view |

**Everything under 300 lines ports essentially unchanged.** The rebuild is really about the two large files.

## Dependency order — port in this sequence

Nothing here imports anything below it.

```
1. lib/        time.js  db.js  log.js  auth.js      (no dependencies)
2. services/   facebook  deepseek  whatsapp  vision
               nanobanana  imagegen  artdirection    (depend on lib only)
3. domain/     generator  scheduler  enquiry         (depend on lib + services)
4. routes/     one per subsystem                     (depend on all of the above)
5. index.js    assembly + middleware only
6. public/js/  views, then the router
```

`util.js` splitting first is what unblocks everything else. It exists at all because `scheduler.js` and `generator.js` would otherwise import each other circularly — the scheduler calls the generator for the evergreen fallback. **Preserve that separation or the cycle comes back.**

## Subsystem notes

### The tick (`scheduler.js`)

Order is load-bearing, not incidental:

1. **Stuck-post sweep** — `posting` rows idle >10 min with no `fb_post_id` reset to `approved`; rows past `max_attempts` marked `failed`
2. **Auto-approve sweep** — runs *even when publishing is paused*
3. **Publisher** — up to 3 due posts, claimed atomically
4. **Folder rotation + image-staleness flag** — calendar facts, so they must not sit behind generation
5. **AI generation**, then **evergreen fallback** only if that failed
6. **Group fan-out**
7. **Token watchdog** — once per MYT day
8. **Heartbeat** — deliberately the last statement, so any throw upstream skips it

### Post lifecycle

```
draft → generating → pending_review → approved → posting → posted
                            ↓             ↓          ↓
                        rejected       failed ←──────┘
```

Three invariants enforced across `index.js` and `scheduler.js`: only `approved` publishes (manual override is an explicit human decision); a row with `fb_post_id` never publishes again; retries stop at `max_attempts` and write an `ALERT:` row.

### WhatsApp (`whatsapp.js` + `enquiry.js`)

The webhook is the only unauthenticated route — listed in `PUBLIC_PATHS`, protected by `X-Hub-Signature-256` over the raw body. Work goes to `ctx.waitUntil` to stay inside Meta's ~20s window.

`enquiry.js` is the gate: classify → check intent is known → check an active fact exists → send verbatim, else escalate. **Port this file with the comments intact**; they carry the reasoning in §4 of `DOCTRINE.md`.

### The dashboard SPA

No framework, no router library. A `VIEWS` object maps name → `{ el, load }`; `showView()` toggles `.hidden` and calls the loader. Nav buttons carry `data-view`.

**The reusable pattern worth preserving:** the Dashboard merges everything needing a human — posts awaiting review, group pastes, WhatsApp escalations — into one action list, with rows dispatched by `item.type` into one shared modal. New queue types plug into `actionRowHtml()` and `openActionModal()` rather than getting their own screen.

## Data model

| Table | Role |
|---|---|
| `posts` | The lifecycle above. `idempotency_key` prevents double-generation |
| `post_media` | Ordered images per post; `position` 0 = the AI image |
| `evergreen` | Fallback pool, picked least-recently-used with a cooldown |
| `photo_folders` | Photo batches; exactly one is "active" and supplies every post for a fortnight |
| `product_photos` | Real photos, picked LRU so pairs don't repeat |
| `ai_images` | Generated atmosphere images, scoped to a folder |
| `campaigns` | Occasion + date range; `post_times_local` count **is** the posts-per-day |
| `fb_groups` / `group_posts` | Group registry and the manual-paste queue |
| `wa_facts` | The WhatsApp answer corpus — the only text the agent may send |
| `wa_contacts` / `wa_messages` / `wa_enquiries` | Transcript, contacts, escalation queue |
| `run_log` | Every tick. Read this first when something didn't happen |
| `settings` | All runtime config. `session_epoch` is excluded from the API |
| `products`, `templates` | **Unused by any code** |

`schema.sql` is a **hand-maintained cumulative snapshot** for fresh installs; `migrations/*.sql` are the incremental diffs applied to the live DB. **Both must be updated together** — this is the step most often forgotten, which is why `.claude/skills/add-migration` exists.

## Conventions to carry over

- **Typed error per service** — `FacebookError`, `GenerationError`, `WhatsAppError`, each with `.details`. A `TerminalXError` subclass marks failures a retry cannot fix (400/401/403), so the retry loop gives up immediately.
- **`assertConfigured(env)`** throws a message naming the exact `wrangler secret put` command. Missing config is a loud, actionable error — never a silent skip.
- **`logRun` is called by the caller, not the service.** Services throw; the domain or route layer decides what that means and logs it.
- **Retry with linear backoff** (`800 * attempt`, 3 attempts) for transient failures. DeepSeek's empty-content response is a documented quirk and is retried.
- **N+1 avoidance**: list endpoints fetch rows, then batch-fetch media by `post_id IN (...)` in a second query. Follow this in new list routes.
- **Single-purpose mutation routes** (`POST /:id/posted`, `/:id/skip`) rather than a generic PUT — each re-checks status and returns 409 if already resolved.
