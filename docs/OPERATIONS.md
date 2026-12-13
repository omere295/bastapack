# Operations runbook

How to change, test, deploy and look after BastaPack. Written for an engineer or a Claude Code session with the GitHub and Supabase connectors.

## 1. Local development

```bash
git clone https://github.com/omere295/bastapack && cd bastapack
npm run check                      # node --check on every front-end module
npm test                           # node --test tests/*.test.mjs   (70 tests)
npm run serve &                    # cd web && python3 -m http.server 8765
pip install playwright==1.48.0 && python3 -m playwright install chromium
npm run test:ui                    # python3 tests/ui.spec.py http://localhost:8765/  (133 checks)
```

Open http://localhost:8765/?demo for the demo (logins `admin/9999`, `basta/1234`, `nahag/5555`). `?hour=23` pins the hour (route lock tests). Without `?demo` the app talks to the live Supabase project.

There is no build step and no npm dependency. Node ≥ 22 and Python 3.12 + Playwright 1.48 are the only tools.

## 2. Change workflow (the rule set the project follows)

1. Read `CLAUDE.md`, `docs/build-guideline.md`, and the relevant doc here. If a request conflicts with the guideline, say so and update the guideline first.
2. Schema change → new file `supabase/migrations/00NN_name.sql`; apply with the Supabase connector (`apply_migration`, name `00NN_name`). Never edit an applied migration.
3. A rule that lives in SQL must be mirrored in `web/lib/demo-backend.js` (the UI tests run on the demo).
4. `web/lib/money.js` / `users.js` changed → copy to `supabase/functions/_shared/` (tests fail otherwise) and redeploy the functions that import them (`morning` for money, `users` for users).
5. Run `npm run check && npm test && npm run test:ui`. Never push red.
6. Commit with a message that says what changed for the user and the migration number; push `main`.
7. Deploy changed Edge Functions (§4). Smoke-test them (§5).
8. Update `CLAUDE.md` (migration list), `docs/build-guideline.md` (behaviour), the Claude Project doc `claude/build-guideline.md` summary, and `CHANGELOG.md`.
9. Explain the result to the owner in plain language, no emoji.

At the start of every session: `select title, details, created_at from app_requests where status = 'open';` — Emily saves app change requests there after the owner's YES. Offer to do them; when done set `status = 'done', note = '…', done_at = now()`.

## 3. Front-end deploy

Pushing `main` runs `.github/workflows/checks.yml`: syntax → unit tests → Playwright walk-through → (if `vars.PAGES_ENABLED == 'true'`) stamp `?v=<sha>` on module URLs → upload Pages artifact → deploy.

Known GitHub glitch: the deploy job sometimes fails with "No artifacts named github-pages" or "Multiple artifacts named github-pages". It is on GitHub's side. Fix: `gh run rerun <id> -R omere295/bastapack --failed`; if it fails again, `gh run rerun <id>` (full rerun). Check with `gh run view <id> --json conclusion,jobs`.

Tablets pick up the new version on their next load (version stamping); the app also reloads data every 8 s.

## 4. Edge Function deploy

With the Supabase CLI: `supabase functions deploy <name> --project-ref hpfxgqsgshglaiwrtogb` (add `--no-verify-jwt` for `email-intake`, `whatsapp`, `wa-setup`).

With the Supabase MCP connector (what the original sessions used): `deploy_edge_function` with the **full file contents** of `index.ts` plus every shared file it imports, named relative to the entrypoint, e.g. `[{name: "index.ts", …}, {name: "../_shared/assistant.js", …}]`. Keep `verify_jwt` as in the table below. Generate the JSON payload from the files on disk (do not retype code).

| Function | verify_jwt | Files |
| --- | --- | --- |
| email-intake | false | index.ts, ../_shared/clickeat.js |
| morning | true | index.ts, ../_shared/money.js |
| route | true | index.ts |
| whatsapp | false | index.ts, ../_shared/assistant.js |
| wa-setup | false | index.ts |
| users | true | index.ts, ../_shared/users.js |
| docs | true | index.ts |
| backup | true | index.ts (called from SQL with the cron key) |
| notedebug | true | index.ts (retired stub; delete when possible) |

