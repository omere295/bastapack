// Delivery route for one day. Called by the app.
//   {action: "optimize", day}          → (admin) find every address and put the stops in the quickest driving order
//   {action: "reorder", day, order}    → (admin) keep the order the admin chose and recalculate the drive times
//   {action: "progress", day}          → (any staff, after a delivery) drive times from the last delivered stop to every
//                                        stop still left, same order; saved in delivery_routes.remaining
//   {action: "cleanup"}                → (pg_cron, x-cron-key) deletes delivery proof files older than 5 days
//   {action: "eta"}                    → (pg_cron every 10 min, or any staff) arrival times for today's orders that are
//                                        in the car (picked up, not delivered): from the last delivery (or the shop when
//                                        they were loaded), Google live traffic, 3.5 minutes per stop; saved in
//                                        orders.eta_at. Private customers 3 hours or less away get one WhatsApp
//                                        message (template order_on_the_way) when settings eta_notify is on (0026).
//   {action: "eta_setup"}              → (admin or x-cron-key) creates the WhatsApp template at Meta if missing and
//                                        saves its status in settings eta_template
//   {action: "eta_test"}               → (admin) sends the message to the owner's WhatsApp, as a try
// Optimize and reorder are refused for a day that is over: past days, and today from 22:00 (migration 0021).
// Starts at the shop address (settings). Ends back at the shop, at the last stop, or at a custom address
// (settings: route_end = shop | last_stop | custom, route_end_address).
// Uses Google Geocoding (results cached) and Google Routes (computeRoutes). Secret: GOOGLE_MAPS_API_KEY.
// Central Tel Aviv first: stops within route_center_km of the shop (setting, default 4 km) come first, then the rest.
// In each part, up to 25 stops Google picks the order. Above that a rough order comes from straight-line distances
// (nearest neighbour + 2-opt) and Google then orders each run of 25. "Last stop" mode tries the 3 furthest stops
// as the end and keeps the quickest. Addresses Google only guessed at (other street/city, too far) count as not found.

const KEY = Deno.env.get("GOOGLE_MAPS_API_KEY");
const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
class UserError extends Error {}
type P = { lat: number; lng: number; formatted?: string };
/** Straight-line km between two points. */
function dist(a: P, b: P) { const x = (b.lng - a.lng) * Math.PI / 180 * Math.cos((a.lat + b.lat) * Math.PI / 360), y = (b.lat - a.lat) * Math.PI / 180; return 6371 * Math.hypot(x, y); }

