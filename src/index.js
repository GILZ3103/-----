import { Hono } from "hono";
import { issueToken, verifyToken, getCookie, getSessionEpoch, bumpSessionEpoch } from "./auth.js";
import { publishToFacebook, checkFacebookStatus, FacebookError } from "./facebook.js";
import { runScheduledTick, buildPublishPayload } from "./scheduler.js";
import { generateFromTemplates, resolveActiveFolder } from "./generator.js";
import { generateFromPrompt, saveAiImage } from "./imagegen.js";
import { draftArtDirection } from "./artdirection.js";
import { captionPhoto } from "./vision.js";
import { verifyWebhookChallenge, verifySignature, parseInboundMessages } from "./whatsapp.js";
import { handleInboundMessage } from "./enquiry.js";
import { mytDateOf, loadSettings, logRun } from "./util.js";

const app = new Hono();

const SESSION_COOKIE = "session";

// ------------------------------------------------------------------
// Auth
// ------------------------------------------------------------------

app.post("/api/login", async (c) => {
  const { password } = await c.req.json().catch(() => ({}));
  if (!c.env.ADMIN_PASSWORD || !c.env.SESSION_SECRET) {
    return c.json({ error: "Server is not configured (ADMIN_PASSWORD / SESSION_SECRET missing)" }, 500);
  }
  if (typeof password !== "string" || password.length === 0 || password !== c.env.ADMIN_PASSWORD) {
    return c.json({ error: "Invalid password" }, 401);
  }
  const epoch = await getSessionEpoch(c.env.DB);
  const token = await issueToken(c.env.SESSION_SECRET, epoch);
  c.header(
    "Set-Cookie",
    // Max-Age matches TOKEN_TTL_MS in auth.js (1 year) so the cookie doesn't
    // expire out from under a still-valid token.
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`
  );
  return c.json({ ok: true });
});

app.post("/api/logout", async (c) => {
  // Bumping the epoch invalidates this token (and any other live session)
  // server-side — clearing the cookie alone would leave the old token
  // valid until its natural expiry if it had leaked or been copied.
  await bumpSessionEpoch(c.env.DB);
  c.header("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
  return c.json({ ok: true });
});

app.get("/api/session", async (c) => {
  const token = getCookie(c.req.raw, SESSION_COOKIE);
  const epoch = await getSessionEpoch(c.env.DB);
  const ok = c.env.SESSION_SECRET ? await verifyToken(c.env.SESSION_SECRET, token, epoch) : false;
  return c.json({ authenticated: ok });
});

// Routes that must work without a session cookie.
//
// Deliberately an exact-match Set rather than a prefix like /api/public/*: a
// wildcard silently exposes anything a future edit happens to mount beneath
// it, whereas adding a path here is a visible, reviewable decision. The
// WhatsApp webhook is unauthenticated by necessity (Meta calls it) but is not
// unprotected — it verifies X-Hub-Signature-256 before trusting a single byte.
const PUBLIC_PATHS = new Set([
  "/api/login",
  "/api/session",
  "/api/health",
  "/api/whatsapp/webhook",
]);

// Everything else under /api/* must be authenticated.
app.use("/api/*", async (c, next) => {
  if (PUBLIC_PATHS.has(c.req.path)) return next();
  const token = getCookie(c.req.raw, SESSION_COOKIE);
  const epoch = await getSessionEpoch(c.env.DB);
  const ok = c.env.SESSION_SECRET ? await verifyToken(c.env.SESSION_SECRET, token, epoch) : false;
  if (!ok) return c.json({ error: "Not authenticated" }, 401);
  return next();
});

// ------------------------------------------------------------------
// Health (used for backend-up checks)
// ------------------------------------------------------------------

app.get("/api/health", (c) => c.json({ ok: true, time: new Date().toISOString() }));

app.get("/api/facebook/status", async (c) => {
  return c.json(await checkFacebookStatus(c.env));
});

// ------------------------------------------------------------------
// Posts CRUD
// ------------------------------------------------------------------

const CONTENT_TYPES = ["promo", "tip", "seasonal", "testimonial", "evergreen"];

const EDITABLE_FIELDS = [
  "product_id",
  "template_id",
  "content_type",
  "season_tag",
  "headline",
  "subtext",
  "cta",
  "caption",
  "hashtags",
  "image_prompt",
  "scheduled_for",
];

app.get("/api/posts", async (c) => {
  const status = c.req.query("status");
  const stmt = status
    ? c.env.DB.prepare("SELECT * FROM posts WHERE status = ? ORDER BY scheduled_for DESC").bind(status)
    : c.env.DB.prepare("SELECT * FROM posts ORDER BY scheduled_for DESC");
  const { results } = await stmt.all();
  if (results.length === 0) return c.json(results);

  // Attach media in ONE query rather than letting the dashboard fire a request
  // per post (it used to do N+1).
  const ids = results.map((p) => p.id);
  const { results: media } = await c.env.DB.prepare(
    `SELECT post_id, r2_key, kind, position FROM post_media
      WHERE post_id IN (${ids.map(() => "?").join(",")})
      ORDER BY post_id, position`
  )
    .bind(...ids)
    .all();

  const byPost = new Map();
  for (const m of media) {
    if (!byPost.has(m.post_id)) byPost.set(m.post_id, []);
    byPost.get(m.post_id).push(m);
  }
  return c.json(results.map((p) => ({ ...p, media: byPost.get(p.id) || [] })));
});

app.get("/api/posts/:id", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(row);
});

app.post("/api/posts", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  if (!body.headline || typeof body.headline !== "string") {
    return c.json({ error: "headline is required" }, 400);
  }
  if (body.content_type && !CONTENT_TYPES.includes(body.content_type)) {
    return c.json({ error: `content_type must be one of: ${CONTENT_TYPES.join(", ")}` }, 400);
  }
  let scheduledFor = new Date().toISOString();
  if (body.scheduled_for) {
    const parsed = new Date(body.scheduled_for);
    if (isNaN(parsed.getTime())) return c.json({ error: "scheduled_for is not a valid date" }, 400);
    scheduledFor = parsed.toISOString();
  }
  const idempotencyKey = `${mytDateOf(new Date(scheduledFor))}:${body.content_type || "promo"}:manual-${crypto.randomUUID().slice(0, 8)}`;

  const result = await c.env.DB.prepare(
    `INSERT INTO posts (product_id, template_id, content_type, season_tag, headline, subtext, cta,
                         caption, hashtags, image_prompt, scheduled_for, status, idempotency_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`
  )
    .bind(
      body.product_id ?? null,
      body.template_id ?? null,
      body.content_type ?? "promo",
      body.season_tag ?? null,
      body.headline,
      body.subtext ?? null,
      body.cta ?? null,
      body.caption ?? null,
      body.hashtags ?? null,
      body.image_prompt ?? null,
      scheduledFor,
      idempotencyKey
    )
    .run();

  const id = result.meta.last_row_id;
  const row = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  return c.json(row, 201);
});

app.put("/api/posts/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  if (!existing) return c.json({ error: "Not found" }, 404);
  if (existing.fb_post_id) {
    return c.json({ error: "Already posted to Facebook; cannot edit" }, 409);
  }

  const body = await c.req.json().catch(() => ({}));
  if (body.content_type && !CONTENT_TYPES.includes(body.content_type)) {
    return c.json({ error: `content_type must be one of: ${CONTENT_TYPES.join(", ")}` }, 400);
  }
  if (body.scheduled_for) {
    const parsed = new Date(body.scheduled_for);
    if (isNaN(parsed.getTime())) return c.json({ error: "scheduled_for is not a valid date" }, 400);
    body.scheduled_for = parsed.toISOString();
  }
  const updates = [];
  const values = [];
  for (const field of EDITABLE_FIELDS) {
    if (field in body) {
      updates.push(`${field} = ?`);
      values.push(body[field]);
    }
  }
  if (body.status && ["draft", "pending_review", "approved", "rejected"].includes(body.status)) {
    updates.push("status = ?");
    values.push(body.status);
  }
  if (updates.length === 0) return c.json({ error: "No editable fields provided" }, 400);

  updates.push("updated_at = CURRENT_TIMESTAMP");
  values.push(id);
  await c.env.DB.prepare(`UPDATE posts SET ${updates.join(", ")} WHERE id = ?`)
    .bind(...values)
    .run();

  const row = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  return c.json(row);
});

app.delete("/api/posts/:id", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  if (!existing) return c.json({ error: "Not found" }, 404);
  if (existing.fb_post_id) {
    return c.json({ error: "Already posted to Facebook; cannot delete" }, 409);
  }
  if (existing.image_url) {
    await c.env.IMAGES.delete(existing.image_url).catch(() => {});
  }

  // Three tables reference posts(id) with no cascade — run_log, post_media and
  // group_posts. Missing any of them makes the delete fail on a foreign-key
  // constraint, which is why generated (and therefore rejected) posts couldn't
  // be removed: they always have post_media rows.
  await c.env.DB.prepare("DELETE FROM group_posts WHERE post_id = ?").bind(id).run();
  await c.env.DB.prepare("DELETE FROM post_media WHERE post_id = ?").bind(id).run();
  await c.env.DB.prepare("DELETE FROM run_log WHERE post_id = ?").bind(id).run();
  await c.env.DB.prepare("DELETE FROM posts WHERE id = ?").bind(id).run();
  return c.json({ ok: true });
});

// Puts a rejected post back into the queue so it can be edited and sent.
// Without this, rejecting was a dead end — the copy was stuck and unusable.
app.post("/api/posts/:id/reopen", async (c) => {
  const id = c.req.param("id");
  const post = await c.env.DB.prepare("SELECT status, fb_post_id FROM posts WHERE id = ?").bind(id).first();
  if (!post) return c.json({ error: "Not found" }, 404);
  if (post.fb_post_id) return c.json({ error: "Already published" }, 409);
  if (!["rejected", "failed"].includes(post.status)) {
    return c.json({ error: `Only rejected or failed posts can be reopened (this one is ${post.status})` }, 409);
  }

  await c.env.DB.prepare(
    `UPDATE posts
        SET status = 'pending_review', rejected_reason = NULL, last_error = NULL,
            attempts = 0, auto_approve_at = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`
  )
    .bind(id)
    .run();

  const row = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  return c.json(row);
});

// ------------------------------------------------------------------
// Image upload / retrieval (stored in R2, served back through the Worker
// so no public R2 bucket/domain needs to be configured for the MVP)
// ------------------------------------------------------------------

app.post("/api/posts/:id/image", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  if (!existing) return c.json({ error: "Not found" }, 404);
  if (existing.fb_post_id) {
    return c.json({ error: "Already posted to Facebook; cannot change image" }, 409);
  }

  const form = await c.req.formData().catch(() => null);
  const file = form?.get("image");
  if (!file || typeof file === "string") {
    return c.json({ error: "Missing 'image' file in form data" }, 400);
  }
  if (!file.type?.startsWith("image/")) {
    return c.json({ error: "File must be an image" }, 400);
  }
  const MAX_BYTES = 8 * 1024 * 1024;
  if (file.size > MAX_BYTES) {
    return c.json({ error: "Image too large (max 8MB)" }, 400);
  }

  const ext = (file.type.split("/")[1] || "jpg").replace(/[^a-z0-9]/gi, "");
  const key = `posts/${id}-${Date.now()}.${ext}`;
  const bytes = await file.arrayBuffer();
  await c.env.IMAGES.put(key, bytes, { httpMetadata: { contentType: file.type } });

  if (existing.image_url) {
    await c.env.IMAGES.delete(existing.image_url).catch(() => {});
  }

  await c.env.DB.prepare(
    "UPDATE posts SET image_url = ?, image_generated_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  )
    .bind(key, id)
    .run();

  return c.json({ ok: true, key, url: `/api/images/${encodeURIComponent(key)}` });
});

app.get("/api/images/:key{.+}", async (c) => {
  const key = c.req.param("key");
  const obj = await c.env.IMAGES.get(key);
  if (!obj) return c.json({ error: "Not found" }, 404);
  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType || "application/octet-stream",
      "Cache-Control": "private, max-age=3600",
    },
  });
});

// ------------------------------------------------------------------
// Approval
// ------------------------------------------------------------------

app.post("/api/posts/:id/approve", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  if (!existing) return c.json({ error: "Not found" }, 404);
  if (!["pending_review", "draft"].includes(existing.status)) {
    return c.json({ error: `Cannot approve a post in status '${existing.status}'` }, 409);
  }
  await c.env.DB.prepare(
    "UPDATE posts SET status = 'approved', approved_by = 'manual', approved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  )
    .bind(id)
    .run();
  const row = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  return c.json(row);
});

app.post("/api/posts/:id/reject", async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  if (!existing) return c.json({ error: "Not found" }, 404);
  if (!["pending_review", "draft", "approved"].includes(existing.status)) {
    return c.json({ error: `Cannot reject a post in status '${existing.status}'` }, 409);
  }
  const { reason } = await c.req.json().catch(() => ({}));
  await c.env.DB.prepare(
    "UPDATE posts SET status = 'rejected', rejected_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  )
    .bind(reason || null, id)
    .run();
  const row = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  return c.json(row);
});

// ------------------------------------------------------------------
// Publish to Facebook
// ------------------------------------------------------------------

app.post("/api/posts/:id/publish", async (c) => {
  const id = c.req.param("id");
  const { force } = await c.req.json().catch(() => ({}));
  const post = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
  if (!post) return c.json({ error: "Not found" }, 404);

  // A row with fb_post_id set is NEVER published again (schema.sql rule).
  if (post.fb_post_id) {
    return c.json({ error: "This post was already published to Facebook", fb_post_id: post.fb_post_id }, 409);
  }
  if (post.status === "posting") {
    return c.json({ error: "A publish is already in progress for this post" }, 409);
  }
  if (post.status === "rejected") {
    return c.json({ error: "This post was rejected; cannot publish" }, 409);
  }
  // Manual "post now" is explicit human intent, so it bypasses the
  // publishing_enabled kill switch — it does not bypass the approval gate
  // unless the caller explicitly opts in with force.
  if (post.status !== "approved" && !force) {
    return c.json({ error: `Post is not approved (status='${post.status}'). Approve it first, or pass {force:true}.` }, 409);
  }

  // Atomic claim, mirroring the scheduler, so a manual click and a cron tick
  // can never both publish the same row.
  const claim = await c.env.DB.prepare(
    "UPDATE posts SET status = 'posting', attempts = attempts + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?"
  )
    .bind(id, post.status)
    .run();
  if (claim.meta.changes !== 1) {
    return c.json({ error: "A publish is already in progress for this post" }, 409);
  }

  const startedAt = Date.now();
  try {
    const payload = await buildPublishPayload(c.env, post);
    const fbId = await publishToFacebook(c.env, payload);

    await c.env.DB.prepare(
      "UPDATE posts SET status = 'posted', fb_post_id = ?, posted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    )
      .bind(fbId, id)
      .run();

    await c.env.DB.prepare(
      `INSERT INTO run_log (run_type, post_id, status, step, message, api_provider, duration_ms)
       VALUES ('publish', ?, 'ok', 'publish', ?, 'facebook', ?)`
    )
      .bind(id, `Published as ${fbId}`, Date.now() - startedAt)
      .run();

    const updated = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first();
    return c.json(updated);
  } catch (err) {
    const message = err instanceof FacebookError ? err.message : String(err?.message || err);

    await c.env.DB.prepare(
      "UPDATE posts SET status = 'failed', last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    )
      .bind(message, id)
      .run();

    await c.env.DB.prepare(
      `INSERT INTO run_log (run_type, post_id, status, step, message, api_provider, duration_ms)
       VALUES ('publish', ?, 'error', 'publish', ?, 'facebook', ?)`
    )
      .bind(id, message, Date.now() - startedAt)
      .run();

    return c.json({ error: message }, 502);
  }
});

// ------------------------------------------------------------------
// Run log (for the "why didn't it post" view)
// ------------------------------------------------------------------

app.get("/api/run-log", async (c) => {
  const postId = c.req.query("post_id");
  const stmt = postId
    ? c.env.DB.prepare("SELECT * FROM run_log WHERE post_id = ? ORDER BY created_at DESC LIMIT 50").bind(postId)
    : c.env.DB.prepare("SELECT * FROM run_log ORDER BY created_at DESC LIMIT 50");
  const { results } = await stmt.all();
  return c.json(results);
});

// ------------------------------------------------------------------
// Dashboard — the landing view's counts
// ------------------------------------------------------------------

app.get("/api/dashboard", async (c) => {
  const db = c.env.DB;
  const nowIso = new Date().toISOString();
  const settings = await loadSettings(db);
  const todayMyt = mytDateOf(new Date());

  const counts = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM posts WHERE status = 'pending_review')                              AS pending_review,
         (SELECT COUNT(*) FROM posts WHERE status = 'approved' AND fb_post_id IS NULL)             AS approved_waiting,
         (SELECT COUNT(*) FROM posts WHERE status = 'approved' AND fb_post_id IS NULL
                                       AND scheduled_for <= ?)                                     AS due_now,
         (SELECT COUNT(*) FROM posts WHERE status = 'failed')                                      AS failed,
         (SELECT COUNT(*) FROM group_posts gp JOIN fb_groups g ON g.id = gp.group_id
                                    WHERE gp.status = 'queued' AND g.is_active = 1
                                      AND date(gp.created_at, '+8 hours') = ?)                     AS group_queue_today,
         (SELECT COUNT(*) FROM group_posts gp JOIN fb_groups g ON g.id = gp.group_id
                                    WHERE gp.status = 'queued' AND g.is_active = 1
                                      AND date(gp.created_at, '+8 hours') < ?)                      AS group_queue_overdue,
         (SELECT COUNT(*) FROM product_photos WHERE is_active = 1)                                 AS photos,
         (SELECT COUNT(*) FROM photo_folders WHERE is_enrolled = 1)                                AS folders_enrolled,
         (SELECT COUNT(*) FROM photo_folders WHERE image_due_since IS NOT NULL)                    AS prompts_due`
    )
    .bind(nowIso, todayMyt, todayMyt)
    .first();

  // Show the folder that IS active, or — before the first tick has run — the
  // one that will be. Without the fallback, ticking a folder leaves the
  // dashboard saying "none in rotation" for up to five minutes.
  let folder = settings.active_folder_id
    ? await db
        .prepare("SELECT id, name FROM photo_folders WHERE id = ? AND is_enrolled = 1")
        .bind(settings.active_folder_id)
        .first()
    : null;

  let pending = false;
  if (!folder) {
    folder = await db
      .prepare("SELECT id, name FROM photo_folders WHERE is_enrolled = 1 ORDER BY sort_order, id LIMIT 1")
      .first();
    pending = Boolean(folder);
  }

  const rotationDays = Number(settings.folder_rotation_days || "14");
  let daysUntilRotation = null;
  if (folder && !pending && settings.active_folder_since) {
    const elapsed = (Date.now() - new Date(settings.active_folder_since).getTime()) / 86400000;
    daysUntilRotation = Math.max(0, Math.ceil(rotationDays - elapsed));
  }

  const anyFolderVoice = await db
    .prepare(`SELECT 1 FROM photo_folders WHERE brand_voice IS NOT NULL AND TRIM(brand_voice) <> '' LIMIT 1`)
    .first();

  const campaign = await db
    .prepare(
      "SELECT id, name, occasion, ends_on FROM campaigns WHERE is_active = 1 AND starts_on <= ? AND ends_on >= ? ORDER BY starts_on DESC LIMIT 1"
    )
    .bind(todayMyt, todayMyt)
    .first();

  return c.json({
    ...counts,
    active_folder: folder,
    folder_pending: pending,
    days_until_rotation: daysUntilRotation,
    active_campaign: campaign,
    // Drives the setup prompts on the landing view.
    setup: {
      brand_voice: Boolean((settings.brand_voice_prompt || "").trim()) || Boolean(anyFolderVoice),
      folders: counts.folders_enrolled > 0,
      photos: counts.photos > 0,
    },
  });
});

// ------------------------------------------------------------------
// Photo folders — the rotation unit
// ------------------------------------------------------------------

app.get("/api/folders", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT f.*,
            (SELECT COUNT(*) FROM product_photos p WHERE p.folder_id = f.id AND p.is_active = 1) AS photo_count,
            (f.image_due_since IS NOT NULL) AS prompt_due
       FROM photo_folders f
      ORDER BY f.sort_order, f.id`
  ).all();
  const settings = await loadSettings(c.env.DB);
  const activeId = settings.active_folder_id ? Number(settings.active_folder_id) : null;
  return c.json(results.map((f) => ({ ...f, is_rotation_active: f.id === activeId })));
});

app.post("/api/folders", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  if (!body.name || typeof body.name !== "string") return c.json({ error: "name is required" }, 400);
  const next = await c.env.DB.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS pos FROM photo_folders").first();
  const res = await c.env.DB.prepare(
    "INSERT INTO photo_folders (name, description, is_enrolled, sort_order, brand_voice) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(body.name.trim(), body.description ?? null, body.is_enrolled ? 1 : 0, next.pos, body.brand_voice ?? null)
    .run();
  const row = await c.env.DB.prepare("SELECT * FROM photo_folders WHERE id = ?").bind(res.meta.last_row_id).first();
  return c.json(row, 201);
});

const FOLDER_FIELDS = ["name", "description", "is_enrolled", "sort_order", "brand_voice"];

app.put("/api/folders/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const entries = Object.entries(body).filter(([k]) => FOLDER_FIELDS.includes(k));
  if (entries.length === 0) return c.json({ error: "No editable fields provided" }, 400);
  await c.env.DB.prepare(`UPDATE photo_folders SET ${entries.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ?`)
    .bind(...entries.map(([, v]) => (typeof v === "boolean" ? (v ? 1 : 0) : v)), id)
    .run();
  const row = await c.env.DB.prepare("SELECT * FROM photo_folders WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(row);
});

app.delete("/api/folders/:id", async (c) => {
  const id = c.req.param("id");
  const inUse = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM product_photos WHERE folder_id = ? AND is_active = 1"
  )
    .bind(id)
    .first();
  if (inUse.n > 0) {
    return c.json({ error: `Folder still holds ${inUse.n} photo(s). Move or remove them first.` }, 409);
  }
  const res = await c.env.DB.prepare("DELETE FROM photo_folders WHERE id = ?").bind(id).run();
  if (res.meta.changes === 0) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true });
});

app.get("/api/folders/:id/photos", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM product_photos WHERE folder_id = ? AND is_active = 1 ORDER BY last_used_at ASC, id DESC"
  )
    .bind(c.req.param("id"))
    .all();
  return c.json(results);
});

// ------------------------------------------------------------------
// Campaigns — occasion + date window + posts-per-day (次数)
// ------------------------------------------------------------------

const CAMPAIGN_FIELDS = ["name", "occasion", "starts_on", "ends_on", "post_times_local", "is_active"];

app.get("/api/campaigns", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM campaigns ORDER BY starts_on DESC").all();
  return c.json(results);
});

app.post("/api/campaigns", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  for (const f of ["name", "starts_on", "ends_on"]) {
    if (!body[f]) return c.json({ error: `${f} is required` }, 400);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.starts_on) || !/^\d{4}-\d{2}-\d{2}$/.test(body.ends_on)) {
    return c.json({ error: "Dates must be YYYY-MM-DD" }, 400);
  }
  if (body.ends_on < body.starts_on) return c.json({ error: "End date is before the start date" }, 400);

  const res = await c.env.DB.prepare(
    "INSERT INTO campaigns (name, occasion, starts_on, ends_on, post_times_local) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(body.name.trim(), body.occasion ?? null, body.starts_on, body.ends_on, body.post_times_local || null)
    .run();
  const row = await c.env.DB.prepare("SELECT * FROM campaigns WHERE id = ?").bind(res.meta.last_row_id).first();
  return c.json(row, 201);
});

app.put("/api/campaigns/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const entries = Object.entries(body).filter(([k]) => CAMPAIGN_FIELDS.includes(k));
  if (entries.length === 0) return c.json({ error: "No editable fields provided" }, 400);
  await c.env.DB.prepare(`UPDATE campaigns SET ${entries.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ?`)
    .bind(...entries.map(([, v]) => (typeof v === "boolean" ? (v ? 1 : 0) : v)), id)
    .run();
  const row = await c.env.DB.prepare("SELECT * FROM campaigns WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(row);
});

app.delete("/api/campaigns/:id", async (c) => {
  const res = await c.env.DB.prepare("DELETE FROM campaigns WHERE id = ?").bind(c.req.param("id")).run();
  if (res.meta.changes === 0) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------
// AI posters — generated atmosphere images (previously had no API at all)
// ------------------------------------------------------------------

app.get("/api/ai-posters", async (c) => {
  const folderId = c.req.query("folder_id");
  const stmt = folderId
    ? c.env.DB.prepare(
        `SELECT a.*, f.name AS folder_name FROM ai_images a
           LEFT JOIN photo_folders f ON f.id = a.folder_id
          WHERE a.is_active = 1 AND a.folder_id = ? ORDER BY a.created_at DESC LIMIT 60`
      ).bind(folderId)
    : c.env.DB.prepare(
        `SELECT a.*, f.name AS folder_name FROM ai_images a
           LEFT JOIN photo_folders f ON f.id = a.folder_id
          WHERE a.is_active = 1 ORDER BY a.created_at DESC LIMIT 60`
      );
  const { results } = await stmt.all();
  return c.json(results);
});

// ------------------------------------------------------------------
// Image prompt review — nothing is generated without going through here
// ------------------------------------------------------------------

app.get("/api/folders/:id/prompt", async (c) => {
  const folder = await c.env.DB.prepare(
    "SELECT id, name, description, brand_voice, art_direction, image_due_since FROM photo_folders WHERE id = ?"
  )
    .bind(c.req.param("id"))
    .first();
  if (!folder) return c.json({ error: "Not found" }, 404);

  const settings = await loadSettings(c.env.DB);
  const current = await c.env.DB.prepare(
    "SELECT r2_key, provider, model, art_direction, created_at FROM ai_images WHERE is_active = 1 AND folder_id = ? ORDER BY created_at DESC LIMIT 1"
  )
    .bind(folder.id)
    .first();

  // Whichever voice generation would actually use right now — the folder's
  // own if it has one, else the AI Hub default. Exposed so "Insert brand
  // voice" can put the real, effective text in the box, and so the UI can
  // tell the operator which one they're currently relying on.
  const ownVoice = (folder.brand_voice || "").trim();
  const defaultVoice = (settings.brand_voice_prompt || "").trim();

  return c.json({
    folder,
    current_image: current || null,
    engine: c.env.GEMINI_API_KEY
      ? `${settings.image_model || "gemini-3-pro-image-preview"} @ ${(settings.image_resolution || "2k").toUpperCase()}`
      : "Workers AI flux-1-schnell (GEMINI_API_KEY not set)",
    reuse_days: Number(settings.ai_image_reuse_days || "7"),
    effective_voice: ownVoice || defaultVoice,
    voice_source: ownVoice ? "folder" : defaultVoice ? "default" : "none",
  });
});

// Saves the operator's prompt. Stored exactly as typed.
app.put("/api/folders/:id/prompt", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.art_direction !== "string") return c.json({ error: "art_direction is required" }, 400);
  const res = await c.env.DB.prepare("UPDATE photo_folders SET art_direction = ? WHERE id = ?")
    .bind(body.art_direction, c.req.param("id"))
    .run();
  if (res.meta.changes === 0) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true });
});

// Fills the box with a fresh draft from the brand voice. Never auto-applied —
// it comes back for the operator to edit.
app.post("/api/folders/:id/prompt/redraft", async (c) => {
  const folder = await c.env.DB.prepare(
    "SELECT id, name, description, brand_voice FROM photo_folders WHERE id = ?"
  )
    .bind(c.req.param("id"))
    .first();
  if (!folder) return c.json({ error: "Not found" }, 404);

  const settings = await loadSettings(c.env.DB);
  const voice = (folder.brand_voice || "").trim() || settings.brand_voice_prompt || "";
  try {
    const prompt = await draftArtDirection(c.env, { brandVoice: voice, folder, rulebook: settings.image_rulebook });
    return c.json({ art_direction: prompt });
  } catch (err) {
    return c.json({ error: String(err?.message || err) }, 502);
  }
});

// The ONLY path that produces an image. Runs the supplied prompt verbatim.
app.post("/api/folders/:id/generate-image", async (c) => {
  const id = c.req.param("id");
  const folder = await c.env.DB.prepare("SELECT id, name FROM photo_folders WHERE id = ?").bind(id).first();
  if (!folder) return c.json({ error: "Not found" }, 404);

  const body = await c.req.json().catch(() => ({}));
  const prompt = typeof body.art_direction === "string" ? body.art_direction : null;
  if (!prompt || !prompt.trim()) return c.json({ error: "Write a prompt before generating" }, 400);

  const settings = await loadSettings(c.env.DB);
  try {
    // Persist what was approved before spending on it, so the record matches
    // even if generation then fails.
    await c.env.DB.prepare("UPDATE photo_folders SET art_direction = ? WHERE id = ?").bind(prompt, id).run();

    const generated = await generateFromPrompt(c.env, prompt, settings);
    await saveAiImage(c.env, Number(id), generated);

    await logRun(c.env.DB, {
      run_type: "generate",
      status: "ok",
      step: "image",
      message: `New image for "${folder.name}" via ${generated.provider}${generated.fallbackReason ? " (Gemini fell back: " + generated.fallbackReason.slice(0, 80) + ")" : ""}`,
      api_provider: generated.provider,
    });

    return c.json({ ok: true, r2_key: generated.r2_key, provider: generated.provider, fallback_reason: generated.fallbackReason }, 201);
  } catch (err) {
    return c.json({ error: String(err?.message || err) }, 502);
  }
});

app.delete("/api/ai-posters/:id", async (c) => {
  const res = await c.env.DB.prepare("UPDATE ai_images SET is_active = 0 WHERE id = ?").bind(c.req.param("id")).run();
  if (res.meta.changes === 0) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------
// Product photo library — real shoe photos the generator draws from
// ------------------------------------------------------------------

app.get("/api/photos", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM product_photos WHERE is_active = 1 ORDER BY last_used_at ASC, id DESC"
  ).all();
  return c.json(results);
});

// Accepts one or many `image` parts, so a whole folder can go up at once.
// Captions are per-photo and usually filled in afterwards from the grid.
app.post("/api/photos", async (c) => {
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: "Expected multipart/form-data" }, 400);

  const files = form.getAll("image").filter((f) => f && typeof f !== "string");
  if (files.length === 0) return c.json({ error: "At least one image file is required" }, 400);

  const sharedCaption = form.get("caption") || null;
  const sharedTags = form.get("tags") || null;
  const folderId = form.get("folder_id") ? Number(form.get("folder_id")) : null;
  const created = [];
  const failed = [];

  for (const file of files) {
    try {
      const ext = (file.type || "").includes("png") ? "png" : "jpg";
      const r2Key = `products/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
      await c.env.IMAGES.put(r2Key, await file.arrayBuffer(), {
        httpMetadata: { contentType: file.type || "image/jpeg" },
      });

      const caption = files.length === 1 ? sharedCaption : null;
      const res = await c.env.DB.prepare(
        "INSERT INTO product_photos (r2_key, caption, tags, folder_id) VALUES (?, ?, ?, ?)"
      )
        .bind(r2Key, caption, sharedTags, folderId)
        .run();
      const row = await c.env.DB.prepare("SELECT * FROM product_photos WHERE id = ?").bind(res.meta.last_row_id).first();
      created.push(row);
    } catch (err) {
      // One bad file shouldn't lose the whole batch — report it and keep going.
      failed.push({ name: file.name || "(unnamed)", error: String(err?.message || err) });
    }
  }

  if (created.length === 0) return c.json({ error: `All ${files.length} upload(s) failed`, failed }, 502);

  // Caption AFTER responding. Running the vision model inline made a 20-photo
  // upload 20 sequential model calls inside one request — slow enough to hit
  // the Worker's time limit and hang the UI. Captions land within a few
  // seconds and the grid picks them up on its next load.
  const toCaption = created.filter((r) => !r.caption).map((r) => ({ id: r.id, r2_key: r.r2_key }));
  if (toCaption.length > 0) {
    c.executionCtx.waitUntil(captionBatch(c.env, toCaption));
  }

  return c.json({ created, failed, captioning: toCaption.length }, 201);
});

