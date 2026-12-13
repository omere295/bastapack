<!-- Repository copy of the approved build prompt (Claude Doc, v1, 27/10/2026), exported 13/12/2026.
     The owner's phone number and the order mailbox address are redacted because this repository is public;
     the unredacted export is in the private handoff folder. Historical document: do not edit; later decisions
     are in build-guideline.md and DECISIONS.md. -->

# Basta Dagim Orders App — Build Prompt (Approved v1)

Oct 27, 2026 · @Omer

## Status

Approved by Omer on 27/10/2026. This is the general guideline for building BastaPack; later changes are made here first.

The first three sections are the conversation between us. Every section starting with "Build prompt" is the prompt itself, written in plain language. That part is the instructions the app is built from.

## Decisions

Answered on 27/10/2026. Sample order emails were read from Gmail the same day; the format is recorded under order intake.

| # | Topic | Decision |
| --- | --- | --- |
| 1 | Language | Hebrew, right-to-left |
| 2 | Devices | Shared tablet at the packing station; phones also work |
| 3 | Logins | One shared employee username and password, plus a separate admin login. Personal logins later |
| 4 | Order mailbox | Gmail. The app connects with a read-only Google permission. Orders arrive from noreply@click-eat.co.il |
| 5 | Working days | Mon–Fri: deliveries and pickups. Sunday: self-pickup only. Saturday: closed. Admin can add holiday closures |
| 6 | WhatsApp order with no day | The assistant always asks which day |
| 7 | Per-unit items | Per-kg items need a weight; per-unit items need a confirmed quantity |
| 8 | WhatsApp access | Owner only (the owner's number, kept in the database). The owner can add or remove allowed numbers through WhatsApp, each confirmed with YES |
| 9 | Business prices | Saved price per client per product, editable, kept until changed. No saved price → the assistant asks the owner and saves it. Price changes by WhatsApp are read back old → new and need YES |
| 10 | FIRE creates | Delivery note (תעודת משלוח) in morning |
| 11 | morning API keys | Available. The owner pastes them into the hosting's secret settings, never into a chat |
| 12 | Private final weight | Changes the charge. The app shows the price difference per order and exports differences as CSV, with a popup to confirm columns |
| 13 | Bulk actions | In both sections. Pressing asks: Private, Business or both. Both → one CSV, Private first, two empty lines, then Business |
| 14 | CSV columns | Chosen in a popup before each export; default: order #, day, type, client, business, phone, address, item, ordered amount, final weight, price difference, status, morning document # |
| 15 | Business edits by employees | Weights and adding/removing products, same as Private |
| 16 | Volume | Under 25 deliveries on average, 30+ on peak days |
| 17 | Route | Admin setting for the end point, default back at the shop. No time windows |

## Recommendations

Short version: all four integrations are doable. morning can replace a CRM, and the WhatsApp assistant should get its own dedicated number. The assistant can also change the app itself, with your confirmation each time.

### Private orders from email

- Your website runs on ClickEat (by Web3D) — it says so in the site footer. Before building an email reader, ask ClickEat whether they offer an order export, API or "webhook" (an automatic notification to another system). That is more reliable than reading emails.
- If not, the app checks the mailbox every 2 minutes and uses AI to read each order email into a structured order. Anything it isn't sure about goes to a "Needs review" list for you, rather than being guessed.
- Product list: the menu on bastadagim.co.il only appears after choosing delivery or pickup, so copying it automatically from the page would break whenever the site changes. Better: ask ClickEat for a menu export, or let the app build its catalog from products that appear in real orders. You can add or edit products in the admin settings either way.

### WhatsApp assistant

- Yes, open a dedicated number (a new SIM or a virtual number) used only by the assistant. It connects to WhatsApp's business system (the "Cloud API") through Meta directly or a provider such as Twilio. Your own WhatsApp stays untouched.
- Meta now lets one number run on both the phone app and the API ("coexistence"), but providers describe it as less stable than a dedicated number ([Kapso](https://kapso.ai/blog/whatsapp-business-app-coexistence-cloud-api)). For a bot, a dedicated number is simpler.
- Meta requires business verification. It can take several days, so it's worth starting during the first build phase.
- You can type orders ("2kg salmon for Bros") or forward a restaurant's message to it. It confirms ("Done — order B-1043, Bros Burger, Wed 28/10, salmon 2 kg") or asks ("Can't find Bros in morning — did you mean Bros Burger Ltd?").
- The assistant answers questions, explains features, reads error logs, diagnoses problems, and changes the live app itself from your WhatsApp message. Before any change it reads back exactly what it will do and waits for your YES. It also runs the app's automatic checks before the change goes live, and keeps the previous version so "undo" restores it.

### morning (חשבונית ירוקה)

- morning's API can search and read clients, manage items, and create documents such as invoices and delivery notes ([API overview](https://skills.sh/skills-il/accounting/green-invoice)). So no separate CRM: morning stays the single source of business client details, and the app keeps a synced copy for fast search.
- FIRE creates the document in morning from the packed order (final weights × prices), then saves the morning document number and link on the order. A fired order can't be deleted.
- The app keeps a small "also known as" list per client (e.g. "Bros" → Bros Burger Ltd) so the assistant matches nicknames.
- morning changed its API in June 2026 (new address and login method), so the build must follow the current documentation ([morning notice](https://www.greeninvoice.co.il/help-center/api-updates-26/)). Everything is tested against morning's sandbox (a practice account) before touching real invoices.

### Delivery route

- Google Maps route optimization, starting at Mikve Israel St. 22, Tel Aviv.
- Each address is checked against Google Maps when the order arrives, so a bad address is flagged on packing day rather than on the road.
- You can drag stops into a different order before exporting the PDF.

## Build prompt — overview and approach

Build an internal web app for Basta Dagim, a fish shop in Tel Aviv, to collect, pack, invoice and deliver online orders. It handles two order types: Private (B2C, from the website via email) and Business (B2B, via a WhatsApp assistant). It is used only by shop staff.

### Users

| Role | Can do |
| --- | --- |
| Employee | See and pack orders, enter and edit final weights, add/remove products on any order, mark Business orders as self-pickup, view the Deliver page |
| Admin | Everything an employee can, plus: add, edit and delete orders, bulk actions and CSV export, FIRE Business orders to morning, settings, activity log |

### How it's built (plain language)

- A web app that opens in any browser and can be added to a tablet or phone home screen like a regular app. No app store.
- One online database, so every screen updates live: when someone packs an order, everyone sees it within a second or two.
- Hosted online with automatic daily backups.
- Background jobs on the server: checking the order mailbox every 2 minutes, syncing business clients from morning nightly and on demand, and receiving WhatsApp messages.
- Passwords and API keys live only on the server, never on the tablets.
- Large buttons and number pads that work with wet hands or gloves.
- An activity log records what was done, when, and from which login (shared employee login or admin for now): packed, unpacked, weight changed, order edited, deleted, fired.
- Deleting moves an order to a Trash that admin can restore for 30 days, so a mistaken delete is never permanent.
- Dates use Israel time. Mon–Fri has deliveries and pickups, Sunday has self-pickups only, Saturday is closed; admin adds holiday closures.

### Order statuses

1. New — arrived, not packed
2. Packed — every item has a confirmed final weight
3. Fired — Business only: document created in morning
4. In Trash — deleted, restorable for 30 days

Orders from past days that are still not packed appear in an "Overdue" section at the top, so nothing gets lost.

## Build prompt — order intake

### Private orders (email)

- Check the order mailbox every 2 minutes (or use a ClickEat export/API if one exists).
- From each order email, extract: website order number, customer name, phone, full address (street, number, apartment, floor, city, delivery notes), delivery or self-pickup, the day (and time slot if given), and items (name, amount, unit, price, customer notes such as "filleted").
- Keep the website's order number as the app's order number. If an email for an existing order number arrives (update or cancellation), update that order and log it.
- If the email can't be read with confidence, put it in a "Needs review" list for admin, showing the original email next to the draft order.
- Sort into delivery or self-pickup automatically.

**ClickEat email format (checked against real orders, 27/10):**

- Sender noreply@click-eat.co.il to the shop's order mailbox. Subject: `הזמנה בבסטה דגים תל אביב | משלוח/לקחת | name | total | #order`.
- Body has fixed tables: order number; weekday, date (dd.mm.yyyy) and time window (e.g. 09:00–16:00); name, phone, type (משלוח = delivery, לקחת = pickup); city, street, building, entrance, floor, apartment.
- Item rows: quantity, name, line price, weight (kg), item note, and an option (e.g. גוש/ליין או חתוך: חתוך, האם להסיר את העור: פילה בלי עור). Then delivery fee, total and payment.
- Quantity is a count whose meaning depends on the product: 100 g portions for sashimi/tartare, whole fillets for fillets. When a weight is given, the item is per-kg and price per kg = line price ÷ weight. No weight → per-unit item (e.g. gyoza, ponzu jar).
- Price difference = (final kg − ordered kg) × price per kg; per-unit items: (final count − ordered count) × unit price. The delivery fee is excluded.
- Item notes and options are shown prominently to the packer. The time window is shown on the order line.
- Card digits from the payment table are not stored.
- The format is fixed, so it is read directly; AI is a fallback only for emails that don't match.

### Business orders (WhatsApp)

- Created by the WhatsApp assistant (see its section) or added manually by admin.
- Client is matched to a business client in morning, using names and the "also known as" list.
- If no day is given, the assistant always asks which day.
- Business order numbers are generated by the app: B-1001, B-1002, and so on.

### Product catalog

- Each product has: name, unit type (per kg or per unit), and active/inactive.
- Seeded from a ClickEat menu export if available, otherwise built automatically from products appearing in incoming orders. Admin can add, rename or deactivate products.
- The catalog is the list employees pick from when adding a product to an order.

## Build prompt — employee interface

The first screen after login shows two large buttons: PRIVATE and BUSINESS. A small menu also links to the Deliver page.

### Shared rules for both sections

- Orders are grouped into collapsible day sections: Monday–Friday, plus Sunday (self-pickup orders only). The next working day is on top and open; later days are collapsed.
- Day headers put the relative word first, then the date: "Today · Tue 27/10", "Tomorrow · Wed 28/10", then just "Thu 29/10". On a Friday, Monday shows only its date.
- Each day header shows a counter, e.g. "12 orders · 7 packed".
- Tapping an order line expands it to show its items. Several orders can be open at once.
- Each item shows the ordered amount, a box for the final (sold) weight with a number pad, and a confirm button. Confirmed weights show in green.
- The PACKED box (empty square) only works when every item has a confirmed weight. Tapping it early shows which items are missing, e.g. "Enter weight for: Salmon fillet".
- When an order is marked PACKED, it collapses with a short slide animation, and the next unpacked order in the same day opens and scrolls into view.
- Packed orders stay in place, greyed out with a tick, so the list doesn't jump around.
- To unpack: tapping the ticked box opens "Are you sure you want to unpack?" with Yes / Cancel.
- An Edit button on each open order lets the employee change entered weights. Editing a packed order keeps it packed and logs the change.
- Phone numbers are tap-to-call.

### Private section

- Order line: order number, customer name, phone, full delivery address, time window. Inside the order, each item shows the website quantity ("כמות באתר: 4") large and bold, above the estimated weight.
- Self-pickup orders sit at the bottom of their day, in a different background colour, with a "PICKUP" label.
- Edit also allows adding a product (picked from the catalog, with amount) and removing a product (with confirmation).

### Business section

- Order line: order number, contact name, business name (e.g. restaurant), company details (company name and registration number from morning), delivery phone, full delivery address.
- A Self-pickup switch on each order. Turning it on moves the order to the pickup group at the bottom of its day (same colour as Private pickups) and removes it from the delivery route.
- Edit also allows adding and removing products, same as Private.

## Build prompt — admin interface

Admin sees exactly the employee screens, with final weights shown, plus the extra controls below. Employees never see these controls.

### Private section (admin extras)

- Edit any order detail: customer, address, day, delivery/pickup, items.
- Delete an order (confirmation popup; goes to Trash).
- "+ New order" button to add an order manually, using the same fields as an email order.

Price differences: each packed Private order shows ordered vs final amount and the resulting price difference, using the prices from the order email. An "Export differences" button downloads them as CSV after a popup to confirm columns.

### Business section (admin extras)

- Edit and delete orders, as above.
- "+ New order" button: pick the client from morning (search as you type), then add items from the catalog.
- FIRE button on each packed order: creates the document in morning as a delivery note (תעודת משלוח), using final weights and the client's saved prices. On success, the order shows "Fired · morning #12345" with a link to the document. On failure, it shows the reason in plain words and nothing changes.
- A fired order can't be deleted or have its weights edited; a correction is handled in morning (e.g. a credit note).

### Bulk actions (both sections)

- A checkbox on each order line, a "Select all" per day, and a "Select all" for the whole section.
- Actions on the selection: Delete (popup: "Delete 8 orders?") and Export CSV. Pressing either first asks: Private, Business or both. A popup then confirms the columns. Both → one CSV file: Private orders, two empty lines, then Business orders.

### Admin-only pages

- Needs review: email orders the app couldn't read confidently, each with the original email beside a draft to fix and approve.
- Trash: deleted orders, restorable for 30 days.
- Activity log: searchable by order, person and date.
- Settings: employee and admin passwords, working days and holidays, product catalog, client "also known as" names, WhatsApp allowed numbers, client price lists, shop address, route end point.

## Build prompt — Deliver page

- Shows the next working day by default, with a date picker to plan another day.
- Includes every Private delivery order and every Business order not marked self-pickup. Self-pickups are excluded.
- Builds the most efficient route starting at Mikve Israel St. 22, Tel Aviv, using Google Maps route optimization. By default the route ends back at the shop; admin can switch it to end at the last stop.
- Shows a map with numbered stops and a list: stop number, name / business name, full address, phone, order number, number of items, delivery notes, and packed status.
- Unpacked orders are flagged in red so nobody leaves without them. Addresses Google couldn't find are flagged at the top with an "Edit address" link.
- Stops can be dragged into a different order; the route and times recalculate.
- An EXPORT PDF button at the top produces an A4 PDF (Hebrew-ready): date, total stops, an overview map, then the stop list in route order, each stop with a navigation link or QR code that opens Waze / Google Maps.

## Build prompt — WhatsApp assistant

An AI assistant on its own WhatsApp number, connected to the app and to morning. It answers only numbers on the allowed list; messages from anyone else are ignored and logged.

### What it does

- Creates Business orders from typed or forwarded messages, in Hebrew or English. Replies with a full confirmation: order number, client, day, items and amounts.
- Asks when unsure instead of guessing: unknown client ("did you mean...?"), unknown product, missing amount, or an ambiguous day.
- Edits and cancels orders on request. Manages client prices: if a product has no saved price for that client it asks you and saves the answer; price changes are read back old → new and need YES. Cancelling or deleting always requires replying "YES" to a confirmation.
- Answers questions about the app and the orders: "What's left to pack for tomorrow?", "Did Bros get fired?", "How do I add a holiday?"
- Reports problems: if a background job fails (mailbox, morning, Google), it messages you in plain words with what it affects.
- Diagnoses problems you report by checking the app's logs, and explains what it found.

### Change requests (feature updates and repairs)

1. You describe the change or problem in WhatsApp.
2. The assistant replies with exactly what it will change and asks for YES.
3. On YES, it changes the live app once the app's automatic checks pass. If they fail, nothing goes live and it tells you why.
4. It tells you what changed. Replying "undo" restores the previous version.
5. Every change is logged with your original message.

### Safety

- Every action the assistant takes appears in the activity log, marked "via WhatsApp".
- Only the owner's number can add or remove allowed numbers, each confirmed with YES. It can't change logins, and it can't FIRE orders without you confirming in the chat.

## Accounts and services you'll need

You'll own every account below; I'll guide you through each signup step by step. Costs are rough and get confirmed at setup — at your volume most are low or within free allowances.

| Service | What it's for | Rough cost |
| --- | --- | --- |
| Hosting + database | Runs the app and stores orders | Free tier to start; a paid tier (tens of dollars a month) recommended for backups and reliability |
| morning API keys | Client lookup and FIRE | Included in your plan if API keys are available (question 11) |
| Google Maps Platform | Address checks and route optimization | Pay per use with a monthly free allowance; likely little or nothing at a few dozen routes a month |
| Meta WhatsApp Business account + new phone number | The assistant | A SIM or virtual number; messages within 24 hours of yours are generally free under Meta's current pricing |
| AI model access (e.g. Anthropic API) | Reading order emails and running the assistant | Usage-based; likely a few to a few dozen dollars a month |
| Mailbox access | Reading order emails | Free (permission on your existing mailbox) |

## Suggested build phases

Each phase ends with something your team can use and test before the next one starts. Meta's business verification can run in the background from phase 1.

1. Core app: logins, both interfaces, manual orders, the full packing flow, edit/delete, Trash, bulk actions and CSV. Tested with sample orders.
2. Private order intake from email, plus the Needs review list.
3. morning connection: client sync, "also known as" names, and FIRE (tested in morning's sandbox first).
4. Deliver page: address checks, route, drag to reorder, PDF.
5. WhatsApp assistant: orders, questions, alerts, change tickets.

## Sources

- [bastadagim.co.il](https://bastadagim.co.il) (site footer shows ClickEat)
- [morning API update, June 2026](https://www.greeninvoice.co.il/help-center/api-updates-26/)
- [morning / Green Invoice API overview](https://skills.sh/skills-il/accounting/green-invoice)
- [WhatsApp coexistence vs dedicated number (Kapso)](https://kapso.ai/blog/whatsapp-business-app-coexistence-cloud-api)
