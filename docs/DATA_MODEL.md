# Data model

Source of truth: `supabase/migrations/0001…0031`. Snapshot verified against the live database on 13/12/2026: all 19 tables, 61 functions (62 since 0031 added `backup_cron`), 8 triggers (7 on public tables + `assign_app_role` on `auth.users`), 32 policies, 2 buckets and 7 cron jobs exist in the migrations, and every function body in the database equals its last definition in the migrations (three differ only by SQL comments, which `apply_migration` strips: `ingest_email`, `sync_morning_clients`, `set_out_of_stock`).

Extensions: `pgcrypto`, `uuid-ossp`, `pg_net`, `pg_cron`, `supabase_vault`, `pg_stat_statements`.
Sequences: `business_order_seq` (B-1001…), `manual_order_seq` (manual private orders `M-501…`).

`NN` = not null. All `id uuid` default `gen_random_uuid()`; `created_at/updated_at` default `now()`.

## Orders

### `orders`
| Column | Type | Notes |
| --- | --- | --- |
| id | uuid NN | |
| kind | text NN | `private` \| `business` |
| number | text NN unique | Website number for private e-mail orders; `M-…` for manual private; `B-…` for business |
| delivery_date | date NN | Delivery or pickup day (Asia/Jerusalem) |
| time_window | text | e.g. `09:00-16:00` (website) |
| pickup | bool NN | Self-pickup at the shop |
| customer_name, phone | text | Private orders |
| address | jsonb NN | `{city, street, building, entrance, floor, apt}` (private) |
| address_override | jsonb | One-time address set by admin (0026); wins over client/order address everywhere |
| delivery_fee | numeric NN | Website delivery fee (never part of price differences) |
| client_id | uuid → clients | Business orders |
| status | text NN | `new` → `packed` → `fired` (business only) |
| packed_at, fired_at, fire_started_at | timestamptz | `fire_started_at` = FIRE lock |
| morning_doc_id / _number / _url | text | Delivery note in morning |
| morning_doc_emailed | text | E-mails morning sent the note to; `''` = client has no e-mail (0028) |
| previous_docs | jsonb NN `[]` | Notes replaced after `reopen_order` (0024) |
| deleted_at | timestamptz | Soft delete; purged after 3 days |
| source, source_ref | text | `email` (gmail id) \| `manual` \| `whatsapp` |
| notes | text | Order-level notes (form "הערות", Emily) |
| picked_up_at, picked_up_by | | Driver "נאסף" (0026) |
| eta_at, eta_notified_at | timestamptz | Arrival estimate; 3-hour WhatsApp sent (0026) |
| created_at, updated_at | timestamptz NN | `orders_touch` trigger |

### `order_items`
| Column | Type | Notes |
| --- | --- | --- |
| id, order_id → orders (cascade), product_id → products | | |
| name | text NN | Name at order time |
| unit | text NN | `kg` \| `unit` (follows the product, 0022) |
| ordered_count, ordered_kg | numeric | Website: count + kg; kg item ordered in pieces = `ordered_kg` null (0013) |
| line_price | numeric | Website line price (private) |
| option, note | text NN `''` | Website option ("חתוך"), customer/Emily note |
| final_amount | numeric | Weighed kg / counted units |
| confirmed | bool NN | Item weighed and confirmed |
| added_during_packing | bool NN | Priced at site price |
| removed_at | timestamptz | Removed (refund for private) |
| out_of_stock | bool NN | "אין במלאי" (0029); implies `removed_at` |
| position | int NN | Display order |

### `activity_log`
`id bigint`, `at`, `actor` (`employee`/`admin`/`whatsapp`/`system`), `action`, `order_id`, `order_number`, `details jsonb`. Written by every order RPC (`log_action`, `wa_log`). Admin read.

## Catalog, clients, prices

### `products`
`id, name, unit, site_price, active, catalog (private|business), morning_item_id, sku, list_price, box_units, box_kg, created_at`.
- `private` = website products, created by e-mail intake; unique name.
- `business` = morning items (`sync_morning_items`): morning item *name* holds the SKU, *description* the product name in this account. SKU `000` is shared by "אגרה טיפול ואריזה" and "משלוח" (found by name).
- `box_units/box_kg` (0028): pieces per box and box weight → pieces count toward the handling fee by weight (oysters גילארדו 026, יוטה 031: 48 = 5.5 kg).
- Trigger `products_unit_changed` (0022) converts unpacked items in upcoming orders when a unit changes.

### `clients`
`id, morning_id, business_name, legal_name, company_number, contact_name, phone, address jsonb, aliases text[], active, price_mode (null|regular|special), address_manual, phone_manual, synced_at, created_at, updated_at`.
~1,900 rows synced from morning. Trigger `clients_address_manual` sets `*_manual` when a change does not come from the sync (`bastapack.syncing` GUC), so the sync keeps it.

### `client_prices`
PK `(client_id, product_id)`, `price` (before VAT, per kg/unit), `updated_at`, `updated_by`. Trigger `client_prices_mark_special` sets `clients.price_mode = 'special'` when unset.

## E-mail intake

### `email_inbox`
`gmail_id` unique (each e-mail once), `received_at, subject, status (imported|updated|review|ignored|handled), problem, parsed jsonb, html (only for review; payment table stripped), order_id`.