// Sequential on purpose — parallel vision calls would spike the shared
// neuron budget. analyzed_at is the guard that stops a photo being re-analyzed.
async function captionBatch(env, photos) {
  for (const p of photos) {
    try {
      const caption = await captionPhoto(env, p.r2_key);
      if (!caption) continue;
      await env.DB.prepare(
        "UPDATE product_photos SET caption = ?, analyzed_at = ? WHERE id = ? AND (caption IS NULL OR caption = '')"
      )
        .bind(caption, new Date().toISOString(), p.id)
        .run();
    } catch (err) {
      console.error(`Background captioning failed for photo ${p.id}: ${String(err?.message || err)}`);
    }
  }
}

app.put("/api/photos/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const fields = ["caption", "tags", "is_active"].filter((k) => k in body);
  if (fields.length === 0) return c.json({ error: "No editable fields provided" }, 400);
  await c.env.DB.prepare(`UPDATE product_photos SET ${fields.map((f) => `${f} = ?`).join(", ")} WHERE id = ?`)
    .bind(...fields.map((f) => body[f]), id)
    .run();
  const row = await c.env.DB.prepare("SELECT * FROM product_photos WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(row);
});

app.delete("/api/photos/:id", async (c) => {
  // Soft delete — post_media rows reference these photos.
  const res = await c.env.DB.prepare("UPDATE product_photos SET is_active = 0 WHERE id = ?").bind(c.req.param("id")).run();
  if (res.meta.changes === 0) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true, deactivated: true });
});

