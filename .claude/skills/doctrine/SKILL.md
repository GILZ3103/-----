---
name: doctrine
description: Surfaces the load-bearing decisions in this repo that look like bugs but are deliberate. Use BEFORE refactoring, "cleaning up", removing a guard, changing prompt handling, touching group posting or image generation, or reviewing code that seems needlessly awkward. Prevents re-introducing bugs already paid for.
---

# Doctrine check

**Read `docs/DOCTRINE.md` in full before changing anything it covers.** This skill is the trigger list — the moments when something in this repo looks wrong and probably isn't.

## Stop and read if you are about to…

| About to… | Read | Because |
|---|---|---|
| Automate posting into Facebook groups | §1 | Meta deleted the Groups API in 2024. Faking it risks the Page, the token, and the whole pipeline. |
| Add "no text, no logos" to an image prompt | §2 | Already tried. Diffusion models have no negation in the positive prompt — naming things summons them. `flux-1-schnell` has no `negative_prompt` at all. |
| Strip product words from a prompt | §2 | Already tried. The regex turned *"a child running on wet concrete"* into *"a running on wet concrete"*. |
| Make the cron generate images automatically | §3 | Deliberate. Nothing is generated unattended; posts keep the old image until a human approves a prompt. |
| Let the model write a WhatsApp reply | §4 | The single most dangerous change available here. A composing model invents an MOQ — a written commitment to a wholesale buyer. |
| Interpolate anything into `buildSystemPrompt` | §5 | Silently destroys DeepSeek's context cache. 50× cost, no visible failure. |
| Loop over uploads calling an API inline | §6 | Already tripped the Worker CPU limit at 20 photos. Use `ctx.waitUntil`. |
| Compare a timestamp to `datetime('now')` | §7 | Space-separated format sorts wrongly against ISO `T`. Bind a JS `nowIso`. |
| Use `deepseek-chat` or `deepseek-reasoner` | §8 | Retired 2026-07-24. Use `deepseek-v4-flash` / `deepseek-v4-pro`. |
| Set a low `max_tokens` on a v4 model | §8 | Reasoning tokens consume the budget before any content is emitted. At 300 it returned empty every time for three days. |
| Replace `PUBLIC_PATHS` with a prefix | §9 | A wildcard silently exposes whatever a later edit mounts beneath it. |
| Default a new kill switch to on | §10 | Nothing starts talking to customers because a migration ran. |
| Remove an idempotency guard | §11 | Each one stands between a retry and a duplicate reaching a customer. Meta *does* retry webhooks. |
| Turn a quiet `noop` into an alert | §12 | A 5-minute tick buries the log in identical rows. Alert on transitions, not states. |

## The distinction that matters

`docs/DOCTRINE.md` has two lists. Don't confuse them:

- **Doctrine** — looks wrong, is deliberate, has already cost someone something. **Leave it.**
- **Known-wrong things** — genuine defects, listed so nobody mistakes them for doctrine. **Fix these.**

The main ones in the second list: `GEMINI_API_KEY` has never been set (which is why images are poor — not the model choice); `image_seed` is ignored on the Gemini path; `image_provider` is read by no code; `TELEGRAM_BOT_TOKEN` and `HEALTHCHECK_URL` are unset, leaving 2 of 3 alerting layers dead.

## If you disagree with a rule

Fine — several are trade-offs, not laws. But the reasoning and its cost are recorded. **Argue against what's written, not against a version you reconstructed.** If you change one, update `DOCTRINE.md` in the same commit, with the new reasoning.
