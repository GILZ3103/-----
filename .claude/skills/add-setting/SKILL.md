---
name: add-setting
description: Add a runtime setting to the settings table so it appears in the dashboard. Use when adding a kill switch, a tunable, or any config that should change without a deploy. Covers all four places that must be touched — missing any one leaves the setting invisible or unsaveable.
---

# Adding a setting

Settings are the repo's answer to "change behaviour without a deploy" — kill switches, tunables, and **all copy content** (brand voice, WhatsApp answers) so it never lives in source.

**Four places must be touched.** Miss one and the failure is quiet: the setting exists but never appears, or appears but silently refuses to save.

## 1. Seed it — migration + `schema.sql`

```sql
INSERT OR IGNORE INTO settings (key, value) VALUES ('my_setting', 'false');
```

Use the `add-migration` skill. Both files, same change.

**Kill switches default to `'false'`.** Nothing starts acting on customers because a migration ran — see `docs/DOCTRINE.md` §10.

## 2. Add it to `SETTINGS_WHITELIST`

In `src/index.js`. `GET /api/settings` and `PUT /api/settings` both filter through this array; a key not in it is **rejected by PUT with no error the user will understand**.

## 3. Validate it, if the format matters

Inline in the `PUT /api/settings` handler, next to the existing checks:

```js
if ("post_time_local" in body && !/^\d{2}:\d{2}$/.test(body.post_time_local)) {
  return c.json({ error: "post_time_local must be in HH:MM format" }, 400);
}
```

Everything is stored as **TEXT**. `loadSettings` does no coercion — booleans are compared as `settings.x === "true"`, numbers via `Number(settings.x || "7")`. Follow that; don't invent a typed layer for one key.

## 4. Wire the UI

- `public/index.html` — the input, in the right panel (AI Hub, or the ⚙ Settings modal)
- `public/app.js` — read it into the field on load, include it in the save payload

## Read it at runtime

```js
const settings = await loadSettings(c.env.DB);
if (settings.my_setting !== "true") return;          // boolean
const days = Number(settings.my_days || "14");        // number with default
```

Always supply a default at the read site. A setting can be missing on a database where the migration hasn't run.

## Not user-facing?

Internal state — `session_epoch`, `active_folder_id`, `last_token_check` — lives in the same table but is **excluded from `SETTINGS_WHITELIST`**, and `GET /api/settings` filters `session_epoch` explicitly. Document it in the settings table in `CLAUDE.md` marked *not user-facing*.

## Checklist

- [ ] Seeded in a migration with `INSERT OR IGNORE`
- [ ] Added to `schema.sql`'s settings block
- [ ] Added to `SETTINGS_WHITELIST` (unless deliberately internal)
- [ ] Format validation if needed
- [ ] Input in `index.html`, load + save wired in `app.js`
- [ ] Read site has a sensible default
- [ ] Row added to the settings table in `CLAUDE.md`
