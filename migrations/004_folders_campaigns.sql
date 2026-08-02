-- Migration 004 — photo folders, fortnightly rotation, campaigns
--
-- Additive only: new tables plus ALTER TABLE ADD COLUMN. Nothing is dropped
-- or rewritten, so this is safe against the live database.
-- Apply BEFORE deploying the code that reads these columns.
--
--   wrangler d1 execute school-shoes-db --local  --file=./migrations/004_folders_campaigns.sql
--   wrangler d1 execute school-shoes-db --remote --file=./migrations/004_folders_campaigns.sql

-- ------------------------------------------------------------
-- PHOTO FOLDERS
-- Photos are grouped into folders; enrolled folders take turns being the
-- single active source. Exclusive rotation — one folder supplies every post
-- for folder_rotation_days, then the next enrolled folder takes over.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS photo_folders (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT    NOT NULL,
    description     TEXT,                        -- feeds the poster prompt and the copywriter
    is_enrolled     INTEGER DEFAULT 0,           -- ticked = participates in rotation
    sort_order      INTEGER DEFAULT 0,           -- rotation order
    times_activated INTEGER DEFAULT 0,
    created_at      TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_folders_rotation ON photo_folders(is_enrolled, sort_order);

-- Photos belong to a folder; analyzed_at guards against re-running the
-- vision model on a photo that already has a caption.
ALTER TABLE product_photos ADD COLUMN folder_id   INTEGER REFERENCES photo_folders(id);
ALTER TABLE product_photos ADD COLUMN analyzed_at TEXT;

-- A generated poster is made FOR a folder and only reused within it.
ALTER TABLE ai_images ADD COLUMN folder_id INTEGER REFERENCES photo_folders(id);

-- ------------------------------------------------------------
-- CAMPAIGNS
-- An occasion plus a date range that biases copy while it runs, and can
-- override how many posts go out per day (次数) via post_times_local.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS campaigns (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    name             TEXT    NOT NULL,           -- 开学季
    occasion         TEXT,                        -- what the copy should lean into
    starts_on        TEXT    NOT NULL,            -- MYT date, YYYY-MM-DD
    ends_on          TEXT    NOT NULL,
    post_times_local TEXT,                        -- "08:00,19:00" — count = posts per day
    is_active        INTEGER DEFAULT 1,
    created_at       TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_campaigns_window ON campaigns(is_active, starts_on, ends_on);

-- ------------------------------------------------------------
-- SETTINGS
-- post_times_local supersedes the singular post_time_local, which is left in
-- place so existing rows and any un-migrated reader keep working.
-- ------------------------------------------------------------
INSERT OR IGNORE INTO settings (key, value) VALUES ('post_times_local',     '08:00');
INSERT OR IGNORE INTO settings (key, value) VALUES ('folder_rotation_days', '14');
INSERT OR IGNORE INTO settings (key, value) VALUES ('active_folder_id',     '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('active_folder_since',  '');
