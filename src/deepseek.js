// DeepSeek copy generation. OpenAI-compatible Chat Completions shape.
//
// Model note: `deepseek-chat` / `deepseek-reasoner` were retired 2026-07-24 —
// the current IDs are `deepseek-v4-flash` and `deepseek-v4-pro`. The model is
// read from settings.ai_model so it can be changed without a deploy.

const DEEPSEEK_BASE_URL = "https://api.deepseek.com";

export class GenerationError extends Error {
  constructor(message, details) {
    super(message);
    this.name = "GenerationError";
    this.details = details;
  }
}

// The shape the generator expects back. Mirrored in the prompt below —
// DeepSeek's JSON mode requires both the word "json" and a worked example.
// Field PURPOSE only — deliberately no narrative structure here. Structure,
// tone and language are the brand voice's job; hardcoding an arc meant a
// folder whose voice called for a different one got contradictory orders.
const OUTPUT_EXAMPLE = `{
  "headline": "the opening line / hook of the post",
  "subtext": "one or two lines expanding it, or empty string if the voice doesn't want one",
  "caption": "the full post body, written exactly as the brand voice specifies",
  "hashtags": "#校鞋 #开学季",
  "image_prompt": "an English prompt for a warm ILLUSTRATED poster of a Malaysian student in a small neighbourhood shoe shop — never photorealistic, no text or lettering, no brand logos"
}`;

// The system prompt must stay BYTE-IDENTICAL across calls so DeepSeek's context
// cache hits: cached input is $0.0028/M against $0.14/M on a miss — a 50x
// difference on a brand voice that runs to several thousand characters.
// Photo captions used to be interpolated in here, which changed the prefix on
// every single post and threw that saving away. They now live in the user
// message, after the cached prefix.
function buildSystemPrompt(brandVoice) {
  // The brand voice above governs everything about the writing: persona,
  // language(s), narrative structure, length. Nothing below may override it —
  // this only defines the JSON envelope the pipeline needs to parse.
  return `${brandVoice}

You are writing one social post. Follow the brand voice above exactly — its
structure, its language(s), and its length. If it asks for multiple languages,
put every language in the caption field.

Output as json with these fields, and nothing else — no markdown, no commentary:
${OUTPUT_EXAMPLE}`;
}

// Everything variable goes here, after the cacheable prefix.
function buildUserMessage(photoCaptions, extraInstruction) {
  const parts = [];
  if (photoCaptions.length) {
    parts.push(
      `这次配图中有两张真实产品照片：\n${photoCaptions.map((c, i) => `${i + 1}. ${c}`).join("\n")}\n文案可以呼应这些照片，但不要逐一描述它们。`
    );
  }
  parts.push(extraInstruction || "写一条新的帖子。不要重复以往用过的角度。");
  return parts.join("\n\n");
}

// Thrown for failures that a retry cannot fix — bad key, bad request, empty
// brand voice. Kept separate so the retry loop gives up immediately on them.
class TerminalGenerationError extends GenerationError {}

const MAX_ATTEMPTS = 3;

async function attemptGeneration(env, body) {
  let res;
  try {
    res = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    // Network blip — worth retrying.
    throw new GenerationError(`DeepSeek request failed: ${String(err?.message || err)}`);
  }

  const json = await res.json().catch(() => null);
  if (!res.ok || !json) {
    const message = json?.error?.message || `DeepSeek returned HTTP ${res.status}`;
    // 401/403 = bad key, 400 = malformed request. Retrying just burns time.
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new TerminalGenerationError(message, json?.error);
    }
    throw new GenerationError(message, json?.error);
  }

  const content = json.choices?.[0]?.message?.content;
  // DeepSeek documents empty content as a known JSON-mode quirk. Retryable.
  if (!content || !content.trim()) {
    throw new GenerationError("DeepSeek returned empty content");
  }

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new GenerationError(`DeepSeek returned non-JSON content: ${content.slice(0, 160)}`);
  }
  if (!parsed.headline || !parsed.caption) {
    throw new GenerationError(`Generated copy missing headline or caption: ${content.slice(0, 160)}`);
  }

  return {
    headline: String(parsed.headline).trim(),
    subtext: parsed.subtext ? String(parsed.subtext).trim() : null,
    caption: String(parsed.caption).trim(),
    hashtags: parsed.hashtags ? String(parsed.hashtags).trim() : null,
    image_prompt: parsed.image_prompt ? String(parsed.image_prompt).trim() : null,
    usage: json.usage || null,
  };
}

// Returns { headline, subtext, caption, hashtags, image_prompt }.
// Retries transient failures internally — an empty JSON-mode response is a
// documented DeepSeek quirk, so the pipeline should absorb it rather than
// failing the day's post and asking a human to press the button again.
export async function generateCopy(env, { brandVoice, model, photoCaptions = [], extraInstruction = "" }) {
  if (!env.DEEPSEEK_API_KEY) {
    throw new TerminalGenerationError(
      "DeepSeek is not configured. Set DEEPSEEK_API_KEY with `wrangler secret put DEEPSEEK_API_KEY`."
    );
  }
  if (!brandVoice || !brandVoice.trim()) {
    throw new TerminalGenerationError(
      "Brand voice prompt is empty. Set it in the dashboard (⚙ Settings → Brand voice) before generating."
    );
  }

  const body = {
    // Copy is the product, so this defaults to the pro model. At ~1 post/day the
    // difference against flash is about 35 cents a YEAR — not a tradeoff worth
    // making. Short, hand-edited work (the art-direction draft) uses flash.
    model: model || "deepseek-v4-pro",
    messages: [
      { role: "system", content: buildSystemPrompt(brandVoice) },
      { role: "user", content: buildUserMessage(photoCaptions, extraInstruction) },
    ],
    response_format: { type: "json_object" },
    // Generous ceiling: a truncated JSON object fails parsing outright, which
    // is a worse failure than a few extra tokens.
    max_tokens: 4000,
  };

  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const result = await attemptGeneration(env, body);
      if (attempt > 1) result.attempts = attempt;
      return result;
    } catch (err) {
      if (err instanceof TerminalGenerationError) throw err;
      lastError = err;
      if (attempt < MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
  }

  throw new GenerationError(
    `DeepSeek failed after ${MAX_ATTEMPTS} attempts. Last error: ${String(lastError?.message || lastError)}`
  );
}
