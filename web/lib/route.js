// Delivery route rules shared by the screens and the tests (the database and the route function enforce the same).

/** Metres between two {lat, lng} points. */
export function metres(a, b) {
  const rad = (x) => (x * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

/** From 22:00 the day's deliveries are over: the deliver page starts from the next day. */
export const LOCK_HOUR = 22;
export const firstRouteDay = (today, hour, addDays) => (hour >= LOCK_HOUR ? addDays(today, 1) : today);
/** A finished day's route can't be reordered (past days, and today from 22:00), so a late change can't hit it. */
export const routeLocked = (day, today, hour) => day < today || (day === today && hour >= LOCK_HOUR);

/** How close a driver has to be to mark a delivery: 300 m, plus the phone's GPS accuracy (counted up to 200 m). */
export const allowedMetres = (accuracy) => 300 + Math.min(Math.max(Number(accuracy) || 0, 0), 200);
/** null when the driver may mark it here, otherwise the reason (in Hebrew). Admins may mark from anywhere. */
export function deliveryBlock({ admin, pos, point }) {
  if (admin) return null;
  if (!pos) return "כדי לסמן מסירה צריך לאפשר לאפליקציה לראות את המיקום";
  if (!point) return null; // the address is not on the map: nothing to compare with
  const d = Math.round(metres(pos, point));
  return d > allowedMetres(pos.accuracy) ? "אתה במרחק " + d + " מ׳ מהכתובת. רק מנהל יכול לסמן מסירה מכאן." : null;
}

/**
 * The drive into each stop ("legs", like flight legs) for the stops as shown.
 *   ids: stop ids in shown order; delivered: Set of delivered ids; route: the saved route (or null).
 * Before any delivery: the planned legs (only while the stops are exactly the ones the route was made for).
 * After a delivery: route.remaining, worked out from the last delivered stop to every stop still left.
 * Returns { into: {id → {seconds, meters}}, end: leg into the end point or null, totals: {stops, seconds, meters} | null,
 *           stale: true when deliveries happened but the remaining drive was not worked out for these stops yet }.
 */
export function routeLegs(ids, delivered, route) {
  const out = { into: {}, end: null, totals: null, stale: false, fromDelivery: null };
  if (!route) return out;
  const unfound = new Set(route.unfound || []);
  const anyDone = ids.some((id) => delivered.has(id));
  if (!anyDone) {
    const planned = route.stop_ids || [];
    const same = planned.length === ids.length && planned.every((id, i) => id === ids[i]);
    if (!same || !route.legs || !route.legs.length) return out;
    const placed = ids.filter((id) => !unfound.has(id));
    placed.forEach((id, i) => { if (route.legs[i]) out.into[id] = route.legs[i]; });
    if (route.legs.length > placed.length) out.end = route.legs[placed.length];
    out.totals = { stops: ids.length, seconds: route.total_seconds || 0, meters: route.total_meters || 0 };
    return out;
  }
  const left = ids.filter((id) => !delivered.has(id) && !unfound.has(id) && route.points && route.points[id]);
  const r = route.remaining;
  if (!r || !Array.isArray(r.ids) || r.ids.length !== left.length || !r.ids.every((id, i) => id === left[i])) { out.stale = true; return out; }
  r.ids.forEach((id, i) => { if (r.legs[i]) out.into[id] = r.legs[i]; });
  if (r.legs.length > r.ids.length) out.end = r.legs[r.ids.length];
  out.totals = { stops: ids.filter((id) => !delivered.has(id)).length, seconds: r.total_seconds || 0, meters: r.total_meters || 0 };
  out.fromDelivery = r.ids[0] || null;
  return out;
}