// ------------------------------------------------------------------
// Post media — the 3 images attached to a generated post
// ------------------------------------------------------------------

app.get("/api/posts/:id/media", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM post_media WHERE post_id = ? ORDER BY position"
  )
    .bind(c.req.param("id"))
    .all();
  return c.json(results);
});

// Adds an extra image (or video thumbnail) during review.
app.post("/api/posts/:id/media", async (c) => {
  const postId = c.req.param("id");
  const post = await c.env.DB.prepare("SELECT id, fb_post_id FROM posts WHERE id = ?").bind(postId).first();
  if (!post) return c.json({ error: "Not found" }, 404);
  if (post.fb_post_id) return c.json({ error: "Already published — cannot change media" }, 409);

  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: "Expected multipart/form-data" }, 400);
  const file = form.get("image");
  if (!file || typeof file === "string") return c.json({ error: "image file is required" }, 400);

  const ext = (file.type || "").includes("png") ? "png" : "jpg";
  const r2Key = `posts/${postId}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
  await c.env.IMAGES.put(r2Key, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type || "image/jpeg" },
  });

  const next = await c.env.DB.prepare(
    "SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM post_media WHERE post_id = ?"
  )
    .bind(postId)
    .first();

  await c.env.DB.prepare("INSERT INTO post_media (post_id, r2_key, kind, position) VALUES (?, ?, 'manual', ?)")
    .bind(postId, r2Key, next.pos)
    .run();

  const { results } = await c.env.DB.prepare("SELECT * FROM post_media WHERE post_id = ? ORDER BY position").bind(postId).all();
  return c.json(results, 201);
});

app.delete("/api/posts/:postId/media/:mediaId", async (c) => {
  const { postId, mediaId } = c.req.param();
  const post = await c.env.DB.prepare("SELECT fb_post_id FROM posts WHERE id = ?").bind(postId).first();
  if (!post) return c.json({ error: "Not found" }, 404);
  if (post.fb_post_id) return c.json({ error: "Already published — cannot change media" }, 409);

  const res = await c.env.DB.prepare("DELETE FROM post_media WHERE id = ? AND post_id = ?").bind(mediaId, postId).run();
  if (res.meta.changes === 0) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------
// On-demand generation
// ------------------------------------------------------------------

app.post("/api/generate", async (c) => {
  const settings = await loadSettings(c.env.DB);
  const result = await generateFromTemplates(c.env, settings, new Date(), { force: true });
  if (result.status === "error") return c.json({ error: result.reason }, 502);
  return c.json(result);
});

// ------------------------------------------------------------------
// Facebook Groups — registry + manual posting queue
//
// Meta removed the Groups API in April 2024, so none of this publishes
// anything. It tracks *what to post where*, and a human does the paste.
// ------------------------------------------------------------------

const GROUP_FIELDS = ["name", "group_url", "member_count", "posting_notes", "cooldown_days", "is_active"];

app.get("/api/groups", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM fb_groups ORDER BY is_active DESC, member_count DESC, name"
  ).all();
  return c.json(results);
});

app.post("/api/groups", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  if (!body.name || typeof body.name !== "string") return c.json({ error: "name is required" }, 400);
  if (!body.group_url || typeof body.group_url !== "string") return c.json({ error: "group_url is required" }, 400);

  const res = await c.env.DB.prepare(
    `INSERT INTO fb_groups (name, group_url, member_count, posting_notes, cooldown_days)
     VALUES (?, ?, ?, ?, ?)`
  )
    .bind(
      body.name.trim(),
      body.group_url.trim(),
      body.member_count ?? null,
      body.posting_notes ?? null,
      body.cooldown_days ?? 7
    )
    .run();

  const row = await c.env.DB.prepare("SELECT * FROM fb_groups WHERE id = ?").bind(res.meta.last_row_id).first();
  return c.json(row, 201);
});

// Bulk import from pasted text.
//
// Meta removed the Groups API in April 2024, so there is no way to read a
// user's memberships programmatically. The workable alternative is to let them
// select-all/copy their Facebook groups page and paste the whole mess here —
// this pulls the group URLs out of whatever arrives. That's parsing text the
// operator pasted, not scraping Facebook.
// Dry run — parses without writing, so the preview and the import can never
// disagree about what will be created.
app.post("/api/groups/parse", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const found = parseGroupText(typeof body.text === "string" ? body.text : "");
  const { results: existing } = await c.env.DB.prepare("SELECT group_url FROM fb_groups").all();
  const known = new Set(existing.map((r) => normaliseGroupUrl(r.group_url)));
  return c.json({
    found: found.map((g) => ({ ...g, duplicate: known.has(normaliseGroupUrl(g.group_url)) })),
  });
});

app.post("/api/groups/bulk", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const text = typeof body.text === "string" ? body.text : "";
  if (!text.trim()) return c.json({ error: "Paste something first" }, 400);

  const parsed = parseGroupText(text);
  if (parsed.length === 0) {
    return c.json({ error: "No Facebook group links found. Each group needs a facebook.com/groups/... URL." }, 400);
  }

  const { results: existing } = await c.env.DB.prepare("SELECT group_url FROM fb_groups").all();
  const seen = new Set(existing.map((r) => normaliseGroupUrl(r.group_url)));

  const created = [];
  const skipped = [];
  for (const g of parsed) {
    const key = normaliseGroupUrl(g.group_url);
    if (seen.has(key)) {
      skipped.push({ ...g, reason: "already in your list" });
      continue;
    }
    seen.add(key);
    const res = await c.env.DB.prepare(
      "INSERT INTO fb_groups (name, group_url, cooldown_days) VALUES (?, ?, ?)"
    )
      .bind(g.name, g.group_url, Number(body.cooldown_days) || 7)
      .run();
    created.push({ id: res.meta.last_row_id, ...g });
  }

  return c.json({ created, skipped }, 201);
});

// Trailing slashes, query strings and www. shouldn't create duplicates.
function normaliseGroupUrl(url) {
  return String(url || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.|m\.|web\.)?/, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
}

// Pulls {name, group_url} pairs out of arbitrary pasted text. Handles a bare
// list of URLs, "Name — URL" lines, and a full page copy where the name sits on
// the line above the link.
export function parseGroupText(text) {
  const lines = String(text).split(/\r?\n/);
  // Scheme optional — people paste "facebook.com/groups/x" as often as the
  // full URL.
  const urlRe = /(?:https?:\/\/)?(?:www\.|m\.|web\.)?facebook\.com\/groups\/([A-Za-z0-9._-]+)/i;

  // Facebook page copies interleave the group name with metadata, often several
  // bits on one line ("2.3K members · Public group"). Testing whole lines missed
  // those, so strip known metadata tokens and see whether anything real is left.
  const META = [
    /\b[\d.,]+\s*[km]?\s*(?:members?|成员|位成员)\b/gi,
    /\b(?:public|private)\s+group\b/gi,
    /\b(?:joined|visible|anyone can find this group)\b/gi,
    /\b\d+\s*new\s*posts?\b/gi,
    /\b\d+\s*posts?\s*(?:a|per)\s*day\b/gi,
  ];

  const clean = (s) =>
    String(s || "")
      .replace(/[·•|–—-]+/g, " ")
      .replace(/[/\\]+$/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();

  // True when a line is only metadata / punctuation once the tokens are removed.
  const isNoise = (s) => {
    let rest = String(s || "");
    for (const re of META) rest = rest.replace(re, " ");
    return clean(rest).replace(/[^\p{L}\p{N}]/gu, "").length === 0;
  };

  const out = [];
  const seen = new Set();

  lines.forEach((line, i) => {
    const m = line.match(urlRe);
    if (!m) return;
    const group_url = m[0].startsWith("http") ? m[0] : `https://${m[0]}`;
    const key = normaliseGroupUrl(group_url);
    if (seen.has(key)) return;
    seen.add(key);

    // Name on the same line (URL stripped), else the nearest preceding line
    // that isn't a URL or a metadata row, else the URL slug.
    let sameLine = line.replace(urlRe, "");
    let name = isNoise(sameLine) ? "" : clean(sameLine);
    if (!name) {
      for (let j = i - 1; j >= 0 && j >= i - 4; j--) {
        if (urlRe.test(lines[j]) || isNoise(lines[j])) continue;
        const prev = clean(lines[j]);
        if (prev) { name = prev; break; }
      }
    }
    if (!name) name = clean(decodeURIComponent(m[1]).replace(/[._-]+/g, " "));
    out.push({ name: name.slice(0, 200), group_url });
  });

  return out;
}

