# Changelog

User-visible changes by release date (Asia/Jerusalem). Migrations in brackets. The app is deployed continuously from `main`; there are no version numbers.

## 2026-12-13
- Full data backups: `backup` function and private `backups` bucket; first backup taken before the project transfer [0031].
- Handoff: engineering documentation in `docs/`, this changelog, `package.json` scripts, `.editorconfig`.
- הכנה opens on the next day that has orders when today has none.
- Removed unused code: morning `doc_pdf` action, `deliveryNote()` in the data layer, `.pdfview` styles; `notedebug` function retired (410).

## 2026-12-07
- Delivery note and רשימת משלוחים open in a new browser tab (private `docs` bucket + `docs` function); the landscape list replaces printing; yellow "אין במלאי" next to the weight; business permission split into viewing and packing [0030].
- "אין במלאי" while packing; הערות on new orders; new-order form layout; users and permissions (Super Admin / Admin / Employee / Driver); רשימת משלוחים PDF in the paper format [0029].
- morning emails the delivery note to the client; note opens from the "הופקה · מורנינג #" chip; whole-shekel product lines; ₪50 business delivery under ₪1,200 before VAT; oyster boxes count by weight for the handling fee; admin bulk edit; emoji allowed on WhatsApp [0028].
- הכנה screen (ordered vs packed per product, in kg/units and %); no emoji in the app; "ביטול איסוף".
- Driver "נאסף" (on the way); admin changes to a delivery (client collected, postponed, one-time address); live arrival times; the 3-hour WhatsApp message to private customers (off until Meta verification) [0026, 0027].
- Emily: app change requests saved in the app (Settings → בקשות לשינוי); client phone/contact tool; her real actions kept in her history. FIRE rounds to whole shekels [0025].

## 2026-12-02
- Admin can delete any order incl. fired; "נמחקו לאחרונה" for 3 days; reopen a fired order after a red warning; the driver page marks deleted orders and replaced notes [0024].
- Business client addresses editable in the app and by Emily, kept through the morning sync [0023].
- Business handling fee (SKU 000) per kg; product unit decides website intake; FIRE uses morning item names [0022].
- Deliveries: mark delivered on site (GPS), optional signature/photo and proof PDF; admin-only reorder locked after 22:00; remaining legs recalculated [0021].

## 2026-11-26
- Emily: one "בוצע" for several orders, critical questions one at a time, prices never block an order [0020]; past prices from morning documents, "מילוי לפי מה ששילם במורנינג" [0019]; permanent memory and price mode per client [0018]; per-person queue and multi-order split [0016, 0017]; each message in its own request [0015].
- Business prices: client price, otherwise morning's regular price. Weights to 3 decimals. Order history by date range.

## 2026-11-23
- Automatic morning sync (items hourly, clients twice a day) [0014].
- Emily: pieces of weighed products and item notes [0013]; typing indicator, prompt caching; named Emily; `wa-setup` link; WhatsApp assistant [0010].
- Business products from morning as their own catalog; routes put central Tel Aviv first [0011, 0012].
- Routing rejects Google's wrong address guesses; Google Maps buttons.

## 2026-11-15
- Client search (1,889 clients); FIRE from the list; route end at a custom address [0009].
- Deliver page: Google route, reorder, drive times, Waze links, A4 print [0008].
- Logo and header; version stamping for tablets.
- morning: FIRE delivery notes and client sync [0007].
- E-mail intake from ClickEat via Gmail, "מיילים לבדיקה" [0005, 0006].
- Core app: logins, private and business sections, packing, edit/delete, Trash, bulk + CSV, price differences [0001–0004].
