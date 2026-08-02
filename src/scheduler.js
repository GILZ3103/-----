// Cron-driven tick engine. Runs every 5 minutes (wrangler.toml [triggers]).
// Order matters: stuck-post recovery runs first so recovered rows are
// re-eligible within the same tick, auto-approve runs before publish so
// freshly-approved posts can go out immediately, and the evergreen fallback
// runs last so it only fires when nothing else filled the day.

import { publishToFacebook, checkFacebookStatus, FacebookError } from "./facebook.js";
import { ensureDailyPost, generateFromTemplates, resolveActiveFolder, checkImageDue } from "./generator.js";
import { loadSettings, logRun, mytDateOf } from "./util.js";
import { sendAlert, pingHealthcheck } from "./alerts.js";

// Shared by the cron publisher and the manual "publish now" route so the two
// paths can never build a different caption/image payload for the same post.
export async function buildPublishPayload(env, post) {
  // Generated posts carry several images in post_media; older rows have a
  // single posts.image_url. Prefer post_media when present.
  const { results: media } = await env.DB.prepare(
    "SELECT r2_key FROM post_media WHERE post_id = ? ORDER BY position"
  )
    .bind(post.id)
    .all();

  const images = [];
  for (const row of media) {
    const obj = await env.IMAGES.get(row.r2_key);
    if (obj) {
      images.push({ bytes: await obj.arrayBuffer(), contentType: obj.httpMetadata?.contentType || "image/jpeg" });
    }
  }

  let imageBytes = null;
  let contentType = null;
  if (images.length === 0 && post.image_url) {
    const obj = await env.IMAGES.get(post.image_url);
    if (obj) {
      imageBytes = await obj.arrayBuffer();
      contentType = obj.httpMetadata?.contentType || "image/jpeg";
    }
  }

  return {
    caption: [post.headline, post.subtext, post.caption].filter(Boolean).join("\n\n"),
    hashtags: post.hashtags,
    images,
    imageBytes,
    contentType,
  };
}

