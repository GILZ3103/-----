// Content generation. Two paths:
//   generateFromTemplates — AI writes copy (DeepSeek) + assembles 3 images.
//   ensureDailyPost       — evergreen fallback so the page never goes silent.
// Brand voice lives in settings.brand_voice_prompt, not in this file, so copy
// stays out of the repo and is editable from the dashboard without a deploy.

import { mytDateOf, mytLocalTimeToUtcIso, logRun } from "./util.js";
import { generateCopy } from "./deepseek.js";
import { currentAiImage, imageIsStale, pickProductPhotos, markPhotosUsed } from "./imagegen.js";
import { draftArtDirection } from "./artdirection.js";

// Writes a settings key without needing a round-trip through the loader.
async function putSetting(db, key, value) {
  await db
    .prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP"
    )
    .bind(key, String(value))
    .run();
}

// Exclusive folder rotation: one enrolled folder supplies every post for
// `folder_rotation_days`, then the next one by sort_order takes over (wrapping).
// Returns the active folder row, or null when nothing is enrolled.
export async function resolveActiveFolder(env, settings, now) {
  const db = env.DB;
  // brand_voice and art_direction MUST be selected here — omitting brand_voice
  // is what made the per-folder voice silently dead: folder.brand_voice was
  // always undefined, so the global setting always won.
  const { results: enrolled } = await db
    .prepare(
      `SELECT id, name, description, brand_voice, art_direction, image_due_since
         FROM photo_folders WHERE is_enrolled = 1 ORDER BY sort_order, id`
    )
    .all();
  if (enrolled.length === 0) return null;

  const rotationDays = Number(settings.folder_rotation_days || "14");
  const currentId = settings.active_folder_id ? Number(settings.active_folder_id) : null;
  const since = settings.active_folder_since || "";

  const currentIndex = enrolled.findIndex((f) => f.id === currentId);
  const elapsedDays = since ? (now.getTime() - new Date(since).getTime()) / 86400000 : Infinity;

  // Still inside the window and the folder is still enrolled — stay put.
  if (currentIndex >= 0 && elapsedDays < rotationDays) return enrolled[currentIndex];

  // Advance (or start). An unenrolled/never-set current folder starts at 0.
  const nextIndex = currentIndex >= 0 ? (currentIndex + 1) % enrolled.length : 0;
  const next = enrolled[nextIndex];

  await putSetting(db, "active_folder_id", next.id);
  await putSetting(db, "active_folder_since", now.toISOString());
  await db.prepare("UPDATE photo_folders SET times_activated = times_activated + 1 WHERE id = ?").bind(next.id).run();

  // Only worth a log line when it actually moved, not on every same-folder tick.
  if (next.id !== currentId) {
    await logRun(db, {
      run_type: "generate",
      status: "ok",
      step: "folder_rotation",
      message: `Photo folder rotated to "${next.name}" (${enrolled.length} enrolled, every ${rotationDays}d)`,
    });
  }
  return next;
}

// Called once per tick from the scheduler, NOT from inside generation. Whether
// the weekly image has aged out is a calendar fact — it must not sit behind the
// brand-voice / API-key checks in generateFromTemplates, or a folder silently
// never comes due while generation is unconfigured.
export async function checkImageDue(env, folder, settings, now) {
  if (!folder) return;
  const reuseDays = Number(settings.ai_image_reuse_days || "7");
  const nowIso = now.toISOString();
  const image = await currentAiImage(env, folder.id);
  if (imageIsStale(image, reuseDays, nowIso)) {
    await markImageDue(env, folder, settings, nowIso);
  }
}

// Flags a folder as needing a fresh image, and drafts a starting prompt if the
// box is empty. Deliberately does NOT generate: no image is ever produced from
// a prompt the operator hasn't seen. Idempotent — re-flagging is a no-op.
export async function markImageDue(env, folder, settings, nowIso) {
  const db = env.DB;
  const folderId = folder?.id ?? null;
  if (folderId == null) return;
  if (folder.image_due_since) return; // already waiting on review

  await db.prepare("UPDATE photo_folders SET image_due_since = ? WHERE id = ?").bind(nowIso, folderId).run();

  let drafted = false;
  if (!(folder.art_direction || "").trim()) {
    try {
      const voice = (folder.brand_voice || "").trim() || settings.brand_voice_prompt || "";
      // Same rulebook as the dashboard's Redraft button — the auto-drafted
      // prompt must obey the operator's art direction too, not a different set.
      const prompt = await draftArtDirection(env, { brandVoice: voice, folder, rulebook: settings.image_rulebook });
      await db.prepare("UPDATE photo_folders SET art_direction = ? WHERE id = ?").bind(prompt, folderId).run();
      drafted = true;
    } catch (err) {
      // A failed draft is fine — the operator can write the prompt themselves.
      await logRun(db, {
        run_type: "generate",
        status: "noop",
        step: "art_direction",
        message: `Could not draft a prompt for "${folder.name}": ${String(err?.message || err)}`,
      });
    }
  }

  await logRun(db, {
    run_type: "generate",
    status: "noop",
    step: "image_due",
    message: `Image for "${folder.name}" is due — ${drafted ? "drafted a prompt, " : ""}waiting for you to review it in Photos. Posts keep the current image until then.`,
  });
}

