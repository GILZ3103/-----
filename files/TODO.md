# Master TODO — website v1

**[OWNER]** = shop owner · **[DESIGNER]** = designer/developer

Designer tasks in Stage 2 onward are blocked until the Stage 0 owner items land. Chase them on day one.

---

## Stage 0 — Owner supplies (blocks everything)

### Domain
- [ ] **[OWNER]** Choose and register. `.com.my` carries more local trust, needs SSM, ~RM100/yr. `.com` ~RM50/yr.
- [ ] **[OWNER]** Add to Cloudflare, share access with designer

### Business facts — designer cannot write a page without these
- [ ] **[OWNER]** Founding year (exact)
- [ ] **[OWNER]** Full registered business name + SSM number
- [ ] **[OWNER]** Address, opening hours, phone, WhatsApp number
- [ ] **[OWNER]** Product list with sizes, colours, materials per line
- [ ] **[OWNER]** Retail prices
- [ ] **[OWNER]** **Wholesale tier pricing + MOQ** — blocks `/borong` entirely
- [ ] **[OWNER]** Lead times
- [ ] **[OWNER]** Delivery coverage and freight terms
- [ ] **[OWNER]** Payment terms for wholesale
- [ ] **[OWNER]** Stock capacity — pairs held, pairs shippable per week
- [ ] **[OWNER]** Group-buy terms: exchange window, club fund rebate, payment flow
- [ ] **[OWNER]** Schools and institutions supplied (named, with permission)
- [ ] **[OWNER]** Marketplace shop URLs — Shopee, Lazada, TikTok
- [ ] **[OWNER]** Facebook page URL

### Photography — the core asset, blocks all design work
- [ ] **[OWNER]** Shopfront exterior, clearly showing signage
- [ ] **[OWNER]** Interior wide shot, shelves full
- [ ] **[OWNER]** **Stockroom** — inventory depth is the argument the whole site makes
- [ ] **[OWNER]** Size range on display, showing the small-to-large spread
- [ ] **[OWNER]** Each product line, clean shot — school, nurses', kawad kaki
- [ ] **[OWNER]** Leather detail close-up, stitching and sole
- [ ] **[OWNER]** Staff or family, working, not posed
- [ ] **[OWNER]** Hands measuring a child's foot
- [ ] **[OWNER]** Old photos of the shop, if any exist — high value for `/tentang-kami`
- [ ] **[OWNER]** A packed and labelled club order box, if one can be staged

Phone camera in daylight is fine. Real beats polished. No stock images, no AI generation.

### Copy
- [ ] **[OWNER]** The story for `/tentang-kami` — first person, plain, how it started and what's changed
- [ ] **[OWNER]** Size collection form (Google Form or spreadsheet)
- [ ] **[OWNER]** Foot measuring guide content

---

## Stage 1 — Setup

- [ ] **[DESIGNER]** Astro project scaffolded in `website/`
- [ ] **[DESIGNER]** Cloudflare Pages connected, preview deploys on push
- [ ] **[DESIGNER]** BM/EN routing structure with `hreflang`
- [ ] **[DESIGNER]** R2 or Cloudflare Images set up for photography
- [ ] **[DESIGNER]** Base layout: header, footer, sticky mobile WhatsApp CTA
- [ ] **[DESIGNER]** Wordmark from shopfront signage, or a plain durable alternative

---

## Stage 2 — Build

Order matters. `/borong` first — it's the page with a live commercial deadline.

- [ ] **[DESIGNER]** `/borong` — BM
- [ ] **[DESIGNER]** `/borong` — EN
- [ ] **[DESIGNER]** `/tempahan-berkumpulan` — BM only
- [ ] **[DESIGNER]** Group-buy one-page PDF, forwardable to a WhatsApp group
- [ ] **[DESIGNER]** `/` — BM and EN
- [ ] **[DESIGNER]** `/tentang-kami` — BM and EN
- [ ] **[DESIGNER]** `/hubungi` — BM and EN
- [ ] **[OWNER]** Review and correct all BM copy — do not ship machine translation

---

## Stage 3 — Technical

- [ ] **[DESIGNER]** `LocalBusiness` with geo, hours, `areaServed`
- [ ] **[DESIGNER]** `Organization` with `foundingDate`
- [ ] **[DESIGNER]** `Product` + `Offer` per line
- [ ] **[DESIGNER]** `FAQPage` on `/borong` and `/tempahan-berkumpulan`
- [ ] **[DESIGNER]** Validate in Google Rich Results Test
- [ ] **[DESIGNER]** `/llms.txt` — facts only
- [ ] **[DESIGNER]** robots.txt allowing GPTBot, OAI-SearchBot, PerplexityBot, ClaudeBot, Google-Extended, CCBot
- [ ] **[DESIGNER]** `src` tags on every `wa.me` link, tested on a real phone
- [ ] **[DESIGNER]** Image optimisation — WebP/AVIF, `srcset`, lazy loading
- [ ] **[DESIGNER]** Lighthouse mobile 90+ performance / 95+ accessibility
- [ ] **[DESIGNER]** Cloudflare Web Analytics or Plausible
- [ ] **[DESIGNER]** sitemap.xml

---

## Stage 4 — Launch

- [ ] **[DESIGNER]** Production domain live, HTTPS, www redirect
- [ ] **[DESIGNER]** Google Search Console verified, sitemap submitted
- [ ] **[OWNER]** Add website URL to Google Business Profile
- [ ] **[OWNER]** Add to Facebook page
- [ ] **[OWNER]** Add to Shopee, Lazada, TikTok Shop profiles
- [ ] **[OWNER]** Confirm name, address and phone are **identical** across website, GBP, Facebook and all marketplaces
- [ ] **[DESIGNER]** Handover doc — deploy, add a page, swap an image, edit prices
- [ ] **[OWNER]** Test every WhatsApp link personally from a phone

---

## Phase 2 — after launch, not now

Product category pages · BM content articles (*"berapa kos kasut untuk 40 ahli kelab"*, *"cara mula bisnes kasut sekolah"*, *"panduan saiz kasut sekolah"*) · `/jadi-pengedar` dealer page · Search Console query review and rewrite

---

## Blocked-on list — check weekly

| Designer needs | From | Blocks |
|---|---|---|
| Domain + Cloudflare access | Owner | Everything |
| Wholesale pricing + MOQ | Owner | `/borong` |
| Photography set | Owner | All design |
| Founding year + story | Owner | `/tentang-kami` |
| Group-buy terms | Owner | `/tempahan-berkumpulan` + PDF |
| BM copy approval | Owner | Launch |

Nothing ships until the photography lands. It isn't decoration — it's the entire argument the site makes.