function roleOf(req: Request) {
  try {
    const t = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
    return JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")))?.app_metadata?.role ?? null;
  } catch { return null; }
}
async function db(path: string, init: RequestInit = {}) {
  const res = await fetch(SB_URL + path, { ...init, headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", ...(init.headers || {}) } });
  const t = await res.text(); const d = t ? JSON.parse(t) : null;
  if (!res.ok) throw new UserError((d && d.message) || "שגיאת מסד נתונים");
  return d;
}

// ---------- Google ----------
const SHOP_AREA = { lat: 32.0626, lng: 34.7761 };
const MAX_KM = 45; // nothing we deliver to is further than this from the shop
const loose = (t: string) => String(t || "").replace(/[-־"'״׳().,]/g, " ").replace(/\s+/g, " ").trim();
/** A Google answer we can trust: in Israel, close enough, and, when Google only guessed (partial match),
 *  the street and city it found are the ones we asked for. Wrong guesses are what made routes look odd. */
function trusted(res: any, query: string) {
  if (!res || res.geometry?.location_type === "APPROXIMATE") return false;
  const c = (t: string) => (res.address_components || []).find((x: any) => x.types?.includes(t));
  if (c("country")?.short_name && c("country").short_name !== "IL") return false;
  const loc = res.geometry?.location; if (!loc || dist(SHOP_AREA, { lat: loc.lat, lng: loc.lng }) > MAX_KM) return false;
  if (!res.partial_match) return true;
  const [streetPart, cityPart] = query.split(",").map((x) => loose(x));
  const route = loose(c("route")?.long_name || ""), city = loose(c("locality")?.long_name || "");
  const words = (t: string) => t.split(" ").filter(Boolean).sort().join(" "); // "לסר אורי" = "אורי לסר"
  const streetOk = !!route && words(route) === words(streetPart.replace(/\s*\d.*$/, ""));
  const cityOk = !cityPart || !city || city.includes(cityPart) || cityPart.includes(city);
  return streetOk && cityOk && !!c("street_number");
}
async function geocode(query: string): Promise<P | null> {
  const [hit] = await db("/rest/v1/geocode_cache?query=eq." + encodeURIComponent(query) + "&select=*");
  if (hit && (hit.ok || Date.now() - Date.parse(hit.updated_at) < 6 * 3600_000)) return hit.ok ? { lat: hit.lat, lng: hit.lng, formatted: hit.formatted } : null;
  const r = await fetch("https://maps.googleapis.com/maps/api/geocode/json?region=il&language=he&components=country:IL&address=" + encodeURIComponent(query) + "&key=" + KEY);
  const d = await r.json();
  if (d.status === "REQUEST_DENIED" || d.status === "OVER_QUERY_LIMIT") throw new UserError("Google סירב לחיפוש כתובת: " + (d.error_message || d.status));
  const res = d.status === "OK" ? d.results[0] : null;
  const ok = trusted(res, query);
  const row = { query, ok, lat: res?.geometry?.location?.lat ?? null, lng: res?.geometry?.location?.lng ?? null, formatted: res?.formatted_address ?? null, updated_at: new Date().toISOString() };
  await db("/rest/v1/geocode_cache?on_conflict=query", { method: "POST", body: JSON.stringify(row), headers: { Prefer: "resolution=merge-duplicates" } });
  return ok ? { lat: row.lat, lng: row.lng, formatted: row.formatted } : null;
}

const wp = (p: P) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
const secs = (d?: string) => (d ? parseInt(d, 10) || 0 : 0);
async function computeRoute(origin: P, destination: P, inter: P[], optimize: boolean, traffic = false) {
  const r = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": KEY!, "X-Goog-FieldMask": "routes.optimizedIntermediateWaypointIndex,routes.legs.duration,routes.legs.distanceMeters" },
    body: JSON.stringify({ origin: wp(origin), destination: wp(destination), intermediates: inter.map(wp), travelMode: "DRIVE", routingPreference: traffic ? "TRAFFIC_AWARE" : "TRAFFIC_UNAWARE", optimizeWaypointOrder: optimize && inter.length > 1, languageCode: "he", units: "METRIC" }),
  });
  const d = await r.json();
  if (!r.ok || !d.routes?.length) throw new UserError("Google לא החזיר מסלול: " + (d.error?.message || r.status));
  const route = d.routes[0];
  const legs = (route.legs || []).map((l: any) => ({ seconds: secs(l.duration), meters: l.distanceMeters || 0 }));
  return { order: (route.optimizedIntermediateWaypointIndex || []).filter((i: number) => i >= 0) as number[], legs, total: legs.reduce((s: number, l: any) => s + l.seconds, 0) };
}
/** Drive times for a fixed order, in pieces of up to 25 stops (traffic: Google's live traffic, departing now). */
async function legsFor(points: P[], traffic = false) {
  const legs: { seconds: number; meters: number }[] = [];
  for (let i = 0; i < points.length - 1; i += 26) {
    const chunk = points.slice(i, Math.min(i + 27, points.length));
    if (chunk.length < 2) break;
    legs.push(...(await computeRoute(chunk[0], chunk[chunk.length - 1], chunk.slice(1, -1), false, traffic)).legs);
  }
  return legs;
}

// ---------- order without Google (more than 25 stops) ----------
function heuristicOrder(start: P, stops: P[], end: P | null) {
  const left = stops.map((_, i) => i), tour: number[] = [];
  let cur = start;
  while (left.length) { let bi = 0; left.forEach((s, k) => { if (dist(cur, stops[s]) < dist(cur, stops[left[bi]])) bi = k; }); tour.push(left[bi]); cur = stops[left[bi]]; left.splice(bi, 1); }
  const pt = (k: number) => (k < 0 ? start : k >= tour.length ? end : stops[tour[k]]);
  const len = () => { let s = 0; for (let k = -1; k < tour.length; k++) { const a = pt(k), b = pt(k + 1); if (a && b) s += dist(a, b); } return s; };
  for (let improved = true, guard = 0; improved && guard < 50; guard++) {
    improved = false;
    for (let i = 0; i < tour.length - 1; i++) for (let j = i + 1; j < tour.length; j++) {
      const before = len(); const seg = tour.slice(i, j + 1).reverse(); tour.splice(i, seg.length, ...seg);
      if (len() + 1e-9 < before) improved = true; else tour.splice(i, seg.length, ...seg.reverse());
    }
  }
  return tour;
}

/** Best driving order for some stops (indexes into `pts`) from `from` to `to` (null = finish at the last stop). */
async function orderSegment(pts: { p: P }[], from: P, idx: number[], to: P | null): Promise<{ seq: number[]; legs: { seconds: number; meters: number }[] }> {
  if (idx.length <= 1) return { seq: idx.slice(), legs: [] };
  if (to && idx.length <= 25) {
    const r = await computeRoute(from, to, idx.map((i) => pts[i].p), true);
    return r.order.length === idx.length ? { seq: r.order.map((k) => idx[k]), legs: r.legs } : { seq: idx.slice(), legs: [] };
  }
  if (!to && idx.length <= 26) {
    // Google needs a fixed end point, so try the 3 stops furthest from the start as the last stop and keep the quickest.
    const cands = idx.slice().sort((a, b) => dist(from, pts[b].p) - dist(from, pts[a].p)).slice(0, 3);
    let best: { seq: number[]; legs: any[]; total: number } | null = null;
    for (const far of cands) {
      const rest = idx.filter((i) => i !== far);
      const r = await computeRoute(from, pts[far].p, rest.map((i) => pts[i].p), true);
      if (r.order.length !== rest.length && rest.length > 1) continue;
      const s2 = (rest.length > 1 ? r.order.map((k) => rest[k]) : rest).concat(far);
      if (!best || r.total < best.total) best = { seq: s2, legs: r.legs, total: r.total };
    }
    if (best) return { seq: best.seq, legs: best.legs };
  }
  // Many stops: a rough order first, then Google puts each run of up to 25 stops in the best driving order.
  const roughLocal = heuristicOrder(from, idx.map((i) => pts[i].p), to);
  const rough = roughLocal.map((k) => idx[k]);
  const seq: number[] = [];
  for (let i = 0; i < rough.length; i += 25) {
    const chunk = rough.slice(i, i + 25);
    const start = seq.length ? pts[seq[seq.length - 1]].p : from;
    const next = rough[i + 25];
    const end = next !== undefined ? pts[next].p : to;
    if (!end || chunk.length < 2) { seq.push(...chunk); continue; }
    const r = await computeRoute(start, end, chunk.map((k) => pts[k].p), true);
    seq.push(...(r.order.length === chunk.length ? r.order.map((k) => chunk[k]) : chunk));
  }
  return { seq, legs: [] };
}
// ---------- main ----------
const addrQuery = (a: any) => a && a.street ? [String(a.street) + (a.building ? " " + a.building : ""), a.city || "תל אביב", "ישראל"].join(", ") : null;

/** Start and end of the day's route, from the settings. */
async function ends() {
  if (!KEY) throw new UserError("מפתח Google Maps עוד לא הוגדר ב-Supabase");
  const settings = Object.fromEntries((await db("/rest/v1/settings?select=key,value")).map((s: any) => [s.key, s.value]));
  const endMode = ["last_stop", "custom"].includes(settings.route_end) ? settings.route_end : "shop";
  const shop = await geocode(String(settings.shop_address || "מקווה ישראל 22, תל אביב") + ", ישראל");
  if (!shop) throw new UserError("לא נמצאה כתובת החנות. בדקו אותה בהגדרות.");
  const endLabel = endMode === "custom" ? String(settings.route_end_address || "").trim() : null;
  if (endMode === "custom" && !endLabel) throw new UserError("בחרתם לסיים בכתובת אחרת אבל לא הוזנה כתובת. הוסיפו אותה בהגדרות.");
  const endP: P | null = endMode === "shop" ? shop : endMode === "custom" ? await geocode(endLabel + ", ישראל") : null;
  if (endMode === "custom" && !endP) throw new UserError("כתובת סיום המסלול לא נמצאה במפה: " + endLabel);
  return { settings, endMode, shop, endLabel, endP };
}

async function build(day: string, wanted: string[] | null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new UserError("תאריך לא תקין");
  if ((await db("/rest/v1/rpc/route_locked", { method: "POST", body: JSON.stringify({ p_day: day }) })) === true)
    throw new UserError("המסלול של היום הזה כבר נעול (יום שעבר, או היום אחרי 22:00), ולכן הסדר לא שונה.");
  const { settings, endMode, shop, endLabel, endP } = await ends();
  const orders = await db("/rest/v1/orders?select=id,kind,address,address_override,clients(address)&deleted_at=is.null&pickup=is.false&delivery_date=eq." + day);
  const found: { id: string; p: P }[] = []; const unfound: string[] = [];
  for (const o of orders) {
    // a one-time address for this order (admin, migration 0026) comes first
    const q = addrQuery(o.address_override?.street ? o.address_override : o.kind === "business" ? o.clients?.address : o.address);
    const p = q ? await geocode(q) : null;
    if (p) found.push({ id: o.id, p }); else unfound.push(o.id);
  }
  let seq: number[];
  let legs: { seconds: number; meters: number }[] = [];
  if (wanted) {
    const pos = new Map(wanted.map((id, i) => [id, i]));
    seq = found.map((_, i) => i).sort((a, b) => (pos.get(found[a].id) ?? 1e9) - (pos.get(found[b].id) ?? 1e9));
  } else {
    // Central Tel Aviv first (stops within route_center_km of the shop, default 4 km), then the stops further out.
    const R = Number(settings.route_center_km) > 0 ? Number(settings.route_center_km) : 4;
    const all = found.map((_, i) => i);
    const center = all.filter((i) => dist(shop, found[i].p) <= R), outer = all.filter((i) => dist(shop, found[i].p) > R);
    if (!center.length || !outer.length) {
      const r = await orderSegment(found, shop, all, endP);
      seq = r.seq; legs = r.legs;
    } else {
      // head out of the centre towards the outer stop that is closest to the shop
      let entry = outer[0]; for (const i of outer) if (dist(shop, found[i].p) < dist(shop, found[entry].p)) entry = i;
      const a = await orderSegment(found, shop, center, found[entry].p);
      const b = await orderSegment(found, found[a.seq[a.seq.length - 1]].p, outer, endP);
      seq = [...a.seq, ...b.seq]; // drive times are worked out for the whole path below
    }
  }
  const path = [shop, ...seq.map((i) => found[i].p), ...(endP ? [endP] : [])];
  if (!legs.length && path.length > 1) legs = await legsFor(path);
  const row = {
    day, stop_ids: [...seq.map((i) => found[i].id), ...unfound], legs, unfound, end_mode: endMode, end_label: endLabel, optimized: !wanted,
    points: Object.fromEntries(found.map((f) => [f.id, f.p])),
    total_seconds: legs.reduce((s, l) => s + l.seconds, 0), total_meters: legs.reduce((s, l) => s + l.meters, 0), computed_at: new Date().toISOString(),
    remaining: null,
  };
  await db("/rest/v1/delivery_routes?on_conflict=day", { method: "POST", body: JSON.stringify(row), headers: { Prefer: "resolution=merge-duplicates" } });
  return (await progress(day)) || row;
}

/** After deliveries: the drive from the last delivered stop to each stop still left (same order), and the totals. */
async function progress(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new UserError("תאריך לא תקין");
  const [r] = await db("/rest/v1/delivery_routes?select=*&day=eq." + day);
  if (!r) return null;
  const done = await db("/rest/v1/deliveries?select=order_id,delivered_at,lat,lng,orders!inner(delivery_date)&orders.delivery_date=eq." + day + "&order=delivered_at.desc");
  let remaining = null;
  if (done.length) {
    const live = new Set((await db("/rest/v1/orders?select=id&deleted_at=is.null&pickup=is.false&delivery_date=eq." + day)).map((o: any) => o.id));
    const delivered = new Set(done.map((d: any) => d.order_id));
    const ids = (r.stop_ids as string[]).filter((id) => live.has(id) && !delivered.has(id) && r.points?.[id]);
    const last = done[0];
    const from: P | null = r.points?.[last.order_id] || (last.lat != null ? { lat: last.lat, lng: last.lng } : null);
    const { endP } = await ends();
    const path = [...(from ? [from] : []), ...ids.map((id) => r.points[id] as P), ...(endP ? [endP] : [])];
    const legs = from && path.length > 1 ? await legsFor(path) : [];
    remaining = { after: last.order_id, ids, legs, total_seconds: legs.reduce((s, l) => s + l.seconds, 0), total_meters: legs.reduce((s, l) => s + l.meters, 0), computed_at: new Date().toISOString() };
  }
  await db("/rest/v1/delivery_routes?day=eq." + day, { method: "PATCH", body: JSON.stringify({ remaining }) });
  return { ...r, remaining };
}

// ---------- arrival times and the 3-hour WhatsApp message (migration 0026) ----------
const STOP_SECONDS = 210; // 3.5 minutes at each stop (the owner, 07/12/2026)
const NOTIFY_BEFORE_MS = 3 * 3600_000;
const TEMPLATE = "order_on_the_way";
const TEMPLATE_TEXT = "שלום {{1}}, ההזמנה שלך מבסטה דגים יצאה לדרך ותגיע אליך בשלוש השעות הקרובות 🐟";
const GRAPH = "https://graph.facebook.com/" + (Deno.env.get("WHATSAPP_API_VERSION") || "v23.0");
const WA_TOKEN = Deno.env.get("WHATSAPP_TOKEN") || "";
const todayIL = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
const setSetting = (key: string, value: unknown) =>
  db("/rest/v1/settings?on_conflict=key", { method: "POST", body: JSON.stringify({ key, value }), headers: { Prefer: "resolution=merge-duplicates" } });
async function graph(path: string, body?: unknown) {
  const r = await fetch(GRAPH + path, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + WA_TOKEN, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new UserError("WhatsApp: " + (d.error?.error_user_msg || d.error?.message || r.status));
  return d;
}
/** 0501234567 / +972-50-123-4567 → 972501234567 (what WhatsApp wants), or null. */
function waNumber(p: string | null) {
  let d = String(p || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0")) d = "972" + d.slice(1);
  return /^972\d{8,9}$/.test(d) ? d : null;
}
async function sendArriving(to: string, name: string) {
  const first = String(name || "").trim().split(/\s+/)[0] || "לקוח יקר";
  return graph("/" + Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") + "/messages", { messaging_product: "whatsapp", to, type: "template",
    template: { name: TEMPLATE, language: { code: "he" }, components: [{ type: "body", parameters: [{ type: "text", text: first }] }] } });
}

/** Today's arrival times for the orders in the car, and the 3-hour messages. */
async function eta() {
  const day = todayIL();
  const [r] = await db("/rest/v1/delivery_routes?select=*&day=eq." + day);
  if (!r) return { day, stops: 0, note: "no route" };
  const orders = await db("/rest/v1/orders?select=id,kind,number,customer_name,phone,picked_up_at,eta_notified_at&deleted_at=is.null&pickup=is.false&delivery_date=eq." + day);
  const done = await db("/rest/v1/deliveries?select=order_id,delivered_at,lat,lng,orders!inner(delivery_date)&orders.delivery_date=eq." + day + "&order=delivered_at.desc");
  const delivered = new Set(done.map((d: any) => d.order_id));
  const byId = new Map(orders.map((o: any) => [o.id, o]));
  const inCar = orders.filter((o: any) => o.picked_up_at && !delivered.has(o.id));
  if (!inCar.length) return { day, stops: 0 };
  const ids = (r.stop_ids as string[]).filter((id) => (byId.get(id) as any)?.picked_up_at && !delivered.has(id) && r.points?.[id]);
  if (!ids.length) return { day, stops: 0 };
  // where the driver starts from: the last delivery, or the shop when the orders were loaded after it
  const loaded = Math.max(...inCar.map((o: any) => Date.parse(o.picked_up_at)));
  const last = done[0];
  let from: P, depart: number;
  if (last && Date.parse(last.delivered_at) >= loaded && (r.points?.[last.order_id] || last.lat != null)) {
    from = r.points?.[last.order_id] || { lat: last.lat, lng: last.lng }; depart = Date.parse(last.delivered_at);
  } else { from = (await ends()).shop; depart = loaded; }
  const legs = await legsFor([from, ...ids.map((id) => r.points[id] as P)], true);
  const now = Date.now();
  const etas: Record<string, string> = {};
  let t = 0;
  ids.forEach((id, k) => {
    const drive = (legs[k]?.seconds ?? 0) * 1000;
    t = k === 0 ? Math.max(depart + drive, now + 120_000) : t + STOP_SECONDS * 1000 + drive;
    etas[id] = new Date(t).toISOString();
  });
  for (const id of ids) await db("/rest/v1/orders?id=eq." + id, { method: "PATCH", body: JSON.stringify({ eta_at: etas[id] }) });
  // the message: private customers only (the owner, 07/12/2026), once, when switched on and the template is approved
  const settings = Object.fromEntries((await db("/rest/v1/settings?select=key,value&key=in.(eta_notify,eta_template)")).map((s: any) => [s.key, s.value]));
  const sent: string[] = [], failed: string[] = [];
  if (settings.eta_notify === true && settings.eta_template?.status === "APPROVED") {
    for (const id of ids) {
      const o: any = byId.get(id);
      if (o.kind !== "private" || o.eta_notified_at || Date.parse(etas[id]) - now > NOTIFY_BEFORE_MS) continue;
      const to = waNumber(o.phone);
      if (!to) { failed.push(o.number + ": מספר טלפון לא תקין"); continue; }
      try {
        await sendArriving(to, o.customer_name);
        await db("/rest/v1/orders?id=eq." + id, { method: "PATCH", body: JSON.stringify({ eta_notified_at: new Date().toISOString() }) });
        await db("/rest/v1/rpc/log_action", { method: "POST", body: JSON.stringify({ p_action: "eta_message", p_order: id, p_details: { eta: etas[id] } }) }).catch(() => {});
        sent.push(o.number);
      } catch (e) { failed.push(o.number + ": " + (e as Error).message); }
    }
  }
  return { day, stops: ids.length, etas, sent, failed };
}

/** The WhatsApp account id: saved in settings, or read from the token's permissions. */
async function wabaId() {
  const [s] = await db("/rest/v1/settings?select=value&key=eq.waba_id");
  if (s?.value) return String(s.value);
  const d = await graph("/debug_token?input_token=" + encodeURIComponent(WA_TOKEN));
  const id = (d.data?.granular_scopes || []).find((g: any) => g.scope === "whatsapp_business_management")?.target_ids?.[0];
  if (!id) throw new UserError("לא נמצא חשבון ה-WhatsApp העסקי");
  await setSetting("waba_id", String(id));
  return String(id);
}
/** Creates the message template at Meta when it is missing; returns and saves its status (PENDING / APPROVED / REJECTED). */
async function etaSetup() {
  if (!WA_TOKEN) throw new UserError("החיבור ל-WhatsApp לא מוגדר");
  const waba = await wabaId();
  const list = await graph("/" + waba + "/message_templates?name=" + TEMPLATE + "&fields=name,status,language,rejected_reason");
  let t = (list.data || []).find((x: any) => x.name === TEMPLATE && x.language === "he");
  if (!t) {
    const made = await graph("/" + waba + "/message_templates", { name: TEMPLATE, language: "he", category: "UTILITY",
      components: [{ type: "BODY", text: TEMPLATE_TEXT, example: { body_text: [["דנה"]] } }] });
    t = { name: TEMPLATE, status: made.status || "PENDING", language: "he" };
  }
  const value = { name: TEMPLATE, status: t.status, reason: t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : null, text: TEMPLATE_TEXT, checked_at: new Date().toISOString() };
  await setSetting("eta_template", value);
  return value;
}
/** A try: the message to the owner's own WhatsApp. */
async function etaTest() {
  const tpl = await etaSetup();
  if (tpl.status !== "APPROVED") throw new UserError("Meta עוד לא אישרה את נוסח ההודעה (" + tpl.status + "). בדרך כלל זה לוקח עד יום.");
  const [owner] = await db("/rest/v1/whatsapp_allowed?select=phone,name&is_owner=is.true&limit=1");
  const to = waNumber(owner?.phone);
  if (!to) throw new UserError("לא נמצא מספר הבעלים");
  await sendArriving(to, owner.name || "עומר");
  return { sent: true };
}

/** Deletes delivery proof files older than 5 days and clears them from the deliveries. */
async function cleanup() {
  const names: string[] = await db("/rest/v1/rpc/old_delivery_files", { method: "POST", body: "{}" });
  if (!names.length) return { deleted: 0 };
  const res = await fetch(SB_URL + "/storage/v1/object/deliveries", { method: "DELETE", headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: names }) });
  if (!res.ok) throw new Error("storage " + res.status + " " + (await res.text()));
  const list = "(" + names.map((n) => '"' + n.replace(/"/g, "") + '"').join(",") + ")";
  await db("/rest/v1/deliveries?signature_path=in." + encodeURIComponent(list), { method: "PATCH", body: JSON.stringify({ signature_path: null }) });
  await db("/rest/v1/deliveries?photo_path=in." + encodeURIComponent(list), { method: "PATCH", body: JSON.stringify({ photo_path: null }) });
  return { deleted: names.length };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "בקשה לא תקינה" }, 400); }
  const cronKey = req.headers.get("x-cron-key");
  if (cronKey && ["cleanup", "eta", "eta_setup"].includes(b?.action)) {
    const ok = (await db("/rest/v1/rpc/check_cron_key", { method: "POST", body: JSON.stringify({ p_key: cronKey }) }).catch(() => false)) === true;
    if (!ok) return json({ error: "אין הרשאה" }, 403);
    const run = b.action === "cleanup" ? cleanup : b.action === "eta" ? eta : etaSetup;
    return json(await run().catch((e) => ({ error: (e as Error).message })));
  }
  const role = roleOf(req);
  if (!["admin", "employee"].includes(role)) return json({ error: "אין הרשאה" }, 403);
  try {
    if (b.action === "progress") {
      const out = await progress(String(b.day));
      if (String(b.day) === todayIL()) await eta().catch((e) => console.error("eta", e)); // after a delivery: new arrival times
      return json(out);
    }
    if (b.action === "eta") return json(await eta());
    if ((b.action === "eta_setup" || b.action === "eta_test") && role !== "admin") return json({ error: "פעולה למנהל בלבד" }, 403);
    if (b.action === "eta_setup") return json(await etaSetup());
    if (b.action === "eta_test") return json(await etaTest());
    if ((b.action === "optimize" || b.action === "reorder") && role !== "admin") return json({ error: "רק מנהל יכול לשנות את סדר המסלול" }, 403);
    if (b.action === "optimize") return json(await build(String(b.day), null));
    if (b.action === "reorder" && Array.isArray(b.order)) return json(await build(String(b.day), b.order.map(String)));
    return json({ error: "פעולה לא מוכרת" }, 400);
  } catch (e) {
    return json({ error: e instanceof UserError ? e.message : "שגיאה: " + (e as Error).message }, e instanceof UserError ? 400 : 500);
  }
});
