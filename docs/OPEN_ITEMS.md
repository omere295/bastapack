# Open items and known limitations

State on 13/12/2026. Nothing here is broken in production; these are pending external steps, known limits, and improvements worth doing. Ordered by how soon they matter.

## Waiting on outside parties

| # | Item | What happens next | Who |
| --- | --- | --- | --- |
| 1 | **Meta business verification** | Until verified, Emily runs on Meta's test number (can only message pre-registered numbers). After verification: add the real number in Meta, update `WHATSAPP_PHONE_NUMBER_ID`, open the `wa-setup` link again, and check the webhook | Owner in Meta Business Manager; Claude guides |
| 2 | **3-hour "on the way" message to private customers** | Template `order_on_the_way` is APPROVED. Sending is off (`settings.eta_notify = false`) until #1, because the test number cannot reach customers. Then the owner uses "שליחת ניסיון אליי" and presses "הפעלה" in Settings → הודעת "ההזמנה בדרך" | Owner |
| 3 | **First real FIRE after 07/12 changes** | morning stores unit prices to limited decimals. `priceForTotal` picks a price whose product with the quantity is the whole-shekel total; the morning function returns `not_whole` (lines morning did not keep whole) and the app tells the owner. Check the first real delivery notes against the app | Owner + Claude |

## Known limitations (accepted for now)

4. **Fine-grained permissions are enforced in the UI only.** The database enforces two roles (admin/employee). A logged-in employee could in principle call an employee-level RPC for a section his permissions hide (e.g. pack a business order without `business_pack`). Hardening: have the packing RPCs check `app_perm('business_pack')` / `app_perm('private')` for business/private orders, mirrored in `demo-backend.js`.
5. **WhatsApp self-change steps 3–5 are manual.** Emily records app changes in `app_requests` after YES; a Claude session implements them. Automating (open a PR, run checks, deploy, undo) would need a GitHub token and a deploy path; deliberately not done.
6. **`docs` bucket has no cleanup.** Copies of delivery notes and deliveries-list PDFs accumulate (small PDFs). Add a cleanup to the `route` function's `cleanup` action (e.g. exports older than 30 days) if storage grows.
7. **`notedebug` function still deployed** as a 410 stub; delete it in the Supabase dashboard (Edge Functions → notedebug → Delete) or with the CLI. The MCP connector has no delete.
8. **UI tests depend on the real date.** The demo seeds dates from today; a Sunday or Saturday changes which days exist. The suite passes on every weekday and was fixed for Sunday on 13/12 (prep default day). A `?today=YYYY-MM-DD` pin (like `?hour=`) would make it deterministic.
9. **`web/app.js` is a single ~1,900-line module** holding every screen. It is organised by screen with shared helpers, but splitting it into `web/screens/*.js` (orders, packing, deliver, prep, settings, users, review) would make reviews easier. No behaviour change needed; do it in one commit with the UI suite green before and after.
10. **No type checking.** Edge Functions are TypeScript checked only by Deno at deploy; front end is JS. JSDoc types on `web/lib/*` exist in places; `// @ts-check` could be added module by module.

## Ideas the owner mentioned (not requested yet)

11. **הכנה across catalogs:** link website products to business products (e.g. "פילה סלמון" in both) so the prep screen can merge them reliably instead of by name.
12. **Selling BastaPack to other shops (SaaS).** Would need multi-tenancy (tenant id on every table + RLS), per-tenant secrets, onboarding. Owner's note: at setup, check the customer's invoicing items for duplicate SKUs (Basta Dagim's "משלוח" and "אגרה טיפול ואריזה" share code 000, which once put the wrong item on a delivery note).
13. **Chain of shops** (project description: "soon to be a chain"): a `shop_id` for orders, products, settings and routes; route start per shop.
