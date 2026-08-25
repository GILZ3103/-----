// Image generation. Nano Banana Pro is the primary engine; Workers AI
// flux-1-schnell is the fallback so a post never loses its image.
//
// THE PROMPT IS SENT VERBATIM. Two things used to mangle it and are gone:
//
//   1. A PRODUCT_TERMS regex deleted words in place, turning "a child running
//      on wet concrete" into "a running on wet concrete" — a broken sentence
//      handed to the model.
//   2. "No text, no logos, no products, no people" was appended to the POSITIVE
//      prompt. Diffusion models have no negation there, so naming those things
//      made them more likely, not less. flux-1-schnell has no negative_prompt
//      parameter, so that guard never worked at all.
//
// The atmosphere-only policy now lives where it can actually hold: in the draft
// (src/artdirection.js) and in the operator's review before generating.

import { generateImage as generateWithGemini, NanoBananaError } from "./nanobanana.js";

const FALLBACK_MODEL = "@cf/black-forest-labs/flux-1-schnell";

export class ImageGenError extends Error {
  constructor(message) {
    super(message);
    this.name = "ImageGenError";
  }
}

async function generateWithWorkersAi(env, prompt, settings = {}) {
  if (!env.AI) throw new ImageGenError("Workers AI binding `AI` is not configured");

  // steps 8 is the model's maximum; the default of 4 was its lowest-quality
  // setting.
  //
  // Seed: a fixed value makes the same prompt reproduce the same image, which
  // is the lever for "every generation looks completely different". Blank keeps
  // the previous random behaviour, so variety stays the default.
  const configured = String(settings.image_seed ?? "").trim();
  const seed = configured !== "" && Number.isFinite(Number(configured))
    ? Number(configured)
    : Math.floor(Math.random() * 4294967295);

  const result = await env.AI.run(FALLBACK_MODEL, {
    prompt,
    steps: 8,
    seed,
  });

  const b64 = result?.image;
  if (!b64) throw new ImageGenError("Workers AI returned no image data");

  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  return { bytes, contentType: "image/jpeg", model: FALLBACK_MODEL };
}

// Runs the operator's prompt, stores the result in R2, and reports which
// engine actually produced it.
export async function generateFromPrompt(env, prompt, settings = {}) {
  const text = String(prompt || "").trim();
  if (!text) throw new ImageGenError("The prompt is empty — write one before generating");

  let out;
  let provider = "gemini";
  let fallbackReason = null;

  try {
    out = await generateWithGemini(env, text, {
      model: settings.image_model || "gemini-3-pro-image-preview",
      resolution: settings.image_resolution || "2k",
    });
  } catch (err) {
    // A declined prompt is the operator's to fix — don't quietly produce a
    // different image from a different engine and let them think it worked.
    if (err instanceof NanoBananaError && /declined the prompt/.test(err.message)) {
      throw new ImageGenError(err.message);
    }
    fallbackReason = String(err?.message || err);
    provider = "workers-ai";
    out = await generateWithWorkersAi(env, text, settings);
  }

  const ext = out.contentType.includes("png") ? "png" : "jpg";
  const r2Key = `ai/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
  await env.IMAGES.put(r2Key, out.bytes, { httpMetadata: { contentType: out.contentType } });

  return { r2_key: r2Key, provider, model: out.model, prompt: text, fallbackReason };
}

// Stores a generated image against a folder and clears its due flag.
export async function saveAiImage(env, folderId, generated) {
  const res = await env.DB.prepare(
    `INSERT INTO ai_images (folder_id, r2_key, prompt, art_direction, model, provider, times_used)
     VALUES (?, ?, ?, ?, ?, ?, 0)`
  )
    .bind(folderId, generated.r2_key, generated.prompt, generated.prompt, generated.model, generated.provider)
    .run();

  if (folderId != null) {
    await env.DB.prepare("UPDATE photo_folders SET image_due_since = NULL WHERE id = ?").bind(folderId).run();
  }
  return res.meta.last_row_id;
}

// The newest usable image for a folder, or null. Never generates — generation
// only ever happens from an operator-approved prompt.
export async function currentAiImage(env, folderId) {
  const stmt =
    folderId == null
      ? env.DB.prepare("SELECT * FROM ai_images WHERE is_active = 1 AND folder_id IS NULL ORDER BY created_at DESC LIMIT 1")
      : env.DB.prepare("SELECT * FROM ai_images WHERE is_active = 1 AND folder_id = ? ORDER BY created_at DESC LIMIT 1").bind(folderId);
  return await stmt.first();
}

// True when the folder's newest image is older than the reuse window.
export function imageIsStale(image, reuseDays, nowIso) {
  if (!image) return true;
  const cutoff = new Date(new Date(nowIso).getTime() - reuseDays * 86400000);
  return new Date(image.created_at) < cutoff;
}

// Least-recently-used product photos from the active folder.
export async function pickProductPhotos(env, count = 2, folderId = null) {
  const stmt =
    folderId == null
      ? env.DB.prepare(
          `SELECT id, r2_key, caption FROM product_photos
            WHERE is_active = 1 ORDER BY last_used_at ASC, times_used ASC LIMIT ?`
        ).bind(count)
      : env.DB.prepare(
          `SELECT id, r2_key, caption FROM product_photos
            WHERE is_active = 1 AND folder_id = ? ORDER BY last_used_at ASC, times_used ASC LIMIT ?`
        ).bind(folderId, count);
  const { results } = await stmt.all();
  return results;
}

export async function markPhotosUsed(env, photoIds, nowIso) {
  for (const id of photoIds) {
    await env.DB.prepare("UPDATE product_photos SET times_used = times_used + 1, last_used_at = ? WHERE id = ?")
      .bind(nowIso, id)
      .run();
  }
}
