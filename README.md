# School Shoes Pipeline

A single-admin content and customer-messaging pipeline for **Pasaraya Lokking**, a family-run shoe shop in Ipoh, Perak. Runs as one Cloudflare Worker — Hono, D1, R2, and a vanilla-JS dashboard.

> ## 📦 This repo is being handed over
>
> It is kept as the **reference implementation** for a rebuild in a new repo.
> **Read [`docs/HANDOVER.md`](docs/HANDOVER.md) first** — it covers current state, what is paused and why, and what the new repo needs.

---

## 原始构想 (the original brief)

这个项目是基于目前 fb 主流投发内容的个人应用软件。

软件内容包括但不限于：

1. 提供快捷入口，让用户可以直接在自己的 dashboard 投入已有模板的内容
2. ai 生成照片并且同步编辑上传 fb
3. 分析投流效果

### 实际建成的部分 (what actually got built)

Kept here deliberately — the gap between the original intent and what exists is part of the handover.

| 原定目标 | 状态 |
|---|---|
| 1. Dashboard 快捷投放 | **Built, but different.** The dashboard exists and posts are reviewed/approved there — but copy is AI-generated from a brand voice, not chosen from templates. The `templates` and `products` tables were created and **never used by any code**. |
| 2. AI 生成照片并上传 FB | **Built.** 1 AI atmosphere image + 2 real product photos per post, published via the Graph API. Caveat: the good image engine has never actually run — see [`docs/DOCTRINE.md`](docs/DOCTRINE.md). |
| 3. 分析投流效果 | **Not built.** There is no analytics or reach reporting anywhere in the system. `run_log` records what the pipeline *did*, not how posts *performed*. This remains an open goal. |

Two things arrived that weren't in the original brief: a **Facebook Groups** posting console (manual by necessity — Meta removed the API) and a **WhatsApp customer agent** (code complete, not yet deployed).

---

## Documentation

| Read | For |
|---|---|
| **[docs/HANDOVER.md](docs/HANDOVER.md)** | **Start here.** State, infrastructure, what's outstanding |
| [docs/DOCTRINE.md](docs/DOCTRINE.md) | The rules that must survive the rebuild — read before changing anything |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How it works today, and the porting map |
| [docs/REBUILD-PLAN.md](docs/REBUILD-PLAN.md) | Target structure and the order to port in |
| [docs/BRAND-STRATEGY.md](docs/BRAND-STRATEGY.md) | The brand positioning and copy templates the brand voice came from |
| [CLAUDE.md](CLAUDE.md) | Full original architecture notes and reasoning |
| [DASHBOARD.md](DASHBOARD.md) | The shop owner's manual |
| [FACEBOOK_SETUP.md](FACEBOOK_SETUP.md) | Facebook token setup and rotation |

## What it does today

| Subsystem | State |
|---|---|
| **Facebook posting** — DeepSeek writes daily copy, attaches 1 AI atmosphere image + 2 real product photos, holds for review, auto-approves, publishes | Built. 27 posts published. **Currently paused.** |
| **Facebook Groups fan-out** — queues approved posts for a human to paste | Built, deliberately semi-manual |
| **WhatsApp customer agent** — answers enquiries from an operator-written fact table, escalates the rest to a dashboard queue | Code complete, tested, **not deployed** |

## ⚠️ Before you change anything

Production is **deliberately paused**, not broken: `generation_enabled`, `ai_generation_enabled` and `publishing_enabled` are all `false`, and one post sits `approved` awaiting publish. That was the owner's decision.

Several things in this codebase look like bugs and are not — automated group posting is impossible (Meta removed the API), image prompts are sent verbatim on purpose, and the WhatsApp model is never allowed to write an answer. [`docs/DOCTRINE.md`](docs/DOCTRINE.md) explains each, and what it cost to learn.

## Project tooling

`.claude/` ships agents and skills built for this repo — copy them into the new one:

**Agents** (read-only diagnostics): `workflow-monitor` · `whatsapp-ops` · `image-ops` · `content-manager` · `deploy-ops`

**Skills**: `add-migration` · `add-setting` · `deploy-check` · `doctrine`

## Commands

```bash
npm run dev                                                   # wrangler dev, local D1 + R2
npm run db:init:local  /  db:init:remote                      # apply schema.sql
wrangler d1 execute school-shoes-db --local  --command "..."  # ad-hoc query
wrangler d1 execute school-shoes-db --remote --command "..."  # production query
wrangler tail                                                 # live production logs
```

## Not part of this Worker

[`website/`](website/) is a complete, self-contained brief for a marketing website (Astro → Cloudflare Pages), to be handed to an external developer. Explicitly fenced off from this codebase — its own README forbids touching this Worker, its D1, or the Facebook pipeline.