app.put("/api/groups/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const entries = Object.entries(body).filter(([key]) => GROUP_FIELDS.includes(key));
  if (entries.length === 0) return c.json({ error: "No editable fields provided" }, 400);

  const setClause = entries.map(([key]) => `${key} = ?`).join(", ");
  const values = entries.map(([, value]) => value);
  await c.env.DB.prepare(`UPDATE fb_groups SET ${setClause} WHERE id = ?`)
    .bind(...values, id)
    .run();

  const row = await c.env.DB.prepare("SELECT * FROM fb_groups WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "Not found" }, 404);
  return c.json(row);
});

app.delete("/api/groups/:id", async (c) => {
  const id = c.req.param("id");
  // Soft delete: queued history references this row, and deactivating is
  // reversible where a hard delete would orphan group_posts.
  const res = await c.env.DB.prepare("UPDATE fb_groups SET is_active = 0 WHERE id = ?").bind(id).run();
  if (res.meta.changes === 0) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true, deactivated: true });
});

// Everything needed to post, in one payload. `overdue` marks a row whose
// queue day (MYT) has already passed without being marked posted — the
// Dashboard buckets those into a separate "uncompleted" section rather than
// letting them silently blend into today's list.
app.get("/api/group-queue", async (c) => {
  const todayMyt = mytDateOf(new Date());
  const { results } = await c.env.DB.prepare(
    `SELECT gp.id, gp.post_id, gp.group_id, gp.status, gp.created_at,
            g.name AS group_name, g.group_url, g.member_count, g.posting_notes,
            g.last_posted_at, g.cooldown_days,
            p.headline, p.subtext, p.caption, p.hashtags, p.image_url, p.content_type,
            (date(gp.created_at, '+8 hours') < ?) AS overdue
       FROM group_posts gp
       JOIN fb_groups g ON g.id = gp.group_id
       JOIN posts p     ON p.id = gp.post_id
      WHERE gp.status = 'queued' AND g.is_active = 1
      ORDER BY overdue DESC, g.member_count DESC, gp.created_at`
  )
    .bind(todayMyt)
    .all();
  if (results.length === 0) return c.json(results);

  // Group posts previously carried no images at all — the query only ever
  // selected the legacy single image_url, never post_media. Every post
  // generated since the multi-image rework has 0-3 rows there instead, so
  // the group popup showed text with nothing to paste alongside it.
  const postIds = [...new Set(results.map((r) => r.post_id))];
  const { results: media } = await c.env.DB.prepare(
    `SELECT post_id, r2_key, kind, position FROM post_media
      WHERE post_id IN (${postIds.map(() => "?").join(",")})
      ORDER BY post_id, position`
  )
    .bind(...postIds)
    .all();
  const byPost = new Map();
  for (const m of media) {
    if (!byPost.has(m.post_id)) byPost.set(m.post_id, []);
    byPost.get(m.post_id).push(m);
  }
  return c.json(results.map((r) => ({ ...r, media: byPost.get(r.post_id) || [] })));
});

