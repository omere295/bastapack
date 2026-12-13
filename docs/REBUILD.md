# Rebuilding BastaPack on new infrastructure

Use this only if the existing Supabase project and GitHub repo cannot be used (see `START_HERE.md` in the handoff: the normal path is to keep using them). Everything below is reproducible from this repository; the only things that cannot be recreated from code are **the secrets** (the owner creates them again in each service) and **the live data** (moved with a database backup).

Order matters. Steps marked **[owner]** need the owner at a keyboard in a service's website; never ask him for the values in chat.

## 0. Decide names

| Item | Current value | New value |
| --- | --- | --- |
| GitHub repo | `omere295/bastapack` | |
| Pages URL | `https://omere295.github.io/bastapack/` | |
| Supabase project ref | `hpfxgqsgshglaiwrtogb` | `<NEW_REF>` |
| Supabase region | eu-central-1 (Frankfurt) | keep |

## 1. Repository

1. Create the repo (public is required for free GitHub Pages; private works on paid plans) and push the full history: `git clone bastapack.bundle bastapack && cd bastapack && git remote set-url origin <new repo> && git push -u origin main`.
2. Settings → Pages → Source: **GitHub Actions**.
3. Settings → Secrets and variables → Actions → Variables: `PAGES_ENABLED = true`.

## 2. Supabase project

1. Create project `bastapack` in region eu-central-1 (Postgres 17).
2. **[owner]** Authentication → Users → Add user (auto-confirm): `admin@bastadagim.co.il` and `staff@bastadagim.co.il`, passwords of his choice. Do this **before** step 4: migration 0004 gives these two their roles (it updates existing users and adds a trigger for later ones), and 0029 creates their `staff_users` rows only from users that already exist. If they are created after the migrations, the trigger still sets `role`; then run once:
   ```sql
   update auth.users set raw_app_meta_data = raw_app_meta_data || '{"tag":"super_admin"}' where email = 'admin@bastadagim.co.il';
   update auth.users set raw_app_meta_data = raw_app_meta_data || '{"tag":"employee"}' where email = 'staff@bastadagim.co.il';
   -- and re-run the two "insert into public.staff_users" statements at the end of 0029
   ```
   Check with `select email, raw_app_meta_data from auth.users;`.
3. Replace the old project ref in the four places that hold it (all public values):
   ```bash
   OLD=hpfxgqsgshglaiwrtogb; NEW=<NEW_REF>
   grep -rl $OLD supabase web integrations | xargs sed -i "s/$OLD/$NEW/g"
   ```
   and replace the old **anon JWT** (starts `eyJhbGci…`, appears in 0014 and 0021) with the new project's legacy anon JWT (Project Settings → API keys → Legacy). Replace `SUPABASE_PUBLISHABLE_KEY` in `web/config.js` with the new publishable key. Commit this as "Point the app at the new Supabase project". (Editing applied migrations is forbidden in normal work; for a brand-new project they have not been applied yet, so this is the one exception. Record it in DECISIONS.)
4. Apply `supabase/migrations/0001…0030` **in order** (`supabase db push`, or the MCP `apply_migration` with the file name without `.sql` as the name). They create every table, function, trigger, policy, bucket, the Vault key `morning_cron_key`, settings defaults and all cron jobs. Extensions `pg_cron` and `pg_net` are enabled by the migrations.
5. Edge Function secrets **[owner]** (Project Settings → Edge Functions → Secrets), names in `docs/SERVICES.md`. New values are generated in each service:
   - `INTAKE_SECRET`: any long random passphrase (same value goes into the Apps Script).
   - `MORNING_API_KEY_ID` / `MORNING_API_KEY_SECRET`: morning → Settings → Developer tools → API keys.
   - `GOOGLE_MAPS_API_KEY`: Google Cloud, Geocoding API + Routes API enabled; restrict the key to those two APIs.
   - `WHATSAPP_*`: Meta app (see §5).
   - `ANTHROPIC_API_KEY`: console.anthropic.com.
