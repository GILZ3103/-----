// The confidence gate — decides whether an incoming WhatsApp message gets an
// automatic reply or a human.
//
// THE INVARIANT THIS FILE EXISTS TO ENFORCE:
//
//   The agent may only ever send text an operator typed into wa_facts.
//   The model classifies intent. It never writes the answer.
//
// Why the split matters. A misclassifying model sends the wrong *known* fact:
// recoverable, visible in wa_messages, and the customer just says "no, I meant
// delivery". A model allowed to compose eventually invents an MOQ or a price —
// which is a commercial commitment quoted to a wholesale buyer in writing.
// Only the first failure mode is survivable, so the architecture makes the
// second impossible rather than merely discouraged.
//
// Two independent conditions must BOTH hold before a character is sent:
//   1. the classified intent is one we know, and
//   2. an active wa_facts row exists for it with non-empty text.
// Anything else escalates to wa_enquiries.

import { sendText } from "./whatsapp.js";
import { logRun } from "./util.js";

const DEEPSEEK_BASE_URL = "https://api.deepseek.com";
const MAX_ATTEMPTS = 3;

export class EnquiryError extends Error {
  constructor(message) {
    super(message);
    this.name = "EnquiryError";
  }
}

// The classifier runs on flash, not pro. It emits one short label, not prose —
// paying pro rates per inbound message for a single word would be waste, and
// unlike post copy the output is not the product.
const CLASSIFY_MODEL = "deepseek-v4-flash";

const OUTPUT_EXAMPLE = `{"intent": "moq"}`;

// The intent list lives in the SYSTEM prompt and the customer's message in the
// user message. That split is deliberate for DeepSeek's context cache: the
// list changes only when an operator edits the fact table (rare), while the
// message changes on every single call (always). Interpolating the message up
// here would throw the cache away on every enquiry — the same mistake photo
// captions caused in deepseek.js.
function buildClassifierSystemPrompt(intents) {
  return `You classify incoming WhatsApp messages sent to a Malaysian school-shoe shop.

Your ONLY job is to choose which known topic the message is asking about. You must never
write an answer, a price, a number, or any advice — another system supplies the answer text.

Known topics:
${intents.map((i) => `- ${i.intent}: ${i.label}`).join("\n")}

Rules:
- Reply with json containing a single key "intent".
- The value must be exactly one of the topic ids listed above, or "unknown".
- Choose "unknown" whenever the message is ambiguous, is about something not listed, is a
  greeting with no question, or mixes several topics. "unknown" is the safe answer and
  routes the message to a human — prefer it over a guess.
- Messages may be in Malay, English, Chinese, or a mix. Classify by meaning, not language.

Example response:
${OUTPUT_EXAMPLE}`;
}

async function attemptClassify(env, system, message) {
  let res;
  try {
    res = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: CLASSIFY_MODEL,
        messages: [
          { role: "system", content: system },
          { role: "user", content: message },
        ],
        response_format: { type: "json_object" },
        // v4 models spend reasoning tokens against this budget before emitting
        // anything — the same trap that returned empty drafts in
        // artdirection.js at 300. The visible output here is ~8 tokens.
        max_tokens: 1000,
      }),
    });
  } catch (err) {
    throw new EnquiryError(`DeepSeek request failed: ${String(err?.message || err)}`);
  }

  const json = await res.json().catch(() => null);
  if (!res.ok || !json) {
    throw new EnquiryError(json?.error?.message || `DeepSeek returned HTTP ${res.status}`);
  }
  const content = json.choices?.[0]?.message?.content;
  if (!content || !content.trim()) throw new EnquiryError("DeepSeek returned empty content");

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new EnquiryError(`DeepSeek returned non-JSON content: ${content.slice(0, 120)}`);
  }
  return String(parsed.intent || "unknown").trim();
}

// Returns an intent id, or "unknown". Never returns a label we don't know —
// an off-list answer is downgraded to "unknown", which escalates.
export async function classifyIntent(env, message, intents) {
  if (!env.DEEPSEEK_API_KEY) throw new EnquiryError("DEEPSEEK_API_KEY is not set");

  const system = buildClassifierSystemPrompt(intents);
  const known = new Set(intents.map((i) => i.intent));
  let lastError;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const intent = await attemptClassify(env, system, message);
      // A model that returns something off-list is not to be trusted with the
      // benefit of the doubt — treat it as unknown and let a human look.
      return known.has(intent) ? intent : "unknown";
    } catch (err) {
      lastError = err;
      if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
  throw new EnquiryError(
    `Classification failed after ${MAX_ATTEMPTS} attempts: ${String(lastError?.message || lastError)}`
  );
}

// ------------------------------------------------------------------
// Orchestration
// ------------------------------------------------------------------

async function upsertContact(db, waId, name, nowIso) {
  await db
    .prepare(
      `INSERT INTO wa_contacts (wa_id, display_name, last_message_at, message_count)
       VALUES (?, ?, ?, 1)
       ON CONFLICT(wa_id) DO UPDATE SET
         display_name    = COALESCE(excluded.display_name, wa_contacts.display_name),
         last_message_at = excluded.last_message_at,
         message_count   = wa_contacts.message_count + 1`
    )
    .bind(waId, name, nowIso)
    .run();
  return await db.prepare("SELECT id FROM wa_contacts WHERE wa_id = ?").bind(waId).first();
}

