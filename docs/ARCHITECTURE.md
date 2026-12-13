# Architecture

BastaPack is the internal operations app of Basta Dagim (בסטה דגים), a fish shop at Mikve Israel 22, Tel Aviv. Staff collect online orders, pack them by weight, invoice business clients in morning (Green Invoice), plan and run deliveries, and talk to a WhatsApp assistant (Emily / אמילי) that creates business orders from chat messages.

State of this document: 13/12/2026, git `main` after migration 0030. Everything described here is live.

## 1. System overview

```
                       ┌──────────────────────────────────────────────────────────┐
  Staff tablet/phone   │  GitHub Pages  https://omere295.github.io/bastapack/      │
  (Hebrew RTL PWA) ───►│  web/  static ES modules, no build step                  │
                       └───────────────┬──────────────────────────────────────────┘
                                       │ HTTPS (PostgREST, Auth, Storage, Functions)
                       ┌───────────────▼──────────────────────────────────────────┐
                       │  Supabase project "bastapack" (ref hpfxgqsgshglaiwrtogb,  │
                       │  eu-central-1 Frankfurt, Postgres 17)                     │
                       │   • Postgres: tables + RLS + SECURITY DEFINER RPCs        │
                       │   • Auth: e-mail/password logins, role in app_metadata    │
                       │   • Storage: private buckets `deliveries`, `docs`         │
                       │   • pg_cron + pg_net: schedules that call Edge Functions  │
                       │   • Vault: `morning_cron_key`                             │
                       │   • Edge Functions (Deno):                                │
                       │       email-intake  morning  route  whatsapp  wa-setup    │
                       │       users  docs  backup  (notedebug = retired)             │
                       └──┬─────────────┬──────────────┬──────────────┬───────────┘
                          │             │              │              │
          Gmail (Apps Script)   morning / Green   Google Maps     Meta WhatsApp
          shop order mailbox    Invoice API       Geocoding +     Cloud API  +  Anthropic
          → email-intake        (clients, items,  Routes API      Messages API (Emily)
                                 delivery notes)
```

## 2. Repository layout

| Path | What it is |
| --- | --- |
| `web/index.html`, `web/app.js` | The single-page app: state, rendering (string templates), event handling. ~1.8k lines, sectioned with `/* ---------- … ---------- */` banners |
| `web/styles.css` | All styles. Light/dark via CSS variables. Tablet-first, phone breakpoints |
| `web/config.js` | Public Supabase URL + publishable key, fixed login map, refresh interval |
| `web/lib/*.js` | Pure, unit-tested logic shared by app, demo and (for some files) Edge Functions |
| `web/lib/backend.js` | `SupabaseBackend`: the only module that talks to Supabase (REST, RPC, Storage, Functions, token refresh) |
| `web/lib/demo-backend.js` | `DemoBackend`: in-memory twin with the same rules; used by `?demo` and the UI tests |
| `supabase/migrations/0001…0031_*.sql` | The whole database, in order. Never edit an applied migration; add a new one |
| `supabase/functions/<name>/index.ts` | Edge Functions (Deno) |
| `supabase/functions/_shared/*.js` | Code shared by functions; `money.js` and `users.js` are byte-identical copies of `web/lib/` (tests enforce it) |
| `integrations/gmail-to-bastapack.gs` | Google Apps Script that forwards ClickEat order e-mails to `email-intake` |
| `design/phase1-preview.html` | The approved clickable preview (look, wording, flows) |
| `tests/*.test.mjs` | Node built-in test runner: logic, ClickEat parser, route rules, assistant |
| `tests/ui.spec.py` | Playwright walk-through of the demo app (133 checks, several browser contexts and viewports) |
| `.github/workflows/checks.yml` | CI: syntax, unit tests, UI walk-through, then GitHub Pages deploy |
| `docs/` | Guideline, architecture, data model, security, operations, decisions, history |

### `web/lib` modules

