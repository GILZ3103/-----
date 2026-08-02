// Single-admin tool on the owner's own devices — a 12h expiry meant logging in
// almost every session for no security gain. Revocation is still immediate via
// the "Log out" button, which bumps settings.session_epoch and invalidates
// every outstanding token server-side regardless of this TTL.
const TOKEN_TTL_MS = 365 * 24 * 60 * 60 * 1000;

function toB64Url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64Url(str) {
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return toB64Url(new Uint8Array(sig));
}

export async function issueToken(secret, epoch) {
  const payload = JSON.stringify({ exp: Date.now() + TOKEN_TTL_MS, epoch });
  const payloadB64 = toB64Url(new TextEncoder().encode(payload));
  const sig = await hmac(secret, payloadB64);
  return `${payloadB64}.${sig}`;
}

export async function verifyToken(secret, token, currentEpoch) {
  if (!token || !token.includes(".")) return false;
  const [payloadB64, sig] = token.split(".");
  const expectedSig = await hmac(secret, payloadB64);
  if (sig !== expectedSig) return false;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromB64Url(payloadB64)));
    return typeof payload.exp === "number" && payload.exp > Date.now() && payload.epoch === currentEpoch;
  } catch {
    return false;
  }
}

export async function getSessionEpoch(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'session_epoch'").first();
  return row ? Number(row.value) : 0;
}

export async function bumpSessionEpoch(db) {
  const current = await getSessionEpoch(db);
  const next = current + 1;
  await db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES ('session_epoch', ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP"
  ).bind(String(next)).run();
  return next;
}

export function getCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  const match = header.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}
