# Dashboard — user manual

**Live URL:** https://school-shoes-fb-pipeline.gilbertlee3103.workers.dev

Double-click **`School Shoes Dashboard.url`** in this folder to open it.

Log in with the admin password. (Stored as a Cloudflare secret, not written down
here. If you lose it: `npx wrangler secret put ADMIN_PASSWORD` sets a new one.)

---

## The six screens

| Screen | What it's for |
|---|---|
| **Dashboard** | Landing page — **and where you actually work.** One merged list of everything needing a decision: posts awaiting review AND group posts awaiting a paste. Click any row to act on it. |
| **Posts** | Full history, every status, filters. For browsing/searching — the Dashboard list is where you handle what's outstanding. |
| **Photos** | Photo *folders*. One folder is "active" at a time and supplies every post's real photos for a stretch before rotating to the next. |
| **Groups** | Pure registry — the groups you post into, their rules and cooldowns. Add / edit / remove. No queue here anymore. |
| **AI Hub** | Brand voice, campaigns, posts-per-day, and the generated-poster gallery. |
| **WhatsApp** | The answers the agent is allowed to give customers. Anything you haven't written comes to you instead. |
| **Activity** | Every automated run. Look here first when something didn't happen. |

---

## ⚠ The part that's easy to miss: Page ≠ Groups

**Approving a post does two separate things, and only one of them is automatic:**

1. **Publishes to your Facebook Page** — fully automatic, happens on the next tick (within 5 min).
2. **Queues it to your Groups** — also automatic *as a queue entry*, but pasting it into the actual group is **manual**, on purpose.

Facebook removed the Groups API in April 2024 specifically to stop automated group posting. There is no button that posts to a group for you — anywhere, in any tool. So the pipeline automates everything up to the paste, and you do the paste.

**Both things — reviewing posts and pasting into groups — show up as rows on the Dashboard, in one list.** Click a row:
- A **post** row opens a popup to edit / **Approve** / **Reject**.
- A **group** row opens a popup with the text, **Copy text** → **Open group ↗** → paste it in → post it → **Mark posted**.

**Mark posted is the important click** — it's what starts that group's cooldown. Skip it and the same post keeps reappearing.

### Uncompleted postings

A group post you didn't get to on its day doesn't vanish and doesn't duplicate — it drops into a separate **⚠ Uncompleted postings** section on the Dashboard, staying there (flagged with how many days overdue) until you paste it or explicitly **Skip** it.

---

## Daily routine

1. Open the dashboard. Scan **Needs your attention** — every post to review and every group paste, in one list. Click through them.
2. Check **⚠ Uncompleted postings** if it's showing — that's backlog that missed its day.
3. Leave anything you don't act on — posts auto-approve after the grace window (default 2h); group items just wait for you.
4. That's it. The Page posts itself on schedule; you're only needed for review and the group paste.

## Photo folders (Photos)

- Photos live in **folders**. Tick a folder to enrol it in rotation.
- **One folder is active at a time.** It supplies both real photos in every post for `folder_rotation_days` (Settings, default 14), then the next enrolled folder takes over.
- Keep **6+ photos per folder** — fewer than that and the same pair repeats.
- Each folder can have its **own brand voice** (or leave it blank to use the AI Hub default).

## Image prompts (Photos → a folder, or AI Hub → Posters)

**No AI image is ever generated without you approving the prompt first.** When the current image ages out (7 days), the folder is flagged "prompt needs review" — posts keep the *old* image until you review the new prompt. Click the folder's **Image prompt** button, then:

- **Redraft from brand voice** — asks DeepSeek for a scene description grounded in that folder's voice. A starting point you still edit.
- **Insert brand voice** — puts your *actual* voice text into the box, so it's guaranteed present rather than paraphrased. Trim it down to the scene you want.
- **Generate image** — sends the box contents **exactly as written**. Nothing added or stripped.

### Which image model is actually running

| | |
|---|---|
| **Configured** | `gemini-3-pro-image-preview` (Nano Banana Pro), 2K |
| **Actually used if `GEMINI_API_KEY` is unset** | `@cf/black-forest-labs/flux-1-schnell` — the free Workers AI fallback |

The fallback exists so a post never loses its image, but it's a low-step budget model and its output looks it. The prompt popup shows which engine will run before you click Generate. To switch to Nano Banana Pro:

```bash
npx wrangler secret put GEMINI_API_KEY
```

Get a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey). Cost is roughly **$0.58/month** at ~4 images a month.

### Each folder should have its own voice

A folder with no `brand_voice` of its own silently falls back to the shared AI Hub default — which reads generic, because it's written for everything at once. Enrolled folders missing their own voice are now flagged in the folder grid. Set one per folder so each batch sounds like itself.

## AI Hub

- **Brand voice** — the instruction the copywriter works from. Paste real example posts; they teach more than adjectives.
- **Posts per day** — a comma list of times, e.g. `08:00,19:00`. The *count* of times is the number of posts per day.
- **Campaigns** — an occasion + date range that biases copy while it's running (e.g. 开学季), with its own posts-per-day if you want more volume during it.
- **Posters** — every generated image, which folder it's for, and which engine made it.

## WhatsApp answers

Customers message your WhatsApp. The agent answers the questions **you have already
written answers for**, and sends you everything else.

**It can only ever say what you typed.** It doesn't write prices or make up an MOQ —
it reads the message, works out which question it is, and sends your answer word for
word. If it isn't sure, or you haven't written that answer yet, it stays quiet and the
message lands on your **Dashboard** instead.

In the **WhatsApp** tab each question has a box:

- **Leave it blank** → that question always comes to you. This is the safe default, and
  every question starts this way.
- **Write an answer and tick Active** → the agent handles it from then on. The row turns
  green when it's live.

Start with the two or three you answer most often. You don't have to fill them all in.

### When a message comes to you

It shows up as a **whatsapp** row on the Dashboard, with what they said and why the agent
didn't answer. Click it:

**Reply in WhatsApp ↗** opens the chat on your own phone or WhatsApp Web — your reply comes
from you, in the same thread they can scroll back through. Then **Mark answered**.

If the popup says *"looks like it's about pricing"*, that's the agent telling you exactly
which box to fill in so it handles that one next time.

### Two switches

| Switch | Effect |
|---|---|
| **WhatsApp enabled** | Off = the agent ignores messages completely |
| **Auto-reply enabled** | Off = every message is logged and sent to you, none answered automatically |

Both start **off**. Turn auto-reply on once you're happy with the answers you've written —
watching it queue everything for a few days first is a reasonable way to start.

## Facebook Page

Posting to: **Sneakers, sports and PLUS SIZE shoe** (Page ID `111421883558101`)

## If something looks wrong

- **Activity** first — `ALERT:` rows are highlighted.
- Emergency stop (halts automated Page publishing; manual "Post now" still works):
  ⚙ Settings → uncheck **Publishing enabled**.
- Live logs from your machine: `npx wrangler tail`

## Schedule

The pipeline wakes every 5 minutes. Posts only publish once `approved`, and a post with a Facebook post id attached is never re-published.

---

Full architecture and invariants: `CLAUDE.md`
Facebook token setup / rotation: `FACEBOOK_SETUP.md`
