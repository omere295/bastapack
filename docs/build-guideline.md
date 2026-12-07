# BastaPack build guideline — approved v1

Approved by Omer on 27/10/2026. Living copy: https://claude.ai/artifact/2KBQU3V8jqHAq6Ge6QFi69. Update that doc and this file together.

Later decisions:
- 15/11/2026: no Vercel. Hosting is a static front end plus Supabase; see CLAUDE.md.

## Decisions

| # | Topic | Decision |
| --- | --- | --- |
| 1 | Language | Hebrew, right-to-left |
| 2 | Devices | Shared tablet at the packing station; phones also work |
| 3 | Logins | One shared employee username/password plus a separate admin login. Personal logins later |
| 4 | Order mailbox | Gmail the shop's order mailbox, read-only access. Orders come from `noreply@click-eat.co.il` |
| 5 | Working days | Mon–Fri: deliveries and pickups. Sunday: self-pickup only. Saturday: closed. Admin adds holidays |
| 6 | WhatsApp order with no day | The assistant always asks |
| 7 | Per-unit items | Per-kg items need a weight; per-unit items need a confirmed quantity |
| 8 | WhatsApp access | Owner only (the owner's number). The owner adds or removes numbers through WhatsApp, each confirmed with YES |
| 9 | Business prices | Saved price per client per product, editable, kept until changed. No saved price → the assistant asks and saves it. Price changes by WhatsApp are read back old → new and need YES |
| 10 | FIRE | Creates a delivery note (תעודת משלוח) in morning |
| 11 | morning keys | Stored in Supabase secrets only, never in chat or in the repo |
| 12 | Private final weight | Changes the charge. The app shows the price difference and exports it as CSV, with a column picker |
| 13 | Bulk actions | Both sections. Asks: Private, Business or both. Both → one CSV: Private, two empty lines, then Business |
| 14 | CSV columns | Picked in a popup; default: order #, day, type, client, business, phone, address, item, ordered, final, price difference, status, morning doc # |
| 15 | Employee edits | Weights plus add/remove products, in both sections |
| 16 | Volume | Under 25 deliveries a day on average, 30+ on peak days |
| 17 | Route | Starts at Mikve Israel 22. Ends back at the shop by default (admin setting). No time windows |

## Users

| Role | Can do |
| --- | --- |
| Employee | See and pack orders, enter and edit final weights, add/remove products on any order, mark Business orders as self-pickup, view the Deliver page |
| Admin | Everything an employee can, plus: add, edit and delete orders; bulk actions and CSV; price differences; FIRE; settings; activity log; Trash |

## Order statuses

New → Packed → Fired (Business only). Deleted orders go to "נמחקו לאחרונה" (Trash) for 3 days, then are removed for good (changed 02/12/2026). Orders from past days that are still unpacked appear in an "Overdue" section at the top.

## Order intake

### Private (ClickEat email)

- Subject: `הזמנה בבסטה דגים תל אביב | משלוח/לקחת | name | total | #order`.
- The body has fixed tables:
  - order number
  - weekday, date (dd.mm.yyyy) and time window
  - name, phone, type (משלוח = delivery, לקחת = pickup)
  - city, street, building, entrance, floor, apartment
  - item rows: quantity, name, line price, weight in kg, item note, option (e.g. `גוש/ליין או חתוך ?: חתוך`, `האם להסיר את העור?: פילה בלי עור`)
  - delivery fee, total, payment
- Quantity is a count whose meaning depends on the product: 100 g portions for sashimi/tartare, whole fillets for fillets. If a weight is given, the item is per-kg and price per kg = line price ÷ weight. No weight → per-unit item.
- The website order number is the app's order number. An email for an existing number updates that order, and the update is logged.
- The fixed format is parsed directly. AI is the fallback; anything uncertain goes to a "Needs review" list for admin, with the original email shown next to the draft.
- Card digits are never stored.

### Business (WhatsApp)

- Created by the WhatsApp assistant or manually by admin. The client is matched to morning using names and an "also known as" list.
- Numbered B-1001, B-1002, …

### Product catalog

- Each product has a name, a unit (kg / unit) and an active flag.
- Two separate lists (owner's decision, 23/11/2026):
  - **Private (website):** built from products seen in ClickEat orders. Admin can edit it.
  - **Business:** the item list in morning (פריטים), synced from Settings, with SKU (מק״ט). Business orders, client prices and the WhatsApp assistant use only this list. morning has no unit, so admin marks each item kg or unit.

## Employee interface

- The first screen shows two big buttons, PRIVATE and BUSINESS, plus a link to the Deliver page.
- Collapsible day sections. The next working day is on top and open. Headers read "Today · Tue 27/10", "Tomorrow · …", then the date only, with a count like "7 / 12 packed".
- Tapping an order expands it, and several orders can be open at once. Each item shows the ordered amount, a final weight/quantity box with a number pad, and a confirm button. Confirmed items turn green.
- In Private orders, the website quantity ("כמות באתר: 4") is shown large and bold above the estimated weight. Item notes and options are shown prominently.
- PACKED only works when every item is confirmed. Otherwise the app names the missing items. When an order is packed it collapses and the next unpacked order opens and scrolls into view. Packed orders stay in place, greyed, with a tick.
- Unpacking asks "Are you sure you want to unpack?"
- The Edit button lets staff change weights and add products (from the catalog) or remove them (with confirmation).
- **Private:** the order line shows number, name, phone, full address and time window. Pickups sit at the bottom of the day, in a different colour, labelled.
- **Business:** the order line shows number, business name, contact, phone, address, company name and registration number. A self-pickup switch moves the order to the pickup group and out of the route.

## Admin interface

- Admin sees the same screens plus:
  - edit order details
  - delete (to Trash)
  - "+ New order"
  - price difference per packed Private order
  - estimated/final totals on Business orders
- **FIRE** (packed Business orders only) creates the morning delivery note from final weights × saved client prices. If a price is missing, it is blocked and names the missing price. On success the order shows "Fired · morning #…" with a link and is locked. An admin can still edit it (02/12/2026): a big red warning explains that the morning note does not change; the order goes back to Packed, the old note number is kept on the order ("נפתחה אחרי הפקה · תעודה #… לבטל במורנינג"), the old note is cancelled in morning by hand, and FIRE makes a new note. An admin can also delete a fired order, after the same red warning.
- **Bulk:** select per order, per day or the whole section. Delete, CSV export (see decision 13), and edit (07/12/2026): day, delivery or self-pickup, time window for all selected orders, private and business. Fired orders can move day or become pickup (the note in morning does not change) but keep their time window.
- **Users and permissions** (07/12/2026): Settings has "משתמשים והרשאות". Tags: Super Admin (the owner: everything, and manages users and admins), Admin, Employee, Driver (deliveries only). A tag fills in default permissions; each user's permissions can then be ticked one by one (private, viewing business orders, packing business orders, prep, deliveries, prices, edit orders, FIRE, settings, users). Users can be switched off or deleted. A driver with deliveries only opens straight on the deliveries page.
- **Out of stock** (07/12/2026): every item has a yellow "אין במלאי" button next to its weight field while packing, for staff and admins, in both sections. The item leaves the order (a private customer is credited its line price, a business client is not charged) but stays listed as out of stock with "יש במלאי" to bring it back.
- **Order notes** (07/12/2026): the new-order form has a הערות field; notes show on the order.
- **Delivery note** (07/12/2026): FIRE also has morning email the note to the client's emails in morning (shown on the order: "נשלחה במייל ל-…", or that the client has no email). Tapping "הופקה · מורנינג #…" (or "תעודת משלוח" on the order) opens the note in a new tab, in the phone's or computer's own PDF viewer (zoom, share, print), for staff and admin.
- **Business money** (07/12/2026): every product line total is rounded to a whole shekel, in the app and on the morning note. Delivery orders under ₪1,200 before VAT get a "משלוח" line of ₪50 (+VAT); pickup orders never; a client price for "משלוח" overrides it (0 = free). The handling fee (אגרה טיפול ואריזה) also counts boxes of pieces by weight: oysters גילארדו and יוטה, a box of 48 = 5.5 kg (admin sets box size and weight per product in Settings). Private price differences are whole shekels too.
- **Pages:**
  - Price differences (with CSV)
  - Needs review
  - Trash, "נמחקו לאחרונה" (restore within 3 days)
  - Activity log
  - Settings: passwords, working days and holidays, catalog, client aliases, client prices, WhatsApp allowed numbers, shop address, route end point

## Deliver page

- Shows the next delivery day by default, with a picker for other days. All non-pickup orders are included.
- Google Maps optimized route from Mikve Israel St. 22, Tel Aviv. It ends back at the shop by default (admin setting).
- Map plus numbered stops: name, address, phone, order number, item count, notes, packed status. Unpacked orders and unfound addresses are flagged.
- Only an admin can change the order (drag handle, or automatic re-ordering). From 22:00 the day's deliveries are over: the page opens the next delivery day and today's order is locked (added 02/12/2026).
- "ייצוא PDF / הדפסה" (07/12/2026) makes the רשימת משלוחים sheet (A4 landscape) and opens it in a new tab to view, print or share. The owner's paper format: #, שם, מס (order number), תאריך, טלפון, כתובת (street, number, ק floor, ד flat), עיר (short: ת״א, ר״ג, הוד״ש…), חבילה (left empty), at least 15 rows, in route order.
- A packed order deleted for that day shows "נמחקו · לא למסור" at the top, so a box already in the car comes back. A stop whose delivery note was replaced after FIRE says the printed note is not valid.
- The driver marks orders "נאסף" (loaded into the car; one by one or all packed at once). They show as "בדרך" everywhere until delivered.
- Arrival times for the orders in the car: from the last delivery (or the shop at loading), Google live traffic, 3.5 minutes per stop, refreshed every 10 minutes. Private customers get one WhatsApp message when their order is 3 hours or less away (approved Meta template; switched on in Settings after Meta verification).
- The admin can change a delivery from its stop ("שינוי"), also after FIRE: the client collected it himself (becomes self-pickup), postpone to another day, a one-time address for this order only, or cancel (delete).
- Each stop has Waze, a call button and DELIVERED. DELIVERED stamps the time and the phone's location; more than 300 m from the address (plus GPS accuracy, up to 200 m), only an admin can mark it. Optional receiver name, signature and photo, kept 5 days and shown to the admin ("פרטי מסירה"). An admin can undo a delivery.
- The drive into each stop (time and km) is shown between the stops. After each delivery the drive from that stop to every stop still left, and the totals at the top, are recalculated (same order).
- Export as an A4 PDF in Hebrew, with Waze / Google Maps links or QR codes per stop.

## הכנה (preparation, added 07/12/2026)

- One screen for the morning at the shop: for the chosen day (today first), each product and how much the orders ask for (kg, or units; weighed products ordered in pieces show the pieces).
- As orders are marked PACKED it shows the weight/units actually packed, and the difference against what those packed orders asked for, per product and in total, also in %. Differences of 10% or more stand out.
- Private and business apart, or everything together (a setting). The same product name in both sections becomes one row.

## WhatsApp assistant

- Runs on its own dedicated number and answers allowed numbers only.
- Creates, edits and cancels Business orders from typed or forwarded messages, in Hebrew or English. It confirms in full, and asks instead of guessing (client, product, amount, day).
- Manages client prices: if a price is missing it asks; a change is read back old → new and needs YES.
- Answers questions about orders and the app. Reports failed background jobs. Diagnoses problems from logs.
- Changes the live app itself:
  1. reads back exactly what will change
  2. waits for YES
  3. runs automatic checks
  4. deploys
  5. "undo" restores the previous version
  Every change is logged with the original message.
  Current state (07/12/2026): steps 3–5 are not automated yet. After YES the request is saved in the app (Settings → "בקשות לשינוי", table `app_requests`) and done in the next work session with Claude. Data changes (orders, prices, client address/phone/contact, aliases, memory) are not app changes: the assistant does them itself with its own tools.
- Emoji are welcome in WhatsApp messages (Emily, the "on the way" template); the app itself has none (07/12/2026).
- Cancel and delete need YES. FIRE needs confirmation in the chat. Only the owner can change allowed numbers. It cannot change logins.

## Phases

1. Core app
2. Email intake + Needs review
3. morning: client sync, aliases, prices, FIRE (sandbox first)
4. Deliver page
5. WhatsApp assistant
