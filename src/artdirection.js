// Drafts an image prompt from the folder's brand voice.
//
// This is a STARTING POINT, never an override — the operator edits it in the
// prompt popup and approves it before anything is generated. Because the output
// is short and gets hand-edited, it deliberately runs on `deepseek-v4-flash`
// rather than the pro model used for post copy: spending 3x the tokens on a
// draft someone is about to rewrite is waste.

const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
const DRAFT_MODEL = "deepseek-v4-flash";

const SYSTEM = `You write image-generation prompts for a Malaysian school-shoe retailer's social posts.

Read the brand voice you are given and translate its ATTITUDE into a photographic scene.

Rules:
- Output ONE English prompt, 40-70 words. No preamble, no quotes, no explanation.
- Describe: subject, materials and texture, light quality, weather, camera angle, colour palette.
- The frame shows ATMOSPHERE AND CONTEXT ONLY — surfaces, weather, architecture, textures, objects that are not footwear.
- Never describe shoes, sneakers, footwear, feet, people, faces, hands, logos, or brand marks. Real product photos cover the product; this image sets the mood around it.
- Never ask for text, words, letters, or typography in the image.
- Match the voice's emotional register. A blunt, hard-edged voice should produce a hard, high-contrast, unglamorous scene. A warm voice should produce soft light and gentler materials.`;

export class ArtDirectionError extends Error {
  constructor(message) {
    super(message);
    this.name = "ArtDirectionError";
  }
}

// Returns a prompt string for the operator to review and edit.
export async function draftArtDirection(env, { brandVoice, folder }) {
  if (!env.DEEPSEEK_API_KEY) {
    throw new ArtDirectionError("DEEPSEEK_API_KEY is not set — cannot draft a prompt");
  }
  const voice = (brandVoice || "").trim();
  if (!voice) {
    throw new ArtDirectionError("No brand voice to draft from — set one for this folder or in AI Hub");
  }

  const context = [
    folder?.name ? `Folder: ${folder.name}` : null,
    folder?.description ? `What's in it: ${folder.description}` : null,
    `Brand voice:\n${voice}`,
  ]
    .filter(Boolean)
    .join("\n\n");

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
          { role: "system", content: SYSTEM },
          { role: "user", content: context },
        ],
        max_tokens: 300,
      }),
    });
  } catch (err) {
    throw new ArtDirectionError(`DeepSeek request failed: ${String(err?.message || err)}`);
  }

  const json = await res.json().catch(() => null);
  if (!res.ok || !json) {
    throw new ArtDirectionError(json?.error?.message || `DeepSeek returned HTTP ${res.status}`);
  }

  const text = (json.choices?.[0]?.message?.content || "").trim();
  if (!text) throw new ArtDirectionError("DeepSeek returned an empty draft — try again");

  // Models like to wrap prompts in quotes; strip only that, nothing else.
  return text.replace(/^["'`]+|["'`]+$/g, "").trim();
}