// A crashed publish (Worker eviction, CPU kill, disconnect) can strand a row
// in 'posting' forever — nothing else ever moves it out of that state.
async function sweepStuckPosts(env, nowIso) {
  const db = env.DB;
  const staleBefore = new Date(new Date(nowIso).getTime() - 10 * 60 * 1000).toISOString();

  const recovered = await db
    .prepare(
      `UPDATE posts SET status = 'approved',
              last_error = 'recovered: publish attempt stalled in posting',
              updated_at = CURRENT_TIMESTAMP
        WHERE status = 'posting' AND fb_post_id IS NULL AND updated_at <= ?`
    )
    .bind(staleBefore)
    .run();
  if (recovered.meta.changes > 0) {
    await logRun(db, { run_type: "cleanup", status: "ok", step: "recover_stuck", message: `Recovered ${recovered.meta.changes} stuck posting row(s)` });
  }

  const { results: exhausted } = await db
    .prepare(`SELECT id, attempts, last_error FROM posts WHERE status = 'approved' AND fb_post_id IS NULL AND attempts >= max_attempts`)
    .all();
  for (const row of exhausted) {
    await db.prepare(`UPDATE posts SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run();
    const message = `ALERT: giving up after ${row.attempts} attempt(s): ${row.last_error || "unknown error"}`;
    await logRun(db, {
      run_type: "cleanup",
      post_id: row.id,
      status: "error",
      step: "exhaust_retries",
      message,
    });
    // Fires once, at the moment the post is permanently failed — not per retry.
    await sendAlert(env, `Post #${row.id} permanently failed.\n\n${row.last_error || "unknown error"}`);
  }
}

async function sweepAutoApprove(env, nowIso) {
  const db = env.DB;
  const result = await db
    .prepare(
      `UPDATE posts SET status = 'approved', approved_by = 'auto', approved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE status = 'pending_review' AND auto_approve_at IS NOT NULL AND auto_approve_at <= ?`
    )
    .bind(nowIso)
    .run();
  if (result.meta.changes > 0) {
    await logRun(db, { run_type: "cleanup", status: "ok", step: "auto_approve", message: `Auto-approved ${result.meta.changes} post(s)` });
  }
}

async function publisherTick(env, settings, nowIso) {
  const db = env.DB;
  if (settings.publishing_enabled !== "true") {
    await logRun(db, { run_type: "publish", status: "noop", step: "tick", message: "publishing_enabled=false" });
    return;
  }

  const { results: due } = await db
    .prepare(
      `SELECT * FROM posts
        WHERE status = 'approved' AND fb_post_id IS NULL
          AND scheduled_for <= ? AND attempts < max_attempts
        ORDER BY scheduled_for LIMIT 3`
    )
    .bind(nowIso)
    .all();

  for (const post of due) {
    // Atomic claim guards against overlapping ticks (e.g. a slow previous
    // invocation still running when this one fires).
    const claim = await db
      .prepare(`UPDATE posts SET status = 'posting', attempts = attempts + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'approved'`)
      .bind(post.id)
      .run();
    if (claim.meta.changes !== 1) continue;

    const startedAt = Date.now();
    const attemptsNow = post.attempts + 1;
    try {
      const payload = await buildPublishPayload(env, post);
      const fbId = await publishToFacebook(env, payload);
      await db
        .prepare(`UPDATE posts SET status = 'posted', fb_post_id = ?, posted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .bind(fbId, post.id)
        .run();
      await logRun(db, { run_type: "publish", post_id: post.id, status: "ok", step: "publish", message: `Published as ${fbId}`, api_provider: "facebook", duration_ms: Date.now() - startedAt });
    } catch (err) {
      const message = err instanceof FacebookError ? err.message : String(err?.message || err);
      const duration_ms = Date.now() - startedAt;
      if (attemptsNow >= post.max_attempts) {
        await db.prepare(`UPDATE posts SET status = 'failed', last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(message, post.id).run();
        await logRun(db, {
          run_type: "publish",
          post_id: post.id,
          status: "error",
          step: "publish",
          message: `ALERT: giving up after ${attemptsNow} attempt(s): ${message}`,
          api_provider: "facebook",
          duration_ms,
        });
        // Fires once, at permanent failure — the retries themselves stay quiet.
        await sendAlert(env, `Post #${post.id} "${post.headline || "(no headline)"}" failed to publish after ${attemptsNow} attempts.\n\n${message}`);
      } else {
        // scheduled_for is still in the past, so this row is due again on the next tick —
        // the 5-minute cron cadence is the retry backoff.
        await db.prepare(`UPDATE posts SET status = 'approved', last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(message, post.id).run();
        await logRun(db, { run_type: "publish", post_id: post.id, status: "error", step: "publish", message, api_provider: "facebook", duration_ms });
      }
    }
  }
}

// Meta removed the Groups API in April 2024, so nothing here posts to a group.
// This only builds the manual work-queue: for each post that hasn't been fanned
// out yet, queue one row per active group that's off cooldown. A human works
// the queue in the dashboard and marks each one done.
async function fanOutToGroups(env, nowIso) {
  const db = env.DB;

  const { results: pending } = await db
    .prepare(
      `SELECT p.id FROM posts p
        WHERE p.status IN ('approved','posted')
          AND NOT EXISTS (SELECT 1 FROM group_posts gp WHERE gp.post_id = p.id)
        ORDER BY p.scheduled_for
        LIMIT 5`
    )
    .all();
  if (pending.length === 0) return;

  // Same LRU + cooldown shape as the evergreen pool: never-used groups sort
  // first (SQLite ASC puts NULL first), then least-recently-posted.
  const { results: eligible } = await db
    .prepare(
      `SELECT id FROM fb_groups
        WHERE is_active = 1
          AND (last_posted_at IS NULL
               OR julianday(?) - julianday(last_posted_at) >= cooldown_days)
        ORDER BY last_posted_at ASC, member_count DESC`
    )
    .bind(nowIso)
    .all();

  if (eligible.length === 0) {
    await logRun(db, { run_type: "fanout", status: "noop", step: "queue_groups", message: "No active groups off cooldown" });
    return;
  }

  let queued = 0;
  for (const post of pending) {
    for (const group of eligible) {
      // UNIQUE(post_id, group_id) makes a re-run a no-op rather than a dupe.
      const res = await db
        .prepare(`INSERT OR IGNORE INTO group_posts (post_id, group_id, status) VALUES (?, ?, 'queued')`)
        .bind(post.id, group.id)
        .run();
      queued += res.meta.changes;
    }
  }

  await logRun(db, {
    run_type: "fanout",
    status: queued > 0 ? "ok" : "noop",
    step: "queue_groups",
    message: `Queued ${queued} group post(s) across ${pending.length} post(s)`,
  });
}

// A System User token doesn't expire, but it can still be revoked (Page
// permissions changed, System User removed, app restricted). Check once per
// MYT day so a silently-dead token surfaces within hours rather than whenever
// someone next opens the dashboard.
async function checkTokenHealth(env, settings, now) {
  const db = env.DB;
  const today = mytDateOf(now);
  if (settings.last_token_check === today) return;

  const status = await checkFacebookStatus(env);

  // Mark the day as checked before branching, so every path below runs at most
  // once per MYT day rather than re-firing on every 5-minute tick.
  await db
    .prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES ('last_token_check', ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP"
    )
    .bind(today)
    .run();

  // Facebook deliberately not set up yet (local dev, pre-deploy) isn't a fault
  // worth waking anyone over — only a *configured* token going bad is.
  if (!status.configured) {
    await logRun(db, { run_type: "cleanup", status: "noop", step: "token_check", message: status.message, api_provider: "facebook" });
    return;
  }

  if (status.ok) {
    await logRun(db, { run_type: "cleanup", status: "ok", step: "token_check", message: status.message, api_provider: "facebook" });
    return;
  }
  const message = `ALERT: Facebook token check failed: ${status.message}`;
  await logRun(db, { run_type: "cleanup", status: "error", step: "token_check", message, api_provider: "facebook" });
  await sendAlert(env, `Facebook token check failed — publishing will break until this is fixed.\n\n${status.message}`);
}

export async function runScheduledTick(env, now = new Date()) {
  const db = env.DB;
  const nowIso = now.toISOString();
  const settings = await loadSettings(db);

  await sweepStuckPosts(env, nowIso);
  await sweepAutoApprove(env, nowIso);
  await publisherTick(env, settings, nowIso);

  if (settings.generation_enabled === "true") {
    // Advance the photo-folder rotation once per tick, before generation, so
    // the fortnight elapses on the calendar rather than only when a post is
    // successfully written.
    const folder = await resolveActiveFolder(env, settings, now);

    // Whether the weekly image has aged out is a calendar fact, so it's checked
    // here rather than inside generation — otherwise an unconfigured or failing
    // generator means the folder never comes due for review.
    await checkImageDue(env, folder, settings, now);

    // AI generation first; the evergreen pool is the fallback for when it's
    // off or fails, so the page still never goes silent.
    let aiResult = { status: "noop" };
    if (settings.ai_generation_enabled === "true") {
      aiResult = await generateFromTemplates(env, settings, now, { folder });
    }
    if (aiResult.status !== "ok") {
      await ensureDailyPost(env, settings, now);
    }
  } else {
    await logRun(db, { run_type: "generate", status: "noop", step: "evergreen", message: "generation_enabled=false" });
  }

  if (settings.group_fanout_enabled === "true") {
    await fanOutToGroups(env, nowIso);
  }

  await checkTokenHealth(env, settings, now);

  // Only reached when the whole tick succeeded — if anything above throws, the
  // heartbeat is skipped and the external dead-man's switch trips.
  await pingHealthcheck(env);
}
