// Outbound alerting. Everything here is best-effort and MUST NOT break the
// pipeline: a dead Telegram bot or an unreachable healthcheck endpoint is an
// annoyance, not a reason to stop publishing. Every function swallows its own
// errors and no-ops entirely when its secrets aren't configured, so local dev
// and the existing verification flow behave exactly as they did before.

// Pushes a message to Telegram. Silent no-op unless both TELEGRAM_BOT_TOKEN
// and TELEGRAM_CHAT_ID are set.
export async function sendAlert(env, message) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return { sent: false, reason: "not configured" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: `🚨 School Shoes pipeline\n\n${message}`,
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(`Telegram alert failed (${res.status}): ${body.slice(0, 200)}`);
      return { sent: false, reason: `http ${res.status}` };
    }
    return { sent: true };
  } catch (err) {
    console.error(`Telegram alert threw: ${String(err?.message || err)}`);
    return { sent: false, reason: String(err?.message || err) };
  }
}

// Dead-man's switch heartbeat. Called only after a tick completes successfully —
// if the Worker stops running entirely, the ping stops arriving and
// Healthchecks.io raises the alarm. That failure mode is invisible to our own
// run_log by definition: code that never runs can't log that it didn't run.
export async function pingHealthcheck(env) {
  if (!env.HEALTHCHECK_URL) return { pinged: false, reason: "not configured" };
  try {
    await fetch(env.HEALTHCHECK_URL, { method: "POST" });
    return { pinged: true };
  } catch (err) {
    console.error(`Healthcheck ping threw: ${String(err?.message || err)}`);
    return { pinged: false, reason: String(err?.message || err) };
  }
}