// Marking done is what advances the cooldown clock, so the queue stops
// offering this group until it's eligible again.
app.post("/api/group-posts/:id/posted", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT * FROM group_posts WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "Not found" }, 404);
  if (row.status !== "queued") return c.json({ error: `Already ${row.status}` }, 409);

  const nowIso = new Date().toISOString();
  await c.env.DB.prepare("UPDATE group_posts SET status = 'posted', posted_at = ? WHERE id = ?").bind(nowIso, id).run();
  await c.env.DB.prepare(
    "UPDATE fb_groups SET last_posted_at = ?, times_posted = times_posted + 1 WHERE id = ?"
  )
    .bind(nowIso, row.group_id)
    .run();

  return c.json({ ok: true, posted_at: nowIso });
});

app.post("/api/group-posts/:id/skip", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const row = await c.env.DB.prepare("SELECT status FROM group_posts WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "Not found" }, 404);
  if (row.status !== "queued") return c.json({ error: `Already ${row.status}` }, 409);

  await c.env.DB.prepare("UPDATE group_posts SET status = 'skipped', skip_reason = ? WHERE id = ?")
    .bind(body.reason || null, id)
    .run();
  return c.json({ ok: true });
});

// ------------------------------------------------------------------
// Settings (runtime config, no deploy needed to change)
// ------------------------------------------------------------------

