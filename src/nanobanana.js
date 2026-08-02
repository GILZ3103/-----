// Nano Banana Pro (Gemini 3 Pro Image) — the primary image engine.
//
// The prompt reaching this file is the operator's, reviewed and approved in the
// dashboard. It is sent VERBATIM: nothing is appended, stripped, or rewritten.
// That contract is the whole point of the review step, so don't add "helpful"
// prompt engineering here.

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

export class NanoBananaError extends Error {
  constructor(message, details) {
    super(message);
    this.name = "NanoBananaError";
    this.details = details;
  }
}

// Gemini expects "1K" | "2K" | "4K".
function normaliseSize(resolution) {
  const r = String(resolution || "2k").toLowerCase();
  if (r === "4k") return "4K";
  if (r === "1k") return "1K";
  return "2K";
}

// Returns { bytes, contentType, model }.
export async function generateImage(env, prompt, { model, resolution } = {}) {
  if (!env.GEMINI_API_KEY) {
    throw new NanoBananaError("GEMINI_API_KEY is not set");
  }
  const modelId = model || "gemini-3-pro-image-preview";

  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ["IMAGE"],
      imageConfig: { imageSize: normaliseSize(resolution) },
    },
  };

  let res;
  try {
    res = await fetch(`${GEMINI_BASE}/${modelId}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new NanoBananaError(`Gemini request failed: ${String(err?.message || err)}`);
  }

  const json = await res.json().catch(() => null);
  if (!res.ok || !json) {
    throw new NanoBananaError(json?.error?.message || `Gemini returned HTTP ${res.status}`, json?.error);
  }

  // A safety block comes back as a 200 with no image part — surface it rather
  // than failing with a confusing "no image data".
  const blocked = json.promptFeedback?.blockReason || json.candidates?.[0]?.finishReason;
  const parts = json.candidates?.[0]?.content?.parts || [];
  const imagePart = parts.find((p) => p.inlineData?.data || p.inline_data?.data);

  if (!imagePart) {
    if (blocked && blocked !== "STOP") {
      throw new NanoBananaError(`Gemini declined the prompt (${blocked}) — rewrite it and try again`);
    }
    const text = parts.find((p) => p.text)?.text;
    throw new NanoBananaError(text ? `Gemini returned text, not an image: ${text.slice(0, 160)}` : "Gemini returned no image data");
  }

  const inline = imagePart.inlineData || imagePart.inline_data;
  const b64 = inline.data;
  const contentType = inline.mimeType || inline.mime_type || "image/png";

  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

  return { bytes, contentType, model: modelId };
}
