-- Migration 005 — per-folder brand voice
--
-- Each photo folder can carry its own tone, so a "preloved bargains" batch
-- doesn't have to sound like a "premium leather" batch. settings.brand_voice_prompt
-- stays as the fallback for folders that don't define one (and for posts
-- generated with no folder at all).
--
--   wrangler d1 execute school-shoes-db --local  --file=./migrations/005_folder_voice.sql
--   wrangler d1 execute school-shoes-db --remote --file=./migrations/005_folder_voice.sql

ALTER TABLE photo_folders ADD COLUMN brand_voice TEXT;