const SETTINGS_WHITELIST = [
  "publishing_enabled",
  "generation_enabled",
  "group_fanout_enabled",
  "ai_generation_enabled",
  "ai_model",
  "ai_image_reuse_days",
  "brand_voice_prompt",
  "post_time_local",
  "post_times_local",
  "folder_rotation_days",
  "image_provider",
  "image_model",
  "image_resolution",
  "image_rulebook",
  "image_seed",
  "auto_approve_hours",
  "alert_email",
  "current_season",
  "whatsapp_enabled",
  "whatsapp_auto_reply_enabled",
];

app.get("/api/settings", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT key, value FROM settings WHERE key != 'session_epoch'").all();
  const settings = {};
  for (const row of results) settings[row.key] = row.value;
  return c.json(settings);
});

app.put("/api/settings", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const entries = Object.entries(body).filter(([key]) => SETTINGS_WHITELIST.includes(key));
  if (entries.length === 0) return c.json({ error: "No valid settings provided" }, 400);

  if ("post_time_local" in body && !/^\d{2}:\d{2}$/.test(body.post_time_local)) {
    return c.json({ error: "post_time_local must be in HH:MM format" }, 400);
  }
  if ("auto_approve_hours" in body && isNaN(Number(body.auto_approve_hours))) {
    return c.json({ error: "auto_approve_hours must be numeric" }, 400);
  }

  for (const [key, value] of entries) {
    await c.env.DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP"
    )
      .bind(key, String(value))
      .run();
  }

  const { results } = await c.env.DB.prepare("SELECT key, value FROM settings WHERE key != 'session_epoch'").all();
  const settings = {};
  for (const row of results) settings[row.key] = row.value;
  return c.json(settings);
});

