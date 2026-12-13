# Services, accounts and secrets

Every outside service BastaPack uses, which account owns it, what it is used for, and where its credentials live. **No secret values are written anywhere in this repository.** Account identifiers that are personal (phone numbers, private mailbox addresses, Meta account ids) are kept in the private handoff folder, not here.

All accounts belong to the owner, Omer (Basta Dagim / דגים בלבונטין בע"מ). Claude works through connectors the owner authorised (GitHub, Supabase, Gmail); it never holds passwords.

| Service | Account / identifier | Used for | Credentials live in |
| --- | --- | --- | --- |
| **GitHub** | user `omere295`, repo `omere295/bastapack` (public, branch `main`) | Code, CI (Actions), hosting (Pages) | Owner's GitHub login. Repo variable `PAGES_ENABLED=true` turns on the deploy job |
| **GitHub Pages** | https://omere295.github.io/bastapack/ | The live app | Deployed by `.github/workflows/checks.yml` |
| **Supabase** | organization "BastaDagim", project `bastapack`, ref `hpfxgqsgshglaiwrtogb`, region eu-central-1, Postgres 17, plan per owner's account | Database, Auth, Storage, Edge Functions, cron | Owner's Supabase login. API URL `https://hpfxgqsgshglaiwrtogb.supabase.co`; publishable key in `web/config.js` (public) |
| **Supabase Auth logins** | `admin@bastadagim.co.il` (username `admin`, super admin), `staff@bastadagim.co.il` (username `basta`, employee), users added in the app as `<username>@team.bastadagim.co.il` (list in the private handoff) | App logins | Passwords known to the owner only |
| **morning / Green Invoice** | Basta Dagim's morning account (production) | Client sync, item sync, delivery notes (FIRE), price history | Supabase secrets `MORNING_API_KEY_ID`, `MORNING_API_KEY_SECRET` (API key created in morning → Settings → Developer tools). Optional `MORNING_ENV=sandbox` |
| **Google Cloud** | Owner's Google Cloud project with Geocoding API + Routes API enabled | Route optimisation, drive times, live-traffic arrival times | Supabase secret `GOOGLE_MAPS_API_KEY` |
| **Gmail** | The shop's order mailbox (address in the private handoff) | Receives ClickEat order e-mails | Google Apps Script "BastaPack email" in that account, script property `INTAKE_SECRET` |
| **ClickEat** | Website ordering platform for bastadagim.co.il | Sends order e-mails from `noreply@click-eat.co.il` | none (we only read its e-mails) |
| **Meta / WhatsApp Cloud API** | Meta app with WhatsApp product; WhatsApp Business Account id saved in DB settings `waba_id`; System User token named "Emily" (permanent). Last recorded (07/12/2026): still on Meta's test number until Meta business verification; check the current number in Meta before relying on this | Emily's messages; template `order_on_the_way` (APPROVED; recorded 08/12/2026) | Supabase secrets `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`; optional `WHATSAPP_API_VERSION` (default v23.0) |
| **Anthropic API** | Owner's Anthropic Console account | Emily's brain (Claude Messages API with tools; default model `claude-sonnet-5-5`) | Supabase secret `ANTHROPIC_API_KEY`; optional `ASSISTANT_MODEL` |
| **Claude (claude.ai)** | Project "BastaPack" (doc `claude/build-guideline.md`), the Claude Doc "Basta Dagim Orders App — Build Prompt (Approved v1)" and the Phase 1 preview artifact | Planning, approvals, all build sessions | Owner's Claude account |

## Supabase secrets (names only)

| Secret | Read by |
| --- | --- |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY` | provided by Supabase to every function |
| `INTAKE_SECRET` | email-intake (and the Gmail Apps Script property of the same value) |
| `MORNING_API_KEY_ID`, `MORNING_API_KEY_SECRET`, `MORNING_ENV` (optional) | morning, docs |
| `GOOGLE_MAPS_API_KEY` | route |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | whatsapp, route (3-hour message), wa-setup |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | whatsapp (signature, webhook check), wa-setup (link key) |
| `WHATSAPP_API_VERSION` (optional) | whatsapp, route, wa-setup |
| `ANTHROPIC_API_KEY`, `ASSISTANT_MODEL` (optional) | whatsapp |
| `GITHUB_TOKEN` (optional, not set) | whatsapp: would turn app-change requests into GitHub issues |

Vault (database): `morning_cron_key` — random key used by pg_cron and internal calls (`check_cron_key`, `internal_key`).

## Endpoints other services call

| Caller | URL |
| --- | --- |
| Gmail Apps Script | `https://hpfxgqsgshglaiwrtogb.supabase.co/functions/v1/email-intake` |
| Meta webhook | `https://hpfxgqsgshglaiwrtogb.supabase.co/functions/v1/whatsapp` (verify token = `WHATSAPP_VERIFY_TOKEN`; subscribed field `messages`) |
| Owner, once per number | `https://hpfxgqsgshglaiwrtogb.supabase.co/functions/v1/wa-setup?key=<verify token>&waba=<WABA id>` |

## Costs (as understood)

GitHub (free, public repo + Pages), Supabase (owner's plan), Google Maps Platform (pay per request; route builds are cached per address), Anthropic API (per token; prompt caching on), Meta WhatsApp (template messages per conversation), morning (owner's subscription incl. API). Vercel was rejected because its free plan forbids commercial use (15/11/2026).