6. Deploy the 8 Edge Functions with the `verify_jwt` values in `docs/OPERATIONS.md` §4 (`notedebug` can be skipped on a new project).
7. Smoke tests: `docs/OPERATIONS.md` §5.

## 3. Data

Fresh start: the morning sync (cron, or `select public.morning_cron('sync_clients'); select public.morning_cron('sync_items');`) fills clients and business products; website products are created by the first order e-mails. Settings → business products: set box sizes for oysters (026, 031: 48 units = 5.5 kg). Client prices: "מילוי לפי מה ששילם במורנינג" per client, or Emily.

Keep the history: dump the data from the old project and restore it into the new one **after** the migrations (data only):
```bash
supabase db dump --project-ref hpfxgqsgshglaiwrtogb --data-only -s public -f data.sql
psql "<new connection string>" -c "set session_replication_role = replica" -f data.sql
```
Then reset the sequences (`business_order_seq`, `manual_order_seq`) to above the highest numbers, and re-create the auth users that were added in the app (their `staff_users` rows refer to `auth.users` ids; easiest is to add them again from the app's Users screen). Storage files (`docs`, `deliveries`) need not be moved: notes are fetched from morning again on demand; delivery proof expires after 5 days.

## 4. Gmail order intake **[owner, 3 minutes]**

In the shop's order Gmail: script.google.com → New project "BastaPack email" → paste `integrations/gmail-to-bastapack.gs` (with the new URL) → Project Settings → Script properties `INTAKE_SECRET` → run `setup` and allow Gmail access. It runs every minute and labels handled e-mails "BastaPack".

## 5. WhatsApp (Emily) **[owner with guidance]**

1. developers.facebook.com → the Meta app (or a new Business app) → WhatsApp.
2. Business Settings → System users → "Emily" (admin) → generate a permanent token with `whatsapp_business_messaging` and `whatsapp_business_management` → secret `WHATSAPP_TOKEN`.
3. WhatsApp → API Setup: phone number id → `WHATSAPP_PHONE_NUMBER_ID`. App settings → Basic → App secret → `WHATSAPP_APP_SECRET`. Choose any `WHATSAPP_VERIFY_TOKEN`.
4. WhatsApp → Configuration → Webhook: callback `https://<NEW_REF>.supabase.co/functions/v1/whatsapp`, verify token as above, subscribe field `messages`.
5. Open once: `https://<NEW_REF>.supabase.co/functions/v1/wa-setup?key=<verify token>&waba=<WhatsApp Business Account id>` (subscribes the account to the app; repeat after moving to the real number).
6. Insert the owner's number: `insert into whatsapp_allowed (phone, name, is_owner) values ('972…', 'עומר', true);` (digits only, country code, no +). Other numbers are added by the owner through Emily.
7. The 3-hour template `order_on_the_way` is submitted automatically by the hourly `eta-template-check` once `settings.waba_id` exists (written when the first webhook arrives). After Meta approves it and the business is verified, press "הפעלה" in Settings → הודעת "ההזמנה בדרך" (`eta_notify = true`).

## 6. Front end

Push `main`. The workflow tests and deploys to Pages. Log in with `admin` and the password from §2.2. Check: home tiles, Settings → Users shows עומר (super admin) and צוות החנות.

## 7. Final checks

- [ ] `npm test` and `npm run test:ui` green; GitHub Actions green.
- [ ] Supabase advisor: only the accepted warning (see SECURITY.md).
- [ ] A ClickEat e-mail arrives as an order within 2 minutes.
- [ ] morning sync shows clients and business products.
- [ ] Build a route for a day with deliveries.
- [ ] Message Emily from the owner's phone: she answers.
- [ ] FIRE one real business order; compare the morning note with the app total (see OPEN_ITEMS: 4-decimal prices).
