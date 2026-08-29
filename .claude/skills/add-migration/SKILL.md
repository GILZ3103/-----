---
name: add-migration
description: Add a D1 schema migration following this repo's conventions. Use whenever a new table, column, index, or seeded settings row is needed. Covers the numbered migration file, the hand-update to schema.sql that is routinely forgotten, and the local-before-remote apply order.
---

# Adding a migration

**The step people forget: `schema.sql` must be updated by hand in the same change.** Migrations are the incremental diffs applied to the live DB; `schema.sql` is the cumulative snapshot for a fresh install. They drift silently, and the drift only surfaces when someone runs `db:init` on a new database and gets a system missing half its tables.

## 1. Write the migration file

`migrations/NNN_short_name.sql` — next number in sequence, snake_case.

Open with a comment block: what it does, **why**, and the two copy-pasteable apply commands.

```sql
-- Migration 010 — short title
--
-- One paragraph on why this exists. Future readers need the reasoning, not a
-- restatement of the SQL.
--
--   wrangler d1 execute school-shoes-db --local  --file=./migrations/010_x.sql
--   wrangler d1 execute school-shoes-db --remote --file=./migrations/010_x.sql
```

## 2. Follow the SQL conventions

| Change | Form | Note |
|---|---|---|
| New table | `CREATE TABLE IF NOT EXISTS` | Safely re-runnable |
| New index | `CREATE INDEX IF NOT EXISTS` | Safely re-runnable |
| New column | `ALTER TABLE x ADD COLUMN y` | **SQLite has no `IF NOT EXISTS` for columns** — this file is not re-runnable. Say so in the header. |
| New setting | `INSERT OR IGNORE INTO settings (key, value) VALUES (...)` | Never clobbers an operator-edited value |
| Data backfill | `UPDATE ... WHERE <tight guard>` | Guard hard so it can't overwrite deliberate values |

Enum-ish columns get a `CHECK` constraint — see `group_posts.status` and `wa_enquiries.status`.

## 3. Update `schema.sql` in the same change

Mirror the change into the cumulative snapshot:

- Tables/indexes → alongside the related tables, with the same comment explaining why
- New columns → into the existing `CREATE TABLE`
- Settings → into the `INSERT INTO settings` block (plain `INSERT`, not `INSERT OR IGNORE` — it's a fresh install)

## 4. Validate before touching any database

```bash
python -c "import sqlite3,io; sqlite3.connect(':memory:').executescript(io.open('schema.sql',encoding='utf-8').read()); print('schema.sql executes clean')"
```

Catches syntax errors and ordering problems without a network round trip.

## 5. Apply — local first, always

```bash
wrangler d1 execute school-shoes-db --local --file=./migrations/NNN_x.sql
wrangler d1 execute school-shoes-db --local --command "SELECT ..."   # verify
```

**Only then remote**, and only if the code that uses it is ready to deploy — a migration on production for an unshipped feature is clutter with a half-built feature attached.

```bash
wrangler d1 execute school-shoes-db --remote --file=./migrations/NNN_x.sql
```

## Checklist

- [ ] Migration file with a comment header explaining *why*
- [ ] `IF NOT EXISTS` on tables and indexes; header notes if the file isn't re-runnable
- [ ] `INSERT OR IGNORE` for settings
- [ ] **`schema.sql` updated in the same change**
- [ ] `schema.sql` validated in-memory
- [ ] Applied local, verified
- [ ] Remote applied only when the feature is ready to ship
