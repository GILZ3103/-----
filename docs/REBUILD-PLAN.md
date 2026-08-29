# Rebuild plan

The target the new repo builds toward. Read `HANDOVER.md` first for state, `ARCHITECTURE.md` for the porting map, `DOCTRINE.md` for the rules.

**Goal, stated precisely:** a codebase where someone returning after a week away can find where a change belongs without reading the whole tree. Not "cleaner" — *navigable*.

---

## Target structure

```
src/
  index.js              app assembly + middleware only   (~60 lines, not 1,472)
  routes/               thin — parse, call a domain function, respond
    auth.js  posts.js  groups.js  photos.js
    whatsapp.js  settings.js  system.js
  services/             one external vendor per file, no business logic
    facebook.js  whatsapp.js  deepseek.js  vision.js
    nanobanana.js  imagegen.js  artdirection.js  alerts.js
  domain/               business logic, no HTTP, no vendor SDKs
    scheduler.js  generator.js  enquiry.js  photos.js
  lib/                  time.js  db.js  log.js  auth.js
public/
  index.html
  css/
  js/
    app.js              router + bootstrap only
    views/              dashboard  posts  photos  groups
                        whatsapp  aihub  activity
    lib/                api.js  dom.js  modal.js
docs/                   DOCTRINE  ARCHITECTURE  OPERATIONS  HANDOVER
.claude/
  agents/               read-only ops agents, per subsystem
  skills/               the repetitive house workflows
migrations/
schema.sql
```

**The rule that keeps it navigable:** no file over ~300 lines. When one grows past that, it is doing two jobs — split it then, not later.

**Layering rule:** `routes` may import `domain` and `lib`. `domain` may import `services` and `lib`. `services` may import `lib` only. `lib` imports nothing. If you need an arrow that points the other way, the responsibility is in the wrong layer.

## What ports vs what gets rewritten

This distinction is the whole plan. Rebuilding everything from memory re-earns bugs already paid for.

| | Action | Why |
|---|---|---|
| `src/index.js` (1,472) | **Genuinely rewritten**, split into routes | This file *is* the problem being solved |
| `public/app.js` (1,763) | **Genuinely rewritten**, split into views | Same |
| `src/util.js` (34) | Split into `lib/` | Preserve the scheduler↔generator cycle break |
| Everything else in `src/` | **Ported deliberately — read each file as you move it** | Already well-sized. Comprehension comes from *reading while porting*, not retyping. Rewriting `deepseek.js` from memory loses the empty-content retry and the prompt-cache discipline. |
| `migrations/`, `schema.sql` | Ported as-is | Production D1 already matches them |

**Port the comments.** They carry the reasoning behind decisions that look wrong. A stripped-comment port loses the doctrine even if the code is identical.

## Order of work

Each step leaves a deployable system. The old Worker stays running and untouched until parity.

1. **Skeleton** — folders, `wrangler.toml` (from `docs/templates/`), `docs/`, `.claude/`. Nothing ported.
2. **Foundation** — `lib/`, `src/index.js` assembly, `/api/health`. Deploys, does nothing else.
3. **Routes, subsystem by subsystem** — auth → posts → photos → groups → whatsapp → settings → system. Port the matching `services/` and `domain/` files alongside each, reading as you go.
4. **Frontend** — `app.js` becomes router + bootstrap; one view module per tab.
5. **Parity check** — both Workers, same D1, diff route by route.
6. **Cutover** — move the cron, rename the Worker, retire the old one.

**Favourable timing:** generation and publishing are both `false` right now, so the live system is nearly inert. This is the safest cutover window it will get.

## Cutover checklist

Order matters — there must never be a moment with two crons on one database.

- [ ] Parity verified on every route (below)
- [ ] All secrets set on the new Worker, `SESSION_SECRET` matching the old
- [ ] Remove `[triggers]` from the **old** `wrangler.toml`, deploy old
- [ ] Add `[triggers]` to the **new** `wrangler.toml`
- [ ] Rename the new Worker to `school-shoes-fb-pipeline` so the public URL is unchanged
- [ ] Deploy new
- [ ] Watch one full tick in `run_log` before walking away
- [ ] Leave the old repo deployable as rollback for a couple of weeks

## Verification

**Per step** — the new Worker deploys and `/api/health` responds after every stage. No stage ends broken.

**Parity (step 5)** — both Workers against the same D1:

- `GET /api/dashboard`, `/api/posts`, `/api/group-queue`, `/api/whatsapp/enquiries`, `/api/settings` return identical JSON
- A login cookie from one Worker is accepted by the other (same `SESSION_SECRET`, same epoch)
- `POST /api/scheduler/tick` produces equivalent `run_log` rows
- The WhatsApp suite still passes: challenge handshake echoes verbatim; wrong verify token 403s; tampered and missing signatures 401; replayed `wa_message_id` produces exactly one row; escalation works with auto-reply off; non-text messages escalate; and **the safety case — an active fact plus a failing classifier still sends nothing**

**Comprehension — the actual goal.** Not a test suite:

- No file over ~300 lines
- Every subsystem reachable from `docs/ARCHITECTURE.md`
- The real test: come back after a week and find where a change belongs without reading the whole tree

If that last one still fails, the rebuild did not work, and the answer is more decomposition — not another platform.

## What is deliberately not in scope

- **Automated comment spam** — declined. See `HANDOVER.md`.
- **Page-comment auto-reply** — the legitimate version, deferred until WhatsApp is live.
- **Image generation work** — parked. The cause of poor quality is an unset `GEMINI_API_KEY`, not the model. Test that before building any new provider integration.
- **The marketing website** — `files/` is a self-contained brief for an external developer. Rename to `website/`. Not part of this Worker.
- **Moving off Cloudflare** — considered and rejected. It solves none of the measured problems and adds a stack to learn.
