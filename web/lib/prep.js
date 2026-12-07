// "הכנה": how much of each product goes out on a day, and how much was really packed (07/12/2026).
//
// planned  = what the day's orders asked for (kg for weighed products, units for unit products).
// packed   = the final amounts filled in on orders already marked PACKED (or FIRE'd).
// The difference compares like with like: the packed amount against what those same packed orders asked for, so a
// half-packed morning does not look like a shortage. When every order is packed this is the whole day.
// A weighed product ordered in pieces ("2 יח׳ פילה סלמון") has no planned kg: its pieces are shown, and the kg packed
// for them is counted in the packed weight but not in the difference. Items added while packing count as packed
// with nothing planned. Removed items are left out, and so are fee lines (SKU 000: delivery fee, handling fee).

const num = (v) => (v == null || v === "" ? 0 : Number(v));
const norm = (t) => String(t || "").replace(/\s+/g, " ").trim();
const r3 = (n) => Math.round(n * 1000) / 1000;

/** orders: the day's live orders with order_items. split: keep private and business apart (setting prep_split).
 *  skipProducts: product ids that are not prepared (fee lines). Returns {groups: [{kind, rows, totals}], orders, packed}. */
export function prepSummary(orders, { split = true, skipProducts = new Set() } = {}) {
  const groups = new Map();
  const group = (kind) => {
    if (!groups.has(kind)) groups.set(kind, { kind, rows: new Map() });
    return groups.get(kind);
  };
  let packedOrders = 0;
  for (const o of orders) {
    const packed = o.status === "packed" || o.status === "fired";
    if (packed) packedOrders++;
    const g = group(split ? o.kind : "all");
    for (const it of o.order_items || []) {
      if (it.removed_at || skipProducts.has(it.product_id)) continue;
      const key = it.unit + "|" + norm(it.name);
      if (!g.rows.has(key)) g.rows.set(key, { name: norm(it.name), unit: it.unit, planned: 0, pieces: 0, packedPlanned: 0, packed: 0, piecesPacked: 0, orders: 0, packedOrders: 0 });
      const row = g.rows.get(key);
      row.orders++;
      if (packed) row.packedOrders++;
      const fin = it.confirmed ? num(it.final_amount) : 0;
      const piecesOnly = it.unit === "kg" && it.ordered_kg == null && !it.added_during_packing;
      if (piecesOnly) {
        row.pieces += num(it.ordered_count);
        if (packed) row.piecesPacked += fin; // kg weighed for the pieces
        continue;
      }
      const want = it.added_during_packing ? 0 : it.unit === "kg" ? num(it.ordered_kg) : num(it.ordered_count);
      row.planned += want;
      if (packed) { row.packedPlanned += want; row.packed += fin; }
    }
  }
  const out = [];
  for (const g of groups.values()) {
    const rows = [...g.rows.values()].map((r) => finish(r)).sort((a, b) => a.name.localeCompare(b.name, "he"));
    const kg = rows.filter((r) => r.unit === "kg");
    const totals = finish({
      planned: kg.reduce((s, r) => s + r.planned, 0), pieces: 0, packedPlanned: kg.reduce((s, r) => s + r.packedPlanned, 0),
      packed: kg.reduce((s, r) => s + r.packed, 0), piecesPacked: kg.reduce((s, r) => s + r.piecesPacked, 0),
      packedOrders: kg.some((r) => r.packedOrders) ? 1 : 0,
    });
    out.push({ kind: g.kind, rows, totals });
  }
  const order = { private: 0, business: 1, all: 2 };
  out.sort((a, b) => order[a.kind] - order[b.kind]);
  return { groups: out, orders: orders.length, packed: packedOrders };
}

/** Rounds the sums and adds the difference: packed − planned for the packed orders, in units and in %. */
function finish(r) {
  const x = { ...r, planned: r3(r.planned), pieces: r3(r.pieces), packedPlanned: r3(r.packedPlanned), packed: r3(r.packed), piecesPacked: r3(r.piecesPacked) };
  x.diff = r.packedOrders ? r3(r.packed - r.packedPlanned) : null;
  x.pct = r.packedOrders && r.packedPlanned > 0 ? Math.round(((r.packed - r.packedPlanned) / r.packedPlanned) * 1000) / 10 : null;
  x.weighed = r3(r.packed + r.piecesPacked); // everything weighed for this row (kg rows)
  return x;
}
