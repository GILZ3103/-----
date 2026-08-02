-- Migration 006 — operator-reviewed image prompts + Nano Banana Pro
--
-- The image prompt stops being derived behind the operator's back. It becomes
-- a stored, editable artifact they approve before any image is generated.
-- Additive only: new columns plus a settings update.
--
--   wrangler d1 execute school-shoes-db --local  --file=./migrations/006_prompt_review.sql
--   wrangler d1 execute school-shoes-db --remote --file=./migrations/006_prompt_review.sql

-- The prompt itself, owned by the operator. Sent to the image model verbatim —
-- nothing is appended, stripped, or rewritten on the way out.
ALTER TABLE photo_folders ADD COLUMN art_direction   TEXT;

-- Set by the cron when the folder's image passes ai_image_reuse_days.
-- NULL = not due. The cron never generates; it only raises this flag.
ALTER TABLE photo_folders ADD COLUMN image_due_since TEXT;

-- Which engine produced each image, and the exact prompt that produced it.
ALTER TABLE ai_images ADD COLUMN provider      TEXT;
ALTER TABLE ai_images ADD COLUMN art_direction TEXT;

-- One image per folder per week now, not per 3 days.
UPDATE settings SET value = '7', updated_at = CURRENT_TIMESTAMP WHERE key = 'ai_image_reuse_days';

INSERT OR IGNORE INTO settings (key, value) VALUES ('image_provider',   'gemini');
INSERT OR IGNORE INTO settings (key, value) VALUES ('image_model',      'gemini-3-pro-image-preview');
INSERT OR IGNORE INTO settings (key, value) VALUES ('image_resolution', '2k');