Versions live on 13/12/2026: email-intake 11, morning 22, route 15, whatsapp 23, wa-setup 6, users 2, docs 1, backup 1, notedebug 3.

## 5. Smoke tests (from SQL, no secrets needed)

```sql
-- morning: should return {"added":0,"updated":N,...}
select public.morning_cron('sync_items');            -- returns a pg_net request id
select status_code, left(content, 200) from net._http_response where id = <id>;

-- route: should return {"day":"…","stops":…}
select public.route_cron('eta');

-- whatsapp boots: GET with a wrong verify token must answer 403 "forbidden"
select net.http_get('https://hpfxgqsgshglaiwrtogb.supabase.co/functions/v1/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x');

-- users/docs boot: POST with the anon JWT (no user) must answer 401/403 with a Hebrew error
```

## 6. Scheduled jobs

See ARCHITECTURE §4.3. Inspect: `select jobname, schedule, command from cron.job;` and recent runs: `select * from cron.job_run_details order by start_time desc limit 20;`. Function responses: `net._http_response` (kept for a few hours).

## 7. Monitoring and common issues

| Symptom | Where to look | Usual cause / fix |
| --- | --- | --- |
| Website orders not arriving | `email_inbox` (latest rows), Apps Script executions in the shop Gmail account | Script trigger stopped, or `INTAKE_SECRET` differs between script and Supabase. Rerun `setup()` in the script |
| Order on "מיילים לבדיקה" | Needs review page shows the problem and the original e-mail | ClickEat layout changed or data missing; fix `_shared/clickeat.js` + test, or create the order manually |
| Emily silent | `wa_messages` (handled_at null?), `wa_locks`, Supabase function logs for `whatsapp` | Meta token expired, Anthropic key/credit, or webhook unsubscribed (run the wa-setup link again) |
| Emily says she did nothing although she did | `wa_messages.actions` | History shows "[בוצע: …]"; the prompt tells her to trust it |
| FIRE fails | Toast text (Hebrew error from morning) | Missing price, client not linked to morning (sync clients), morning key expired |
| FIRE line not a whole shekel | Toast after FIRE lists lines | morning cut a 4-decimal price; see `priceForTotal` |
| Route missing a stop | Deliver page "כתובת לא נמצאה" | Address Google could not trust; fix the address (business: client details; private: order details or one-time address) |
| Driver cannot mark delivered | Error says the distance | More than 300 m + accuracy from the stop; admin can mark it |
| No arrival times / 3-hour messages | `orders.eta_at`, settings `eta_notify`, `eta_template.status` | `eta_notify` is false until the owner switches it on after Meta verification |
| Delivery note does not open | `docs` function logs | morning link changed; the function falls back to a fresh link from the morning API |

## 8. Data care

- Backups: the organization is on the Free plan, which has no automatic backups. Take a full data backup before risky changes and before any transfer or cutover: `select public.backup_cron();`, wait ~20 s, then `select status_code, content from net._http_response where id = <id>;`. The answer holds the row counts and a 7-day signed link to `backups/<UTC time>.json` (all 19 public tables + the login list without passwords). Give the link only to the owner. With the CLI, `supabase db dump` is the alternative.
- Restore from a backup file: on a database with migrations 0001–0031 applied, `set session_replication_role = replica;` then insert each table's rows in the file's `tables` order (e.g. `insert into public.orders select * from json_populate_recordset(null::public.orders, '<rows>')`), reset `business_order_seq` / `manual_order_seq`, and re-create the logins (same ids) before inserting `staff_users`.
- Deleted orders: restorable for 3 days in "נמחקו לאחרונה", then purged.
- Delivery proof files: deleted after 5 days.
- `geocode_cache` can be cleared safely (addresses are looked up again).
