// One-shot photo captioning via Workers AI.
//
// Cost control is the whole design here: a photo is captioned once, at upload,
// and never again (product_photos.analyzed_at is the guard). Output is capped
// to one short sentence. Runs on the same free 10k-neuron/day pool as the Flux
// poster generation, so there is no per-token bill.
//
// Best-effort throughout: a failure leaves the caption blank rather than
// blocking the upload. The photo grid flags uncaptioned photos, and the
// operator can always type one in.

const VISION_MODEL = "@cf/llava-hf/llava-1.5-7b-hf";

const PROMPT =
  "Describe this product photo in one short sentence for a shop's caption index. " +
  "Say the colour, the angle, and what part of the shoe is visible. " +
  "No opinions, no marketing language, no preamble.";

// Returns a caption string, or null if analysis wasn't possible.
export async function captionPhoto(env, r2Key) {
  if (!env.AI) return null;

  try {
    const obj = await env.IMAGES.get(r2Key);
    if (!obj) return null;

    // llava takes the image as a plain byte array, not base64.
    const bytes = [...new Uint8Array(await obj.arrayBuffer())];

    const result = await env.AI.run(VISION_MODEL, {
      image: bytes,
      prompt: PROMPT,
      max_tokens: 60,
    });

    const text = (result?.description || "").trim();
    if (!text) return null;

    // Keep it to a single sentence — llava sometimes runs on past the cap.
    const firstSentence = text.split(/(?<=[.。!?！？])\s/)[0] || text;
    return firstSentence.slice(0, 300);
  } catch (err) {
    console.error(`Photo captioning failed for ${r2Key}: ${String(err?.message || err)}`);
    return null;
  }
}
