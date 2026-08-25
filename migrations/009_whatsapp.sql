-- Migration 009 — WhatsApp customer enquiry agent
--
-- An autonomous agent answers incoming WhatsApp enquiries from a curated fact
-- table, and escalates anything it cannot place into a review queue shaped on
-- the existing `group_posts` pattern.
--
-- THE CORE SAFETY PROPERTY: the agent may only ever send text that an operator
-- typed into `wa_facts`. The language model classifies intent; it never writes
-- the answer. A misclassification sends the wrong *known* fact (recoverable,
-- and visible in wa_messages). A model allowed to compose would eventually
-- invent an MOQ or a price — which is a commercial commitment to a wholesale
-- buyer, not a cosmetic bug.
--
--   wrangler d1 execute school-shoes-db --local  --file=./migrations/009_whatsapp.sql
--   wrangler d1 execute school-shoes-db --remote --file=./migrations/009_whatsapp.sql

-- The answer corpus. Operator-editable from the dashboard, so pricing and MOQ
-- never live in the repo — same reasoning as settings.brand_voice_prompt.
CREATE TABLE IF NOT EXISTS wa_facts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    intent       TEXT NOT NULL UNIQUE,   -- classifier label, e.g. 'moq'
    label        TEXT NOT NULL,          -- human name shown in the dashboard
    answer_text  TEXT NOT NULL DEFAULT '',
    is_active    INTEGER NOT NULL DEFAULT 0,
    times_used   INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    sort_order   INTEGER NOT NULL DEFAULT 0,
    updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per phone number that has ever messaged.
CREATE TABLE IF NOT EXISTS wa_contacts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    wa_id           TEXT NOT NULL UNIQUE,   -- E.164 without '+', as Meta sends it
    display_name    TEXT,
    first_seen_at   TEXT NOT NULL DEFAULT (datetime('now')),
    last_message_at TEXT,
    message_count   INTEGER NOT NULL DEFAULT 0
);

-- Full transcript, in and out.
--
-- `wa_message_id` is UNIQUE and is the idempotency guard: Meta retries webhook
-- deliveries, so without it a retry answers the same customer twice. It plays
-- exactly the guard role `posts.fb_post_id` plays for the Page publisher.
CREATE TABLE IF NOT EXISTS wa_messages (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    wa_message_id TEXT UNIQUE,
    contact_id    INTEGER REFERENCES wa_contacts(id),
    direction     TEXT NOT NULL CHECK (direction IN ('in','out')),
    body          TEXT,
    intent        TEXT,       -- what the classifier decided, null for outbound
    fact_id       INTEGER REFERENCES wa_facts(id),  -- which fact was sent, if any
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The CRM queue. Anything the agent would not answer lands here for a human.
CREATE TABLE IF NOT EXISTS wa_enquiries (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_id       INTEGER NOT NULL REFERENCES wa_contacts(id),
    message_id       INTEGER REFERENCES wa_messages(id),
    raw_message      TEXT NOT NULL,
    attempted_intent TEXT,        -- what the classifier guessed, if anything
    escalation_reason TEXT,       -- 'unknown_intent' | 'no_active_fact' | 'auto_reply_off'
    status           TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','answered','dismissed')),
    answered_at      TEXT,
    dismiss_reason   TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_wa_enquiries_status  ON wa_enquiries(status, created_at);
CREATE INDEX IF NOT EXISTS idx_wa_messages_contact  ON wa_messages(contact_id, created_at);

-- Kill switches, mirroring publishing_enabled / generation_enabled.
--
-- Both default to 'false': the agent must not start answering strangers the
-- moment this migration lands. It is switched on deliberately, after the fact
-- rows below have been filled in and reviewed.
INSERT OR IGNORE INTO settings (key, value) VALUES ('whatsapp_enabled', 'false');
INSERT OR IGNORE INTO settings (key, value) VALUES ('whatsapp_auto_reply_enabled', 'false');

-- Starter intents, seeded with EMPTY answers and is_active = 0.
--
-- This is safe precisely because of the core invariant: a fact with no active
-- row is never sent, so an unfilled corpus escalates everything to a human
-- rather than replying with a blank. The list doubles as the operator's
-- to-do — and matches the FAQ block the website brief requires on /borong.
INSERT OR IGNORE INTO wa_facts (intent, label, sort_order) VALUES
    ('moq',         'Minimum order (borong)',            10),
    ('pricing',     'Wholesale tier pricing',            20),
    ('retail_price','Retail price per pair',             30),
    ('sizes',       'Size range available',              40),
    ('lead_time',   'Lead time for an order',            50),
    ('delivery',    'Delivery coverage and freight',     60),
    ('payment',     'Payment terms',                     70),
    ('sample',      'Sample availability',               80),
    ('dealer',      'Becoming a dealer / pengedar',      90),
    ('group_order', 'Club / group orders (tempahan berkumpulan)', 100),
    ('products',    'What we sell',                     110),
    ('location',    'Shop address and directions',      120),
    ('hours',       'Opening hours',                    130);
