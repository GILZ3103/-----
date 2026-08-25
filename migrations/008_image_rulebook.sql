-- Migration 008 — global image rulebook + optional fixed seed
--
-- The rules governing how image prompts are DRAFTED move out of source and into
-- a setting the operator edits in AI Hub. Changing the look of every poster no
-- longer needs a code change and a deploy.
--
-- This governs DRAFTING ONLY. It is never appended to the final prompt, so the
-- existing guarantee holds: what is in the prompt box is exactly what reaches
-- the image model.
--
--   wrangler d1 execute school-shoes-db --local  --file=./migrations/008_image_rulebook.sql
--   wrangler d1 execute school-shoes-db --remote --file=./migrations/008_image_rulebook.sql

INSERT OR IGNORE INTO settings (key, value) VALUES (
  'image_rulebook',
  'POSTER GOAL
Every image is a social poster whose job is to make ordinary black and white Malaysian
school shoes look worth buying — sturdy, honest, good value.

STYLE
- Warm hand-drawn painterly illustration. Never photorealistic.
- Malaysian everyday setting: shophouse shoe shop, school corridor, padang, kantin.
- Soft ambers, muted greens, weathered browns, warm afternoon light.
- Humble and human. Never glossy retail or aspirational lifestyle.

SUBJECT
- The school shoes are the hero: prominent, well lit, clearly the focus of the frame.
- A student may appear, but the shoes stay dominant.
- Generic black or white school shoes only. Never a recognisable model, logo or brand mark.

COMPOSITION — IMPORTANT
- Always leave a clear, uncluttered area in the upper third or along one side, large
  enough for a price and a short line of text to be added afterwards.
- Keep the background simple and low-detail wherever that space falls.

NEVER
- No text, letters, numbers, prices, signage lettering or typography anywhere.
- No logos or brand marks.
- No photorealism, no photoreal faces.'
);

-- Blank = a random seed each time (previous behaviour, maximum variety).
-- A fixed integer makes the same prompt reproduce the same image — the lever
-- for "every generation looks completely different".
INSERT OR IGNORE INTO settings (key, value) VALUES ('image_seed', '');