// The campaign covering `mytDate`, if any. Most recent start wins when two
// overlap, so a specific short campaign beats a long-running background one.
export async function activeCampaign(db, mytDate) {
  return await db
    .prepare(
      `SELECT * FROM campaigns
        WHERE is_active = 1 AND starts_on <= ? AND ends_on >= ?
        ORDER BY starts_on DESC LIMIT 1`
    )
    .bind(mytDate, mytDate)
    .first();
}

// "08:00,19:00" -> ["08:00","19:00"]. The count IS the posts-per-day (次数).
function parseTimes(raw) {
  const times = String(raw || "")
    .split(",")
    .map((t) => t.trim())
    .filter((t) => /^\d{2}:\d{2}$/.test(t));
  return times.length ? times : ["08:00"];
}

// Ensures today (or, if today's slot already passed, tomorrow) has a post
// scheduled. Idempotent per day — safe to call every tick.
export async function ensureDailyPost(env, settings, now) {
  const db = env.DB;
  const postTimeLocal = settings.post_time_local || "08:00";
  const autoApproveHours = Number(settings.auto_approve_hours || "2");

  let mytDate = mytDateOf(now);
  let target = mytLocalTimeToUtcIso(mytDate, postTimeLocal);
  if (new Date(target) <= now) {
    // Today's slot already passed — aim for tomorrow instead.
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    mytDate = mytDateOf(tomorrow);
    target = mytLocalTimeToUtcIso(mytDate, postTimeLocal);
  }

  const idempotencyKey = `${mytDate}:evergreen:auto`;

  const alreadyKeyed = await db.prepare("SELECT 1 FROM posts WHERE idempotency_key = ?").bind(idempotencyKey).first();
  if (alreadyKeyed) {
    await logRun(db, { run_type: "generate", status: "noop", step: "evergreen", message: `Already generated for ${mytDate}` });
    return;
  }

  // A human-scheduled post that day suppresses the fallback.
  const dayStart = mytLocalTimeToUtcIso(mytDate, "00:00");
  const dayEnd = mytLocalTimeToUtcIso(mytDate, "23:59");
  const humanPost = await db
    .prepare(
      `SELECT 1 FROM posts
        WHERE scheduled_for >= ? AND scheduled_for <= ?
          AND status NOT IN ('rejected', 'skipped', 'failed')
        LIMIT 1`
    )
    .bind(dayStart, dayEnd)
    .first();
  if (humanPost) {
    await logRun(db, { run_type: "generate", status: "noop", step: "evergreen", message: `${mytDate} already has a scheduled post` });
    return;
  }

  const pick = await db
    .prepare(
      `SELECT * FROM evergreen
        WHERE is_active = 1
          AND (last_used_at IS NULL OR julianday('now') - julianday(last_used_at) > cooldown_days)
        ORDER BY last_used_at ASC LIMIT 1`
    )
    .first();
  if (!pick) {
    await logRun(db, { run_type: "generate", status: "noop", step: "evergreen", message: "Evergreen pool empty or all rows on cooldown" });
    return;
  }

  const autoApproveAt = new Date(now.getTime() + autoApproveHours * 60 * 60 * 1000).toISOString();

  try {
    await db
      .prepare(
        `INSERT INTO posts (content_type, season_tag, headline, subtext, caption, image_prompt,
                             scheduled_for, auto_approve_at, status, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?)`
      )
      .bind(pick.content_type, pick.season_tag, pick.headline, pick.subtext, pick.caption, pick.image_prompt, target, autoApproveAt, idempotencyKey)
      .run();
  } catch (err) {
    // UNIQUE violation on idempotency_key means a concurrent tick beat us to it — safe to ignore.
    await logRun(db, { run_type: "generate", status: "noop", step: "evergreen", message: `Race on ${idempotencyKey}: ${String(err?.message || err)}` });
    return;
  }

  await db
    .prepare("UPDATE evergreen SET times_used = times_used + 1, last_used_at = ? WHERE id = ?")
    .bind(now.toISOString(), pick.id)
    .run();

  await logRun(db, { run_type: "generate", status: "ok", step: "evergreen", message: `Created evergreen post from "${pick.headline}" for ${mytDate}` });
}

