# Pages — v1

Five pages. Product category pages come in phase 2; don't build them now.

## Global

**WhatsApp is the only conversion path.** No contact forms anywhere on the site. This market does not fill forms — they message. Every page carries a visible WhatsApp CTA, sticky on mobile.

Every `wa.me` link carries a source tag so the owner can tell which page produced a conversation:

```
https://wa.me/60XXXXXXXXX?text=Saya%20nak%20tanya%20pasal%20borong&src=web-borong
```

Tag per page: `web-home`, `web-borong`, `web-kumpulan`, `web-about`, `web-contact`.

Header: shop name, nav, WhatsApp button. Footer: address, hours, phone, SSM number, WhatsApp, marketplace links, Maps link.

---

## `/` — Home

**Reader:** everyone. Must orient in under five seconds.

- Hero: real photo of the shop or stocked shelves. One line of what they do, where, and how long. Not a slogan — a fact.
- Three product blocks: school shoes, nurses' shoes, kawad kaki shoes. Photo + one line each. Link to WhatsApp, not to a cart.
- Proof strip: years trading, size range UK 3–13, delivery coverage, stock held
- Two clear paths: **"Beli untuk anak"** (retail → marketplace links + shop address) and **"Beli borong / tempahan berkumpulan"** (→ `/borong` and `/tempahan-berkumpulan`)
- Shop location with map, hours, WhatsApp

The split into retail vs bulk needs to happen above the fold on mobile. Two very different readers land here.

---

## `/borong` — Wholesale

**Reader:** a retailer or online seller looking for a supplier. Commercially literate, screening fast, will leave if the numbers aren't visible.

Must contain, stated plainly:

- MOQ
- Tier pricing bands (owner supplies — may be "from RM X" rather than a full table)
- Size runs available per product
- Lead time
- Delivery coverage and freight terms
- Payment terms
- Stock capacity — how many pairs they can hold and ship
- SSM registration number
- Product range with real photos

**Do not hide pricing behind an enquiry gate.** The whole point is that a reseller can qualify themselves in thirty seconds. Gating it loses them to a competitor who doesn't.

FAQ block, marked up as `FAQPage` — these questions get pulled into AI answers:
*Berapa minimum order? · Boleh hantar ke luar Perak? · Ada sample? · Berapa lama lead time? · Boleh jadi pengedar?*

---

## `/tempahan-berkumpulan` — Club group orders

**Malay only.** No English version.

**Reader:** a *guru penasihat* organising shoes for 40+ club members. Volunteering on top of a full teaching load. Has no budget, no purchase order, and personal reputation on the line if it goes wrong.

Their fear is not price. It's: wrong sizes, chasing forty people for money, and looking foolish in the staffroom.

The page must answer that fear in order:

1. **How it works** — four or five numbered steps, plainly
2. **You don't handle money** — each member pays directly; the organiser never collects cash
3. **One box, every pair labelled by student name** — the organiser opens it and hands them out
4. **Size collection form** — downloadable/linked, ready to forward to a group chat
5. **Foot measuring guide** — printable, so members measure at home
6. **Exchange window** — stated as policy, not negotiation
7. **Club fund rebate** — owner will supply terms
8. **Downloadable one-page PDF** the organiser can paste into a WhatsApp group. This is a required deliverable, not optional.
9. WhatsApp CTA — one person, fast replies

Design for reassurance. Calm, generous whitespace, no urgency devices, no countdowns, no "limited time." An anxious volunteer reading this on a phone between classes should finish it feeling that nothing can go wrong.

---

## `/tentang-kami` — About

**The most important page on the site.** Not filler.

This is the moat. A competitor five months old cannot produce this page, and it's what a reseller or college reads before deciding the business is real.

- Founding year, stated as a fact
- The family, named, with a photo
- The shop then and now — old photos if they exist
- Stockroom photos. Actual inventory is the argument.
- Schools and institutions supplied over the years
- What they don't do: no trend chasing, no dropshipping, same size range every year

Written in first person, plainly. No corporate history voice. Owner supplies the facts and the story.

---

## `/hubungi` — Contact

- Address, embedded map, Google Maps link, Waze link
- Opening hours
- Phone and WhatsApp
- Marketplace shop links
- Facebook page
- Parking or landmark note if it helps people find the shop

`LocalBusiness` structured data lives here and on the home page.

---

## Deliberately excluded from v1

Cart or checkout · user accounts · blog · contact forms · newsletter signup · live chat widget · product category pages · English version of `/tempahan-berkumpulan`
