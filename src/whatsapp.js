// Thin wrapper around the WhatsApp Cloud API — the official Meta transport.
//
// Kept isolated from the route handlers for the same reason as facebook.js:
// the send path and its failure modes should be readable in one place.
//
// WHY THE OFFICIAL API AND NOT AN UNOFFICIAL CLIENT: libraries like Baileys
// drive a logged-in WhatsApp Web session over a reverse-engineered socket.
// That needs a persistent process (impossible on Workers, which are
// request-scoped) and is a ToS violation with documented account bans. This
// pipeline already depends on Meta assets — a Page and a System User token —
// so it does not gamble with Meta enforcement. Same reasoning that keeps
// group posting manual: see the Facebook Groups section in CLAUDE.md.

const GRAPH_VERSION = "v21.0";

export class WhatsAppError extends Error {
  constructor(message, details) {
    super(message);
    this.name = "WhatsAppError";
    this.details = details;
  }
}

// Failures a retry cannot fix — missing config, rejected credentials.
// Mirrors TerminalGenerationError in deepseek.js.
export class TerminalWhatsAppError extends WhatsAppError {}

function assertConfigured(env) {
  if (!env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) {
    throw new TerminalWhatsAppError(
      "WhatsApp is not configured yet. Set WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID " +
        "with `wrangler secret put`."
    );
  }
}

// ------------------------------------------------------------------
// Webhook verification
// ------------------------------------------------------------------

// Meta's one-time subscription handshake: echo hub.challenge back verbatim,
// but only when the token matches ours.
export function verifyWebhookChallenge(env, query) {
  if (!env.WHATSAPP_VERIFY_TOKEN) {
    throw new TerminalWhatsAppError(
      "WHATSAPP_VERIFY_TOKEN is not set — set it with `wrangler secret put` before " +
        "registering the webhook with Meta."
    );
  }
  if (query["hub.mode"] !== "subscribe" || query["hub.verify_token"] !== env.WHATSAPP_VERIFY_TOKEN) {
    return null;
  }
  return query["hub.challenge"] ?? "";
}

// Verifies X-Hub-Signature-256 over the RAW request body.
//
// The body must be the exact bytes Meta sent — re-serialising a parsed object
// changes key order and whitespace and the HMAC will never match. This is why
// the route reads c.req.text() before any JSON.parse.
//
// Uses crypto.subtle.verify rather than comparing hex strings, so the
// comparison is constant-time and can't be probed byte by byte.
export async function verifySignature(env, rawBody, signatureHeader) {
  if (!env.WHATSAPP_APP_SECRET) {
    throw new TerminalWhatsAppError(
      "WHATSAPP_APP_SECRET is not set — the webhook cannot verify that a request " +
        "actually came from Meta. Set it with `wrangler secret put`."
    );
  }
  const header = String(signatureHeader || "");
  if (!header.startsWith("sha256=")) return false;

  const hex = header.slice("sha256=".length);
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return false;
  const sigBytes = new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.WHATSAPP_APP_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  return await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(rawBody));
}

// ------------------------------------------------------------------
// Inbound
// ------------------------------------------------------------------

// Flattens Meta's deeply nested webhook envelope into the handful of fields
// we actually use. Returns [] for the payloads that aren't inbound text —
// delivery receipts, read receipts, status updates — which arrive constantly
// and must not be mistaken for customer messages.
export function parseInboundMessages(payload) {
  const out = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const names = new Map(
        (value.contacts || []).map((ct) => [ct.wa_id, ct.profile?.name || null])
      );
      for (const msg of value.messages || []) {
        // Non-text messages (image, audio, location, button replies) have no
        // body to classify. They still deserve a human, so they're surfaced
        // with a null body and the caller escalates them.
        const body = msg.type === "text" ? msg.text?.body ?? "" : null;
        out.push({
          wa_message_id: msg.id,
          from: msg.from,
          name: names.get(msg.from) || null,
          type: msg.type,
          body,
          timestamp: msg.timestamp,
        });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------
// Outbound
// ------------------------------------------------------------------

// Sends a plain text reply. Only ever called with text an operator wrote into
// wa_facts — see the invariant in src/enquiry.js.
export async function sendText(env, to, body) {
  assertConfigured(env);
  const text = String(body || "").trim();
  if (!text) throw new WhatsAppError("Refusing to send an empty message");

  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`;

  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { preview_url: false, body: text },
      }),
    });
  } catch (err) {
    throw new WhatsAppError(`WhatsApp request failed: ${String(err?.message || err)}`);
  }

  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.error) {
    const message = json?.error?.message || `WhatsApp returned HTTP ${res.status}`;
    // A bad token or malformed request will not fix itself on retry.
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new TerminalWhatsAppError(message, json?.error);
    }
    throw new WhatsAppError(message, json?.error);
  }
  return json.messages?.[0]?.id || null;
}
