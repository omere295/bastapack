# Decision log

Architecture and product decisions, newest last. Each entry: date, decision, reason, consequence. Dates are when the owner decided or approved (Asia/Jerusalem). Product rules decided in the approved build prompt (27/10/2026, decisions 1–17) are in `build-guideline.md` and not repeated here.

## D-01 · 27/10/2026 · Build prompt approved as the source of truth
The plain-language build prompt (Claude Doc "Basta Dagim Orders App — Build Prompt (Approved v1)") is the contract. `docs/build-guideline.md` is its repository copy. A request that conflicts with it is pointed out and the guideline is updated first.

## D-02 · 27/10/2026 · Approved clickable preview defines the look
`design/phase1-preview.html` (self-contained, sample data) was approved for look, wording and flows. The real app keeps them unless the owner asks otherwise.

## D-03 · 15/11/2026 · Static front end + Supabase; no Vercel
Hosting is GitHub Pages for `web/` and Supabase for database, auth, storage, functions and cron. Vercel was rejected: its free (Hobby) plan forbids commercial use. Consequence: all server logic is Postgres functions or Deno Edge Functions.

## D-04 · 15/11/2026 · Public repository
The owner chose a public repo for free GitHub Pages instead of paying for private hosting. Consequences: no secrets or personal data in the repo, ever; history cleaned before going public; the owner's phone number lives only in the database.

## D-05 · 15/11/2026 · No build step, no npm packages
The build workspace cannot reach npm or CDNs, and a shop app this size does not need a framework. Plain ES modules, logic in small tested modules under `web/lib/`, screens in `web/app.js`. Front-end logic is tested with `node --test`; the UI with a Playwright walk-through of the demo.

## D-06 · 15/11/2026 · Database functions own the rules
Every order change is a `SECURITY DEFINER` RPC that checks the caller's role, validates state and writes `activity_log`. The browser cannot write tables directly. The in-memory `demo-backend.js` mirrors the same rules so the UI tests and the `?demo` mode behave like production.

## D-07 · 15/11/2026 · E-mail intake through a Gmail Apps Script
ClickEat has no API or webhook for orders. A Google Apps Script in the shop's Gmail pushes ClickEat e-mails every minute to the `email-intake` function (shared secret), which parses them deterministically (`_shared/clickeat.js`, tested on real fixtures) rather than with AI. Anything unclear goes to "מיילים לבדיקה" instead of being guessed. Card digits are never read.

## D-08 · 15/11/2026 · morning is the client master
Business clients are synced from morning (no separate CRM); the app keeps a copy for fast search and adds aliases and per-client prices. FIRE creates a delivery note (type 200) in morning.

## D-09 · 23/11/2026 · WhatsApp assistant "Emily" on Meta Cloud API directly
Direct Meta Cloud API (no Twilio), a dedicated number, a permanent System User token named "Emily". Claude (Anthropic API) with tools; every risky step needs the owner's YES in code, not in the prompt.

## D-10 · 23/11/2026 · Two product catalogs
`private` products come from website orders; `business` products come from morning items (SKU in morning's name field, product name in its description). A trigger keeps each order on its own catalog. Reason: website and morning names, units and prices differ and are maintained by different people.

## D-11 · 23/11/2026 · Routes put central Tel Aviv first
Stops within `route_center_km` (default 4 km) of the shop go first, then the rest, each part optimised by Google. Matches how the driver works. End: shop (default), last stop, or a custom address.

## D-12 · 26/11/2026 · One request per WhatsApp message, in order per person
Background work after the webhook response was cut off after about a minute, so each message is queued (`wa_enqueue` via pg_net) and answered in its own function call, with a per-phone lock for order and a cron re-queue every minute. Messages with several orders are split into one job per order and answered with one summary.

## D-13 · 26/11/2026 · Prices never block an order
Emily never stops an order for a missing price: a new client gets his last morning prices (or regular prices), an item without a client price gets his last paid price or the regular one. She asks only critical questions (client, product, day).

## D-14 · 02/12/2026 · Deliveries are confirmed on site
`mark_delivered` checks GPS distance to the route point (driver within 300 m + accuracy; admin anywhere). Signature/photo stored privately for 5 days. Reordering stops is admin-only and locked for past days and today from 22:00.

## D-15 · 02/12/2026 · Product unit decides intake; business handling fee
The product's unit (kg or units) decides how website e-mails (which list both) are read. Business orders get "אגרה טיפול ואריזה" (SKU 000) per kg of weighed items. Because "משלוח" also uses SKU 000 in this morning account, the fee item is found by name. (Lesson saved for future customers: check for duplicate SKUs at setup.)

## D-16 · 02/12/2026 · Soft delete, 3-day trash, fired orders can be reopened
Admins can delete any order incl. fired ones; deleted orders are restorable for 3 days, then purged nightly. A fired order can be reopened for editing (old note kept in `previous_docs`) after a large red warning, because the morning document does not change automatically.

## D-17 · 04/12/2026 and 07/12/2026 · Whole shekels
FIRE sends `rounding: true` (04/12). From 07/12 every product line total is a whole shekel in the app and in morning (`lineTotal`, `priceForTotal` chooses the unit price so quantity × price equals the whole total).

## D-18 · 07/12/2026 · No emoji in the app; emoji fine on WhatsApp
Colour pictures never appear in the app or in replies to the owner; plain text marks (✓ ✕ → ⌂) in the text colour are fine. WhatsApp messages (Emily, templates) may use emoji.

## D-19 · 07/12/2026 · App change requests are stored, not executed by Emily
There is no GitHub connection from the server. After the owner's YES, Emily saves the request in `app_requests`; the next Claude session does it and marks it done. (`GITHUB_TOKEN` would open an issue instead; not set.)

## D-20 · 07/12/2026 · Business delivery fee
Business delivery orders under ₪1,200 before VAT get "משלוח" ₪50 + VAT automatically; a client price for the משלוח item overrides it (0 = free).

## D-21 · 07/12/2026 · Oyster boxes count by weight
Products can declare a box size (`box_units`, `box_kg`); oysters (גילארדו, יוטה): 48 pieces = 5.5 kg, so pieces count toward the handling fee by weight.

## D-22 · 07/12/2026 · Users and permissions
Tags Super Admin / Admin / Employee / Driver plus per-user permissions; managed by the `users` Edge Function (service role). The database keeps two roles (admin/employee) derived from the permissions; screens follow the permissions. Business permission split into viewing and packing (0030).

## D-23 · 07/12/2026 · PDFs open in a new browser tab
morning's own note link downloads as an attachment, which phones show badly and the in-app pdf.js viewer did not fix. The `docs` function copies the note into the private `docs` bucket and returns a signed link served inline; the deliveries list PDF is saved there too. The tab is opened synchronously (to avoid pop-up blocking) and then pointed at the link. Replaced the earlier print view and share sheet.

## D-24 · 13/12/2026 · Handoff documentation
Engineering docs (`docs/*.md`), `CHANGELOG.md`, `package.json` scripts and `.editorconfig` added; dead code removed (morning `doc_pdf`, `deliveryNote()`, `.pdfview`), `notedebug` reduced to a 410 stub.
