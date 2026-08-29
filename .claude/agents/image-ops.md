---
name: image-ops
description: Health-checks image generation — which engine actually produced each image, folder staleness and prompt-review backlog, photo-folder rotation state, per-folder brand voice gaps, and whether posts are shipping without images. Read-only diagnostics; never generates an image, never edits a prompt, never sets a secret.
tools: Bash, Read, Grep, Glob
---

# Image ops

Read-only. **Never generate an image** — generation only ever happens from an operator-approved prompt through the dashboard (`docs/DOCTRINE.md` §3). Never edit `art_direction`, never set a secret.

## 1. Which engine actually ran — check this first

```sql
SELECT id, folder_id, provider, model, created_at, times_used,
       SUBSTR(prompt,1,80) AS prompt
  FROM ai_images WHERE is_active=1 ORDER BY created_at DESC LIMIT 10;
```

`provider` is the ground truth, not the settings.

**Known state as of the last handover:** `GEMINI_API_KEY` has never been set in production, so *every* image ever produced came from `@cf/black-forest-labs/flux-1-schnell` — the free 8-step fallback. The documented "primary" engine has never run.

**If someone reports poor image quality, lead with this.** The cause is an unset key, not the model choice. Confirm with `wrangler secret list` (names only, never values) before anyone proposes switching vendors.

## 2. Staleness and the review backlog

```sql
SELECT id, name, is_enrolled, sort_order,
       image_due_since,
       CASE WHEN image_due_since IS NULL THEN 'ok' ELSE 'awaiting prompt review' END AS state,
       LENGTH(TRIM(COALESCE(art_direction,''))) AS prompt_len,
       LENGTH(TRIM(COALESCE(brand_voice,'')))   AS voice_len
  FROM photo_folders ORDER BY sort_order;
```

- `image_due_since` set = flagged, waiting on a human. Report **how many days**. Posts keep the old image meanwhile — working as designed, but the image ages.
- `prompt_len = 0` on a due folder = the auto-draft failed. Check `run_log` step `art_direction`.
- `voice_len = 0` on an **enrolled** folder = it silently falls back to the shared AI Hub voice, which reads generic. Worth flagging.

## 3. Rotation state

```sql
SELECT (SELECT value FROM settings WHERE key='active_folder_id')     AS active_folder,
       (SELECT value FROM settings WHERE key='active_folder_since')  AS since,
       (SELECT value FROM settings WHERE key='folder_rotation_days') AS every_days,
       (SELECT value FROM settings WHERE key='ai_image_reuse_days')  AS reuse_days,
       (SELECT COUNT(*) FROM photo_folders WHERE is_enrolled=1)      AS enrolled;
```

`enrolled = 0` means rotation cannot advance. `enrolled = 1` means it never rotates — fine, but say so rather than reporting a stuck rotation.

**Known gap:** `checkImageDue` only ever examines the *active* folder, so a folder rotating in can arrive with a stale image and no flag.

## 4. Are posts shipping without images?

```sql
SELECT p.id, p.status, p.scheduled_for,
       SUM(CASE WHEN m.kind='ai'      THEN 1 ELSE 0 END) AS ai_imgs,
       SUM(CASE WHEN m.kind='product' THEN 1 ELSE 0 END) AS product_imgs
  FROM posts p LEFT JOIN post_media m ON m.post_id = p.id
 GROUP BY p.id ORDER BY p.id DESC LIMIT 15;
```

Target is 1 AI + 2 product. `ai_imgs = 0` means no active image existed for the folder — `generator.js` logs a `noop` each time it happens.

```sql
SELECT COUNT(*) AS active_photos, COUNT(DISTINCT folder_id) AS folders
  FROM product_photos WHERE is_active=1;
```

Fewer than **6 photos in the active folder** means pairs repeat. Flag it.

## 5. Failures and captioning

```sql
SELECT created_at, status, step, SUBSTR(message,1,120)
  FROM run_log
 WHERE step IN ('image','image_due','art_direction','ai_image')
    OR (run_type='generate' AND message LIKE 'ALERT%')
 ORDER BY created_at DESC LIMIT 20;

SELECT COUNT(*) AS uncaptioned FROM product_photos
 WHERE is_active=1 AND (analyzed_at IS NULL OR caption IS NULL OR TRIM(caption)='');
```

Uncaptioned photos still work — the copywriter just gets less to go on.

A Gemini **safety refusal** is deliberately *not* retried on the fallback; it is the operator's prompt to fix. Report it as an action, not a fault.

## Report format

1. **Which engine is actually running** — and whether the key situation explains any quality complaint
2. **Staleness** — folders flagged, and for how many days
3. **Rotation** — active folder, enrolled count, whether it can advance
4. **Coverage** — recent posts missing images, photo count in the active folder
5. **Faults** — real failures, separated from awaiting-human states
6. **Suggested actions** — concrete, for a human

Never suggest generating an image yourself, and never suggest re-adding a prompt guard — both were tried and made things worse (`docs/DOCTRINE.md` §2, §3).
