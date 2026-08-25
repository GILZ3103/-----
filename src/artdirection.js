// Drafts an image prompt from the folder's brand voice.
//
// This is a STARTING POINT, never an override — the operator edits it in the
// prompt popup and approves it before anything is generated. Because the output
// is short and gets hand-edited, it deliberately runs on `deepseek-v4-flash`
// rather than the pro model used for post copy: spending 3x the tokens on a
// draft someone is about to rewrite is waste.

const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
const DRAFT_MODEL = "deepseek-v4-flash";
const MAX_ATTEMPTS = 3;

// The creative rules now live in settings.image_rulebook, editable from AI Hub,
// so changing the look of every poster no longer means changing this file and
// deploying. This constant is only the fallback for a blank/unset rulebook.
export const DEFAULT_RULEBOOK = `POSTER GOAL
Every image is a social poster whose job is to make ordinary black and white Malaysian
school shoes look worth buying — sturdy, honest, good value.

STYLE
- Warm hand-drawn painterly illustration. Never photorealistic.
- Malaysian everyday setting: shophouse shoe shop, school corridor, padang, kantin.
- Soft ambers, muted greens, weathered browns, warm afternoon light.
- Humble and human. Never glossy retail or aspirational lifestyle.

SUBJECT
- The school shoes are the hero: prominent, well lit, clearly the focus of the frame.
- A student may appear, but the shoes stay dominant.
- Generic black or white school shoes only. Never a recognisable model, logo or brand mark.

COMPOSITION — IMPORTANT
- Always leave a clear, uncluttered area in the upper third or along one side, large
  enough for a price and a short line of text to be added afterwards.
- Keep the background simple and low-detail wherever that space falls.

NEVER
- No text, letters, numbers, prices, signage lettering or typography anywhere.
- No logos or brand marks.
- No photorealism, no photoreal faces.`;

// Wrapped around the operator's rulebook. Deliberately minimal: only the output
// contract the parser depends on, plus the grounding rule — the one instruction
// that stops every folder producing the same generic scene, and therefore the
// one that shouldn't be lost to an accidental edit of the rulebook.
function buildSystem(rulebook) {
  return `You write image-generation prompts for a Malaysian school-shoe shop's social posters.

Follow the ART DIRECTION RULES below exactly. They are not suggestions — every prompt you write
must satisfy all of them.

=== ART DIRECTION RULES ===
${rulebook}
=== END RULES ===

Grounding rule: every visual detail must trace back to something literally present in the brand
voice you are given — a place, an object, a moment, a feeling it names — while still obeying the
rules above. Do not invent scenery the voice never suggests. A generic scene that could belong to
any brand is a failure even if it looks good.

Output ONE English prompt of 45-80 words. No preamble, no quotes, no explanation, no bullet points —
just the prompt sentence itself.`;
}

export class ArtDirectionError extends Error {
  constructor(message) {
    super(message);
    this.name = "ArtDirectionError";
  }
}

// Failures a retry cannot fix — missing key, missing voice. Distinct from
// transient failures (empty response, network blip, 5xx) which are retried.
class TerminalArtDirectionError extends ArtDirectionError {}

function buildContext(brandVoice, folder) {
  return [
    folder?.name ? `Folder: ${folder.name}` : null,
    folder?.description ? `What's in it: ${folder.description}` : null,
    `Brand voice:\n${brandVoice}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function attemptDraft(env, context, system) {
  let res;
  try {
    res = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: DRAFT_MODEL,
        messages: [
          { role: "system", content: system },
          { role: "user", content: context },
        ],
        // The visible output is only 40-70 words, but v4 models spend
        // reasoning tokens against this same budget before emitting anything.
        // At 300 the reasoning consumed the entire allowance and content came
        // back empty every single time — which is what left this folder's
        // prompt box blank for days. Generous headroom costs nothing here
        // because we're billed on tokens actually used, not the ceiling.
        max_tokens: 2000,
      }),
    });
  } catch (err) {
    throw new ArtDirectionError(`DeepSeek request failed: ${String(err?.message || err)}`);
  }

  const json = await res.json().catch(() => null);
  if (!res.ok || !json) {
    const message = json?.error?.message || `DeepSeek returned HTTP ${res.status}`;
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new TerminalArtDirectionError(message);
    }
    throw new ArtDirectionError(message);
  }

  // Same empty-content quirk documented in src/deepseek.js — DeepSeek's JSON
  // mode isn't in play here, but plain completions can still come back blank.
  // This is what left a folder's prompt box empty for three days: one failed
  // attempt, no retry, and nothing loud enough to notice.
  const text = (json.choices?.[0]?.message?.content || "").trim();
  if (!text) throw new ArtDirectionError("DeepSeek returned an empty draft");

  // Models like to wrap prompts in quotes; strip only that, nothing else.
  return text.replace(/^["'`]+|["'`]+$/g, "").trim();
}

// Returns a prompt string for the operator to review and edit. Retries
// transient failures internally so a single blank response doesn't leave a
// folder stuck with an empty box until someone notices and clicks Redraft by hand.
export async function draftArtDirection(env, { brandVoice, folder, rulebook }) {
  if (!env.DEEPSEEK_API_KEY) {
    throw new TerminalArtDirectionError("DEEPSEEK_API_KEY is not set — cannot draft a prompt");
  }
  const voice = (brandVoice || "").trim();
  if (!voice) {
    throw new TerminalArtDirectionError("No brand voice to draft from — set one for this folder or in AI Hub");
  }

  // A blank rulebook must never break drafting — fall back to the built-in.
  const system = buildSystem((rulebook || "").trim() || DEFAULT_RULEBOOK);
  const context = buildContext(voice, folder);
  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await attemptDraft(env, context, system);
    } catch (err) {
      if (err instanceof TerminalArtDirectionError) throw err;
      lastError = err;
      if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
  throw new ArtDirectionError(`Draft failed after ${MAX_ATTEMPTS} attempts: ${String(lastError?.message || lastError)}`);
}
