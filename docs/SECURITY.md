# Security model

## Principles

1. **Secrets live only in Supabase** (Edge Function secrets, Vault). Never in the repo (it is public), never in chat, never in the app. The owner types keys into the Supabase dashboard himself; Claude never asks him to paste a key or password.
2. **The browser is untrusted.** The front end holds only the public URL and the publishable (anon) key. Every table has row-level security; every write to orders goes through a `SECURITY DEFINER` function that checks the caller's role itself.
3. **Card data is never stored.** The ClickEat parser never reads the payment table; e-mails kept for review have it stripped (`withoutPayments`).
4. **Personal data stays out of the repo.** Owner and staff phone numbers exist only in the database (`whatsapp_allowed`, `wa_messages`). Git history was cleaned before the repo was made public (15/11/2026).
5. **Every write to orders is logged** in `activity_log` with the actor.

## Roles

The database knows two roles, read from the login's JWT `app_metadata.role`:

| Role | Who | Can |
| --- | --- | --- |
| `employee` | Employees, drivers | Read orders/products/clients/settings; packing RPCs (`set_item_final`, `add_item`, `remove_item`, `set_out_of_stock`, `pack_order`, `unpack_order`, `set_pickup`), `mark_picked_up`, `mark_delivered` (within 300 m), upload delivery proof, `docs` function, route `progress`/`eta` |
| `admin` | Super admin, admins, and anyone with a manager permission | Everything above plus create/edit/delete/restore/reopen/reschedule orders, prices, settings, FIRE (`morning` function), route optimize/reorder, proof files, unmark delivered |

On top, `staff_users.perms` (10 permissions) decide what each user sees in the app (`can()` in `web/app.js`). The role is derived from the permissions by `roleFor()` (admin when the tag is admin/super_admin or any of `prices, edit, fire, settings, users` is ticked). Fine-grained permissions (e.g. "view business but not pack") are enforced by the UI; the database enforces the two roles. Documented in OPEN_ITEMS as a possible hardening step.

User management rules (`checkUserChange`, enforced in the `users` function): only the super admin manages admins and super admins; a user with `users` manages employees and drivers and can only grant non-manager permissions he has; nobody changes his own tag, permissions or active state; at least one active super admin always remains. Switching a user off bans the login (`ban_duration`) and the app signs him out at the next refresh.

## Function authentication

| Function | verify_jwt | Check inside |
| --- | --- | --- |
| email-intake | off | `x-intake-secret` == secret `INTAKE_SECRET`; sender must be `noreply@click-eat.co.il` |
| morning | on | admin role from JWT, or `x-cron-key` (Vault) for `sync_items`, `sync_clients`, `price_history` |
| route | on | staff role; optimize/reorder/eta_setup/eta_test admin; `x-cron-key` for `cleanup`, `eta`, `eta_setup` |
| whatsapp | off | Meta `x-hub-signature-256` HMAC with `WHATSAPP_APP_SECRET` (constant-time compare); GET verify token; `x-internal-key` checked with `check_cron_key` for queued work; only `whatsapp_allowed` numbers are answered |
| wa-setup | off | `?key=` must equal `WHATSAPP_VERIFY_TOKEN` |
| users | on | Caller resolved with `/auth/v1/user` (not just decoded); must be active with `users` |
| docs | on | Caller resolved with `/auth/v1/user`; staff role |
| backup | on | `x-cron-key` only (called from SQL by `backup_cron()`); its signed link gives the whole database to whoever holds it, so it goes only to the owner |

## Risky actions

- WhatsApp: cancel order, change an existing price, add/remove allowed numbers, app change requests → stored in `wa_pending`; executed only when the same number replies YES/כן within 30 minutes. The YES check is code, not AI.
- App: deleting or reopening a fired order shows a large red warning (the morning document does not change and must be cancelled in morning by hand).
- FIRE is guarded against double submission (`claim_fire`).

## Known accepted warnings

- The Supabase advisor flags that staff can execute the `SECURITY DEFINER` order functions. Intended: each checks the caller's role.
- The anon JWT and the project URL appear in migrations 0014/0015/0021/0031 (`morning_cron`, `route_cron`, `wa_enqueue`, `backup_cron`) and in `web/config.js`. They are public by design.

## Personal data held

Customers (private orders): name, phone, address. Business clients: synced from morning. Delivery proof (signature/photo): kept 5 days. WhatsApp messages: kept in `wa_messages`. No payment data.