| Module | Responsibility | Used by |
| --- | --- | --- |
| `days.js` | Asia/Jerusalem dates, working days (Mon–Fri delivery, Sun pickup only, Sat closed, holidays), labels | app, demo, tests |
| `money.js` | Private price differences, business totals, whole-shekel lines, handling fee (incl. oyster boxes), ₪50 delivery under ₪1,200, `priceForTotal` for morning lines | app, demo, `morning` function (copy) |
| `csv.js` | CSV building (Excel-safe, BOM, Private + two blank lines + Business) | app |
| `route.js` | Distance in metres, route lock after 22:00, first route day, delivery block rules, leg lists | app, demo, tests |
| `prep.js` | "הכנה" summary: planned vs packed per product, split or together | app |
| `dlist.js` | "רשימת משלוחים" rows: short cities, short addresses, ≥15 rows | app |
| `pdf.js` | Minimal PDF writer from JPEG pages (A4 portrait or landscape), SHA-256, canonical JSON | app (delivery certificate, delivery list) |
| `users.js` | Permissions, tags, defaults, `checkUserChange` rules, username → login e-mail | app, demo, `users` function (copy) |

## 3. Front end

- **No framework, no bundler, no npm dependencies.** ES modules loaded directly by the browser. Rationale: the build environment could not reach npm/CDNs, the app is small, and the owner cannot maintain a toolchain. See `docs/DECISIONS.md` (D-03).
- **Rendering model:** one global state object `ui` plus loaded data `D`. `render()` rebuilds the main HTML from template strings and restores focus/scroll. All user input goes through one delegated `click` handler keyed by `data-act="action:arg1:arg2"` and one `change`/`input` handler. Every interpolated value passes through `esc()`.
- **Data loading:** `reload()` calls `B.loadAll(since)` (orders of the last 35 days and later, products, clients, holidays, settings, prices, review queue, memory, deliveries, requests, the signed-in user's `staff_users` row). Auto-refresh every `REFRESH_MS` (8 s) while the tab is visible and no modal or write is in progress; also on returning to the tab.
- **Writes:** always through `act(fn, opts)` → backend RPC → reload. The database decides; the UI only reflects.
- **Permissions in the UI:** `can(perm)` reads `D.me` (staff_users). Screens, buttons and prices follow it. The database enforces the two server roles (see SECURITY.md).
- **PDFs:** generated in the browser on canvas → JPEG → `pdf.js` writer (delivery certificate, delivery list). Delivery list and morning notes open in a new tab through a one-hour signed Storage link (`openPdfTab`).
- **Demo mode:** `?demo` swaps `SupabaseBackend` for `DemoBackend` (same method names, same rules, invented data). `?hour=NN` pins the hour for route-lock tests.
- **Cache busting:** CI stamps `?v=<sha>` on every module import at deploy time so tablets always load the newest version.

## 4. Back end

### 4.1 Database

Postgres with row-level security on every table. Reads mostly via RLS `select` policies; **all writes to orders go through `SECURITY DEFINER` RPCs** that check the caller's role (`require_admin()`, `is_staff()`), validate business rules, and append to `activity_log` (actor = employee / admin / whatsapp / system). See `docs/DATA_MODEL.md` for every table and function.

Key rules enforced in SQL:
- Order lifecycle `new → packed → fired` (business only); `pack_order` refuses while any live item is unconfirmed; fired orders are locked (`editable_order`) except `reopen_order` (admin).
- Soft delete (`deleted_at`), restore within 3 days, nightly `purge_deleted_orders`.
- Business orders only use business-catalog products, private orders only website products (trigger `order_items_catalog`).
- FIRE is idempotent: `claim_fire` → morning → `finish_fire` / `release_fire`.
- Deliveries: `mark_delivered` checks distance to the stop (≤300 m + GPS accuracy for drivers; admins anywhere).
- morning sync keeps manual changes (`address_manual`, `phone_manual`).

### 4.2 Edge Functions

| Function | Auth | Purpose |
| --- | --- | --- |
| `email-intake` | `x-intake-secret` header (secret `INTAKE_SECRET`), JWT off | Receives ClickEat e-mails from the Gmail Apps Script, parses (`_shared/clickeat.js`), calls `ingest_email` |
| `morning` | JWT (admin) or `x-cron-key` for sync/price_history | `test`, `sync_clients`, `sync_items`, `fire` (delivery note type 200, e-mailed to client), `price_history` |
| `route` | JWT (staff; optimize/reorder admin) or `x-cron-key` | `optimize`, `reorder`, `progress`, `eta`, `eta_setup`, `eta_test`, `cleanup` |
| `whatsapp` | JWT off; Meta signature (`WHATSAPP_APP_SECRET`) or `x-internal-key` (cron key) | Meta webhook + Emily. Logic in `_shared/assistant.js` |
| `wa-setup` | JWT off; `?key=<WHATSAPP_VERIFY_TOKEN>` | One-click: subscribe the WhatsApp Business Account to the app |
| `users` | JWT, caller verified via `/auth/v1/user`; must have `users` permission | List/create/update/delete staff logins and permissions |
| `docs` | JWT, staff | Copies a morning delivery note into Storage `docs/notes/<order>.pdf`, returns 1-hour signed link |
| `backup` | x-cron-key (operator, from SQL `backup_cron()`) | Full data backup: every public table + login list as one JSON in the private `backups` bucket, 7-day signed link (0031) |
| `notedebug` | — | Retired stub (returns 410). Safe to delete |

### 4.3 Scheduled jobs (pg_cron)

| Job | Schedule (UTC) | Does |
| --- | --- | --- |
| `morning-sync-items` | `0 3-18 * * *` | `morning_cron('sync_items')` — business catalog hourly 05–20 Israel |
| `morning-sync-clients` | `15 4,12 * * *` | `morning_cron('sync_clients')` — twice a day |
| `whatsapp-requeue` | `* * * * *` | Re-queues unanswered WhatsApp messages (per-person FIFO) |
| `delivery-eta` | `*/10 4-19 * * 0-5` | `route_cron('eta')` — arrival times + 3-hour message |
| `eta-template-check` | `7 * * * *` | Submits / follows the Meta template `order_on_the_way` |
| `delivery-files-cleanup` | `30 1 * * *` | `route_cron('cleanup')` — delete proof files older than 5 days |
| `orders-purge` | `15 2 * * *` | `purge_deleted_orders()` — deleted > 3 days |

`morning_cron()` / `route_cron()` call the functions through `pg_net` with the public anon JWT and the Vault secret `morning_cron_key` as `x-cron-key`; the functions verify it with `check_cron_key()`.

## 5. Main flows

### 5.1 Private order (website → packing)
1. ClickEat sends an e-mail from `noreply@click-eat.co.il` to the shop mailbox.
2. Apps Script (every minute) posts new messages to `email-intake`, labels them `BastaPack` when acknowledged.
3. `parseClickEatOrder` reads the fixed tables (never payment/card data). Problems → status `review` (Needs review page, original HTML kept without the payment table).
4. `ingest_email` creates/updates the order (website number = order number), items by product unit.
5. Staff weigh each item; `set_item_final` confirms; `pack_order` when all are confirmed. Price difference = (final − ordered) × (line price ÷ ordered amount), whole shekels.

### 5.2 Business order (WhatsApp → FIRE)
1. Allowed number writes to Emily. `whatsapp` saves the message, shows "typing…", enqueues via `wa_enqueue` (pg_net) — Meta gets 200 immediately.
2. A separate request answers it: per-person lock (`wa_claim`), multi-order messages split (`wa_split`) and worked in parallel, Claude (Anthropic API) with tools → `wa_*` RPCs.
3. Prices: client price → last price paid in morning (`price_history`) → regular list price; never blocks.
4. Staff pack. Admin presses FIRE → `morning` builds the delivery note: whole-shekel lines (`priceForTotal`), handling fee per kg (oyster boxes 48 = 5.5 kg), ₪50 delivery under ₪1,200, `rounding: true`, e-mailed to client e-mails in morning.

### 5.3 Delivery day
`route.optimize` geocodes (cache), puts central Tel Aviv first (`route_center_km`), Google Routes for order and legs. Driver marks "נאסף" (`mark_picked_up`) → `eta` computes arrivals with live traffic + 3.5 min per stop → private customers ≤3 h away get the approved WhatsApp template once (when `eta_notify` is on). DELIVERED (`mark_delivered`) with GPS, optional receiver/signature/photo (kept 5 days). `progress` recomputes the remaining legs.

## 6. Conventions

- Language: UI strings Hebrew; code, identifiers and comments English; comments explain *why* and name the owner decision and date when a rule came from him.
- Money: ₪, `numeric` in SQL; whole-shekel line totals (07/12/2026).
- Dates: `date` columns in Asia/Jerusalem calendar days; timestamps `timestamptz`.
- Error messages raised in SQL/functions are Hebrew and shown to staff as-is.
- No emoji in the app UI (text marks ✓ ✕ → ⌂ allowed). WhatsApp messages may use emoji.
- Every rule that exists in SQL and in `demo-backend.js` must change in both (tests exercise the demo).