## Deliveries

### `delivery_routes`
One row per `day`: `stop_ids uuid[]`, `legs jsonb [{seconds, meters}]`, `points jsonb {order_id: {lat,lng}}`, `unfound uuid[]`, `end_mode (shop|last_stop|custom)`, `end_label`, `total_seconds`, `total_meters`, `optimized`, `computed_at`, `remaining jsonb` (legs from the last delivery, 0021).

### `deliveries`
One row per delivered order: `delivered_at, actor, lat, lng, accuracy_m, distance_m, receiver_name, signature_path, photo_path, files_until`. Written only by `mark_delivered`.

### `geocode_cache`
`query` PK, `ok`, `lat`, `lng`, `formatted`, `updated_at`. Failed lookups retried after 6 h.

## Settings and calendar

### `settings` (key → jsonb)
Keys present on 13/12/2026: `shop_address`, `timezone`, `route_end` (`shop`), `eta_notify` (`false`), `eta_template` (`{name, status: APPROVED, text, reason, checked_at}`), `waba_id`, `morning_items_synced`, `morning_clients_synced`. Optional keys read with defaults when absent: `route_end_address`, `route_center_km` (4), `prep_split` (apart). Staff read, admin write.

### `holidays`
`day` PK, `note`. Closed days (no deliveries or pickups).

## Users

### `staff_users` (0029)
`id` = `auth.users.id`, `username` unique, `display_name`, `tag (super_admin|admin|employee|driver)`, `perms text[]`, `active`. Written only by the `users` Edge Function (service role). RLS: a user reads his own row; users with `users` permission read all.
Permission keys: `private, business (view), business_pack, prep, deliver, prices, edit, fire, settings, users` (web/lib/users.js).

## WhatsApp assistant (Emily)

| Table | Purpose |
| --- | --- |
| `whatsapp_allowed` | Numbers Emily answers (`phone` PK, `name`, `is_owner`). Only owners change it (with YES) |
| `wa_messages` | Every message in/out. `id` = Meta id (`<id>#n` for split parts), `direction`, `body`, `handled_at`, `started_at`, `tries`, `hidden`, batch fields `result/result_text/asked_at/resolved_at`, `actions jsonb` (what Emily really did, 0025) |
| `wa_pending` | One pending risky action per phone, waiting for "כן" (30-minute expiry) |
| `wa_locks` | Per-phone lock so one person's messages are answered in order |
| `assistant_memory` | Facts Emily was taught (`remember/forget`), optional `client_id`, soft delete |
| `app_requests` | App changes requested through Emily after YES (`status` open/done/declined, `note`, `done_at`) |

## Functions (public schema)

Auth helpers: `app_role()` (JWT `app_metadata.role`), `is_admin()`, `is_staff()`, `require_admin()`, `current_actor()`, `app_perm(p)`, `assign_app_role()` (trigger on `auth.users` for the two fixed logins), `check_cron_key(key)`, `internal_key()` (service role).

Packing and orders (staff unless noted): `set_item_final`, `add_item`, `remove_item`, `set_out_of_stock`, `pack_order`, `unpack_order`, `set_pickup`, `editable_order` (guard), `create_manual_order` (admin), `update_order` (admin), `delete_orders` (admin), `restore_order` (admin), `reopen_order` (admin, fired → packed), `reschedule_order` (admin), `purge_deleted_orders` (cron), `log_action`.

FIRE: `claim_fire`, `finish_fire`, `release_fire`.

Intake: `ingest_email`, `mark_email_handled`.

morning sync: `sync_morning_clients`, `sync_morning_items`, `morning_cron(action)`.

Deliveries: `mark_picked_up(p_orders, p_undo)`, `mark_delivered(...)`, `unmark_delivered` (admin), `route_locked(day)`, `metres(lat,lng,lat,lng)`, `old_delivery_files()`, `route_cron(action)`, `eta_template_check()`, `backup_cron()` (operator: full data backup, 0031).

WhatsApp (service role only): `wa_create_order`, `wa_update_order`, `wa_cancel_order`, `wa_set_price`, `wa_set_price_mode`, `wa_add_alias`, `wa_set_client_address`, `wa_set_client_details`, `wa_log`, `wa_enqueue`, `wa_claim`, `wa_next`, `wa_release`, `wa_split`.

Trigger functions: `touch_updated_at`, `check_item_catalog`, `mark_address_manual`, `mark_special_prices`, `product_unit_changed`, `clear_doc_emailed`.

## Storage

| Bucket | Public | Limit | Content | Policies |
| --- | --- | --- | --- | --- |
| `deliveries` | no | 5 MB, jpeg/png/webp | Signature/photo of a delivery, deleted after 5 days | staff upload, admin read |
| `backups` | no | 50 MB, json | Full data backups from the `backup` function (0031) | none (service role only) |
| `docs` | no | 10 MB, pdf | `notes/<order id>.pdf` (morning notes), `exports/deliveries-<day>.pdf` | staff insert/update/read; opened by 1-hour signed links |

## Vault

`morning_cron_key` — shared key for cron → Edge Function calls and the whatsapp → morning internal call. Never leaves the server.
