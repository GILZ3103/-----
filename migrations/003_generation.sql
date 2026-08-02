-- Migration 003 — AI copy generation + multi-photo posts
--
-- Additive only. Apply BEFORE deploying the code that reads these tables.
--
--   wrangler d1 execute school-shoes-db --local  --file=./migrations/003_generation.sql
--   wrangler d1 execute school-shoes-db --remote --file=./migrations/003_generation.sql

-- ------------------------------------------------------------
-- PRODUCT PHOTO LIBRARY
-- Real photos of real shoes. Two of these go into every generated
-- post; rotation is LRU so the same pair doesn't repeat.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS product_photos (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id   INTEGER REFERENCES products(id),
    r2_key       TEXT    NOT NULL,           -- object key in the IMAGES bucket
    caption      TEXT,                        -- what it shows, fed to the copywriter
    tags         TEXT,                        -- free-text, e.g. "white,primary,sole"
    times_used   INTEGER DEFAULT 0,
    last_used_at TEXT,
    is_active    INTEGER DEFAULT 1,
    created_at   TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_photos_rotation ON product_photos(is_active, last_used_at);

-- ------------------------------------------------------------
-- AI IMAGE CACHE
-- One generated image is reused for 3 days before a fresh one is
-- made, so a daily post costs ~10 image generations a month.
-- These are ATMOSPHERE images (texture, weather, typography) —
-- never product shots. An AI-invented shoe on a shop selling real
-- shoes is fake product imagery; the real photos carry the product.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_images (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    r2_key       TEXT    NOT NULL,
    prompt       TEXT    NOT NULL,
    model        TEXT,
    times_used   INTEGER DEFAULT 0,
    is_active    INTEGER DEFAULT 1,
    created_at   TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ai_images_recent ON ai_images(is_active, created_at DESC);

-- ------------------------------------------------------------
-- POST MEDIA
-- Replaces the single posts.image_url for generated posts. Ordered
-- by position; kind records where each image came from so the
-- dashboard can show provenance and the operator can swap any slot.
-- posts.image_url stays for backwards compatibility with older rows.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS post_media (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id         INTEGER NOT NULL REFERENCES posts(id),
    r2_key          TEXT    NOT NULL,
    kind            TEXT    NOT NULL DEFAULT 'manual',   -- ai / product / manual
    position        INTEGER NOT NULL DEFAULT 0,
    source_photo_id INTEGER REFERENCES product_photos(id),
    created_at      TEXT    DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(post_id, position),
    CHECK (kind IN ('ai','product','manual'))
);

CREATE INDEX IF NOT EXISTS idx_post_media ON post_media(post_id, position);

-- ------------------------------------------------------------
-- SETTINGS
-- Brand voice lives in the DB, not in source: it's editable from the
-- dashboard without a deploy, and keeps copy content out of the repo.
-- ------------------------------------------------------------
INSERT OR IGNORE INTO settings (key, value) VALUES ('ai_generation_enabled', 'true');
INSERT OR IGNORE INTO settings (key, value) VALUES ('ai_model', 'deepseek-v4-flash');
INSERT OR IGNORE INTO settings (key, value) VALUES ('ai_image_reuse_days', '3');
INSERT OR IGNORE INTO settings (key, value) VALUES ('brand_voice_prompt', '');
