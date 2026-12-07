// Money logic for BastaPack. Prices are ₪; amounts are kg (unit "kg") or a count (unit "unit").
//
// Private orders: the website line price covers the ordered amount, so
//   price per kg   = line_price ÷ ordered_kg
//   price per unit = line_price ÷ ordered_count
//   difference     = (final − ordered) × price per unit
// An item added while packing costs final × the product's website price.
// A removed item gives back its whole line price. The delivery fee is never part of the difference.
//
// Business orders: price per unit comes from the client's saved price list.
//
// Every product line total is in whole shekels (owner, 07/12/2026): amount × price, rounded to the nearest shekel.
// That covers business lines, the handling fee line, and each private item's difference.
//
// This file is also used by the morning function (FIRE): supabase/functions/_shared/money.js must be an exact copy
// (tests/logic.test.mjs checks it).

export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Rounds to the nearest whole shekel (halves away from zero). */
export const wholeShekel = (n) => { const v = round2(Math.abs(Number(n) || 0)); return (n < 0 ? -1 : 1) * Math.round(v) || 0; };

/** A product line's total: amount × price, in whole shekels. */
export const lineTotal = (amount, price) => wholeShekel(Number(amount) * Number(price));

/**
 * The unit price to send to morning so that quantity × price is exactly `total` (whole shekels) on the document.
 * The price itself when it already gives that total; otherwise the nearest price in agorot that does (at most 3 agorot
 * away); otherwise the exact price with 4 decimals.
 */
export function priceForTotal(qty, total, price = null) {
  const q = Number(qty);
  if (!(q > 0)) return Number(total);
  const hits = (cents) => Math.round(q * cents) === Math.round(total * 100);
  const c0 = Math.round((price != null ? Number(price) : total / q) * 100);
  if (hits(c0)) return c0 / 100;
  const c1 = Math.round((total / q) * 100);
  for (let k = 0; k <= 3; k++) for (const c of k ? [c1 + k, c1 - k] : [c1]) if (c > 0 && hits(c)) return c / 100;
  return Math.round((total / q) * 10000) / 10000;
}

const num = (v) => (v == null || v === "" ? null : Number(v));

export function orderedAmount(item) {
  return item.unit === "kg" ? num(item.ordered_kg) : num(item.ordered_count);
}

/** ₪ per kg / per unit for a private-order item, or null when unknown. */
export function privateUnitPrice(item, product) {
  if (item.added_during_packing) return product && product.site_price != null ? Number(product.site_price) : null;
  const lp = num(item.line_price), ord = orderedAmount(item);
  if (lp == null || !ord) return null;
  return lp / ord;
}

/** Price difference for one private item (positive = customer owes more). */
export function privateItemDiff(item, product) {
  if (item.removed_at) return item.added_during_packing ? 0 : wholeShekel(-(num(item.line_price) || 0));
  if (!item.confirmed || item.final_amount == null) return 0;
  const p = privateUnitPrice(item, product);
  if (p == null) return 0;
  const fin = Number(item.final_amount);
  return wholeShekel(item.added_during_packing ? fin * p : (fin - orderedAmount(item)) * p);
}

/** Total price difference for a private order (whole shekels). productsById maps product id → product. */
export function privateOrderDiff(items, productsById = {}) {
  return items.reduce((s, it) => s + privateItemDiff(it, productsById[it.product_id]), 0);
}

/** The handling and packing fee item in morning: code 000, name starting "אגרה" ("משלוח" shares the code). */
export const FEE_SKU = "000";
export const FEE_NAME = "אגרה";
/** The delivery item in morning: code 000, name "משלוח". */
export const SHIP_NAME = "משלוח";
/** Business delivery fee (owner, 07/12/2026): orders under ₪1,200 before VAT pay ₪50 + VAT delivery. Pickup orders never. */
export const SHIP_UNDER = 1200;
export const SHIP_PRICE = 50;

/** The amount of an item that counts: final once confirmed, ordered before. */
const liveAmount = (it) => (it.confirmed && it.final_amount != null ? Number(it.final_amount) : orderedAmount(it) || 0);

