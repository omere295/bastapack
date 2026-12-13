# BastaPack · בסטה דגים

Internal operations app for **Basta Dagim**, a fish shop in Tel Aviv: it collects online orders (website e-mails and a WhatsApp assistant), guides staff through weighing and packing, issues delivery notes in morning (Green Invoice), plans and tracks the delivery route, and shows the morning's preparation totals. Hebrew, right-to-left, used on a shared tablet, phones and a Mac.

Live: https://omere295.github.io/bastapack/ (staff login required) · Demo with sample data: https://omere295.github.io/bastapack/?demo (`admin/9999`, `basta/1234`, `nahag/5555`)

## Architecture in one paragraph

A static front end (plain ES modules, no build step) served by GitHub Pages talks to **Supabase**: Postgres with row-level security, where every order change is a role-checked `SECURITY DEFINER` function that writes an audit log; Supabase Auth for logins; private Storage for delivery proof and PDFs; and Deno **Edge Functions** for the integrations — ClickEat e-mail intake (pushed by a Gmail Apps Script), morning (clients, items, delivery notes, price history), Google Geocoding + Routes (route optimisation, live arrival times), WhatsApp Cloud API + Claude (the assistant "Emily"), and user management. `pg_cron` runs syncs, arrival times, the WhatsApp queue and clean-ups. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Repository

```
web/                    the app (GitHub Pages root)
  app.js                screens, state, event delegation
  lib/                  tested logic (days, money, csv, prep, route, users, dlist, pdf) and data layer (backend, demo-backend)
supabase/
  migrations/           0001–0030, applied in order; never edited after applying
  functions/            Edge Functions; _shared/ holds logic shared with tests (and copies of web/lib money/users)
integrations/           Gmail Apps Script that forwards order e-mails
tests/                  node unit tests + Playwright walk-through of the demo
design/                 approved clickable preview (look and wording reference)
docs/                   product guideline and engineering docs
```

## Develop

Requirements: Node ≥ 22; Python 3.12 + Playwright 1.48 for the UI suite. No package installs for the app itself.

```bash
npm run check      # syntax of every front-end module
npm test           # 70 unit tests
npm run serve      # http://localhost:8765/?demo
npm run test:ui    # 133-check browser walk-through (with the server running)
```

Every push to `main` runs the same checks in GitHub Actions and deploys `web/` to Pages when they pass.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/build-guideline.md](docs/build-guideline.md) | What the app must do (approved product spec, kept current) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System design, modules, flows, conventions |
| [docs/DATA_MODEL.md](docs/DATA_MODEL.md) | Tables, functions, storage, cron |
| [docs/SECURITY.md](docs/SECURITY.md) | Roles, RLS, function auth, secrets policy |
| [docs/SERVICES.md](docs/SERVICES.md) | Outside services, accounts, secret names |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Change workflow, deploys, smoke tests, troubleshooting |
| [docs/TESTING.md](docs/TESTING.md) | Test suites and how to extend them |
| [docs/REBUILD.md](docs/REBUILD.md) | Recreating everything on new infrastructure |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Decision log |
| [docs/OPEN_ITEMS.md](docs/OPEN_ITEMS.md) | Pending steps, known limits, ideas |
| [docs/HISTORY.md](docs/HISTORY.md) | How the project evolved |
| [docs/WORKING_WITH_OMER.md](docs/WORKING_WITH_OMER.md) | How to work with the owner |
| [CLAUDE.md](CLAUDE.md) | Rules for AI-assisted sessions |
| [CHANGELOG.md](CHANGELOG.md) | Changes by date |

## License

Proprietary. © דגים בלבונטין בע"מ. All rights reserved. The source is public for hosting reasons only.
