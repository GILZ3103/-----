# Technical spec

## Stack

**Astro → Cloudflare Pages.**

Astro because the site is content, not application — ship near-zero JS. Cloudflare Pages because the owner already runs a Cloudflare Worker, D1 and R2 on the same account, so it's one dashboard, one bill, and free at this traffic level.

Alternatives are acceptable if justified, but must be static-output and deployable to Cloudflare Pages. Do not introduce a headless CMS, a database, or a Node server — nothing here needs one.

**Images** to R2 or Cloudflare Images. Do not commit photography to git.

## Languages

BM primary, English secondary. `/tempahan-berkumpulan` is BM only.

- BM at root (`/borong`), English under `/en/` (`/en/borong`)
- `hreflang` on every translated pair
- `lang` attribute correct per page
- Visible language switcher, but BM is the default landing for all traffic

Owner writes and approves BM copy. Do not machine-translate.

## Structured data — required

| Schema | Where |
|---|---|
| `LocalBusiness` | Home + `/hubungi`. Geo coordinates, `openingHours`, `areaServed`, `telephone`, `sameAs` for marketplace and Facebook profiles |
| `Organization` | Site-wide. `foundingDate` — this is the differentiator, mark it up. |
| `Product` + `Offer` | Each product block. Include `size` range. |
| `FAQPage` | `/borong` and `/tempahan-berkumpulan` FAQ blocks |
| `BreadcrumbList` | All pages |

Validate against Google Rich Results Test before handover.

## AI search access — required

`/llms.txt` at root: what the business is, what it sells, size range, MOQ, coverage, founding year, contact. Concrete facts, no marketing copy.

`robots.txt` must **allow**: `GPTBot`, `OAI-SearchBot`, `PerplexityBot`, `ClaudeBot`, `Google-Extended`, `CCBot`.

This is deliberate — the owner wants AI engines citing them. Do not block AI crawlers by default.

## Attribution

Every `wa.me` link carries `&src=` with the page tag (`web-home`, `web-borong`, `web-kumpulan`, `web-about`, `web-contact`). Non-negotiable — the owner tracks which page produces conversations and it's the only measurement the site has.

## Performance targets

Tested on throttled mobile, not desktop:

- LCP under 2.5s on 4G
- CLS under 0.1
- Lighthouse mobile 90+ performance, 95+ accessibility
- Total page weight under 1MB including hero image
- Images: WebP/AVIF, responsive `srcset`, lazy-loaded below the fold

Photography is the point of this site, so image optimisation is the main performance work. Budget time for it.

## Accessibility

WCAG 2.1 AA. Real contrast ratios — this gets read on a phone in daylight. Tap targets 44px minimum. Keyboard navigable. Alt text on every photo, in the page's language.

## Analytics

Cloudflare Web Analytics (free, no cookie banner needed) **or** Plausible. Do not install Google Analytics or Meta Pixel in v1 — no cookie consent requirement means no consent banner, which is one less thing between the reader and the WhatsApp button.

## Definition of done

- [ ] Five pages live on the production domain
- [ ] BM and EN complete except `/tempahan-berkumpulan` (BM only)
- [ ] All structured data validating
- [ ] `llms.txt` live, robots.txt allowing AI crawlers
- [ ] Every `wa.me` link carrying its `src` tag, tested end to end on a real phone
- [ ] Group-buy PDF downloadable
- [ ] Lighthouse mobile 90+/95+
- [ ] Submitted to Google Search Console, sitemap accepted
- [ ] Domain linked from GBP, Facebook, and all marketplace profiles
- [ ] Owner can update prices and hours without a developer — document how, even if that's a markdown edit and a push
- [ ] Handover doc: how to deploy, where images live, how to add a page
