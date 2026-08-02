-- Migration 002 — Facebook Groups posting console
--
-- Additive only: creates two new tables and one setting. Touches no
-- existing table, so it is safe to run against the live database.
-- Apply BEFORE deploying the code that reads these tables.
--
--   wrangler d1 execute school-shoes-db --local  --file=./migrations/002_groups.sql
--   wrangler d1 execute school-shoes-db --remote --file=./migrations/002_groups.sql

CREATE TABLE IF NOT EXISTS fb_groups (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT    NOT NULL,
    group_url       TEXT    NOT NULL,
    member_count    INTEGER,
    posting_notes   TEXT,
    cooldown_days   INTEGER DEFAULT 7,
    last_posted_at  TEXT,
    times_posted    INTEGER DEFAULT 0,
    is_active       INTEGER DEFAULT 1,
    created_at      TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_groups_rotation ON fb_groups(is_active, last_posted_at);

CREATE TABLE IF NOT EXISTS group_posts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id         INTEGER NOT NULL REFERENCES posts(id),
    group_id        INTEGER NOT NULL REFERENCES fb_groups(id),
    status          TEXT    NOT NULL DEFAULT 'queued',
    posted_at       TEXT,
    skip_reason     TEXT,
    created_at      TEXT    DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(post_id, group_id),
    CHECK (status IN ('queued','posted','skipped'))
);

CREATE INDEX IF NOT EXISTS idx_group_queue ON group_posts(status, created_at);

INSERT OR IGNORE INTO settings (key, value) VALUES ('group_fanout_enabled', 'true');
