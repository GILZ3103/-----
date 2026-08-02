-- Migration 007 — carry the operator's post time into the new multi-slot setting
--
-- Migration 004 introduced `post_times_local` (comma-separated slots, where the
-- COUNT is the posts-per-day) and seeded it to '08:00'. It should have carried
-- over whatever `post_time_local` already held. Anyone who had changed their
-- post time found the new setting silently overriding it — the Settings field
-- still accepted edits, but the generator no longer read that key.
--
-- Only overwrite when post_times_local is still the untouched default AND the
-- old single value says something different, so a deliberately-set multi-slot
-- value ("08:00,19:00") is never clobbered.
UPDATE settings
   SET value = (SELECT value FROM settings WHERE key = 'post_time_local'),
       updated_at = CURRENT_TIMESTAMP
 WHERE key = 'post_times_local'
   AND value = '08:00'
   AND (SELECT value FROM settings WHERE key = 'post_time_local') IS NOT NULL
   AND (SELECT value FROM settings WHERE key = 'post_time_local') <> ''
   AND (SELECT value FROM settings WHERE key = 'post_time_local') <> '08:00';