// Lets the dashboard (or an agent) force a tick without waiting for cron.
app.post("/api/scheduler/tick", async (c) => {
  await runScheduledTick(c.env);
  return c.json({ ok: true, ranAt: new Date().toISOString() });
});

// ------------------------------------------------------------------
// WhatsApp customer agent
//
// The webhook is the only unauthenticated route here (see PUBLIC_PATHS). It is
// protected by Meta's HMAC signature rather than a session cookie.
// ------------------------------------------------------------------

// Meta's one-time subscription handshake. Echoes hub.challenge as PLAIN TEXT —
// Meta rejects a JSON-wrapped response.
app.get("/api/whatsapp/webhook", async (c) => {
  try {
    const challenge = verifyWebhookChallenge(c.env, c.req.query());
    if (challenge === null) return c.text("Forbidden", 403);
    return c.text(challenge);
  } catch (err) {
    return c.text(String(err?.message || err), 500);
  }
});

// Inbound messages.
//
// Meta expects a response within ~20s (best practice <5s) and retries anything
// slower or non-2xx — which is why the work goes to waitUntil and this handler
// returns immediately. Duplicate deliveries are absorbed by the UNIQUE
// constraint on wa_messages.wa_message_id, not by hoping Meta doesn't retry.
app.post("/api/whatsapp/webhook", async (c) => {
  // The RAW bytes, before any parse. Re-serialising a parsed object changes
  // key order and whitespace, and the HMAC would never match again.
  const raw = await c.req.text();

  let signed;
  try {
    signed = await verifySignature(c.env, raw, c.req.header("x-hub-signature-256"));
  } catch (err) {
    // Missing APP_SECRET — a configuration fault, not a bad caller.
    await logRun(c.env.DB, {
      run_type: "whatsapp",
      status: "error",
      step: "webhook",
      message: `ALERT: ${String(err?.message || err)}`,
    });
    return c.json({ error: String(err?.message || err) }, 500);
  }
  if (!signed) return c.json({ error: "Invalid signature" }, 401);

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return c.json({ error: "Malformed JSON" }, 400);
  }

  const messages = parseInboundMessages(payload);
  // Delivery and read receipts arrive constantly and carry no message.
  if (messages.length === 0) return c.json({ ok: true, handled: 0 });

  const settings = await loadSettings(c.env.DB);
  // Master kill switch. Returns 200 rather than an error so Meta stops
  // retrying — the operator turned this off on purpose.
  if (settings.whatsapp_enabled !== "true") {
    await logRun(c.env.DB, {
      run_type: "whatsapp",
      status: "noop",
      step: "webhook",
      message: `whatsapp_enabled=false — ignored ${messages.length} inbound message(s)`,
    });
    return c.json({ ok: true, handled: 0, reason: "whatsapp_enabled=false" });
  }

  const work = (async () => {
    for (const msg of messages) {
      try {
        const verdict = await handleInboundMessage(c.env, settings, msg);
        if (verdict.status !== "duplicate") {
          const detail = [verdict.intent, verdict.reason].filter(Boolean).join(" — ");
          await logRun(c.env.DB, {
            run_type: "whatsapp",
            status: verdict.status === "answered" ? "ok" : "noop",
            step: verdict.status,
            message: `${msg.from}: ${verdict.status}${detail ? ` (${detail})` : ""}`,
            api_provider: "whatsapp",
          });
        }
      } catch (err) {
        await logRun(c.env.DB, {
          run_type: "whatsapp",
          status: "error",
          step: "inbound",
          message: `ALERT: inbound handling failed for ${msg.from}: ${String(err?.message || err)}`,
        });
      }
    }
  })();

  // Awaiting inline is the fallback for test harnesses with no execution context.
  if (c.executionCtx?.waitUntil) c.executionCtx.waitUntil(work);
  else await work;
  return c.json({ ok: true, handled: messages.length });
});

