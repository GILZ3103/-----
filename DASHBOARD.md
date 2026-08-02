# Dashboard — user manual

**Live URL:** https://school-shoes-fb-pipeline.gilbertlee3103.workers.dev

Double-click **`School Shoes Dashboard.url`** in this folder to open it.

Log in with the admin password. (Stored as a Cloudflare secret, not written down
here. If you lose it: `npx wrangler secret put ADMIN_PASSWORD` sets a new one.)

---

## The six screens

| Screen | What it's for |
|---|---|
| **Dashboard** | Landing page. Counts of what needs you, right now. |
| **Posts** | Every post, filterable by status. Approve / reject / edit / publish now. |
| **Photos** | Photo *folders*. One folder is "active" at a time and supplies every post's real photos for a stretch before rotating to the next. |
| **Groups** | The manual group-posting console — **this is the piece that trips people up, see below.** |
| **AI Hub** | Brand voice, campaigns, posts-per-day, and the generated-poster gallery. |
| **Activity** | Every automated run. Look here first when something didn't happen. |

---

## ⚠ The part that's easy to miss: Page ≠ Groups

**Approving a post does two separate things, and only one of them is automatic:**

1. **Publishes to your Facebook Page** — fully automatic, happens on the next tick (within 5 min).
2. **Queues it to your Groups** — also automatic *as a queue entry*, but pasting it into the actual group is **manual**, on purpose.

Facebook removed the Groups API in April 2024 specifically to stop automated group posting. There is no button that posts to a group for you — anywhere, in any tool. So the pipeline automates everything up to the paste, and you do the paste.

**After you approve a post:**

1. Go to **Groups** in the top nav.
2. At the top is the **queue** — one card per (post, group) pair waiting on you.
3. Per card: **Copy text** → **Open group ↗** → paste it in → post it → **Mark posted**.
4. **Mark posted is the important click** — it's what starts that group's cooldown. Skip it and the same post keeps reappearing in the queue.

The **Groups** nav pill and the **Group posts to paste** tile on the Dashboard both show a live count — if either shows a number, there's pasting to do.

---

## Daily routine

1. Open the dashboard. The **Dashboard** view shows what needs you: posts awaiting review, approved posts about to publish, group posts to paste, anything failed, and any image prompt due for review.
2. **Posts** → approve or reject anything in review (or leave it — it auto-approves after the grace window, default 2h).
3. **Groups** → work through the queue: copy, paste, mark posted.
4. That's it. The Page posts itself on schedule; you're only needed for review and the group paste.

## Photo folders (Photos)

- Photos live in **folders**. Tick a folder to enrol it in rotation.
- **One folder is active at a time.** It supplies both real photos in every post for `folder_rotation_days` (Settings, default 14), then the next enrolled folder takes over.
- Keep **6+ photos per folder** — fewer than that and the same pair repeats.
- Each folder can have its **own brand voice** (or leave it blank to use the AI Hub default).

## Image prompts (Photos → a folder, or AI Hub → Posters)

**No AI image is ever generated without you approving the prompt first.** When the current image ages out (7 days), the folder is flagged "prompt needs review" — posts keep the *old* image until you review the new prompt. Click the folder's **Image prompt** button: edit freely, or **Redraft from brand voice** for a starting point, then **Generate image**. What's in the box is sent exactly as written — nothing added or stripped.

## AI Hub

- **Brand voice** — the instruction the copywriter works from. Paste real example posts; they teach more than adjectives.
- **Posts per day** — a comma list of times, e.g. `08:00,19:00`. The *count* of times is the number of posts per day.
- **Campaigns** — an occasion + date range that biases copy while it's running (e.g. 开学季), with its own posts-per-day if you want more volume during it.
- **Posters** — every generated image, which folder it's for, and which engine made it.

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
