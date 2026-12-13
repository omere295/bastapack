# Project history

How BastaPack came to be, in order. Built from the git history (46 commits, 15/11–07/12/2026), the approved build prompt and its Q&A (27/10/2026), the project notes, and the work-session summaries. Verbatim requests from the owner are kept in the private handoff folder (`private/conversation-log.md`), not in this public repository.

## 27/10/2026 · Planning and approval

- The owner described the shop's daily work: private (B2C) orders arrive by e-mail from the website (ClickEat); business (B2B) orders arrive by WhatsApp from restaurants; everything is packed at the shop, weighed, invoiced in morning (Green Invoice) for businesses, and delivered by a driver from Mikve Israel 22.
- Claude researched the four integrations (ClickEat e-mails, WhatsApp Cloud API, morning API incl. its June 2026 change, Google route optimisation), read sample order e-mails from the shop's Gmail, and asked 17 questions. The answers became decisions 1–17 (`build-guideline.md`).
- A clickable Hebrew preview (`design/phase1-preview.html`) was built and approved, and the build prompt was approved as v1. The app was named BastaPack.

## 15/11/2026 · Phases 1–4 in one day (commits b38a014 … e5b8a3e)

- Foundation: guideline, CLAUDE.md, preview, core schema (0001), packing functions (0002), login roles (0004).
- Core app on the live database: both sections, packing flow, edit/delete, Trash, bulk + CSV, price differences.
- Decision: no Vercel (free plan forbids commercial use); GitHub Pages + Supabase. The repo was prepared for public visibility (history cleaned) and made public.
- E-mail intake live: parser, `email-intake` function, Gmail Apps Script, "מיילים לבדיקה" page (0005–0006).
- morning: FIRE creates delivery notes; client sync (0007). ~1,900 clients → search instead of long lists.
- Look: logo in white on a deep sea-blue header; version stamping so tablets load the newest app.
- Deliver page: Google route optimisation, reorder, drive times, Waze links, A4 print; route end can be a custom address (0008–0009).

## 23/11/2026 · Phase 5: Emily (commits f44e984 … ce15fe1)

- WhatsApp assistant: webhook function, assistant logic with tools, YES-in-code safety, tests (0010). Named Emily (אמילי) by the owner. `wa-setup` one-click link; permanent System User token; prompt caching and typing indicator.
- Business products come from morning as a separate catalog (0011–0012); routes put central Tel Aviv first.
- Emily can order pieces of weighed products and add item notes (0013). Automatic morning sync by cron (0014).

## 26/11/2026 · Emily at scale (commits 7529141 … f6af03d)

- Each WhatsApp message answered in its own request (0015) after background work was being cut off; per-person queue in order and multi-order messages split (0016–0017).
- Weights to 3 decimals; order history by date range.
- Business prices: client price if saved, otherwise morning's regular price. Emily's permanent memory and "special prices?" question (0018). Past prices from morning documents (0019). One "בוצע" summary for multi-order messages; prices never block an order (0020).

## 02/12/2026 · Deliveries and money rules (commits 78899ea … 4e48699)

- Deliveries confirmed on site with GPS, optional signature/photo, proof PDF with SHA-256 fingerprints; admin-only reorder locked after 22:00; legs recalculated after each delivery (0021).
- Business handling fee (SKU 000) per kg; the product's unit decides website intake; website fish by units, business versions by kg (0022). FIRE uses morning item names; fee item found by name because "משלוח" shares code 000.
- Business client addresses editable in the app and by Emily and kept through the sync (0023).
- Admin delete of any order incl. fired, 3-day "נמחקו לאחרונה", reopen a fired order after a red warning; the driver page shows deleted and replaced notes (0024).

## 07/12/2026 · Big feature day (commits 8855b67 … 155aa5a)

- Emily without GitHub: app change requests saved in the app; client phone/contact tool; her real actions shown back in her history; FIRE rounds to whole shekels (0025).
- Driver "נאסף" (on the way), admin changes to a delivery (picked up by client, postponed, one-time address), live arrival times with traffic, the 3-hour WhatsApp template to private customers (0026–0027; sending stays off until business verification).
- הכנה screen (ordered vs packed per product, %); no emoji in the app (text marks stay); "ביטול איסוף". Emoji allowed on WhatsApp (same-day correction).
- morning emails the delivery note to the client; the note opens from the "הופקה · מורנינג #" chip; whole-shekel product lines; ₪50 business delivery under ₪1,200; oyster boxes for the handling fee; admin bulk edit (0028).
- אין במלאי while packing, order notes and the new-order form layout, users and permissions (Super Admin / Admin / Employee / Driver), רשימת משלוחים PDF in the owner's paper format (0029).
- Delivery note and deliveries list open in a new browser tab through the private `docs` bucket; landscape list replaces print; yellow אין במלאי next to the weight; business viewing vs packing permission (0030).
- Answer given that day: all private orders imported from e-mail carry the website's order number; private orders created by hand get `M-` numbers (from M-501).

- The same evening the owner added the first new login through the Users screen: a driver (details in the private handoff).

## 08–12/12/2026 · In use

- Meta approved the `order_on_the_way` template (status APPROVED, recorded by the hourly check on 08/12). Orders keep arriving daily (174 orders by 13/12). No open app change requests.

## 13/12/2026 · Handoff

- The owner asked for a complete handoff so another Claude account can continue as if it were the original builder.
- Verified that the live database equals the migrations (all 61 functions compared), and that deployed functions equal the repo.
- Cleanup: removed the unused morning `doc_pdf` action and front-end `deliveryNote()`, removed `.pdfview` CSS, `notedebug` reduced to a retired stub; prep screen defaults to the next day with orders (Sunday test fix).
- Added engineering documentation (`docs/`), `CHANGELOG.md`, `package.json` scripts, `.editorconfig`, and the handoff package.