// AI-generated post: DeepSeek writes the copy, then the post gets 3 images —
// one generated atmosphere shot (reused for a few days) plus two real product
// photos from the library. Lands in pending_review for a human to approve.
//
// `force` skips the once-per-day guard so the dashboard's "Generate now"
// button can make extras on demand.
export async function generateFromTemplates(env, settings, now, { force = false, folder: providedFolder } = {}) {
  const db = env.DB;
  const autoApproveHours = Number(settings.auto_approve_hours || "2");
  const reuseDays = Number(settings.ai_image_reuse_days || "3");

  const todayMyt = mytDateOf(now);
  const campaign = await activeCampaign(db, todayMyt);

  // A campaign can override how many posts go out per day (次数).
  const slots = parseTimes(campaign?.post_times_local || settings.post_times_local || settings.post_time_local);

  // Find the next slot that hasn't been generated yet. Each slot gets its own
  // idempotency key, so N times a day means N guarded posts rather than one.
  let mytDate = null;
  let slotTime = null;
  let target = null;
  let idempotencyKey = null;

  if (force) {
    mytDate = todayMyt;
    slotTime = slots[0];
    target = mytLocalTimeToUtcIso(mytDate, slotTime);
    if (new Date(target) <= now) {
      mytDate = mytDateOf(new Date(now.getTime() + 86400000));
      target = mytLocalTimeToUtcIso(mytDate, slotTime);
    }
    idempotencyKey = `${mytDate}:ai:manual-${crypto.randomUUID().slice(0, 8)}`;
  } else {
    // Look at today then tomorrow, taking the first unfilled future slot.
    outer: for (const dayOffset of [0, 1]) {
      const day = mytDateOf(new Date(now.getTime() + dayOffset * 86400000));
      for (const time of slots) {
        const when = mytLocalTimeToUtcIso(day, time);
        if (new Date(when) <= now) continue; // slot already passed
        const key = `${day}:${time}:ai:auto`;
        const taken = await db.prepare("SELECT 1 FROM posts WHERE idempotency_key = ?").bind(key).first();
        if (taken) continue;
        mytDate = day;
        slotTime = time;
        target = when;
        idempotencyKey = key;
        break outer;
      }
    }
    if (!idempotencyKey) {
      await logRun(db, {
        run_type: "generate",
        status: "noop",
        step: "ai",
        message: `All ${slots.length} slot(s) already generated through tomorrow`,
      });
      return { status: "noop", reason: "all slots filled" };
    }
  }

  // The scheduler resolves the folder once per tick and passes it in, so
  // rotation advances even when AI generation is switched off. `undefined`
  // means "nobody resolved it" (the manual /api/generate path); an explicit
  // null means "resolved, and nothing is enrolled".
  const folder = providedFolder !== undefined ? providedFolder : await resolveActiveFolder(env, settings, now);

  // Voice is per-folder so each batch can sound like itself; the global one in
  // AI Hub is the fallback for folders that don't define their own.
  const brandVoice = (folder?.brand_voice || "").trim() || settings.brand_voice_prompt || "";
  if (!brandVoice.trim()) {
    const message = folder
      ? `No brand voice for folder "${folder.name}" and no default set — add one in AI Hub`
      : "Brand voice not set yet — add it in AI Hub to enable AI generation";
    if (!force) {
      await logRun(db, { run_type: "generate", status: "noop", step: "ai", message });
      return { status: "noop", reason: message };
    }
    return { status: "error", reason: message };
  }
  if (!env.DEEPSEEK_API_KEY) {
    const message = "DEEPSEEK_API_KEY not set — AI generation is off until it is";
    if (!force) {
      await logRun(db, { run_type: "generate", status: "noop", step: "ai", message });
      return { status: "noop", reason: message };
    }
    return { status: "error", reason: message };
  }

  const nowIso = now.toISOString();

  // Exclusive rotation: photos come only from the folder resolved above.
  const photos = await pickProductPhotos(env, 2, folder?.id ?? null);

  // A live campaign leans the copy toward its occasion for its window only.
  const extraInstruction = campaign?.occasion
    ? `这次是「${campaign.name}」期间的帖子。围绕这个场合来写：${campaign.occasion}。不要重复以往用过的角度。`
    : "";

  let copy;
  try {
    copy = await generateCopy(env, {
      brandVoice,
      model: settings.ai_model || "deepseek-v4-flash",
      photoCaptions: photos.map((p) => p.caption).filter(Boolean),
      extraInstruction,
    });
  } catch (err) {
    const message = `ALERT: copy generation failed: ${String(err?.message || err)}`;
    await logRun(db, { run_type: "generate", status: "error", step: "ai_copy", message, api_provider: "deepseek" });
    return { status: "error", reason: message };
  }

  // Images are NEVER generated here — only the operator-approved one is used.
  // Staleness is flagged by checkImageDue in the scheduler tick, so a post
  // simply keeps last week's image until a new prompt is approved.
  const aiImage = await currentAiImage(env, folder?.id ?? null);
  if (aiImage) {
    await db.prepare("UPDATE ai_images SET times_used = times_used + 1 WHERE id = ?").bind(aiImage.id).run();
  } else if (folder) {
    // Previously silent: if every image for this folder had been removed (or
    // none was ever approved), posts went out with only the 2 product photos
    // and nothing said why. This is the one place that would otherwise stay
    // quiet — surface it in Activity every time it happens, not just once.
    await logRun(db, {
      run_type: "generate",
      status: "noop",
      step: "ai_image",
      message: `No active AI image for folder "${folder.name}" — this post will publish with only the ${photos.length} product photo(s). Approve a prompt in Photos to fix future posts.`,
    });
  }

  const autoApproveAt = new Date(now.getTime() + autoApproveHours * 60 * 60 * 1000).toISOString();

  let postId;
  try {
    const res = await db
      .prepare(
        `INSERT INTO posts (content_type, headline, subtext, caption, hashtags, image_prompt,
                             scheduled_for, auto_approve_at, status, idempotency_key)
         VALUES ('promo', ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?)`
      )
      .bind(copy.headline, copy.subtext, copy.caption, copy.hashtags, copy.image_prompt, target, autoApproveAt, idempotencyKey)
      .run();
    postId = res.meta.last_row_id;
  } catch (err) {
    await logRun(db, { run_type: "generate", status: "noop", step: "ai", message: `Race on ${idempotencyKey}: ${String(err?.message || err)}` });
    return { status: "noop", reason: "concurrent generation" };
  }

  // Position 0 is the atmosphere image, 1..n the real product photos.
  let position = 0;
  if (aiImage) {
    await db
      .prepare("INSERT INTO post_media (post_id, r2_key, kind, position) VALUES (?, ?, 'ai', ?)")
      .bind(postId, aiImage.r2_key, position++)
      .run();
  }
  for (const photo of photos) {
    await db
      .prepare("INSERT INTO post_media (post_id, r2_key, kind, position, source_photo_id) VALUES (?, ?, 'product', ?, ?)")
      .bind(postId, photo.r2_key, position++, photo.id)
      .run();
  }
  await markPhotosUsed(env, photos.map((p) => p.id), nowIso);

  const imageNote = aiImage ? "approved AI image" : "no AI image yet";
  const context = [
    folder ? `folder "${folder.name}"` : "no folder",
    campaign ? `campaign "${campaign.name}"` : null,
  ]
    .filter(Boolean)
    .join(", ");
  await logRun(db, {
    run_type: "generate",
    status: "ok",
    step: "ai",
    post_id: postId,
    message: `Generated post #${postId} "${copy.headline}" for ${mytDate} ${slotTime} — ${context} (${imageNote}, ${photos.length} product photo(s))`,
    api_provider: "deepseek",
  });

  if (photos.length < 2) {
    await logRun(db, {
      run_type: "generate",
      status: "noop",
      step: "ai",
      post_id: postId,
      message: folder
        ? `Folder "${folder.name}" only has ${photos.length} usable photo(s) — add more so posts don't repeat the same pair`
        : `Only ${photos.length} product photo(s) available — add more to the photo library`,
    });
  }

  return { status: "ok", post_id: postId, headline: copy.headline, folder: folder?.name ?? null, slot: slotTime };
}
