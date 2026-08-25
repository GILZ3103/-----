# Website — designer/developer brief

Self-contained. You do not need any other document in this repo to do this work.

## Where this folder lives

Drop at repo root as `website/`. During the planned monorepo restructure it becomes `apps/web/` with these docs moving to `apps/web/docs/`. Build inside this folder from the start so the move is a rename.

## Read in this order

| File | What it gives you |
|---|---|
| `BRIEF.md` | The business, who's reading, tone |
| `PAGES.md` | Page-by-page spec — the actual build |
| `TECH.md` | Stack, schema, deployment, definition of done |
| `TODO.md` | **Master checklist.** Owner tasks vs designer tasks, in order |

## Scope

**You own:** design, build, deploy, structured data, performance, accessibility, the five pages.

**Owner owns:** domain purchase, photography, business facts and pricing, BM copy review, Google Business Profile.

`TODO.md` marks every item **[OWNER]** or **[DESIGNER]**. Some of yours are blocked on theirs — the blockers are listed explicitly so you can chase them early rather than discover them mid-build.

## Out of scope — do not build

- **Any cart, checkout, or payment.** They sell on Shopee, Lazada and TikTok Shop. This site must not compete with those. Product pages link out to marketplace listings or to WhatsApp.
- **User accounts, login, dashboards.** A separate internal app already handles operations.
- **A blog CMS.** Content articles come later, in a second phase. Build the five pages as static routes.
- **Contact forms.** Deliberate — see `PAGES.md`. WhatsApp is the conversion path.
- Anything touching the existing Cloudflare Worker, D1 database, or Facebook pipeline. Different system, different owner.

## The one thing to understand before starting

This business is 20+ years old with a real shop, real stockrooms, and stock depth their competitors don't carry. Their buyers' main worry is being sold to by a dropshipper who'll be gone next year and can't fill a 45-pair order in the right sizes.

**Every design decision should make the business feel physical, established, and still there next year.** Real photography of the actual shop beats any illustration, icon set, or stock image. If a choice makes the site look like a slick new DTC brand, it's the wrong choice.