async function escalate(db, { contactId, messageId, rawMessage, attemptedIntent, reason }) {
  const res = await db
    .prepare(
      `INSERT INTO wa_enquiries (contact_id, message_id, raw_message, attempted_intent, escalation_reason)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(contactId, messageId, rawMessage ?? "", attemptedIntent ?? null, reason)
    .run();
  return res.meta.last_row_id;
}

// Handles one inbound message end to end. Returns a short verdict object for
// the run log. Never throws for ordinary failure — an enquiry that cannot be
// answered becomes a queued enquiry, which is the whole point.
export async function handleInboundMessage(env, settings, msg) {
  const db = env.DB;
  const nowIso = new Date().toISOString();

  const contact = await upsertContact(db, msg.from, msg.name, nowIso);

  // INVARIANT: a message is processed at most once. Meta retries webhook
  // deliveries, so without this guard a retry answers the same customer twice.
  // Same guard role posts.fb_post_id plays for the Page publisher.
  const inserted = await db
    .prepare(
      `INSERT OR IGNORE INTO wa_messages (wa_message_id, contact_id, direction, body)
       VALUES (?, ?, 'in', ?)`
    )
    .bind(msg.wa_message_id, contact.id, msg.body)
    .run();
  if (inserted.meta.changes === 0) {
    return { status: "duplicate", wa_message_id: msg.wa_message_id };
  }
  const messageId = inserted.meta.last_row_id;

  const escalateWith = async (reason, attemptedIntent = null) => {
    await escalate(db, {
      contactId: contact.id,
      messageId,
      rawMessage: msg.body ?? `[${msg.type} message]`,
      attemptedIntent,
      reason,
    });
    return { status: "escalated", reason, intent: attemptedIntent };
  };

  // Images, audio, locations, button replies — nothing to classify, but a
  // customer is still waiting, so a human gets it.
  if (msg.body === null || !String(msg.body).trim()) {
    return await escalateWith("unsupported_type");
  }

  // INVARIANT: escalation works even when auto-reply is off — mirroring how the
  // auto-approve sweep runs even when publishing is paused. Checked before
  // classification so a paused agent costs nothing in tokens.
  if (settings.whatsapp_auto_reply_enabled !== "true") {
    return await escalateWith("auto_reply_off");
  }

  // The classifier sees EVERY intent, active or not. Seeing only active ones
  // would collapse "they asked about pricing and you haven't filled it in"
  // into a bare "unknown" — losing exactly the signal that tells the operator
  // which fact row to write next.
  const { results: intents } = await db
    .prepare("SELECT intent, label FROM wa_facts ORDER BY sort_order")
    .all();
  if (intents.length === 0) return await escalateWith("no_active_fact");

  let intent;
  try {
    intent = await classifyIntent(env, String(msg.body), intents);
  } catch (err) {
    await logRun(db, {
      run_type: "whatsapp",
      status: "error",
      step: "classify",
      message: `ALERT: intent classification failed: ${String(err?.message || err)}`,
      api_provider: "deepseek",
    });
    return await escalateWith("classify_failed");
  }

  if (intent === "unknown") return await escalateWith("unknown_intent");

  // CONDITION 2: an active row with real text. A seeded-but-unfilled intent
  // lands here, and escalates carrying the intent so the operator knows which
  // row to complete.
  const fact = await db
    .prepare(
      "SELECT id, answer_text FROM wa_facts WHERE intent = ? AND is_active = 1 AND TRIM(answer_text) != ''"
    )
    .bind(intent)
    .first();
  if (!fact) return await escalateWith("no_active_fact", intent);

  // Both conditions hold. The stored text is sent verbatim — nothing is
  // rewritten, appended, or "polished" on the way out.
  try {
    const outId = await sendText(env, msg.from, fact.answer_text);
    await db
      .prepare(
        `INSERT INTO wa_messages (wa_message_id, contact_id, direction, body, intent, fact_id)
         VALUES (?, ?, 'out', ?, ?, ?)`
      )
      .bind(outId, contact.id, fact.answer_text, intent, fact.id)
      .run();
    await db
      .prepare("UPDATE wa_facts SET times_used = times_used + 1, last_used_at = ? WHERE id = ?")
      .bind(nowIso, fact.id)
      .run();
    await db.prepare("UPDATE wa_messages SET intent = ? WHERE id = ?").bind(intent, messageId).run();
    return { status: "answered", intent, fact_id: fact.id };
  } catch (err) {
    // The send failed after we decided what to say — the customer got nothing,
    // so a human must pick it up.
    await logRun(db, {
      run_type: "whatsapp",
      status: "error",
      step: "send",
      message: `ALERT: WhatsApp send failed: ${String(err?.message || err)}`,
      api_provider: "whatsapp",
    });
    return await escalateWith("send_failed", intent);
  }
}