/**
 * Handling and packing fee for a business order: one line, per kg of the order's weighed items
 * (final weight once packed, ordered weight before; items ordered by the piece count once weighed).
 * Items sold by the piece count too when their product has a box weight: perUnitKg maps product id → kg per piece
 * (oysters: a box of 48 = 5.5 kg, so 48 pieces count as 5.5 kg).
 * None when the fee is already a line of the order, or there is no price for it. Same rule in the morning function (FIRE).
 */
export function handlingFee(items, feeProductId, price, perUnitKg = {}) {
  if (!feeProductId || price == null) return null;
  const live = items.filter((it) => !it.removed_at);
  if (live.some((it) => it.product_id === feeProductId)) return null;
  const kgOf = (it) => (it.unit === "kg"
    ? (it.confirmed && it.final_amount != null ? Number(it.final_amount) : num(it.ordered_kg) || 0)
    : perUnitKg[it.product_id] ? liveAmount(it) * Number(perUnitKg[it.product_id]) : 0);
  const kg = Math.round(live.reduce((s, it) => s + kgOf(it), 0) * 1000) / 1000;
  if (!(kg > 0)) return null;
  return { kg, price: Number(price), amount: lineTotal(kg, price) };
}

/** kg per piece for products sold by the piece that have a box weight (products.box_units, products.box_kg). */
export function perUnitKgOf(products) {
  const out = {};
  for (const p of products || []) if (Number(p.box_units) > 0 && Number(p.box_kg) > 0) out[p.id] = Number(p.box_kg) / Number(p.box_units);
  return out;
}

/**
 * Business order total before VAT, in whole shekels. Uses final amounts where confirmed, otherwise ordered amounts.
 * prices maps product id → client price (or the regular price). With feeProductId, the handling fee is added.
 * opts: {perUnitKg, pickup, shipProductId}. With shipProductId, a delivery order under SHIP_UNDER gets the delivery line
 * (the client's price for it, else SHIP_PRICE), unless it is already a line of the order.
 * Returns {total, subtotal, missing: [item names without a price], fee, shipping: {price, amount} | null, lines: {item id → total}}.
 */
export function businessTotal(items, prices = {}, feeProductId = null, opts = {}) {
  const fee = handlingFee(items, feeProductId, feeProductId ? prices[feeProductId] : null, opts.perUnitKg || {});
  let subtotal = fee ? fee.amount : 0;
  const missing = [], lines = {};
  for (const it of items) {
    if (it.removed_at) continue;
    const p = it.product_id != null ? prices[it.product_id] : undefined;
    if (p == null) { missing.push(it.name); continue; }
    lines[it.id] = lineTotal(liveAmount(it), p);
    subtotal += lines[it.id];
  }
  let shipping = null;
  const sid = opts.shipProductId;
  if (sid && !opts.pickup && subtotal < SHIP_UNDER && !items.some((it) => !it.removed_at && it.product_id === sid)) {
    const price = prices[sid] != null ? Number(prices[sid]) : SHIP_PRICE;
    if (price > 0) shipping = { price, amount: lineTotal(1, price) };
  }
  return { total: subtotal + (shipping ? shipping.amount : 0), subtotal, missing, fee, shipping, lines };
}

/** "₪1,234.50" / "−₪12" */
export function formatShekel(n) {
  const v = round2(Math.abs(n));
  const s = v.toLocaleString("he-IL", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  return (n < 0 ? "−" : "") + "₪" + s;
}

/** Parses a weight or count typed by staff ("0,45" works too). Returns {value} or {error}. */
export function parseAmount(raw, unit) {
  const s = String(raw == null ? "" : raw).trim().replace(",", ".");
  if (s === "") return { error: unit === "kg" ? "הזינו משקל" : "הזינו כמות" };
  const v = Number(s);
  if (!Number.isFinite(v)) return { error: "מספר לא תקין" };
  if (unit === "unit" && (!Number.isInteger(v) || v < 0)) return { error: "כמות צריכה להיות מספר שלם" };
  if (unit === "kg" && (v <= 0 || v > 200)) return { error: "משקל בין 0.001 ל-200 ק״ג" };
  return { value: v };
}