// ---- The fact corpus: everything the agent is allowed to say ----

app.get("/api/whatsapp/facts", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM wa_facts ORDER BY sort_order, id").all();
  return c.json(results);
});

// Editing a fact is the ONLY way text ever reaches a customer, so this is the
// single place answer wording is authored. Stored exactly as typed.
app.put("/api/whatsapp/facts/:id", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const fields = [];
  const binds = [];
  if (typeof body.answer_text === "string") {
    fields.push("answer_text = ?");
    binds.push(body.answer_text);
  }
  if (typeof body.label === "string") {
    fields.push("label = ?");
    binds.push(body.label);
  }
  if ("is_active" in body) {
    fields.push("is_active = ?");
    binds.push(body.is_active ? 1 : 0);
  }
  if (fields.length === 0) return c.json({ error: "Nothing to update" }, 400);

  fields.push("updated_at = datetime('now')");
  binds.push(c.req.param("id"));
  const res = await c.env.DB.prepare(`UPDATE wa_facts SET ${fields.join(", ")} WHERE id = ?`)
    .bind(...binds)
    .run();
  if (res.meta.changes === 0) return c.json({ error: "Not found" }, 404);
  return c.json({ ok: true });
});

// ---- The escalation queue, shaped on /api/group-queue ----

app.get("/api/whatsapp/enquiries", async (c) => {
  const todayMyt = mytDateOf(new Date());
  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.raw_message, e.attempted_intent, e.escalation_reason, e.status, e.created_at,
            ct.wa_id, ct.display_name, ct.message_count,
            (date(e.created_at, '+8 hours') < ?) AS overdue
       FROM wa_enquiries e
       JOIN wa_contacts ct ON ct.id = e.contact_id
      WHERE e.status = 'pending'
      ORDER BY overdue DESC, e.created_at`
  )
    .bind(todayMyt)
    .all();
  return c.json(results);
});

// Marked once the operator has actually replied to the customer. Nothing else
// clears an enquiry — the same discipline as group_posts, where only a human
// confirming the paste advances the cooldown.
app.post("/api/whatsapp/enquiries/:id/answered", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT status FROM wa_enquiries WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "Not found" }, 404);
  if (row.status !== "pending") return c.json({ error: `Already ${row.status}` }, 409);

  const nowIso = new Date().toISOString();
  await c.env.DB.prepare("UPDATE wa_enquiries SET status = 'answered', answered_at = ? WHERE id = ?")
    .bind(nowIso, id)
    .run();
  return c.json({ ok: true, answered_at: nowIso });
});

app.post("/api/whatsapp/enquiries/:id/dismissed", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const row = await c.env.DB.prepare("SELECT status FROM wa_enquiries WHERE id = ?").bind(id).first();
  if (!row) return c.json({ error: "Not found" }, 404);
  if (row.status !== "pending") return c.json({ error: `Already ${row.status}` }, 409);

  await c.env.DB.prepare("UPDATE wa_enquiries SET status = 'dismissed', dismiss_reason = ? WHERE id = ?")
    .bind(body.reason || null, id)
    .run();
  return c.json({ ok: true });
});

app.notFound((c) => c.json({ error: "Not found" }, 404));

export default {
  fetch: app.fetch,
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduledTick(env));
  },
};
