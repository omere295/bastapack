# Testing

Two suites, both run locally and on every push by `.github/workflows/checks.yml`. Nothing is pushed red.

## 1. Unit tests — `node --test tests/*.test.mjs` (70 tests)

Pure logic, no network, no database. Node ≥ 22, no packages.

| File | Tests | Covers |
| --- | --- | --- |
| `logic.test.mjs` | 25 | Israel-time days and working days (`days.js`); private price differences, business totals, whole-shekel lines, `priceForTotal`, handling fee incl. oyster boxes, ₪50 delivery rule (`money.js`); CSV layout (`csv.js`); הכנה (`prep.js`); users and permissions rules (`users.js`); delivery-list layout (`dlist.js`); that `_shared/money.js` and `_shared/users.js` are byte-identical to the front-end copies |
| `assistant.test.mjs` | 31 | Emily (`_shared/assistant.js`) with fake dependencies: allowed numbers, duplicate delivery, YES/NO handling in code, owner-only actions, prices never block, morning price history, multi-order split and summary, memory, client details tool, actions shown back, emoji rules |
| `clickeat.test.mjs` | 6 | E-mail parser on two anonymised fixtures in the exact ClickEat e-mail format in `tests/fixtures/`: delivery, pickup, card digits never read, inconsistent totals reported, missing address reported, non-order e-mails |
| `route.test.mjs` | 8 | `route.js` (distance, 22:00 lock, 300 m rule, legs before/after deliveries) and `pdf.js` (valid PDF structure, SHA-256 fingerprints) |

Rule: logic that decides money, days, permissions or parsing lives in a module under `web/lib/` or `supabase/functions/_shared/` and gets a unit test. Screens call these modules.

## 2. Browser walk-through — `python3 tests/ui.spec.py <url>` (133 checks)

Playwright (Chromium, Python 1.48) drives the real `web/` app in `?demo` mode, where `web/lib/demo-backend.js` replaces Supabase with an in-memory store that follows the same rules as the SQL functions (seeded relative to today: next delivery days, a Sunday, an overdue day). It logs in as each role and walks every flow: packing, editing, manual orders, bulk + CSV, pickup toggle, FIRE (demo morning), delete/trash/restore, admin edit after FIRE, delivery with signature/photo, history range, employee and driver views, נאסף, arrival times, reschedule/one-time address, business money rules, bulk edit, phone layout, אין במלאי, order notes, users and permissions, business view-only, הכנה, dark mode on a phone. Every page also records JavaScript errors (`pageerror`); any error fails the run. (The no-emoji rule is checked by review and by the `noEmoji` unit test for Emily's app texts; a UI check that scans page text for emoji would be a cheap addition.)

```bash
cd web && python3 -m http.server 8765 &      # or: npm run serve
python3 tests/ui.spec.py http://localhost:8765/
```

Exit code is non-zero if any check fails; failures are printed with the check's message.

Notes:
- Headless Chromium downloads PDFs instead of showing them, so PDF tabs are checked through `window.__bastapack.lastTab` (the URL the tab was sent to).
- `?hour=NN` pins the hour for the 22:00 route-lock checks.
- The suite depends on today's weekday through the seed (see OPEN_ITEMS #8).

## 3. When SQL rules change

Change the SQL function (new migration) **and** `demo-backend.js` the same way, add or adjust a UI check, and for money/permission rules a unit test in `web/lib`. After applying the migration, compare live behaviour with a quick SQL call as an admin-less service query, or by using the app.

## 4. Edge Functions

There is no local Deno runtime in the build workspace. Shared logic (`assistant.js`, `clickeat.js`, `money.js`, `users.js`) is unit-tested in Node; the thin `index.ts` wrappers are smoke-tested after each deploy (OPERATIONS §5).

## 5. Manual acceptance after a release

Open the live app on a phone and a tablet, log in as admin, open today's orders, the deliver page, הכנה and Settings; for morning-related changes, FIRE one real order and compare the note.
