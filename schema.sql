-- ============================================================
-- School Shoes Content CMS — database schema
-- Target: Cloudflare D1 (SQLite). Also runs on plain SQLite
-- or Postgres with minor type changes (see notes at bottom).
-- ============================================================


-- ------------------------------------------------------------
-- PRODUCTS
-- Your catalogue. The "ERP-ish" table. Keep it lean for now;
-- this is the join point if you later attach real inventory.
-- ------------------------------------------------------------
CREATE TABLE products (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    sku             TEXT    NOT NULL UNIQUE,
    name            TEXT    NOT NULL,           -- "Bata Standard 4 White"
    brand           TEXT,
    category        TEXT,                       -- primary / secondary / sports / black / white
    size_range      TEXT,                       -- "UK 10 - UK 6"
    price_myr       REAL,
    promo_price_myr REAL,                        -- null when not on promo
    description     TEXT,
    key_features    TEXT,                       -- JSON array: ["machine washable","arch support"]
    stock_status    TEXT    DEFAULT 'in_stock',  -- in_stock / low / out_of_stock
    reference_image TEXT,                        -- R2 URL of the real product photo
    is_active       INTEGER DEFAULT 1,
    created_at      TEXT    DEFAULT CURRENT_TIMESTAMP,
    updated_at      TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_products_active ON products(is_active, stock_status);


-- ------------------------------------------------------------
-- TEMPLATES
-- One row per poster layout your template API can render.
-- 'fields' documents what the template expects so the
-- generator can validate a payload before spending an API call.
-- ------------------------------------------------------------
CREATE TABLE templates (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT    NOT NULL,           -- "promo_square", "tip_portrait"
    provider        TEXT    NOT NULL,           -- canva / figma / bannerbear / custom
    external_id     TEXT,                        -- template id in that service
    aspect_ratio    TEXT    DEFAULT '1:1',       -- 1:1, 4:5, 9:16
    fields          TEXT    NOT NULL,            -- JSON: ["headline","subtext","price","image"]
    is_active       INTEGER DEFAULT 1,
    created_at      TEXT    DEFAULT CURRENT_TIMESTAMP
);


-- ------------------------------------------------------------
-- POSTS  — the heart of the system
--
-- This is the approval queue. One row = one intended Facebook
-- post, moving through a status lifecycle:
--
--   draft ──> generating ──> pending_review ──┬─> approved ──> posting ──> posted
--                  │                          │                    │
--                  └──> failed <──────────────┴─> rejected         └──> failed
--
-- Rules the code must honour:
--   * only 'approved' rows are eligible to publish
--   * a row with fb_post_id set is NEVER published again
--   * 'failed' rows are retried up to max_attempts, then alert
-- ------------------------------------------------------------
CREATE TABLE posts (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,

    -- what it's about
    product_id        INTEGER REFERENCES products(id),
    template_id       INTEGER REFERENCES templates(id),
    content_type      TEXT    DEFAULT 'promo',   -- promo / tip / seasonal / testimonial / evergreen
    season_tag        TEXT,                       -- back_to_school / mid_year / term_break / any

    -- the copy (resolver fills these; you can edit them in the UI)
    headline          TEXT,
    subtext           TEXT,
    cta               TEXT,
    caption           TEXT,                       -- the Facebook post text (not on the image)
    hashtags          TEXT,
    image_prompt      TEXT,                       -- prompt sent to the image model

    -- the generated artefact
    image_url         TEXT,                       -- public R2 URL; passed to FB as `url`
    image_generated_at TEXT,

    -- scheduling and approval
    scheduled_for     TEXT    NOT NULL,           -- ISO datetime, Asia/Kuala_Lumpur intent
    auto_approve_at   TEXT,                       -- silence == yes. null = manual approval required
    approved_by       TEXT,
    approved_at       TEXT,
    rejected_reason   TEXT,

    -- lifecycle
    status            TEXT    NOT NULL DEFAULT 'draft',
    attempts          INTEGER DEFAULT 0,
    max_attempts      INTEGER DEFAULT 3,
    last_error        TEXT,

    -- publishing result / idempotency guard
    idempotency_key   TEXT    UNIQUE,             -- e.g. "2026-08-03:promo:sku-1234"
    fb_post_id        TEXT,                       -- set once published. presence = done
    posted_at         TEXT,

    created_at        TEXT    DEFAULT CURRENT_TIMESTAMP,
    updated_at        TEXT    DEFAULT CURRENT_TIMESTAMP,

    CHECK (status IN ('draft','generating','pending_review','approved',
                      'posting','posted','failed','rejected','skipped'))
);

-- the publisher's hot query: "what should go out now?"
CREATE INDEX idx_posts_publishable ON posts(status, scheduled_for);
-- the website's queue view
CREATE INDEX idx_posts_review ON posts(status, auto_approve_at);
CREATE INDEX idx_posts_product ON posts(product_id);


-- ------------------------------------------------------------
-- EVERGREEN POOL
-- Fallback content so an empty schedule still posts something.
-- Rotation is by last_used_at ASC — least recently used wins.
-- ------------------------------------------------------------
CREATE TABLE evergreen (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    content_type    TEXT    DEFAULT 'tip',
    headline        TEXT    NOT NULL,
    subtext         TEXT,
    caption         TEXT,
    image_prompt    TEXT,
    season_tag      TEXT    DEFAULT 'any',
    times_used      INTEGER DEFAULT 0,
    last_used_at    TEXT,                       -- null = never used, picked first
    cooldown_days   INTEGER DEFAULT 30,         -- don't reuse within this window
    is_active       INTEGER DEFAULT 1
);

CREATE INDEX idx_evergreen_rotation ON evergreen(is_active, last_used_at);


-- ------------------------------------------------------------
-- PHOTO FOLDERS
-- Photos are grouped into folders; enrolled folders take turns being the
-- single active source. Exclusive rotation — one folder supplies every post
-- for settings.folder_rotation_days, then the next enrolled folder takes over.
-- ------------------------------------------------------------
CREATE TABLE photo_folders (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT    NOT NULL,
    description     TEXT,                        -- feeds the poster prompt and the copywriter
    brand_voice     TEXT,                         -- per-folder tone; settings.brand_voice_prompt is the fallback
    art_direction   TEXT,                         -- the image prompt, operator-owned, sent verbatim
    image_due_since TEXT,                         -- set by cron when the image ages out; NULL = not due
    is_enrolled     INTEGER DEFAULT 0,
    sort_order      INTEGER DEFAULT 0,
    times_activated INTEGER DEFAULT 0,
    created_at      TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_folders_rotation ON photo_folders(is_enrolled, sort_order);


-- ------------------------------------------------------------
-- PRODUCT PHOTO LIBRARY
-- Real photos of real shoes. Two go into every generated post, drawn from
-- the active folder, least-recently-used first.
-- ------------------------------------------------------------
CREATE TABLE product_photos (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id   INTEGER REFERENCES products(id),
    folder_id    INTEGER REFERENCES photo_folders(id),
    r2_key       TEXT    NOT NULL,               -- object key in the IMAGES bucket
    caption      TEXT,                            -- what it shows, fed to the copywriter
    tags         TEXT,
    analyzed_at  TEXT,                            -- set once; guards re-running the vision model
    times_used   INTEGER DEFAULT 0,
    last_used_at TEXT,
    is_active    INTEGER DEFAULT 1,
    created_at   TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_photos_rotation ON product_photos(is_active, last_used_at);


-- ------------------------------------------------------------
-- AI IMAGE CACHE
-- Generated ATMOSPHERE images (texture, weather, typography) — never product
-- shots. An AI-invented shoe on a shop selling real shoes is fake product
-- imagery; the real photos carry the product. Scoped to the folder they were
-- generated for, and reused within settings.ai_image_reuse_days.
-- ------------------------------------------------------------
CREATE TABLE ai_images (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id  INTEGER REFERENCES photo_folders(id),
    r2_key     TEXT    NOT NULL,
    prompt     TEXT    NOT NULL,
    art_direction TEXT,                             -- exact prompt used
    model      TEXT,
    provider   TEXT,                                -- gemini / workers-ai
    times_used INTEGER DEFAULT 0,
    is_active  INTEGER DEFAULT 1,
    created_at TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_ai_images_recent ON ai_images(is_active, created_at DESC);


-- ------------------------------------------------------------
-- POST MEDIA
-- The images attached to a post, ordered. Position 0 is the AI poster.
-- posts.image_url is the legacy single-image path, kept for older rows.
-- ------------------------------------------------------------
CREATE TABLE post_media (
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

CREATE INDEX idx_post_media ON post_media(post_id, position);


-- ------------------------------------------------------------
-- CAMPAIGNS
-- An occasion plus a date range that biases copy while it runs, and can
-- override how many posts go out per day (次数) via post_times_local.
-- ------------------------------------------------------------
CREATE TABLE campaigns (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    name             TEXT    NOT NULL,
    occasion         TEXT,
    starts_on        TEXT    NOT NULL,            -- MYT date, YYYY-MM-DD
    ends_on          TEXT    NOT NULL,
    post_times_local TEXT,                         -- "08:00,19:00" — count = posts per day
    is_active        INTEGER DEFAULT 1,
    created_at       TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_campaigns_window ON campaigns(is_active, starts_on, ends_on);


-- ------------------------------------------------------------
-- FACEBOOK GROUPS
-- Meta killed the Groups API in April 2024, so nothing can post
-- into a group programmatically. This registry drives a manual
-- posting console instead: the software decides *what* and
-- *where*, a human does the actual paste-and-post.
-- Rotation follows the same LRU + cooldown pattern as evergreen.
-- ------------------------------------------------------------
CREATE TABLE fb_groups (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    name            TEXT    NOT NULL,
    group_url       TEXT    NOT NULL,            -- https://facebook.com/groups/xxx
    member_count    INTEGER,                      -- manual; used for prioritising the queue
    posting_notes   TEXT,                         -- group rules, shown at posting time
    cooldown_days   INTEGER DEFAULT 7,            -- most groups cap how often you may post
    last_posted_at  TEXT,
    times_posted    INTEGER DEFAULT 0,
    is_active       INTEGER DEFAULT 1,
    created_at      TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_groups_rotation ON fb_groups(is_active, last_posted_at);


-- ------------------------------------------------------------
-- GROUP POSTS
-- One row per (post, group) pair = one intended manual post.
-- UNIQUE(post_id, group_id) makes fan-out idempotent, the same
-- way posts.idempotency_key guards the Page publisher.
-- ------------------------------------------------------------
CREATE TABLE group_posts (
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

CREATE INDEX idx_group_queue ON group_posts(status, created_at);


-- ------------------------------------------------------------
-- WHATSAPP CUSTOMER AGENT
-- An autonomous agent answers incoming enquiries from wa_facts and
-- escalates whatever it cannot place into wa_enquiries for a human.
--
-- THE CORE SAFETY PROPERTY: the agent may only ever send text an
-- operator typed into wa_facts. The model classifies intent; it never
-- writes the answer. A misclassification sends the wrong *known* fact
-- (recoverable, logged). A model allowed to compose would eventually
-- invent an MOQ or a price -- a commercial commitment to a buyer.
-- ------------------------------------------------------------
CREATE TABLE wa_facts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    intent       TEXT    NOT NULL UNIQUE,   -- classifier label, e.g. 'moq'
    label        TEXT    NOT NULL,          -- human name shown in the dashboard
    answer_text  TEXT    NOT NULL DEFAULT '',
    is_active    INTEGER NOT NULL DEFAULT 0,
    times_used   INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    sort_order   INTEGER NOT NULL DEFAULT 0,
    updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE wa_contacts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    wa_id           TEXT    NOT NULL UNIQUE, -- E.164 without '+', as Meta sends it
    display_name    TEXT,
    first_seen_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    last_message_at TEXT,
    message_count   INTEGER NOT NULL DEFAULT 0
);

-- wa_message_id is UNIQUE and is the idempotency guard: Meta retries
-- webhook deliveries, so without it a retry answers the customer twice.
-- Same guard role posts.fb_post_id plays for the Page publisher.
CREATE TABLE wa_messages (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    wa_message_id TEXT    UNIQUE,
    contact_id    INTEGER REFERENCES wa_contacts(id),
    direction     TEXT    NOT NULL CHECK (direction IN ('in','out')),
    body          TEXT,
    intent        TEXT,                             -- classifier verdict; null outbound
    fact_id       INTEGER REFERENCES wa_facts(id),  -- which fact was sent, if any
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE wa_enquiries (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_id        INTEGER NOT NULL REFERENCES wa_contacts(id),
    message_id        INTEGER REFERENCES wa_messages(id),
    raw_message       TEXT    NOT NULL,
    attempted_intent  TEXT,
    escalation_reason TEXT,   -- unknown_intent | no_active_fact | auto_reply_off
    status            TEXT    NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','answered','dismissed')),
    answered_at       TEXT,
    dismiss_reason    TEXT,
    created_at        TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_wa_enquiries_status ON wa_enquiries(status, created_at);
CREATE INDEX idx_wa_messages_contact ON wa_messages(contact_id, created_at);


-- ------------------------------------------------------------
-- RUN LOG
-- Every pipeline execution. This is what you read when someone
-- asks "why didn't it post on Tuesday?" Do not skip this table.
-- ------------------------------------------------------------
CREATE TABLE run_log (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    run_type        TEXT    NOT NULL,           -- generate / publish / cleanup
    post_id         INTEGER REFERENCES posts(id),
    status          TEXT    NOT NULL,           -- ok / error / noop
    step            TEXT,                        -- resolve / generate_image / render / publish
    message         TEXT,
    api_provider    TEXT,                        -- cloudflare / canva / facebook
    cost_usd        REAL    DEFAULT 0,           -- track it; free tiers change
    duration_ms     INTEGER,
    created_at      TEXT    DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_runlog_recent ON run_log(created_at DESC);


-- ------------------------------------------------------------
-- SETTINGS
-- Runtime config you can change without a deploy.
-- ------------------------------------------------------------
CREATE TABLE settings (
    key             TEXT PRIMARY KEY,
    value           TEXT,
    updated_at      TEXT DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO settings (key, value) VALUES
    ('post_time_local',        '08:00'),    -- legacy single slot; post_times_local supersedes it
    ('post_times_local',       '08:00'),    -- comma-separated; the count IS the posts-per-day
    ('folder_rotation_days',   '14'),
    ('active_folder_id',       ''),
    ('active_folder_since',    ''),
    ('ai_generation_enabled',  'true'),
    ('ai_model',               'deepseek-v4-flash'),
    ('ai_image_reuse_days',    '7'),
    ('image_provider',         'gemini'),
    ('image_model',            'gemini-3-pro-image-preview'),
    ('image_resolution',       '2k'),
    -- Creative rules governing how image prompts are DRAFTED. Editable in
    -- AI Hub so the look of every poster can change without a deploy. Never
    -- appended to the final prompt: what is in the prompt box is what is sent.
    ('image_rulebook',        'POSTER GOAL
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
- No photorealism, no photoreal faces.'),
    -- Blank = random seed each run (variety). A fixed integer makes the same
    -- prompt reproduce the same image.
    ('image_seed',            ''),
    ('brand_voice_prompt',     ''),
    ('timezone',               'Asia/Kuala_Lumpur'),
    ('auto_approve_hours',     '2'),        -- generated 2h before posting
    ('generation_enabled',     'true'),
    ('publishing_enabled',     'true'),     -- kill switch: flip to false to pause everything
    ('group_fanout_enabled',   'true'),     -- kill switch for queueing posts to the group console
    -- Both default false: the agent must not start answering strangers the
    -- moment this schema lands. Switched on deliberately, once wa_facts is filled.
    ('whatsapp_enabled',            'false'),
    ('whatsapp_auto_reply_enabled', 'false'),
    ('alert_email',            ''),
    ('facebook_page_id',       ''),
    ('current_season',         'any'),
    ('session_epoch',          '0');

-- Starter intents, seeded with EMPTY answers and is_active = 0.
-- Safe precisely because of the core invariant: a fact with no active row is
-- never sent, so an unfilled corpus escalates everything to a human rather
-- than replying with a blank. Doubles as the operator's to-do list, and
-- matches the FAQ block the website brief requires on /borong.
INSERT INTO wa_facts (intent, label, sort_order) VALUES
    ('moq',          'Minimum order (borong)',                      10),
    ('pricing',      'Wholesale tier pricing',                      20),
    ('retail_price', 'Retail price per pair',                       30),
    ('sizes',        'Size range available',                        40),
    ('lead_time',    'Lead time for an order',                      50),
    ('delivery',     'Delivery coverage and freight',               60),
    ('payment',      'Payment terms',                               70),
    ('sample',       'Sample availability',                         80),
    ('dealer',       'Becoming a dealer / pengedar',                90),
    ('group_order',  'Club / group orders (tempahan berkumpulan)', 100),
    ('products',     'What we sell',                               110),
    ('location',     'Shop address and directions',                120),
    ('hours',        'Opening hours',                              130);


-- ============================================================
-- USEFUL QUERIES (the ones your code will actually run)
-- ============================================================

-- Publisher: what is due right now?
--   SELECT * FROM posts
--    WHERE status = 'approved'
--      AND fb_post_id IS NULL
--      AND scheduled_for <= datetime('now')
--    ORDER BY scheduled_for LIMIT 5;

-- Auto-approve sweep: promote anything past its grace window
--   UPDATE posts SET status = 'approved', approved_by = 'auto'
--    WHERE status = 'pending_review'
--      AND auto_approve_at IS NOT NULL
--      AND auto_approve_at <= datetime('now');

-- Website queue: what needs my eyes?
--   SELECT p.*, pr.name AS product_name FROM posts p
--    LEFT JOIN products pr ON pr.id = p.product_id
--    WHERE p.status IN ('pending_review','failed')
--    ORDER BY p.scheduled_for;

-- Evergreen pick: least recently used, respecting cooldown
--   SELECT * FROM evergreen
--    WHERE is_active = 1
--      AND (last_used_at IS NULL
--           OR julianday('now') - julianday(last_used_at) > cooldown_days)
--    ORDER BY last_used_at ASC NULLS FIRST LIMIT 1;

-- Did we already build today's post? (idempotency check)
--   SELECT 1 FROM posts WHERE idempotency_key = ?;


-- ============================================================
-- PORTING NOTES
-- Postgres/Supabase: swap INTEGER PRIMARY KEY AUTOINCREMENT for
-- BIGSERIAL, TEXT timestamps for TIMESTAMPTZ, INTEGER booleans
-- for BOOLEAN, and CURRENT_TIMESTAMP stays as-is. The 'fields'
-- and 'key_features' JSON columns become JSONB.
-- ============================================================
