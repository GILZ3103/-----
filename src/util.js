// Shared helpers used by both the scheduler and the generator. Split out to
// avoid a circular import between the two (scheduler calls into generator
// for the evergreen fallback).

export const MYT_OFFSET_MS = 8 * 60 * 60 * 1000; // Asia/Kuala_Lumpur, fixed UTC+8, no DST

// 'YYYY-MM-DD' for the given instant, interpreted in Asia/Kuala_Lumpur.
export function mytDateOf(date) {
  return new Date(date.getTime() + MYT_OFFSET_MS).toISOString().slice(0, 10);
}

// Combine a MYT calendar date with a local "HH:MM" time-of-day into a UTC ISO instant.
export function mytLocalTimeToUtcIso(mytDateStr, hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const asIfUtc = Date.parse(`${mytDateStr}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00.000Z`);
  return new Date(asIfUtc - MYT_OFFSET_MS).toISOString();
}

export async function loadSettings(db) {
  const { results } = await db.prepare("SELECT key, value FROM settings").all();
  const settings = {};
  for (const row of results) settings[row.key] = row.value;
  return settings;
}

export async function logRun(db, { run_type, post_id = null, status, step = null, message = null, api_provider = null, duration_ms = null }) {
  await db
    .prepare(
      `INSERT INTO run_log (run_type, post_id, status, step, message, api_provider, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(run_type, post_id, status, step, message, api_provider, duration_ms)
    .run();
}
