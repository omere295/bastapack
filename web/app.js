// BastaPack — the packing app. Hebrew, right-to-left, tablet first.
// Screens follow the approved preview in design/phase1-preview.html.
// Data comes from Supabase (lib/backend.js); add ?demo to the address to use invented sample data instead.

import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, LOGINS, REFRESH_MS } from "./config.js";
import { SupabaseBackend } from "./lib/backend.js";
import { DemoBackend } from "./lib/demo-backend.js";
import { todayIL, addDays, weekday, isDeliveryDay, isOpenDay, nextDeliveryDay, dayParts, dayLabel, upcomingOpenDays, TZ } from "./lib/days.js";
import { orderedAmount, privateUnitPrice, privateItemDiff, privateOrderDiff, businessTotal, perUnitKgOf, FEE_SKU, FEE_NAME, SHIP_NAME, SHIP_UNDER, formatShekel as nis, parseAmount, round2 } from "./lib/money.js";
import { buildCsv } from "./lib/csv.js";
import { metres, firstRouteDay, routeLocked, deliveryBlock, routeLegs } from "./lib/route.js";
import { imagesToPdf, sha256Hex, canonicalJson } from "./lib/pdf.js";
import { DLIST_COLS, dlistRows } from "./lib/dlist.js";
import { PERMS, TAGS, tagName, defaultPerms, cleanPerms, canManage, allowedPerms, validUsername, normUsername } from "./lib/users.js";
import { prepSummary } from "./lib/prep.js";

const DEMO = new URLSearchParams(location.search).has("demo");
const B = DEMO ? new DemoBackend() : new SupabaseBackend({ url: SUPABASE_URL, key: SUPABASE_PUBLISHABLE_KEY, logins: LOGINS });
window.__bastapack = { backend: B, lastPdf: () => ui.lastPdf }; // used by automated tests

/* ---------- state ---------- */
let D = null; // loaded data
const ui = {
  role: null, screen: "login", loginErr: "", busy: false, offline: false, loaded: false,
  open: new Set(), dayOpen: {}, editing: new Set(), drafts: {}, errs: {}, notes: {},
  selectMode: false, selected: new Set(), modal: null, toast: null,
  flash: null, opening: null, shake: null, scrollTo: null, focusId: null, adding: {}, deliverDay: null, log: null, routes: {}, routeBusy: false,
};
const isAdmin = () => ui.role === "admin";
/** The signed-in user's permissions (staff_users, migration 0029). Without a row: the defaults of his login's role. */
const me = () => (D && D.me) || null;
const can = (p) => { const m = me(); if (m) return m.tag === "super_admin" || (m.perms || []).includes(p); return defaultPerms(isAdmin() ? "admin" : "employee").includes(p); };
/** Screens this user may open, in home order. */
const myScreens = () => ["private", "business", "deliver", "prep"].filter(can);
const TODAY = () => todayIL();

/* ---------- helpers ---------- */
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, dp) => (Math.round(n * 1000) / 1000).toLocaleString("he-IL", { minimumFractionDigits: dp ?? 0, maximumFractionDigits: dp ?? 3 });
const kg = (n) => fmt(Number(n), 3); // weights always to the gram: 0.520
const fullAddr = (a) => !a ? "" : [a.street && (a.street + (a.building ? " " + a.building : "")), a.entrance && ("כניסה " + a.entrance), a.floor && a.floor !== "0" && ("קומה " + a.floor), a.apt && ("דירה " + a.apt), a.city].filter(Boolean).join(", ");
const reduced = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const holidays = () => (D ? D.holidays.map((h) => h.day) : []);
const setting = (k, dflt) => { const s = D && D.settings.find((x) => x.key === k); return s ? s.value : dflt; };

const live = () => D.orders.filter((o) => !o.deleted_at);
const byId = (id) => D.orders.find((o) => o.id === id);
const client = (id) => D.clientsById[id] || { business_name: "לקוח לא ידוע", address: {} };
const items = (o) => o.order_items.filter((i) => !i.removed_at).sort((a, b) => a.position - b.position);
const removed = (o) => o.order_items.filter((i) => i.removed_at);
const oName = (o) => (o.kind === "private" ? o.customer_name : client(o.client_id).business_name);
const isPacked = (o) => o.status !== "new";
const isFired = (o) => o.status === "fired";
/** The delivery note an order had before an admin opened it for editing after FIRE (migration 0024). */
const prevDoc = (o) => { const p = o.previous_docs || []; return p.length ? p[p.length - 1].number : null; };
/** Deleted orders are kept 3 days, then removed for good (cron orders-purge). */
const KEEP_DELETED_DAYS = 3;
const unitLbl = (it) => (it.unit === "kg" ? "ק״ג" : "יח׳");
const amtText = (it, v) => (it.unit === "kg" ? kg(v) + " ק״ג" : fmt(Number(v)) + " יח׳");
const orderDiff = (o) => (o.kind === "private" ? privateOrderDiff(o.order_items, D.productsById) : 0);
const itemDiff = (o, it) => (o.kind === "private" ? privateItemDiff(it, D.productsById[it.product_id]) : 0);
/** Business prices for a client: the client's own price where saved, otherwise the item's regular price from morning. */
const bizPrices = (cid) => ({ ...(D.listPrices || {}), ...(D.priceMap[cid] || {}) });
const unitPrice = (o, it) => (o.kind === "private" ? privateUnitPrice(it, D.productsById[it.product_id]) : bizPrices(o.client_id)[it.product_id] ?? null);
/** Up to `limit` clients matching the search text (name, company, ח.פ., phone or nickname). Empty search: clients with a price list. */
function clientMatches(q, limit = 25) {
  const t = String(q || "").trim().toLowerCase();
  const list = D.clients.filter((c) => c.active !== false);
  if (!t) return list.filter((c) => D.priceMap[c.id]).slice(0, limit);
  return list.filter((c) => [c.business_name, c.legal_name, c.company_number, c.phone, ...(c.aliases || [])].some((x) => x && String(x).toLowerCase().includes(t))).slice(0, limit);
}
/** The handling and packing fee item (אגרה טיפול ואריזה, SKU 000 in morning), added per kg to business orders. */
// found by name too: in morning "משלוח" has the same code 000
const feeProduct = () => (D.products || []).find((p) => p.catalog === "business" && p.sku === FEE_SKU && String(p.name).startsWith(FEE_NAME) && p.active !== false) || null;
/** The delivery item (משלוח, also code 000 in morning): ₪50 on business delivery orders under ₪1,200 before VAT. */
const shipProduct = () => (D.products || []).find((p) => p.catalog === "business" && String(p.name).trim() === SHIP_NAME && p.active !== false) || null;
const bizTotal = (o) => businessTotal(o.order_items, bizPrices(o.client_id), (feeProduct() || {}).id || null,
  { perUnitKg: perUnitKgOf(D.products), pickup: o.pickup, shipProductId: (shipProduct() || {}).id || null });
const feeName = () => (feeProduct() || {}).name || "אגרה טיפול ואריזה";

let toastTimer = null;
function toast(msg) { ui.toast = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { ui.toast = null; render(); }, 3000); }

/* ---------- data ---------- */
/** Active products for one kind of order: website products for private orders, morning items for business ones. */
const catalog = (kind) => D.products.filter((p) => p.active && (p.catalog || "private") === kind).sort((a, b) => a.name.localeCompare(b.name, "he"));
const prodLabel = (p) => p.name + (p.sku ? " · " + p.sku : "");
const NO_BIZ_PRODUCTS = "אין עדיין מוצרים עסקיים. מנהל: הגדרות → \"סנכרון מוצרים ממורנינג\".";
function index(data) {
  data.productsById = Object.fromEntries(data.products.map((p) => [p.id, p]));
  data.clientsById = Object.fromEntries(data.clients.map((c) => [c.id, c]));
  data.priceMap = {};
  for (const r of data.prices) (data.priceMap[r.client_id] ||= {})[r.product_id] = Number(r.price);
  data.listPrices = {};
  for (const p of data.products) if (p.catalog === "business" && p.list_price != null) data.listPrices[p.id] = Number(p.list_price);
  data.deliv = Object.fromEntries((data.deliveries || []).map((d) => [d.order_id, d]));
  return data;
}
let loading = null;
async function reload() {
  if (loading) return loading;
  loading = (async () => {
    try {
      D = index(await B.loadAll(addDays(TODAY(), -35)));
      ui.offline = false; ui.loaded = true;
      // a user the admin switched off is signed out at once (his login is also blocked in Supabase)
      if (D.me && D.me.active === false) { logout(); ui.loginErr = "המשתמש הושבת. פנו למנהל."; return; }
    } catch (e) {
      if (/להתחבר/.test(e.message)) { logout(); return; }
      ui.offline = true;
    } finally { loading = null; }
  })();
  return loading;
}
/** Runs an action, shows its error in Hebrew, reloads and re-renders. */
async function act(fn, { okToast, noteFor } = {}) {
  if (ui.busy) return false;
  ui.busy = true; render();
  let ok = true;
  try { await fn(); if (okToast) toast(okToast); }
  catch (e) { ok = false; if (noteFor) { ui.notes[noteFor] = { cls: "bad", text: e.message }; ui.open.add(noteFor); } else toast(e.message); }
  await reload();
  ui.busy = false; render();
  return ok;
}

/* ---------- sections ---------- */
function sortDay(list) {
  return list.slice().sort((a, b) => (a.pickup - b.pickup) || (a.delivery_date < b.delivery_date ? -1 : a.delivery_date > b.delivery_date ? 1 : 0) || String(a.number).localeCompare(String(b.number), "en", { numeric: true }));
}
function sectionGroups(kind) {
  const t = TODAY();
  const os = live().filter((o) => o.kind === kind && (o.delivery_date >= t || !isPacked(o)));
  const map = {};
  for (const o of os) { const k = o.delivery_date < t && !isPacked(o) ? "overdue" : o.delivery_date; (map[k] ||= []).push(o); }
  return Object.keys(map).sort((a, b) => (a === "overdue" ? -1 : b === "overdue" ? 1 : a < b ? -1 : 1)).map((k) => ({ key: k, orders: sortDay(map[k]) }));
}
function dayIsOpen(kind, key) {
  const k = kind + ":" + key;
  if (k in ui.dayOpen) return ui.dayOpen[k];
  if (key === "overdue") return true;
  const g = sectionGroups(kind).filter((x) => x.key !== "overdue");
  return g.length > 0 && g[0].key === key;
}
function nextUnpacked(o) {
  const g = sectionGroups(o.kind).find((x) => x.orders.some((y) => y.id === o.id));
  if (!g) return null;
  const i = g.orders.findIndex((x) => x.id === o.id);
  return g.orders.slice(i + 1).find((x) => !isPacked(x)) || g.orders.slice(0, i).find((x) => !isPacked(x)) || null;
}

/* ---------- packing actions ---------- */
async function confirmItem(oid, iid) {
  const o = byId(oid), it = o.order_items.find((x) => x.id === iid), key = oid + ":" + iid;
  const r = parseAmount(ui.drafts[key] ?? it.final_amount, it.unit);
  if (r.error) { ui.errs[key] = r.error; ui.focusId = "w-" + key; render(); return; }
  delete ui.errs[key];
  const ok = await act(() => B.rpc("set_item_final", { p_item: iid, p_amount: r.value }), { noteFor: oid });
  if (!ok) return;
  delete ui.drafts[key]; delete ui.notes[oid];
  const o2 = byId(oid); if (!o2) return;
  const nxt = items(o2).find((x) => !x.confirmed);
  if (nxt) ui.focusId = "w-" + oid + ":" + nxt.id;
  else if (!isPacked(o2)) ui.notes[oid] = { cls: "good", text: "כל המשקלים הוזנו. סמנו את ההזמנה כארוזה." };
  render();
}
async function tryPack(oid) {
  const o = byId(oid);
  if (isPacked(o)) {
    if (isFired(o)) { toast("הזמנה שהופקה במורנינג לא ניתנת לביטול אריזה"); return; }
    openConfirm({ title: "לבטל את האריזה?", body: "הזמנה " + o.number + " · " + oName(o) + " תחזור לרשימת ההזמנות שלא נארזו.", ok: "כן, לבטל אריזה", danger: true,
      run: () => act(() => B.rpc("unpack_order", { p_order: oid }), { okToast: "ההזמנה הוחזרה ללא ארוזה" }) });
    return;
  }
  const missing = items(o).filter((i) => !i.confirmed);
  if (missing.length) {
    ui.open.add(oid); ui.shake = oid;
    ui.notes[oid] = { cls: "bad", text: "חסר אישור משקל ל: " + missing.map((m) => m.name).join(", ") };
    ui.focusId = "w-" + oid + ":" + missing[0].id; render(); return;
  }
  const ok = await act(() => B.rpc("pack_order", { p_order: oid }), { noteFor: oid });
  if (!ok) return;
  ui.open.delete(oid); ui.editing.delete(oid); delete ui.notes[oid]; ui.flash = oid;
  const o2 = byId(oid); const n = o2 && nextUnpacked(o2);
  if (n) { ui.open.add(n.id); ui.opening = n.id; ui.scrollTo = n.id; }
  render();
}
async function addItem(oid) {
  const a = ui.adding[oid] || {}; const p = D.productsById[a.p];
  if (!p) { ui.notes[oid] = { cls: "bad", text: "בחרו מוצר להוספה" }; render(); return; }
  const r = parseAmount(a.a, p.unit);
  if (r.error || r.value <= 0) { ui.notes[oid] = { cls: "bad", text: "הזינו כמות תקינה" }; render(); return; }
  const wasPacked = isPacked(byId(oid));
  const ok = await act(() => B.rpc("add_item", { p_order: oid, p_product: p.id, p_amount: r.value }), { noteFor: oid });
  if (!ok) return;
  delete ui.adding[oid];
  ui.notes[oid] = wasPacked ? { cls: "info", text: "נוסף פריט, ולכן ההזמנה חזרה ללא ארוזה. אשרו את המשקל וסמנו שוב." } : undefined;
  if (!ui.notes[oid]) delete ui.notes[oid];
  const added = items(byId(oid)).slice(-1)[0];
  if (added) ui.focusId = "w-" + oid + ":" + added.id;
  render();
}

/* ---------- rendering ---------- */
const $app = document.getElementById("app");
const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';
const CHEV = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

function render() {
  if (drag) return; // a stop is being dragged: redraw when it is dropped
  const active = document.activeElement;
  const keepFocus = active && active.id && !ui.focusId ? active.id : null;
  const keepSel = keepFocus && active.selectionStart != null ? [active.selectionStart, active.selectionEnd] : null;
  let h = "";
  if (DEMO) h += '<div class="strip"><div class="wrap"><span>מצב הדגמה · נתונים בדויים · שינויים לא נשמרים</span></div></div>';
  if (ui.offline) h += '<div class="offline">אין חיבור לשרת. מנסה שוב…</div>';
  if (ui.screen === "login") h += renderLogin();
  else {
    h += renderHeader();
    h += '<main class="' + (ui.busy ? "" : "") + '"><div class="wrap">' + (ui.loaded ? renderScreen() : '<div class="loading">טוען הזמנות…</div>') + "</div></main>";
    if (ui.selectMode && can("edit") && (ui.screen === "private" || ui.screen === "business")) h += renderBulk();
  }
  if (ui.modal) h += renderModal();
  if (ui.toast) h += '<div class="toast" role="status"><div>' + esc(ui.toast) + "</div></div>";
  $app.innerHTML = h;
  const fid = ui.focusId || keepFocus;
  if (fid) {
    const el = document.getElementById(fid);
    if (el) {
      el.focus({ preventScroll: !ui.focusId });
      try { if (ui.focusId && el.select) el.select(); else if (keepSel && el.setSelectionRange) el.setSelectionRange(keepSel[0], keepSel[1]); } catch { /* not a text input */ }
    }
  }
  ui.focusId = null;
  if (ui.scrollTo) { const el = document.getElementById("card-" + ui.scrollTo); if (el) setTimeout(() => el.scrollIntoView({ block: "start", behavior: reduced() ? "auto" : "smooth" }), 120); ui.scrollTo = null; }
  ui.flash = null; ui.opening = null; ui.shake = null;
  setupSignature();
  if (ui.modal && ui.modal.type === "doc" && ui.modal.blob) drawDocPages(ui.modal);
}

function renderLogin() {
  return '<main><div class="wrap"><form class="login" id="loginForm" autocomplete="on">' +
    '<img class="login-logo" src="logo-white.png" alt="בסטה דגים"><p>הזמנות, אריזה ומשלוחים</p>' +
    '<div class="field"><label for="lu">שם משתמש</label><input id="lu" name="username" dir="ltr" autocomplete="username" autocapitalize="none" value="' + esc(ui.loginUser || "") + '" required></div>' +
    '<div class="field"><label for="lp">סיסמה</label><input id="lp" name="password" type="password" dir="ltr" autocomplete="current-password" required></div>' +
    (ui.loginErr ? '<div class="err">' + esc(ui.loginErr) + "</div>" : "") +
    '<button class="btn primary" type="submit"' + (ui.busy ? " disabled" : "") + ">" + (ui.busy ? "מתחבר…" : "כניסה") + "</button>" +
    (DEMO ? '<div class="hint"><b>כניסה להדגמה</b><span>עובדים: basta / 1234 · מנהל: admin / 9999 · נהג: nahag / 5555</span></div>' : "") +
    "</form></div></main>";
}

const TITLES = { users: "משתמשים והרשאות", prep: "הכנה", home: "", private: "פרטי", business: "עסקי", deliver: "משלוחים", diffs: "הפרשי מחיר", trash: "נמחקו לאחרונה", log: "יומן פעולות", settings: "הגדרות", review: "לבדיקה" };
function renderHeader() {
  return '<header class="top"><div class="wrap">' +
    '<button class="brand" data-act="go:home" aria-label="בסטה דגים · מסך הבית"><img src="logo-white.png" alt="בסטה דגים"></button>' +
    '<div class="crumb">' + esc(TITLES[ui.screen] || "") + "</div>" +
    (ui.screen !== "home" ? '<button class="ghost" data-act="go:home">חזרה</button>' : "") +
    '<span class="role ' + (isAdmin() ? "admin" : "") + '">' + esc(me() ? (me().display_name || tagName(me().tag)) : isAdmin() ? "מנהל" : "עובד") + "</span>" +
    '<button class="ghost" data-act="logout">יציאה</button></div></header>';
}

function renderScreen() {
  switch (ui.screen) {
    case "home": return renderHome();
    case "private": case "business": return can(ui.screen) ? renderSection(ui.screen) : "";
    case "deliver": return can("deliver") ? renderDeliver() : "";
    case "prep": return can("prep") ? renderPrep() : "";
    case "diffs": return can("prices") ? renderDiffs() : "";
    case "trash": return can("edit") ? renderTrash() : "";
    case "log": return can("edit") ? renderLog() : "";
    case "settings": return can("settings") ? renderSettings() : "";
    case "review": return can("edit") ? renderReview() : "";
    case "users": return can("users") ? renderUsers() : "";
  }
  return "";
}

function homeCount(kind) {
  const g = sectionGroups(kind).filter((x) => x.key !== "overdue")[0];
  if (!g) return "אין הזמנות פתוחות";
  return dayLabel(g.key) + ": " + g.orders.length + " הזמנות · " + g.orders.filter(isPacked).length + " ארוזות";
}
function renderHome() {
  let h = '<div class="home"><div class="bigs">' +
    (can("private") ? '<button class="big private" data-act="go:private"><span class="en">PRIVATE</span><span class="t">פרטי</span><span class="s num">' + esc(homeCount("private")) + "</span></button>" : "") +
    (can("business") ? '<button class="big business" data-act="go:business"><span class="en">BUSINESS</span><span class="t">עסקי</span><span class="s num">' + esc(homeCount("business")) + "</span></button>" : "") +
    '</div><div class="tiles">' +
    (can("deliver") ? '<button class="tile" data-act="go:deliver"><b>משלוחים</b><span>עצירות לפי יום משלוח</span></button>' : "") +
    (can("prep") ? '<button class="tile" data-act="go:prep"><b>הכנה</b><span>כמה מכל מוצר יוצא, ומה נארז בפועל</span></button>' : "");
  const rv = (D.review || []).length;
  if (can("edit") && rv) h += '<button class="tile" data-act="go:review" style="border-color:var(--danger)"><b style="color:var(--danger)">מיילים לבדיקה</b><span class="num">' + rv + " הזמנות מהאתר שלא נקלטו אוטומטית</span></button>";
  if (can("prices")) { const diffs = live().filter((o) => o.kind === "private" && isPacked(o) && orderDiff(o) !== 0).length; h += '<button class="tile" data-act="go:diffs"><b>הפרשי מחיר</b><span class="num">' + diffs + " הזמנות עם הפרש</span></button>"; }
  if (can("edit")) h += '<button class="tile" data-act="go:trash"><b>נמחקו לאחרונה</b><span class="num">' + D.orders.filter((o) => o.deleted_at).length + " הזמנות שנמחקו</span></button>" +
    '<button class="tile" data-act="go:log"><b>יומן פעולות</b><span>מה נעשה ומתי</span></button>';
  if (can("settings")) h += '<button class="tile" data-act="go:settings"><b>הגדרות</b><span>מוצרים, לקוחות עסקיים, חגים</span></button>';
  if (can("users")) h += '<button class="tile" data-act="go:users"><b>משתמשים והרשאות</b><span>הוספת משתמשים, תפקידים והרשאות</span></button>';
  return h + "</div></div>";
}

function renderSection(kind) {
  const groups = sectionGroups(kind);
  let h = '<div class="' + kind + '-sec"><div class="toolbar">';
  if (can("edit")) {
    h += '<button class="btn primary small" data-act="new:' + kind + '">+ הזמנה חדשה</button>' +
      '<button class="btn small" data-act="selmode" aria-pressed="' + ui.selectMode + '">' + (ui.selectMode ? "סיום בחירה" : "בחירה מרובה") + "</button>";
    if (ui.selectMode) h += '<button class="btn small" data-act="selall:' + kind + '">בחירת כל ה' + (kind === "private" ? "פרטיות" : "עסקיות") + "</button>";
  }
  h += '<span class="grow"></span><div class="seg" role="group" aria-label="מעבר בין חלקים"><button data-act="go:private" aria-pressed="' + (kind === "private") + '">פרטי</button><button data-act="go:business" aria-pressed="' + (kind === "business") + '">עסקי</button></div></div>';
  h += renderHistory(kind);
  if (!groups.length) h += '<div class="empty">אין הזמנות פתוחות</div>';
  for (const g of groups) {
    const open = dayIsOpen(kind, g.key);
    const packed = g.orders.filter(isPacked).length;
    const parts = g.key === "overdue" ? { rel: "באיחור", base: "מימים קודמים" } : dayParts(g.key);
    h += '<section class="day ' + (open ? "" : "closed ") + (g.key === "overdue" ? "overdue" : "") + '">' +
      '<button class="dayhead" data-act="day:' + kind + ":" + g.key + '" aria-expanded="' + open + '"><span class="chev">' + CHEV + "</span>" +
      '<span class="lbl">' + (parts.rel ? '<span class="rel">' + parts.rel + "</span>" : "") + '<span class="num">' + esc(parts.base) + "</span></span>" +
      '<span class="cnt num"><b>' + packed + "</b> / " + g.orders.length + " ארוזות</span></button>";
    if (open) {
      if (g.key !== "overdue" && weekday(g.key) === 0) h += '<div class="daynote">יום ראשון: איסוף עצמי בלבד</div>';
      if (ui.selectMode && can("edit")) h += '<label class="daysel"><input type="checkbox" data-act="selday:' + kind + ":" + g.key + '" ' + (g.orders.every((o) => ui.selected.has(o.id)) ? "checked" : "") + "> בחירת כל היום</label>";
      h += '<div class="list">';
      let pickHead = false;
      for (const o of g.orders) {
        if (o.pickup && !pickHead) { h += '<div class="subhead">איסוף עצמי</div>'; pickHead = true; }
        h += renderCard(o);
      }
      h += "</div>";
    }
    h += "</section>";
  }
  return h + "</div>";
}

/* ---------- history: past orders by date range (read only) ---------- */
async function loadHistory(kind) {
  const st = histState(kind);
  if (st.from > st.to) { st.error = "תאריך ההתחלה אחרי תאריך הסיום"; render(); return; }
  st.loading = true; st.error = ""; render();
  try { st.orders = await B.loadHistory(kind, st.from, st.to); }
  catch (e) { st.error = e.message || "לא הצלחתי לטעון את ההיסטוריה"; }
  st.loading = false; render();
}
function histState(kind) {
  return (ui.hist ||= {})[kind] ||= { open: false, from: addDays(TODAY(), -7), to: addDays(TODAY(), -1), orders: null, loading: false, error: "" };
}
function renderHistory(kind) {
  const st = histState(kind);
  let h = '<section class="day hist ' + (st.open ? "" : "closed") + '"><button class="dayhead" data-act="hist-toggle:' + kind + '" aria-expanded="' + st.open + '"><span class="chev">' + CHEV + '</span><span class="lbl"><span class="rel">היסטוריה</span><span class="num">' +
    (st.open ? esc(dayParts(st.from).base) + " – " + esc(dayParts(st.to).base) : "הזמנות קודמות") + "</span></span>" +
    (st.orders ? '<span class="cnt num">' + st.orders.length + " הזמנות</span>" : "") + "</button>";
  if (st.open) {
    h += '<div class="rowform histbar"><div class="field"><label for="hf-' + kind + '">מתאריך</label><input type="date" id="hf-' + kind + '" value="' + esc(st.from) + '"></div>' +
      '<div class="field"><label for="ht-' + kind + '">עד תאריך</label><input type="date" id="ht-' + kind + '" value="' + esc(st.to) + '"></div>' +
      '<button class="btn small sea" data-act="hist-load:' + kind + '">' + (st.loading ? "טוען…" : "הצגה") + "</button></div>";
    if (st.error) h += '<div class="msg bad">' + esc(st.error) + "</div>";
    else if (st.orders && !st.orders.length) h += '<div class="empty">אין הזמנות בתאריכים האלה</div>';
    else if (st.orders) {
      const byDay = {};
      for (const o of st.orders) (byDay[o.delivery_date] ||= []).push(o);
      for (const d of Object.keys(byDay).sort().reverse()) {
        const p = dayParts(d);
        h += '<div class="subhead">' + esc((p.rel ? p.rel + " · " : "") + p.base) + " · " + byDay[d].length + " הזמנות</div><div class=\"list\">" + sortDay(byDay[d]).map(renderHistCard).join("") + "</div>";
      }
    }
  }
  return h + "</section>";
}
const HIST_STATUS = { new: "לא נארזה", packed: "ארוזה", fired: "הופקה" };
function renderHistCard(o) {
  const open = ui.open.has("h:" + o.id);
  const c = o.kind === "business" ? client(o.client_id) : null;
  const its = o.order_items.filter((i) => !i.removed_at).sort((a, b) => a.position - b.position);
  let h = '<article class="card hcard ' + (open ? "open" : "") + (o.status === "new" ? "" : " packed") + '" id="hcard-' + o.id + '"><div class="ch nosel"><button class="info" data-act="htoggle:' + o.id + '" aria-expanded="' + open + '"><span class="l1">' +
    '<span class="onum num">' + (o.kind === "private" ? "#" : "") + esc(o.number) + '</span><span class="oname">' + esc(c ? c.business_name : o.customer_name) + "</span>" +
    '<span class="chip ' + (o.status === "new" ? "warn" : "ok") + '">' + (HIST_STATUS[o.status] || esc(o.status)) + "</span>" + (o.pickup ? '<span class="chip pick">איסוף עצמי</span>' : "") +
    (o.morning_doc_number ? '<span class="chip sea num' + (o.morning_doc_id ? ' doclink" data-act="docpdf:' + o.id + '" title="פתיחת תעודת המשלוח' : "") + '">מורנינג #' + esc(o.morning_doc_number) + "</span>" : "") + deliveredChip(o) + onWayChip(o) + '</span><span class="l2"><span>' + its.length + " פריטים</span></span></button></div>";
  if (open) h += '<div class="hitems">' + its.map((it) => '<div class="hitem"><span>' + esc(it.name) + (it.note ? ' <span class="muted">(' + esc(it.note) + ")</span>" : "") + '</span><span class="num">' +
    (it.added_during_packing ? "נוסף באריזה" : it.unit === "kg" && it.ordered_kg == null && it.ordered_count ? "הוזמנו " + fmt(Number(it.ordered_count)) + " יח׳" : "הוזמן " + amtText(it, orderedAmount(it) || 0)) + (it.confirmed ? " · נארז " + amtText(it, it.final_amount) : "") + "</span></div>").join("") + "</div>";
  if (open && isAdmin() && delivered(o.id)) h += '<div class="rowform hproof"><button class="btn small" data-act="proof:' + o.id + '">פרטי מסירה</button></div>';
  return h + "</article>";
}

function renderCard(o) {
  const open = ui.open.has(o.id);
  const sel = ui.selectMode && can("edit");
  const its = items(o);
  const allConfirmed = its.length > 0 && its.every((i) => i.confirmed);
  const cls = ["card", o.pickup ? "pickup" : "", isPacked(o) ? "packed" : "", open ? "open" : "", isFired(o) ? "fired" : "", ui.flash === o.id ? "flash" : "", ui.shake === o.id ? "shake" : ""].join(" ");
  let l1, l2, l3 = "";
  if (o.kind === "private") {
    l1 = '<span class="onum num">#' + esc(o.number) + '</span><span class="oname">' + esc(o.customer_name) + "</span>" +
      (o.pickup ? '<span class="chip pick">איסוף עצמי</span>' : "") + (o.time_window ? '<span class="chip num">' + esc(o.time_window) + "</span>" : "") +
      (o.source === "manual" ? '<span class="chip">ידני</span>' : "") + deliveredChip(o) + onWayChip(o);
    l2 = '<span class="ph num">' + esc(o.phone) + "</span>" + (o.pickup ? "" : "<span>" + esc(fullAddr(dAddr(o))) + (oneTime(o) ? " (לפעם הזו)" : "") + "</span>");
  } else {
    const c = client(o.client_id);
    l1 = '<span class="onum num">' + esc(o.number) + '</span><span class="oname">' + esc(c.business_name) + "</span>" +
      (o.pickup ? '<span class="chip pick">איסוף עצמי</span>' : "") +
      (isFired(o) ? '<span class="chip sea num doclink" data-act="docpdf:' + o.id + '" title="פתיחת תעודת המשלוח">הופקה · מורנינג #' + esc(o.morning_doc_number) + (prevDoc(o) ? " (במקום #" + esc(prevDoc(o)) + ")" : "") + "</span>"
        : prevDoc(o) ? '<span class="chip warn num">נפתחה אחרי הפקה · תעודה #' + esc(prevDoc(o)) + " לבטל במורנינג</span>" : "") + deliveredChip(o) + onWayChip(o);
    l2 = (c.contact_name ? "<span>" + esc(c.contact_name) + "</span>" : "") + '<span class="ph num">' + esc(c.phone || "") + "</span>" + (o.pickup ? "" : "<span>" + esc(fullAddr(dAddr(o))) + (oneTime(o) ? " (לפעם הזו)" : "") + "</span>");
    if (c.legal_name || c.company_number) l3 = '<span class="l3 num">' + esc(c.legal_name || "") + (c.company_number ? " · ח.פ. " + esc(c.company_number) : "") + "</span>";
  }
  if (isPacked(o) && o.kind === "private" && can("prices")) { const d = orderDiff(o); if (d) l1 += '<span class="chip ' + (d > 0 ? "warn" : "ok") + ' num">הפרש ' + (d > 0 ? "לחיוב " : "לזיכוי ") + nis(Math.abs(d)) + "</span>"; }
  let h = '<article class="' + cls + '" id="card-' + o.id + '"><div class="ch ' + (sel ? "" : "nosel") + '">';
  if (sel) h += '<label class="selbox"><input type="checkbox" aria-label="בחירת הזמנה ' + esc(o.number) + '" data-act="sel:' + o.id + '" ' + (ui.selected.has(o.id) ? "checked" : "") + "></label>";
  h += '<button class="info" data-act="toggle:' + o.id + '" aria-expanded="' + open + '"><span class="l1">' + l1 + '</span><span class="l2">' + l2 + "</span>" + l3 + "</button>" +
    '<div class="packcell"><div><button class="packbox ' + (!isPacked(o) && allConfirmed ? "ready" : "") + '" data-act="pack:' + o.id + '" aria-pressed="' + isPacked(o) + '" aria-label="' + (isPacked(o) ? "ארוזה. לחיצה לביטול אריזה" : "סימון כארוזה") + '">' + CHECK + '</button><div class="packlbl">' + (isPacked(o) ? "ארוזה" : "ארוזה?") + "</div>" +
    (can("fire") && o.kind === "business" && o.status === "packed" ? '<button class="firemini" data-act="fire:' + o.id + '">FIRE</button>' : "") + "</div></div></div>";
  if (open) h += renderBody(o);
  return h + "</article>";
}

function renderBody(o) {
  const editing = ui.editing.has(o.id);
  const locked = isFired(o);
  let h = '<div class="body ' + (ui.opening === o.id ? "opening" : "") + '"><div class="items">';
  const bt = o.kind === "business" && can("prices") ? bizTotal(o) : null;
  if (o.notes) h += '<div class="onote"><b>הערות:</b> ' + esc(o.notes) + "</div>";
  for (const it of items(o)) {
    const key = o.id + ":" + it.id;
    const p = unitPrice(o, it);
    const siteQty = o.kind === "private" && it.ordered_count && !it.added_during_packing ? '<div class="qty num">כמות באתר: ' + fmt(Number(it.ordered_count)) + "</div>" : "";
    let meta = it.unit === "kg"
      ? (siteQty ? "משקל משוער: " + kg(it.ordered_kg) + " ק״ג"
        : it.ordered_kg == null && it.ordered_count ? "הוזמנו " + fmt(Number(it.ordered_count)) + " יח׳ · לשקילה" // pieces of a weighed product (business)
        : "הוזמן " + kg(it.ordered_kg || 0) + " ק״ג")
      : (siteQty ? "" : "הוזמנו " + fmt(Number(it.ordered_count || 0)) + " יח׳");
    if (it.added_during_packing) meta = "נוסף בעת האריזה";
    if (can("prices") && p != null) meta += (meta ? " · " : "") + nis(round2(p)) + (it.unit === "kg" ? "/ק״ג" : "/יח׳") + (bt && bt.lines[it.id] != null ? " = " + nis(bt.lines[it.id]) : "");
    h += '<div class="item"><div><div class="iname">' + esc(it.name) + (it.option ? '<span class="chip opt">' + esc(it.option) + "</span>" : "") +
      (can("prices") && o.kind === "business" && p == null ? '<span class="chip warn">אין מחיר שמור</span>' : "") + "</div>" +
      siteQty + (meta ? '<div class="imeta num">' + esc(meta) + "</div>" : "") + (it.note ? '<div class="inote">הערת לקוח: ' + esc(it.note) + "</div>" : "") +
      (!locked && (!it.confirmed || editing) ? '<button class="oos" data-act="oos:' + key + '">אין במלאי</button>' : "") +
      (ui.errs[key] ? '<div class="err">' + esc(ui.errs[key]) + "</div>" : "") + '</div><div class="wcell">';
    if (it.confirmed && !editing) {
      h += '<span class="final num">' + CHECK.replace("<svg", '<svg width="20" height="20" stroke="currentColor"') + amtText(it, it.final_amount) + "</span>";
      if (can("prices") && o.kind === "private") { const d = itemDiff(o, it); if (Math.abs(d) >= 0.01) h += '<span class="diff num ' + (d > 0 ? "pos" : "neg") + '">' + (d > 0 ? "+" : "") + nis(d) + "</span>"; }
    } else if (!locked) {
      const val = ui.drafts[key] ?? (it.final_amount ?? "");
      h += '<input class="winput" id="w-' + key + '" data-key="' + key + '" inputmode="decimal" enterkeyhint="done" autocomplete="off" aria-label="' + (it.unit === "kg" ? "משקל סופי" : "כמות סופית") + " " + esc(it.name) + '" value="' + esc(val) + '"><span class="unit">' + unitLbl(it) + "</span>" +
        '<button class="okbtn" data-act="ok:' + key + '">אישור</button>';
      if (editing) h += '<button class="rm" data-act="rm:' + key + '" aria-label="הסרת ' + esc(it.name) + '">×</button>';
    }
    h += "</div></div>";
  }
  // out of stock (migration 0029): off the order (same money as a removed item), shown so it can be brought back
  for (const it of o.order_items.filter((x) => x.removed_at && x.out_of_stock).sort((a, b) => a.position - b.position)) {
    const d = can("prices") && o.kind === "private" ? itemDiff(o, it) : 0;
    h += '<div class="item oosrow"><div><div class="iname">' + esc(it.name) + ' <span class="chip warn">אין במלאי</span></div>' +
      '<div class="imeta num">' + (o.kind === "private" ? "לא נארז. " + (d ? "זיכוי ללקוח " + nis(Math.abs(d)) : "") : "לא נארז ולא יחויב") + "</div></div>" +
      '<div class="wcell">' + (!locked ? '<button class="btn small" data-act="instock:' + o.id + ":" + it.id + '">יש במלאי</button>' : "") + "</div></div>";
  }
  if (!items(o).length && !o.order_items.some((x) => x.removed_at && x.out_of_stock)) h += '<div class="empty">אין פריטים</div>';
  if (bt) {
    const fee = bt.fee, ship = bt.shipping;
    if (fee) h += '<div class="item fee"><div><div class="iname">' + esc(feeName()) + '</div><div class="imeta num">' + kg(fee.kg) + " ק״ג × " + nis(fee.price) + " · לפי משקל ההזמנה, נוסף אוטומטית</div></div>" +
      '<div class="wcell"><span class="final num">' + nis(fee.amount) + "</span></div></div>";
    if (ship) h += '<div class="item fee"><div><div class="iname">' + esc(SHIP_NAME) + '</div><div class="imeta num">הזמנה מתחת ל-' + nis(SHIP_UNDER) + " לפני מע״מ · נוסף אוטומטית</div></div>" +
      '<div class="wcell"><span class="final num">' + nis(ship.amount) + "</span></div></div>";
  }
  h += "</div>";
  if (editing && !locked) {
    const a = ui.adding[o.id] || {};
    const ap = D.productsById[a.p];
    h += '<div class="addrow"><div class="field"><label for="ap-' + o.id + '">הוספת מוצר</label><select id="ap-' + o.id + '" data-addp="' + o.id + '"><option value="">בחירת מוצר…</option>' +
      catalog(o.kind).map((p) => '<option value="' + p.id + '" ' + (a.p === p.id ? "selected" : "") + ">" + esc(prodLabel(p)) + "</option>").join("") + "</select></div>" +
      '<div class="field amt"><label for="aa-' + o.id + '">' + (ap && ap.unit === "unit" ? "כמות (יח׳)" : "כמות (ק״ג)") + '</label><input id="aa-' + o.id + '" data-adda="' + o.id + '" inputmode="decimal" dir="ltr" value="' + esc(a.a || "") + '"></div>' +
      '<button class="btn small sea" data-act="add:' + o.id + '">הוספה</button></div>';
  }
  if (ui.notes[o.id]) h += '<div class="msg ' + ui.notes[o.id].cls + '">' + esc(ui.notes[o.id].text) + "</div>";
  h += '<div class="obar">';
  if (o.kind === "business" && !locked) h += '<button class="toggle" data-act="pickup:' + o.id + '" aria-pressed="' + o.pickup + '"><span class="sw"></span>איסוף עצמי</button>';
  if (!locked) h += '<button class="btn small" data-act="edit:' + o.id + '">' + (editing ? "סיום עריכה" : "עריכה") + "</button>";
  if (locked && o.morning_doc_id) h += '<button class="btn small" data-act="docpdf:' + o.id + '">תעודת משלוח</button>';
  h += '<span class="grow"></span>';
  if (can("prices")) {
    if (o.kind === "private") { if (isPacked(o)) { const d = orderDiff(o); h += '<span class="total num">הפרש: <b>' + (d ? (d > 0 ? "לחיוב " : "לזיכוי ") + nis(Math.abs(d)) : "אין") + "</b></span>"; } }
    else { h += '<span class="total num">סה״כ ' + (isPacked(o) ? "" : "משוער") + ": <b>" + nis(bt.total) + "</b>" + (bt.missing.length ? " (חסרים מחירים)" : "") + "</span>"; }
  }
  if (can("edit")) {
    if (locked) h += '<button class="btn small" data-act="reopen:' + o.id + '" style="color:var(--danger)">עריכה</button>';
    else h += '<button class="btn small" data-act="details:' + o.id + '">פרטי הזמנה</button>';
    h += '<button class="btn small" data-act="del:' + o.id + '" style="color:var(--danger)">מחיקה</button>';
  }
  if (can("fire") && o.kind === "business" && !locked) h += '<button class="btn small sea" data-act="fire:' + o.id + '">FIRE</button>';
  if (isAdmin() && delivered(o.id)) h += '<button class="btn small" data-act="proof:' + o.id + '">פרטי מסירה</button>';
  h += "</div>";
  if (locked) h += '<div class="msg info">' + (can("edit") ? "ההזמנה הופקה כתעודת משלוח #" + esc(o.morning_doc_number) + " במורנינג ולכן נעולה. לתיקון לוחצים עריכה." : "ההזמנה הופקה כתעודת משלוח במורנינג ולכן נעולה. תיקונים רק דרך המנהל.") + "</div>";
  else if (prevDoc(o) && can("edit")) h += '<div class="msg bad">ההזמנה נפתחה לעריכה אחרי שהופקה. תעודת משלוח #' + esc(prevDoc(o)) + " עדיין קיימת במורנינג: לבטל אותה שם, ולסיום ללחוץ FIRE כדי להפיק תעודה חדשה.</div>";
  return h + "</div>";
}

/** The delivery note PDF (from morning) open in the "doc" window, as an object URL. */
let docUrl = null;
const docName = (o) => "תעודת-משלוח-" + ((o && (o.morning_doc_number || o.number)) || "") + ".pdf";
function openDocPdf(id) {
  if (docUrl) { URL.revokeObjectURL(docUrl); docUrl = null; }
  ui.modal = { type: "doc", id, loading: true, wide: true }; render();
  B.deliveryNote(id).then(({ blob, url }) => {
    if (!ui.modal || ui.modal.type !== "doc" || ui.modal.id !== id) return;
    docUrl = URL.createObjectURL(blob); Object.assign(ui.modal, { loading: false, blob, link: url }); render();
  }).catch((e) => { if (ui.modal && ui.modal.type === "doc") { ui.modal.loading = false; ui.modal.err = e.message; render(); } });
}
function renderDocModal(m) {
  const o = findOrder(m.id) || {};
  let h = '<h3 id="m-title">תעודת משלוח' + (o.morning_doc_number ? " #" + esc(o.morning_doc_number) : "") + "</h3>" +
    '<p class="muted">' + esc(o.number || "") + (o.client_id && client(o.client_id) ? " · " + esc(client(o.client_id).business_name) : "") +
    (o.morning_doc_emailed ? " · נשלחה במייל ל-" + esc(o.morning_doc_emailed) : o.morning_doc_emailed === "" ? " · לא נשלחה במייל (ללקוח אין מייל במורנינג)" : "") + "</p>";
  if (m.loading) h += '<p class="muted">טוען את התעודה ממורנינג…</p>';
  else if (m.err) h += '<div class="msg bad">' + esc(m.err) + "</div>";
  else {
    // drawn by pdf.js to the width of the window, on every phone; zoom with the buttons (or pinch on the page)
    h += '<div class="pdfbar no-print"><button class="btn small" data-act="doc-zoom:out" aria-label="הקטנה" ' + ((m.zoom || 1) <= 1 ? "disabled" : "") + '>−</button>' +
      '<span class="num muted">' + Math.round((m.zoom || 1) * 100) + '%</span><button class="btn small" data-act="doc-zoom:in" aria-label="הגדלה" ' + ((m.zoom || 1) >= 3 ? "disabled" : "") + ">+</button></div>" +
      (m.viewErr ? '<p class="msg info">' + esc(m.viewErr) + "</p>" : '<div id="pdfpages" class="pdfpages" role="img" aria-label="תעודת משלוח">' + (m.canvases ? "" : '<p class="muted">מציג…</p>') + "</div>");
  }
  h += '<div class="mact">';
  if (!m.loading && !m.err) h += '<a class="btn primary" href="' + docUrl + '" download="' + esc(docName(o)) + '">הורדה</a>' +
    '<button class="btn" data-act="doc-share">שיתוף</button><a class="btn" href="' + docUrl + '" target="_blank" rel="noopener">פתיחה בחלון</a>';
  return h + '<button class="btn" data-act="m-close">סגירה</button></div>';
}
let pdfLib = null;
const PDFJS = new URL("./vendor/pdfjs/", import.meta.url).href;
async function pdfjs() {
  if (!pdfLib) { pdfLib = await import(PDFJS + "pdf.mjs"); pdfLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.mjs"; }
  return pdfLib;
}
/** Draws the note's pages on canvases as wide as the window (times the zoom); kept, so a re-render does not redraw. */
async function drawDocPages(m) {
  const box = document.getElementById("pdfpages"); if (!box) return;
  const width = Math.max(240, box.clientWidth - 2), z = m.zoom || 1, key = width + ":" + z;
  if (m.pagesKey === key && m.canvases) { if (box.firstChild !== m.canvases[0]) box.replaceChildren(...m.canvases); return; }
  if (m.drawing === key) return;
  m.drawing = key;
  try {
    const lib = await pdfjs();
    m.pdf ||= await lib.getDocument({ data: new Uint8Array(await m.blob.arrayBuffer()), cMapUrl: PDFJS + "cmaps/", cMapPacked: true,
      standardFontDataUrl: PDFJS + "standard_fonts/", isEvalSupported: false }).promise;
    const canvases = [];
    for (let i = 1; i <= m.pdf.numPages; i++) {
      const page = await m.pdf.getPage(i);
      const cssW = width * z, scale = Math.min(cssW * Math.min(window.devicePixelRatio || 1, 2), 3000) / page.getViewport({ scale: 1 }).width;
      const vp = page.getViewport({ scale });
      const cv = document.createElement("canvas");
      cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height); cv.className = "pdfpage"; cv.style.width = cssW + "px";
      await page.render({ canvasContext: cv.getContext("2d"), viewport: vp }).promise;
      canvases.push(cv);
    }
    if (m.drawing === key) { m.canvases = canvases; m.pagesKey = key; }
  } catch (e) { console.error(e); m.viewErr = "לא הצלחתי להציג את התעודה כאן. אפשר להוריד אותה או לפתוח אותה בחלון."; }
  if (m.drawing === key) m.drawing = null;
  if (ui.modal === m) render();
}
function shareDoc() {
  const m = ui.modal, o = findOrder(m.id) || {}, name = docName(o);
  const file = m.blob ? new File([m.blob], name, { type: "application/pdf" }) : null;
  if (file && navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: name }).catch(() => {});
  else if (navigator.share && m.link) navigator.share({ title: name, url: m.link }).catch(() => {});
  else if (m.link && navigator.clipboard) navigator.clipboard.writeText(m.link).then(() => toast("הקישור לתעודה הועתק"), () => toast("אפשר להוריד את התעודה ולשלוח אותה"));
  else toast("השיתוף לא נתמך בדפדפן הזה. אפשר להוריד את התעודה ולשלוח אותה");
}

/** Bulk edit (admin): day, delivery or pickup, time window for all selected orders. */
function renderBulkEdit(m) {
  const sel = m.ids.map(findOrder).filter(Boolean), fired = sel.filter(isFired);
  return '<h3 id="m-title">עריכת ' + sel.length + " הזמנות</h3><p>שדה שנשאר \"ללא שינוי\" לא משתנה.</p>" +
    '<div class="grid2"><div class="field"><label for="be-date">יום</label><select id="be-date"><option value="">ללא שינוי</option>' + dateOptions(null).replace(/ selected/g, "") + "</select></div>" +
    '<div class="field"><label for="be-type">משלוח / איסוף</label><select id="be-type"><option value="">ללא שינוי</option><option value="delivery">משלוח</option><option value="pickup">איסוף עצמי</option></select></div>' +
    '<div class="field"><label for="be-window">חלון זמן</label><input id="be-window" dir="ltr" placeholder="ללא שינוי"></div>' +
    '<div class="field"><label for="be-wclear"><input type="checkbox" id="be-wclear"> מחיקת חלון הזמן</label></div></div>' +
    (fired.length ? '<div class="msg bad">' + fired.length + " מההזמנות כבר הופקו במורנינג (" + fired.map((o) => "#" + esc(o.morning_doc_number)).join(", ") + "). העברת יום או שינוי לאיסוף לא משנים את תעודות המשלוח, וחלון הזמן שלהן לא ישתנה.</div>" : "") +
    (m.errs && m.errs.length ? '<div class="msg bad">לא עודכנו:<br>' + m.errs.map(esc).join("<br>") + "</div>" : "") +
    '<div class="mact"><button class="btn primary" data-act="m-bulkedit" ' + (ui.busy ? "disabled" : "") + ">" + (ui.busy ? "מעדכן…" : "עדכון") + '</button><button class="btn" data-act="m-close">ביטול</button></div>';
}
async function saveBulkEdit() {
  const m = ui.modal, date = gv("be-date"), type = gv("be-type"), win = gv("be-window"), wclear = document.getElementById("be-wclear")?.checked;
  if (!date && !type && !win && !wclear) { toast("לא נבחר שום שינוי"); return; }
  const sel = m.ids.map(findOrder).filter(Boolean), errs = [], days = new Set();
  let done = 0;
  ui.busy = true; render();
  for (const o of sel) {
    try {
      const patch = {};
      if (date && date !== o.delivery_date) patch.delivery_date = date;
      if (type && (type === "pickup") !== !!o.pickup) patch.pickup = type === "pickup";
      if (Object.keys(patch).length) { await B.rpc("reschedule_order", { p_order: o.id, p_patch: patch }); days.add(o.delivery_date); if (patch.delivery_date) days.add(date); }
      if ((win || wclear) && !isFired(o)) await B.rpc("update_order", { p_order: o.id, p: { time_window: wclear ? null : win } });
      done++;
    } catch (e) { errs.push(o.number + ": " + e.message); }
  }
  ui.busy = false;
  await reload();
  // keep the routes of the days that changed right
  for (const d of days) if (ui.routes[d] && !routeLocked(d, TODAY(), hourIL())) await routeCall(d, { action: "reorder", order: deliverStops(d).map((x) => x.id) }).catch(() => {});
  if (errs.length) { m.errs = errs; ui.modal = m; render(); toast("עודכנו " + done + " מתוך " + sel.length); }
  else { ui.modal = null; render(); toast("עודכנו " + done + " הזמנות"); }
}

/** Box of a product sold by the piece (admin): pieces in a box and its weight, for the handling fee. */
function renderBoxModal(m) {
  const p = D.productsById[m.id] || {};
  return '<h3 id="m-title">ארגז: ' + esc(p.name || "") + "</h3><p>האגרה (טיפול ואריזה) מחושבת לפי ק״ג. כאן קובעים כמה יחידות בארגז וכמה הוא שוקל, וכך כל יחידה נספרת לפי חלקה במשקל הארגז.</p>" +
    '<div class="grid2"><div class="field"><label for="bx-u">יחידות בארגז</label><input id="bx-u" class="num" inputmode="numeric" dir="ltr" value="' + esc(p.box_units ?? "") + '"></div>' +
    '<div class="field"><label for="bx-kg">משקל ארגז (ק״ג)</label><input id="bx-kg" class="num" inputmode="decimal" dir="ltr" value="' + esc(p.box_kg != null ? Number(p.box_kg) : "") + '"></div></div>' +
    (m.err ? '<div class="msg bad">' + esc(m.err) + "</div>" : "") +
    '<div class="mact"><button class="btn primary" data-act="m-box">שמירה</button>' + (p.box_units ? '<button class="btn" data-act="m-box-clear">בלי ארגז</button>' : "") + '<button class="btn" data-act="m-close">ביטול</button></div>';
}

/* ---------- users and permissions (migration 0029, users Edge Function) ---------- */
function loadUsers() {
  ui.users = { loading: true, list: ui.users?.list || null, err: "" };
  B.users({ action: "list" }).then((r) => { ui.users = { list: r.users || [], loading: false, err: "" }; })
    .catch((e) => { ui.users = { list: null, loading: false, err: e.message }; }).finally(render);
}
const permNames = (u) => (u.tag === "super_admin" ? "הכול" : PERMS.filter(([k]) => (u.perms || []).includes(k)).map(([, n]) => n).join(" · ") || "אין");
function renderUsers() {
  if (!ui.users) { loadUsers(); return '<div class="panel"><p class="muted">טוען…</p></div>'; }
  const st = ui.users, mine = me();
  let h = '<div class="toolbar"><button class="btn primary small" data-act="user-new">+ משתמש חדש</button><span class="grow"></span></div>' +
    '<div class="panel"><h2>משתמשים והרשאות</h2><p>לכל משתמש יש תפקיד שנותן הרשאות ברירת מחדל, ואפשר לשנות את ההרשאות לכל משתמש בנפרד. ' +
    (mine && mine.tag === "super_admin" ? "רק סופר אדמין מנהל מנהלים וסופר אדמינים." : "אפשר לנהל עובדים ונהגים.") + "</p>";
  if (st.err) h += '<div class="msg bad">' + esc(st.err) + "</div>";
  if (st.loading && !st.list) h += '<p class="muted">טוען…</p>';
  if (st.list) h += '<div class="tscroll"><table class="t users"><thead><tr><th>שם</th><th>שם משתמש</th><th>תפקיד</th><th>הרשאות</th><th></th></tr></thead><tbody>' +
    st.list.map((u) => '<tr class="' + (u.active ? "" : "muted") + '"><td>' + esc(u.display_name || "") + (mine && u.id === mine.id ? ' <span class="chip">את/ה</span>' : "") + (u.active ? "" : ' <span class="chip warn">מושבת</span>') +
      '</td><td dir="ltr" class="num">' + esc(u.username) + "</td><td>" + esc(tagName(u.tag)) + '</td><td class="perms">' + esc(permNames(u)) + "</td><td>" +
      (canManage(mine, u.tag) ? '<button class="btn small" data-act="user-edit:' + u.id + '">עריכה</button>' : "") + "</td></tr>").join("") + "</tbody></table></div>";
  return h + "</div>";
}
function openUserForm(id) {
  const u = id ? (ui.users.list || []).find((x) => x.id === id) : null;
  ui.modal = { type: "user", id: id || null, v: u ? { display_name: u.display_name, username: u.username, tag: u.tag, perms: [...(u.perms || [])], active: u.active }
    : { display_name: "", username: "", tag: "employee", perms: defaultPerms("employee"), active: true }, wide: true };
  render();
}
function syncUserForm() {
  const m = ui.modal; if (!m || m.type !== "user") return;
  m.v.display_name = gv("us-name"); if (!m.id) m.v.username = gv("us-user"); m.v.password = gv("us-pass");
  const t = gv("us-tag"); if (t) m.v.tag = t;
  m.v.perms = [...document.querySelectorAll("[data-uperm]")].filter((x) => x.checked).map((x) => x.dataset.uperm);
  const a = document.getElementById("us-active"); if (a) m.v.active = a.checked;
}
function renderUserModal(m) {
  const v = m.v, mine = me(), self = mine && m.id === mine.id;
  const tags = TAGS.filter(([k]) => canManage(mine, k));
  const allowed = allowedPerms(mine), sa = v.tag === "super_admin";
  return '<h3 id="m-title">' + (m.id ? "עריכת משתמש" : "משתמש חדש") + "</h3>" +
    '<div class="grid2">' + fld("us-name", "שם (מוצג באפליקציה)", v.display_name) +
    (m.id ? '<div class="field"><label>שם משתמש</label><div class="num" dir="ltr" style="padding:12px 0">' + esc(v.username) + "</div></div>"
      : '<div class="field"><label for="us-user">שם משתמש (לכניסה)</label><input id="us-user" dir="ltr" autocapitalize="none" autocomplete="off" value="' + esc(v.username || "") + '"></div>') +
    '<div class="field"><label for="us-pass">' + (m.id ? "סיסמה חדשה (ריק = בלי שינוי)" : "סיסמה") + '</label><input id="us-pass" type="text" dir="ltr" autocomplete="new-password" value="' + esc(v.password || "") + '" placeholder="6 תווים לפחות"></div>' +
    '<div class="field"><label for="us-tag">תפקיד</label><select id="us-tag" data-utag="1" ' + (self ? "disabled" : "") + ">" + tags.map(([k, n]) => '<option value="' + k + '" ' + (k === v.tag ? "selected" : "") + ">" + esc(n) + "</option>").join("") + "</select></div></div>" +
    '<fieldset class="uperms"><legend>הרשאות' + (sa ? " (לסופר אדמין יש הכול)" : "") + "</legend>" +
    PERMS.map(([k, n]) => { const on = sa || v.perms.includes(k), dis = sa || self || !allowed.includes(k);
      return '<label class="chk"><input type="checkbox" data-uperm="' + k + '" ' + (on ? "checked" : "") + (dis ? " disabled" : "") + "> " + esc(n) + "</label>"; }).join("") + "</fieldset>" +
    (m.id && !self ? '<label class="chk"><input type="checkbox" id="us-active" ' + (v.active ? "checked" : "") + "> פעיל (משתמש מושבת לא יכול להיכנס)</label>" : "") +
    '<p class="muted">שינוי בהרשאות מופיע מיד במסכים. ההרשאה בשרת מתעדכנת בכניסה הבאה של המשתמש, או תוך שעה.</p>' +
    (m.err ? '<div class="msg bad">' + esc(m.err) + "</div>" : "") +
    '<div class="mact"><button class="btn primary" data-act="m-user-save" ' + (ui.busy ? "disabled" : "") + ">" + (m.id ? "שמירה" : "הוספה") + "</button>" +
    (m.id && !self && mine && mine.tag === "super_admin" ? '<button class="btn danger" data-act="m-user-del">מחיקה</button>' : "") +
    '<button class="btn" data-act="m-close">ביטול</button></div>';
}
async function saveUser(del) {
  if (!del) syncUserForm();
  const m = ui.modal, v = m.v;
  if (!m.id && !validUsername(v.username)) { m.err = "שם משתמש: 2–30 אותיות (עברית או אנגלית), ספרות, נקודה או מקף, בלי רווחים"; render(); return; }
  if (!m.id && (v.password || "").length < 6) { m.err = "סיסמה של 6 תווים לפחות"; render(); return; }
  if (m.id && v.password && v.password.length < 6) { m.err = "סיסמה של 6 תווים לפחות"; render(); return; }
  const body = del ? { action: "delete", id: m.id }
    : m.id ? { action: "update", id: m.id, display_name: v.display_name, tag: v.tag, perms: cleanPerms(v.tag, v.perms), active: v.active, ...(v.password ? { password: v.password } : {}) }
    : { action: "create", username: normUsername(v.username), display_name: v.display_name, password: v.password, tag: v.tag, perms: cleanPerms(v.tag, v.perms) };
  ui.busy = true; m.err = null; render();
  try {
    await B.users(body);
    ui.modal = null;
    toast(del ? "המשתמש נמחק" : m.id ? "נשמר" : "המשתמש נוסף. שם משתמש: " + normUsername(v.username));
    ui.busy = false; loadUsers(); await reload();
  } catch (e) { m.err = e.message; ui.busy = false; }
  render();
}

function renderBulk() {
  const sel = [...ui.selected].map(byId).filter(Boolean);
  const p = sel.filter((o) => o.kind === "private").length, b = sel.length - p;
  return '<div class="bulk"><div class="wrap"><span class="grow num">נבחרו ' + sel.length + (sel.length ? " (" + p + " פרטיות · " + b + " עסקיות)" : "") + "</span>" +
    '<button class="btn small light" data-act="selclear" ' + (sel.length ? "" : "disabled") + ">ניקוי</button>" +
    '<button class="btn small light" data-act="bulkcsv" ' + (sel.length ? "" : "disabled") + ">ייצוא CSV</button>" +
    '<button class="btn small light" data-act="bulkedit" ' + (sel.length ? "" : "disabled") + ">עריכה</button>" +
    '<button class="btn small danger" data-act="bulkdel" ' + (sel.length ? "" : "disabled") + ">מחיקה</button></div></div>";
}

/* ---------- הכנה: what goes out on a day, and what was really packed (web/lib/prep.js) ---------- */
function prepDays() {
  const t = TODAY();
  const days = [...new Set(live().filter((o) => o.delivery_date >= t).map((o) => o.delivery_date))].sort().slice(0, 6);
  return days.length && days[0] === t ? days : [t, ...days].slice(0, 6);
}
const qtyText = (n, unit) => (unit === "kg" ? fmt(n, 2) + " ק״ג" : fmt(n) + " יח׳");
// the unit is written once, in the "להכנה" column; the other columns are plain numbers in the same unit
const numText = (n, unit) => fmt(n, unit === "kg" ? 2 : 0);
const signed = (n, unit) => '<span dir="ltr">' + (n > 0 ? "+" : n < 0 ? "−" : "") + numText(Math.abs(n), unit) + "</span>";
const pctText = (p) => (p == null ? "—" : '<span dir="ltr" class="' + (Math.abs(p) >= 10 ? "warnnum" : "") + '">' + (p > 0 ? "+" : p < 0 ? "−" : "") + fmt(Math.abs(p), 1) + "%</span>");
function renderPrep() {
  const days = prepDays();
  const day = ui.prepDay && days.includes(ui.prepDay) ? ui.prepDay : days[0];
  const split = setting("prep_split", true) !== false;
  const orders = live().filter((o) => o.delivery_date === day);
  const skip = new Set(D.products.filter((p) => p.sku === FEE_SKU).map((p) => p.id));
  const s = prepSummary(orders, { split, skipProducts: skip });
  let h = '<div class="toolbar no-print"><div class="seg" role="group" aria-label="יום">' + days.map((d) => '<button class="num" data-act="pday:' + d + '" aria-pressed="' + (d === day) + '">' + esc(dayLabel(d)) + "</button>").join("") + "</div>" +
    '<span class="grow"></span><button class="btn small" data-act="route-pdf">הדפסה</button></div>';
  h += '<div class="panel prep-head"><h2 class="num">הכנה · ' + esc(dayLabel(day)) + " · " + s.orders + " הזמנות · ארוזות " + s.packed + " מתוך " + s.orders + "</h2>" +
    (!s.orders ? '<div class="empty">אין הזמנות ליום הזה</div>'
      : s.packed === s.orders ? '<div class="msg good">כל ההזמנות ארוזות. ההפרש הוא על כל היום.</div>'
      : '<div class="msg info">ההפרש מחושב רק על ההזמנות שכבר נארזו (' + s.packed + " מתוך " + s.orders + "). הוא מתעדכן עם כל הזמנה שנארזת.</div>") + "</div>";
  const kindName = { private: "פרטי", business: "עסקי", all: "פרטי ועסקי ביחד" };
  for (const g of s.groups) {
    h += '<div class="panel prep"><h3>' + esc(kindName[g.kind]) + '</h3><div class="tscroll"><table class="t"><thead><tr><th>מוצר</th><th>להכנה</th><th>נארז בפועל</th><th>הפרש</th><th>%</th></tr></thead><tbody>' +
      g.rows.map((r) => {
        const plan = (r.planned ? qtyText(r.planned, r.unit) : "") + (r.pieces ? (r.planned ? " + " : "") + fmt(r.pieces) + " יח׳ לשקילה" : "");
        const done = r.packedOrders ? (r.pieces ? qtyText(r.weighed, "kg") : numText(r.unit === "kg" ? r.weighed : r.packed, r.unit)) + (r.packedOrders < r.orders ? ' <span class="muted">(' + r.packedOrders + " מתוך " + r.orders + ")</span>" : "") : "—";
        return "<tr><td>" + esc(r.name) + '</td><td class="num">' + plan + '</td><td class="num">' + done + '</td><td class="num">' + (r.diff == null ? "—" : signed(r.diff, r.unit)) + '</td><td class="num">' + pctText(r.pct) + "</td></tr>";
      }).join("") +
      (g.totals.planned || g.totals.weighed ? '<tr class="total"><td><b>סה״כ משקל</b></td><td class="num"><b>' + qtyText(g.totals.planned, "kg") + '</b></td><td class="num"><b>' + (g.totals.packedOrders ? numText(g.totals.weighed, "kg") : "—") +
        '</b></td><td class="num"><b>' + (g.totals.diff == null ? "—" : signed(g.totals.diff, "kg")) + '</b></td><td class="num"><b>' + pctText(g.totals.pct) + "</b></td></tr>" : "") +
      "</tbody></table></div></div>";
  }
  return h;
}

/* ---------- deliveries ---------- */
// The hour in Israel. The demo (and its tests) can pin it with ?hour=.
const HOUR_PIN = DEMO ? Number(new URLSearchParams(location.search).get("hour")) : NaN;
const hourIL = () => (Number.isFinite(HOUR_PIN) && new URLSearchParams(location.search).has("hour") ? HOUR_PIN : Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(new Date())));
const delivered = (id) => (D.deliv || {})[id] || null;
const hhmm = (t) => new Intl.DateTimeFormat("he-IL", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(new Date(t));
const deliveredChip = (o) => { const d = delivered(o.id); return d ? '<span class="chip ok num">נמסר ' + hhmm(d.delivered_at) + "</span>" : ""; };
/** The driver loaded it into the car (migration 0026): "on the way" until it is delivered. */
const onWayChip = (o) => (o.picked_up_at && !delivered(o.id) ? '<span class="chip sea num">בדרך · נאסף ' + hhmm(o.picked_up_at) + "</span>" : "");
/** Where this order goes: a one-time address the admin set for it, else the client's (business) or the order's (private). */
const dAddr = (o) => (o.address_override && o.address_override.street ? o.address_override : o.kind === "business" ? (client(o.client_id) || {}).address : o.address);
const oneTime = (o) => !!(o.address_override && o.address_override.street);
const statusText = (o) => (delivered(o.id) ? "נמסרה" : o.picked_up_at ? "בדרך" : STATUS[o.status]);

/** Days with deliveries, from today (from 22:00, from tomorrow: today's deliveries are over). */
function deliverDays() {
  const t = firstRouteDay(TODAY(), hourIL(), addDays);
  return [...new Set(live().filter((o) => !o.pickup && o.delivery_date >= t && isDeliveryDay(o.delivery_date)).map((o) => o.delivery_date))].sort();
}
async function loadRoute(day, force) {
  if (!force && day in ui.routes) return;
  ui.routes[day] = ui.routes[day] || null;
  try { ui.routes[day] = await B.loadRoute(day); } catch (e) { toast(e.message); }
  render();
}
async function routeCall(day, body, okToast) {
  ui.routeBusy = true; render();
  try { ui.routes[day] = await B.route({ ...body, day }); if (okToast) toast(okToast); }
  catch (e) { toast(e.message); await loadRoute(day, true); }
  finally { ui.routeBusy = false; render(); }
}
/** Recalculates the drive from the last delivery to the stops still left (any staff; the order does not change). */
async function routeProgress(day) {
  try { const r = await B.route({ action: "progress", day }); if (r) ui.routes[day] = r; } catch { /* the page still works without the drive times */ }
  render();
}
/** Stops in route order; orders that arrived after the route was made go at the end. */
function deliverStops(day) {
  const stops = live().filter((o) => o.delivery_date === day && !o.pickup);
  const r = ui.routes[day];
  if (!r) return sortDay(stops);
  const pos = new Map(r.stop_ids.map((id, i) => [id, i]));
  return stops.slice().sort((a, b) => (pos.get(a.id) ?? 1e6) - (pos.get(b.id) ?? 1e6) || String(a.number).localeCompare(String(b.number), "en", { numeric: true }));
}
/** Google Maps directions links for the stops in order. Google takes at most 9 stops between start and end,
 *  so longer days are split into parts that follow on from each other. */
const MAP_STOPS = 9;
function mapLinks(day, stops, r, endMode) {
  const shopTxt = setting("shop_address", "מקווה ישראל 22, תל אביב");
  const where = (o) => {
    const pt = r && r.points ? r.points[o.id] : null;
    if (pt) return pt.lat + "," + pt.lng;
    const a = dAddr(o);
    return a && a.street ? [a.street + (a.building ? " " + a.building : ""), a.city || "תל אביב"].join(", ") : null;
  };
  const pts = [shopTxt, ...stops.map(where).filter(Boolean)];
  if (endMode === "shop") pts.push(shopTxt);
  else if (endMode === "custom" && ((r && r.end_label) || setting("route_end_address", ""))) pts.push((r && r.end_label) || setting("route_end_address", ""));
  if (pts.length < 2) return [];
  const links = [];
  for (let i = 0; i < pts.length - 1; i += MAP_STOPS + 1) {
    const part = pts.slice(i, i + MAP_STOPS + 2);
    links.push("https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=" + encodeURIComponent(part[0]) +
      "&destination=" + encodeURIComponent(part[part.length - 1]) +
      (part.length > 2 ? "&waypoints=" + encodeURIComponent(part.slice(1, -1).join("|")) : ""));
  }
  return links;
}
const mins = (s) => Math.max(1, Math.round(s / 60));
const hm = (s) => { const m = Math.round(s / 60); return m >= 60 ? Math.floor(m / 60) + " ש׳ " + (m % 60) + " דק׳" : m + " דק׳"; };
const km = (m) => fmt(m / 1000, 1) + " ק״מ";
/** The drive into a stop, shown between the bubbles like a flight leg. */
const legRow = (leg, label) => leg ? '<div class="leg" aria-label="נסיעה"><span class="legline" aria-hidden="true"></span><span class="num">' + (label ? esc(label) + " · " : "") + mins(leg.seconds) + " דק׳ · " + km(leg.meters) + "</span></div>" : "";
const telOf = (p) => String(p || "").replace(/[^\d+]/g, "");
const PHONE_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/></svg>';
const progressAsked = new Set();

function renderDeliver() {
  const days = deliverDays();
  const day = ui.deliverDay && days.includes(ui.deliverDay) ? ui.deliverDay : days[0];
  let h = '<div class="toolbar no-print"><div class="seg" role="group" aria-label="יום משלוח">' + days.map((d) => '<button class="num" data-act="dday:' + d + '" aria-pressed="' + (d === day) + '">' + esc(dayLabel(d)) + "</button>").join("") + "</div></div>";
  if (!day) return h + '<div class="empty">אין משלוחים מתוכננים</div>';
  if (!(day in ui.routes)) { loadRoute(day); }
  const r = ui.routes[day];
  const stops = deliverStops(day);
  const inRoute = new Set(r ? r.stop_ids : []);
  const fresh = r ? stops.filter((o) => !inRoute.has(o.id)) : [];
  const unfound = new Set(r ? r.unfound : []);
  const unpacked = stops.filter((o) => !isPacked(o)).length;
  // deleted in the last 3 days but already packed (or planned on the route): the box may be in the car
  const cancelled = D.orders.filter((o) => o.deleted_at && o.delivery_date === day && !o.pickup && (o.status !== "new" || inRoute.has(o.id)));
  const endMode = r ? r.end_mode : setting("route_end", "shop");
  const endLabel = endMode === "shop" ? "חזרה לחנות" : endMode === "custom" ? "סיום: " + ((r && r.end_label) || setting("route_end_address", "")) : null;
  const here = new Set(stops.map((o) => o.id));
  const gone = r ? r.stop_ids.filter((id) => !here.has(id)).length : 0;
  const done = new Set(stops.filter((o) => delivered(o.id)).map((o) => o.id));
  // packed orders of today that the driver has not loaded yet ("נאסף", migration 0026)
  const isToday = day === TODAY();
  const toLoad = isToday ? stops.filter((o) => isPacked(o) && !o.picked_up_at && !done.has(o.id)) : [];
  const onWay = stops.filter((o) => o.picked_up_at && !done.has(o.id));
  const legs = routeLegs(stops.map((o) => o.id), done, r);
  // deliveries happened but the drive from the last one was not worked out yet (e.g. marked on another phone)
  if (legs.stale && r && !progressAsked.has(day + ":" + done.size)) { progressAsked.add(day + ":" + done.size); routeProgress(day); }
  const locked = routeLocked(day, TODAY(), hourIL());
  const canOrder = isAdmin() && !locked;
  const maps = mapLinks(day, stops.filter((o) => !done.has(o.id)), r, endMode);
  const head = done.size
    ? "נמסרו " + done.size + " מתוך " + stops.length + (legs.totals ? " · נותרו " + legs.totals.stops + " עצירות · " + hm(legs.totals.seconds) + " · " + km(legs.totals.meters) : "")
    : stops.length + " עצירות" + (legs.totals ? " · " + hm(legs.totals.seconds) + " נסיעה · " + km(legs.totals.meters) : "");
  h += '<div class="panel route-head"><div class="print-only"><img src="logo-white.png" alt="" class="print-logo"></div>' +
    '<h2 class="num">' + esc(dayLabel(day)) + " · " + head + "</h2>" +
    '<div class="rowform no-print">' +
    (canOrder ? '<button class="btn small sea" data-act="route-opt:' + day + '" ' + (ui.routeBusy ? "disabled" : "") + ">" + (ui.routeBusy ? "מחשב מסלול…" : r ? "סידור מסלול מחדש" : "סידור מסלול אוטומטי") + "</button>" : "") +
    (toLoad.length ? '<button class="btn small sea" data-act="pickall:' + day + '">כל הארוזות נאספו (' + toLoad.length + ")</button>" : "") +
    '<button class="btn small" data-act="dlist:' + day + '" ' + (stops.length && !ui.dlistBusy ? "" : "disabled") + ">" + (ui.dlistBusy ? "מכין PDF…" : "ייצוא PDF") + "</button>" +
    '<button class="btn small" data-act="route-pdf" ' + (stops.length ? "" : "disabled") + ">הדפסה</button>" +
    maps.map((u, k) => '<a class="btn small" href="' + esc(u) + '" target="_blank" rel="noopener">' + (maps.length > 1 ? "מפה " + (k + 1) + "/" + maps.length : "פתיחה במפות Google") + "</a>").join("") + "</div>" +
    (maps.length > 1 ? '<p class="stamp no-print">Google Maps מקבל עד ' + MAP_STOPS + " עצירות בכל פעם, לכן המסלול מחולק ל-" + maps.length + " חלקים. כל חלק מתחיל איפה שהקודם נגמר.</p>" : "") +
    (r ? '<p class="stamp no-print">' + (r.optimized ? "מסלול מהיר ביותר לפי Google" : "סדר ידני") + " · עודכן " + esc(hhmm(r.computed_at)) + (locked ? " · נעול לשינויים" : canOrder && stops.length > 1 ? " · לשינוי הסדר גוררים את ⋮⋮" : "") + "</p>"
      : '<p class="no-print">' + (isAdmin() ? 'לחצו על "סידור מסלול אוטומטי" כדי לקבל את הסדר המהיר ביותר מהחנות.' : "המנהל עוד לא סידר את המסלול.") + "</p>") +
    (canOrder && (fresh.length || gone) ? '<div class="msg info no-print">' + (fresh.length ? fresh.length + " הזמנות נוספו" : "") + (fresh.length && gone ? " ו-" : "") + (gone ? gone + " הזמנות הוסרו או שונו" : "") + " אחרי חישוב המסלול. לחצו \"סידור מסלול מחדש\".</div>" : "") +
    (cancelled.length ? '<div class="msg bad cancelled"><b>נמחקו · לא למסור:</b> ' + cancelled.map((o) => esc((o.kind === "private" ? "#" : "") + o.number + " " + oName(o))).join(" · ") + ". אם הארגז ברכב, להחזיר לחנות.</div>" : "") +
    (onWay.some((o) => o.eta_at) ? '<p class="stamp no-print">הגעה משוערת: לפי Google עם תנועה בזמן אמת, מהמסירה האחרונה, ועוד 3.5 דק׳ לכל עצירה. מתעדכן כל 10 דקות.</p>' : "") +
    (unfound.size ? '<div class="msg bad">' + unfound.size + ' כתובות לא נמצאו במפה. תקנו אותן ב"פרטי הזמנה" ואז חשבו מחדש.</div>' : "") +
    (unpacked ? '<div class="msg bad num no-print">' + unpacked + " הזמנות עדיין לא ארוזות</div>" : '<div class="msg good no-print">כל ההזמנות ארוזות</div>') + "</div>";
  h += '<div class="stops"><div class="stop start"><span class="n">⌂</span><div><b>יציאה</b><div class="imeta">' + esc(setting("shop_address", "מקווה ישראל 22, תל אביב")) + "</div></div><span></span></div>";
  stops.forEach((o, i) => {
    const c = o.kind === "business" ? client(o.client_id) : null;
    const pt = r && r.points ? r.points[o.id] : null;
    const dl = delivered(o.id);
    const nav = pt ? "https://waze.com/ul?ll=" + pt.lat + "," + pt.lng + "&navigate=yes" : "https://waze.com/ul?q=" + encodeURIComponent(fullAddr(dAddr(o))) + "&navigate=yes";
    const phone = c ? c.phone : o.phone;
    const notes = items(o).filter((it) => it.note).length;
    if (!dl) h += legRow(legs.into[o.id], legs.fromDelivery === o.id ? "מהמסירה האחרונה" : i === 0 && !done.size ? "מהחנות" : "");
    h += '<div class="stop' + (unfound.has(o.id) ? " bad" : "") + (dl ? " done" : "") + '" data-sid="' + o.id + '"><span class="n num">' + (dl ? "✓" : i + 1) + '</span><div style="min-width:0">' +
      "<b>" + esc(oName(o)) + '</b> <span class="onum num">' + (o.kind === "private" ? "#" : "") + esc(o.number) + "</span>" +
      (prevDoc(o) ? '<div class="imeta"><span class="chip warn num">' + (isFired(o) ? "תעודת משלוח חדשה #" + esc(o.morning_doc_number) + " · #" + esc(prevDoc(o)) + " לא בתוקף" : "תעודת משלוח #" + esc(prevDoc(o)) + " לא בתוקף · ההזמנה שונתה") + "</span></div>" : "") +
      '<div class="imeta">' + esc(fullAddr(dAddr(o))) + (oneTime(o) ? ' <span class="chip warn">כתובת לפעם הזו</span>' : "") + (unfound.has(o.id) ? ' <span class="chip warn">כתובת לא נמצאה</span>' : "") + "</div>" +
      (!dl && o.picked_up_at ? '<div class="imeta">' + onWayChip(o) + (o.eta_at ? ' <span class="chip num eta">הגעה משוערת ' + hhmm(o.eta_at) + "</span>" : "") +
        (isAdmin() && o.eta_notified_at ? ' <span class="chip ok num">נשלחה ללקוח הודעה ' + hhmm(o.eta_notified_at) + "</span>" : "") +
        ' <button class="linkbtn no-print" data-act="unpick:' + o.id + '">ביטול איסוף</button></div>' : "") +
      '<div class="imeta num">' + esc(phone || "") + " · " + items(o).length + " פריטים" + (o.time_window ? " · " + esc(o.time_window) : "") + (notes ? " · " + notes + " הערות" : "") + "</div>" +
      '<div class="print-only imeta">ניווט: ' + esc(nav) + "</div></div>" +
      '<div class="stopact no-print">' +
      (dl ? '<span class="chip ok num">נמסר ' + hhmm(dl.delivered_at) + "</span>" + (isAdmin() ? '<button class="btn small" data-act="proof:' + o.id + '">פרטי מסירה</button>' : "")
        : (isPacked(o) ? (isToday && !o.picked_up_at ? '<button class="btn small" data-act="pick:' + o.id + '">נאסף</button>' : "") + '<button class="btn small sea" data-act="dlv:' + o.id + '">נמסר ✓</button>' : '<span class="chip warn">לא ארוזה</span>')) +
      (dl ? "" : '<a class="btn small" href="' + esc(nav) + '" target="_blank" rel="noopener">Waze</a>') +
      (dl || !telOf(phone) ? "" : '<a class="btn small icon" href="tel:' + esc(telOf(phone)) + '" aria-label="חיוג ל' + esc(oName(o)) + '" title="חיוג">' + PHONE_ICON + "</a>") +
      (isAdmin() && !dl ? '<button class="btn small" data-act="dedit:' + o.id + '">שינוי</button>' : "") +
      (canOrder && r ? '<button class="drag" data-drag="' + o.id + '" data-day="' + day + '" aria-label="גרירה לשינוי הסדר" title="גרירה לשינוי הסדר">⋮⋮</button>' : "") + "</div></div>";
  });
  if (endLabel) h += legRow(legs.end, "") + '<div class="stop start"><span class="n">' + (endMode === "shop" ? "⌂" : "◎") + "</span><div><b>" + esc(endLabel) + "</b></div><span></span></div>";
  return h + "</div>";
}

/* ---------- the admin changes a delivery (migration 0026) ---------- */
// The client collected it himself, it moves to another day, or a one-time address for this order only.
// Works on FIRE'd orders too (the delivery note does not change). Cancelling is the usual delete.
function renderDeliveryEdit(m) {
  const o = byId(m.id); if (!o) return "";
  const a = dAddr(o) || {};
  const nextDay = (() => { let d = addDays(o.delivery_date, 1); while (!isDeliveryDay(d)) d = addDays(d, 1); return d; })();
  return '<h3 id="m-title">שינוי משלוח · ' + esc(oName(o)) + ' <span class="onum num">' + (o.kind === "private" ? "#" : "") + esc(o.number) + "</span></h3>" +
    '<div class="dedit"><button class="btn sea" data-act="de-pickup">הלקוח אסף בעצמו מהחנות</button>' +
    '<p class="muted">ההזמנה עוברת לאיסוף עצמי ויוצאת מהמסלול.</p></div>' +
    '<div class="dedit"><div class="rowform"><div class="field"><label for="de-date">דחייה ליום</label><input type="date" id="de-date" class="num" value="' + nextDay + '" min="' + TODAY() + '"></div>' +
    '<button class="btn" data-act="de-date">העברה</button></div></div>' +
    '<div class="dedit"><p><b>כתובת לפעם הזו</b> <span class="muted">(רק להזמנה הזו. הכתובת הקבועה' + (o.kind === "business" ? " של הלקוח" : "") + " לא משתנה)</span></p>" +
    '<div class="rowform"><div class="field"><label for="de-street">רחוב</label><input id="de-street" value="' + esc(a.street || "") + '"></div>' +
    '<div class="field"><label for="de-building">מספר</label><input id="de-building" class="num" value="' + esc(a.building || "") + '"></div>' +
    '<div class="field"><label for="de-city">עיר</label><input id="de-city" value="' + esc(a.city || "תל אביב") + '"></div></div>' +
    '<div class="rowform"><button class="btn" data-act="de-addr">שמירת הכתובת</button>' + (oneTime(o) ? '<button class="linkbtn" data-act="de-addr-clear">חזרה לכתובת הקבועה</button>' : "") + "</div></div>" +
    '<div class="dedit"><button class="btn danger" data-act="del:' + o.id + '">ביטול ההזמנה</button></div>' +
    (m.err ? '<div class="msg bad">' + esc(m.err) + "</div>" : "") +
    '<div class="mact"><button class="btn" data-act="m-close">סגירה</button></div>';
}
async function saveDeliveryEdit(patch, okToast) {
  const m = ui.modal; const o = byId(m.id); const day = o.delivery_date;
  ui.modal = null;
  const ok = await act(() => B.rpc("reschedule_order", { p_order: o.id, p_patch: patch }), { okToast });
  // keep the route right: same order, new address or one stop less
  const r = ui.routes[day];
  if (ok && r && isAdmin() && !routeLocked(day, TODAY(), hourIL())) await routeCall(day, { action: "reorder", order: deliverStops(day).map((x) => x.id) });
}
/** After "picked up" or a change: fresh arrival times (Google live traffic), then the page again. */
async function refreshEta() { try { await B.route({ action: "eta", day: TODAY() }); await reload(); render(); } catch { /* the times come with the next 10-minute run */ } }

/* ---------- marking a delivery ---------- */
function getPosition() {
  return new Promise((res) => {
    if (!navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy || 0) }),
      () => res(null), { enableHighAccuracy: true, timeout: 12000, maximumAge: 20000 });
  });
}
function openDelivery(id) {
  const o = byId(id); if (!o) return;
  const m = { type: "deliver", id, day: o.delivery_date, pos: undefined, sig: null, photo: null, photoUrl: null, receiver: "" };
  m.posPromise = getPosition().then((p) => { m.pos = p; if (ui.modal === m) render(); return p; });
  ui.modal = m; render();
}
const routePoint = (o) => { const r = ui.routes[o.delivery_date]; return r && r.points ? r.points[o.id] || null : null; };
function renderDeliveryModal(m) {
  const o = byId(m.id);
  const pt = routePoint(o);
  const dist = m.pos && pt ? Math.round(metres(m.pos, pt)) : null;
  const block = m.pos === undefined ? null : deliveryBlock({ admin: isAdmin(), pos: m.pos, point: pt });
  return '<h3 id="m-title">מסירה · ' + esc(oName(o)) + ' <span class="onum num">' + (o.kind === "private" ? "#" : "") + esc(o.number) + "</span></h3>" +
    '<p class="stamp num">' + (m.pos === undefined ? "מאתר מיקום…" : !m.pos ? "אין גישה למיקום" + (isAdmin() ? " (מנהל יכול לסמן בכל זאת)" : "") : dist == null ? "המיקום נמצא" : "במרחק " + dist + " מ׳ מהכתובת") + "</p>" +
    (block ? '<div class="msg bad">' + esc(block) + "</div>" : "") +
    '<p class="muted">הכול כאן רשות. התמונה והחתימה נשמרות 5 ימים.</p>' +
    '<div class="field"><label for="d-recv">שם המקבל</label><input id="d-recv" value="' + esc(m.receiver || "") + '" autocomplete="off"></div>' +
    '<div class="field"><label>חתימה</label><canvas id="sig" class="sig" aria-label="שטח חתימה"></canvas><button class="linkbtn" data-act="sig-clear">ניקוי חתימה</button></div>' +
    '<div class="field"><label class="btn small photo" for="d-photo">' + (m.photo ? "החלפת תמונה" : "צילום החבילה") + '</label><input type="file" id="d-photo" accept="image/*" capture="environment" hidden>' +
    (m.photoUrl ? '<img class="proofimg" src="' + esc(m.photoUrl) + '" alt="תמונת החבילה">' : "") + "</div>" +
    (m.err ? '<div class="msg bad">' + esc(m.err) + "</div>" : "") +
    '<div class="mact"><button class="btn sea" data-act="m-deliver" ' + (ui.busy || block ? "disabled" : "") + ">" + (ui.busy ? "שומר…" : "אישור מסירה") + '</button><button class="btn" data-act="m-close">ביטול</button></div>';
}
function dataUrlBlob(u) { const [h, b] = u.split(","); const bin = atob(b); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: h.slice(5, h.indexOf(";")) }); }
/** Photos are made smaller (longest side 1280 px, JPEG) before upload. */
async function shrink(file) {
  try {
    const img = await createImageBitmap(file);
    const k = Math.min(1, 1280 / Math.max(img.width, img.height));
    const cv = document.createElement("canvas"); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
    cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
    return await new Promise((res) => cv.toBlob((b) => res(b || file), "image/jpeg", 0.8));
  } catch { return file; }
}
async function submitDelivery() {
  const m = ui.modal; if (!m || m.type !== "deliver" || ui.busy) return;
  m.receiver = gv("d-recv"); m.err = null;
  const o = byId(m.id);
  ui.busy = true; render();
  try {
    const pos = m.pos === undefined ? await m.posPromise : m.pos;
    const block = deliveryBlock({ admin: isAdmin(), pos, point: routePoint(o) });
    if (block) throw new Error(block);
    const stamp = Date.now();
    let sig = null, photo = null;
    if (m.sig) { sig = o.id + "/signature-" + stamp + ".png"; await B.upload(sig, dataUrlBlob(m.sig), "image/png"); }
    if (m.photo) { photo = o.id + "/photo-" + stamp + ".jpg"; await B.upload(photo, await shrink(m.photo), "image/jpeg"); }
    await B.rpc("mark_delivered", { p_order: o.id, p_lat: pos ? pos.lat : null, p_lng: pos ? pos.lng : null, p_accuracy: pos ? pos.accuracy : null,
      p_receiver: m.receiver || null, p_signature: sig, p_photo: photo });
    ui.modal = null; toast("נמסר ✓ · " + oName(o));
    await reload();
    ui.busy = false;
    await routeProgress(o.delivery_date);
    return;
  } catch (e) { m.err = e.message; }
  ui.busy = false; render();
}
async function openProof(id) {
  const m = { type: "proof", id, urls: {} };
  ui.modal = m; render();
  const d = delivered(id);
  for (const k of ["signature_path", "photo_path"]) if (d && d[k]) { try { m.urls[k] = await B.fileUrl(d[k]); } catch { m.urls[k] = null; } }
  if (ui.modal === m) render();
}
/** An order from the live list or from a loaded history list (past days). */
function findOrder(id) {
  return byId(id) || Object.values(ui.hist || {}).flatMap((st) => st.orders || []).find((o) => o.id === id) || null;
}
function renderProofModal(m) {
  const o = findOrder(m.id) || {}, d = delivered(m.id);
  if (!d) return '<h3 id="m-title">אין מסירה</h3><div class="mact"><button class="btn" data-act="m-close">סגירה</button></div>';
  const kept = Date.parse(d.files_until) > Date.now();
  return '<h3 id="m-title">פרטי מסירה · ' + esc(o.number ? oName(o) : "") + "</h3>" +
    '<p class="num">' + esc(new Intl.DateTimeFormat("he-IL", { timeZone: TZ, dateStyle: "short", timeStyle: "short" }).format(new Date(d.delivered_at))) + " · " + (d.actor === "admin" ? "מנהל" : "עובד") +
    (d.distance_m != null ? " · " + d.distance_m + " מ׳ מהכתובת" : d.lat == null ? " · בלי מיקום" : "") + "</p>" +
    (d.receiver_name ? "<p>מקבל: <b>" + esc(d.receiver_name) + "</b></p>" : "") +
    (d.lat != null ? '<p><a href="https://www.google.com/maps?q=' + d.lat + "," + d.lng + '" target="_blank" rel="noopener">המיקום במפה</a></p>' : "") +
    (d.signature_path ? (m.urls.signature_path ? '<img class="proofimg sigimg" src="' + esc(m.urls.signature_path) + '" alt="חתימה">' : '<p class="muted">טוען חתימה…</p>') : "") +
    (d.photo_path ? (m.urls.photo_path ? '<img class="proofimg" src="' + esc(m.urls.photo_path) + '" alt="תמונת החבילה">' : '<p class="muted">טוען תמונה…</p>') : "") +
    (!d.signature_path && !d.photo_path ? '<p class="muted">' + (kept ? "לא צורפו חתימה או תמונה." : "החתימה והתמונה נמחקו אחרי 5 ימים.") + "</p>" : "") +
    (m.err ? '<div class="msg bad">' + esc(m.err) + "</div>" : "") +
    '<div class="mact"><button class="btn sea" data-act="m-proof-pdf" ' + (m.making ? "disabled" : "") + ">" + (m.making ? "מכין PDF…" : "שיתוף") + '</button><button class="btn danger" data-act="m-undeliver">ביטול סימון מסירה</button><button class="btn" data-act="m-close">סגירה</button></div>';
}
/* ---------- delivery certificate (PDF) ---------- */
// One document with everything recorded for a delivery: the order, the time stamped by the server, the phone's
// location and distance from the address, the receiver's name, signature and photo, and SHA-256 fingerprints
// of the files and of the record, so a later copy can be checked against the originals.
const fullTime = (t) => new Intl.DateTimeFormat("he-IL", { timeZone: TZ, dateStyle: "full", timeStyle: "medium" }).format(new Date(t));
async function proofPdf(id) {
  const o = findOrder(id), d = delivered(id);
  if (!o || !d) throw new Error("פרטי ההזמנה לא נמצאו. פתחו את ההזמנה ונסו שוב.");
  const c = o.kind === "business" ? client(o.client_id) : null;
  const files = {};
  for (const [k, label] of [["signature_path", "חתימה"], ["photo_path", "תמונת החבילה"]]) {
    if (!d[k]) continue;
    const res = await fetch(await B.fileUrl(d[k]));
    if (!res.ok) throw new Error("לא הצלחתי לטעון את " + label);
    const blob = await res.blob();
    files[k] = { blob, label, hash: await sha256Hex(await blob.arrayBuffer()), name: d[k].split("/").pop() };
  }
  const record = await sha256Hex(canonicalJson(d));
  const route = ui.routes[o.delivery_date], point = route && route.points ? route.points[o.id] : null;
  const its = (o.order_items || []).filter((i) => !i.removed_at).sort((a, b) => a.position - b.position);
  const made = new Date();
  // ---- draw A4 pages (150 dpi) ----
  const W = 1240, H = 1754, M = 96, font = getComputedStyle(document.body).fontFamily || "sans-serif";
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  const pages = [];
  let cv, ctx, y;
  const page = () => { cv = document.createElement("canvas"); cv.width = W; cv.height = H; ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); ctx.direction = "rtl"; ctx.textAlign = "right"; y = M; pages.push(cv); };
  const fontOf = (size, w) => w + " " + size + "px " + font;
  const lines = (t, width) => { const out = []; for (const para of String(t).split("\n")) { let cur = ""; for (const w of para.split(" ")) { const nx = cur ? cur + " " + w : w; if (ctx.measureText(nx).width > width && cur) { out.push(cur); cur = w; } else cur = nx; } out.push(cur); } return out; };
  const room = (h) => { if (y + h > H - M - 40) page(); };
  const text = (t, size = 24, weight = 400, color = "#111", ltr = false) => {
    ctx.font = fontOf(size, weight); ctx.fillStyle = color;
    for (const ln of lines(t, W - 2 * M)) { room(size * 1.5); if (ltr) { ctx.direction = "ltr"; ctx.textAlign = "right"; } ctx.fillText(ln, W - M, y + size); ctx.direction = "rtl"; y += size * 1.5; }
  };
  const row = (label, value, ltr = false) => {
    ctx.font = fontOf(24, 700); const lw = ctx.measureText(label + ": ").width;
    room(36); ctx.fillStyle = "#555"; ctx.fillText(label + ":", W - M, y + 24);
    ctx.font = fontOf(24, 400); ctx.fillStyle = "#111";
    const ls = lines(value, W - 2 * M - lw - 10);
    ls.forEach((ln, i) => { if (i) room(36); if (ltr) { ctx.direction = "ltr"; ctx.textAlign = "right"; } ctx.fillText(ln, W - M - lw - 10, y + 24); ctx.direction = "rtl"; ctx.textAlign = "right"; y += 36; });
  };
  /** A label, then a long code (fingerprint, id) on its own line in a fixed-width font. */
  const code = (label, value) => {
    room(70); ctx.font = fontOf(22, 700); ctx.fillStyle = "#555"; ctx.fillText(label + ":", W - M, y + 22); y += 32;
    ctx.font = "400 21px ui-monospace, Menlo, Consolas, monospace"; ctx.fillStyle = "#111"; ctx.direction = "ltr"; ctx.textAlign = "right";
    ctx.fillText(value, W - M, y + 21); ctx.direction = "rtl"; y += 38;
  };
  const rule = () => { room(24); ctx.fillStyle = "#ccc"; ctx.fillRect(M, y + 10, W - 2 * M, 2); y += 28; };
  const heading = (t) => { room(70); y += 12; text(t, 30, 700, "#0F2A33"); };
  const image = async (blob, maxH) => {
    const bm = await createImageBitmap(blob);
    const k = Math.min((W - 2 * M) / bm.width, maxH / bm.height, 1.6), w = bm.width * k, h = bm.height * k;
    room(h + 20);
    ctx.strokeStyle = "#ccc"; ctx.lineWidth = 2; ctx.strokeRect(W - M - w - 1, y - 1, w + 2, h + 2);
    ctx.drawImage(bm, W - M - w, y, w, h); y += h + 20;
  };
  page();
  text("אישור מסירה", 44, 700, "#0F2A33");
  text(setting("shop_name", "בסטה דגים") + " · " + setting("shop_address", "מקווה ישראל 22, תל אביב"), 24, 400, "#555");
  rule();
  heading("ההזמנה");
  row("מספר הזמנה", (o.kind === "private" ? "#" : "") + o.number);
  if (c) { row("לקוח", c.business_name + (c.legal_name ? " · " + c.legal_name : "") + (c.company_number ? " · ח.פ. " + c.company_number : "")); if (c.phone) row("טלפון", c.phone, true); }
  else { row("לקוח", o.customer_name || ""); if (o.phone) row("טלפון", o.phone, true); }
  row("כתובת מסירה", fullAddr(dAddr(o)));
  row("יום מסירה מתוכנן", dayParts(o.delivery_date).base);
  if (its.length) row("פריטים", its.map((it) => it.name + " " + (it.confirmed ? amtText(it, it.final_amount) : amtText(it, orderedAmount(it) || 0))).join(" · "));
  heading("המסירה");
  row("שעת המסירה", fullTime(d.delivered_at));
  row("שעון השרת (UTC)", new Date(d.delivered_at).toISOString(), true);
  row("סומן על ידי", (d.actor === "admin" ? "מנהל" : "עובד") + " באפליקציית BastaPack");
  if (d.receiver_name) row("שם המקבל", d.receiver_name);
  if (d.lat != null) {
    row("מיקום הטלפון", d.lat.toFixed(6) + ", " + d.lng.toFixed(6) + (d.accuracy_m != null ? " (±" + d.accuracy_m + " m)" : ""), true);
    if (d.distance_m != null) row("מרחק מהכתובת", d.distance_m + " מ׳");
    row("במפה", "https://www.google.com/maps?q=" + d.lat.toFixed(6) + "," + d.lng.toFixed(6), true);
  } else row("מיקום הטלפון", "לא נמסר (סימון של מנהל בלי גישה למיקום)");
  if (point) row("מיקום הכתובת במפה", point.lat.toFixed(6) + ", " + point.lng.toFixed(6), true);
  if (files.signature_path) { heading("חתימת המקבל"); await image(files.signature_path.blob, 260); }
  if (files.photo_path) { heading("תמונת החבילה במסירה"); await image(files.photo_path.blob, 820); }
  heading("אימות");
  text("שעת המסירה נרשמה בשרת ברגע הסימון. המיקום נמדד בטלפון של המוסר באותו רגע. התמונה והחתימה נשמרו בשרת כפי שצולמו, " +
    "וטביעות האצבע (SHA-256) שלהן ושל רשומת המסירה מופיעות כאן: כל שינוי בקובץ או ברשומה ייתן טביעה אחרת.", 22, 400, "#333");
  y += 6;
  code("מזהה הזמנה", o.id);
  for (const f of Object.values(files)) code("SHA-256 · " + f.label + " (" + f.name + ")", f.hash);
  code("SHA-256 · רשומת המסירה", record);
  row("המסמך הופק", fullTime(made));
  // footers
  pages.forEach((p, i) => { const g = p.getContext("2d"); g.direction = "rtl"; g.textAlign = "right"; g.font = fontOf(18, 400); g.fillStyle = "#777";
    g.fillText("BastaPack · אישור מסירה " + (o.kind === "private" ? "#" : "") + o.number + " · עמוד " + (i + 1) + " מתוך " + pages.length, W - M, H - M / 2); });
  const jpegs = await Promise.all(pages.map((p) => new Promise((res) => p.toBlob((b) => res(b), "image/jpeg", 0.92))));
  const bytes = imagesToPdf(await Promise.all(jpegs.map(async (b) => ({ jpeg: new Uint8Array(await b.arrayBuffer()), width: W, height: H }))),
    { title: "אישור מסירה " + o.number, subject: oName(o) + " · " + fullTime(d.delivered_at), created: made });
  return new File([bytes], "delivery-" + String(o.number).replace(/[^\w-]/g, "") + ".pdf", { type: "application/pdf" });
}
/* ---------- רשימת משלוחים (PDF in the owner's paper format, web/lib/dlist.js) ---------- */
async function dlistPdf(day) {
  const stops = deliverStops(day);
  const rows = dlistRows(stops, (o) => { const c = o.kind === "business" ? client(o.client_id) : null; return { name: oName(o), phone: c ? c.phone || o.phone : o.phone, address: dAddr(o) }; });
  const W = 1240, H = 1754, M = 70, TW = W - 2 * M, TITLE = 64, HEAD = 50, ROW = 46, font = getComputedStyle(document.body).fontFamily || "sans-serif";
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  const perPage = Math.floor((H - 2 * M - TITLE - HEAD) / ROW);
  const pages = [];
  for (let start = 0; start < rows.length; start += perPage) {
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
    const g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, W, H); g.strokeStyle = "#000"; g.fillStyle = "#000"; g.lineWidth = 2;
    // column edges, right to left
    const xs = [W - M]; for (const [, , w] of DLIST_COLS) xs.push(xs[xs.length - 1] - w * TW);
    const cell = (text, i, y, h, { bold = false, ltr = false, center = false, under = false } = {}) => {
      if (!text) return;
      const right = xs[i] - 8, width = xs[i] - xs[i + 1] - 16;
      let size = 24; g.font = (bold ? "700 " : "400 ") + size + "px " + font;
      while (g.measureText(text).width > width && size > 15) { size--; g.font = (bold ? "700 " : "400 ") + size + "px " + font; }
      let t = text; while (g.measureText(t).width > width && t.length > 1) t = t.slice(0, -2) + "…";
      g.direction = ltr ? "ltr" : "rtl"; g.textAlign = center ? "center" : "right";
      const x = center ? (xs[i] + xs[i + 1]) / 2 : right, ty = y + h / 2 + size * 0.36;
      g.fillText(t, x, ty);
      if (under) { const tw = g.measureText(t).width, x0 = center ? x - tw / 2 : x - tw; g.fillRect(x0, ty + 4, tw, 2); }
    };
    let y = M;
    g.strokeRect(M, y, TW, TITLE);
    g.font = "700 30px " + font; g.direction = "rtl"; g.textAlign = "center"; g.fillText("רשימת משלוחים", W / 2, y + TITLE / 2 + 11);
    y += TITLE;
    g.strokeRect(M, y, TW, HEAD);
    DLIST_COLS.forEach(([, label], i) => cell(label, i, y, HEAD, { bold: true, center: true, under: true }));
    const top = y; y += HEAD;
    for (const r of rows.slice(start, start + perPage)) {
      g.strokeRect(M, y, TW, ROW);
      DLIST_COLS.forEach(([k], i) => cell(r[k], i, y, ROW, { ltr: k === "phone" || k === "num" || k === "date", center: k === "n" || k === "date" }));
      y += ROW;
    }
    for (const x of xs.slice(1, -1)) g.fillRect(x - 1, top, 2, y - top);
    g.direction = "rtl"; g.textAlign = "right"; g.font = "400 18px " + font; g.fillStyle = "#666";
    g.fillText(setting("shop_name", "בסטה דגים") + " · " + dayLabel(day) + (rows.length > perPage ? " · עמוד " + (pages.length + 1) : ""), W - M, H - M / 2);
    pages.push(cv);
  }
  const jpegs = await Promise.all(pages.map((p) => new Promise((res) => p.toBlob((b) => res(b), "image/jpeg", 0.92))));
  const bytes = imagesToPdf(await Promise.all(jpegs.map(async (b) => ({ jpeg: new Uint8Array(await b.arrayBuffer()), width: W, height: H }))), { title: "רשימת משלוחים " + day, created: new Date() });
  return new File([bytes], "deliveries-" + day + ".pdf", { type: "application/pdf" });
}
async function shareOrDownload(file) {
  ui.lastPdf = file; // kept for the tests
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return; }
    catch (e) { if (e && e.name === "AbortError") return; }
  }
  const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
async function exportDlist(day) {
  if (ui.dlistBusy) return;
  ui.dlistBusy = true; render();
  try { await shareOrDownload(await dlistPdf(day)); } catch (e) { toast(e.message || "יצירת ה-PDF נכשלה"); }
  ui.dlistBusy = false; render();
}
/** Opens the phone's share sheet (WhatsApp, mail…) with the PDF, or downloads it where sharing files is not possible. */
async function shareProof(m) {
  if (!m || m.making) return;
  m.making = true; m.err = null; render();
  try {
    const file = await proofPdf(m.id);
    ui.lastPdf = file; // kept for the tests and for a second share
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: file.name }); }
      catch (e) { if (e && e.name !== "AbortError") throw e; }
    } else {
      const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
  } catch (e) { m.err = e.message || "יצירת ה-PDF נכשלה"; }
  m.making = false; if (ui.modal === m) render();
}

/** Signature pad: draws with finger or mouse; kept as an image so a re-render does not wipe it. */
function setupSignature() {
  const m = ui.modal, cv = document.getElementById("sig");
  if (!m || m.type !== "deliver" || !cv) return;
  const ratio = window.devicePixelRatio || 1, w = cv.clientWidth || 300, hgt = cv.clientHeight || 150;
  cv.width = Math.round(w * ratio); cv.height = Math.round(hgt * ratio);
  const ctx = cv.getContext("2d");
  ctx.scale(ratio, ratio); ctx.lineWidth = 2.2; ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.strokeStyle = getComputedStyle(cv).color || "#000";
  if (m.sig) { const img = new Image(); img.onload = () => ctx.drawImage(img, 0, 0, w, hgt); img.src = m.sig; }
  let last = null;
  const at = (e) => { const b = cv.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  cv.onpointerdown = (e) => { e.preventDefault(); cv.setPointerCapture?.(e.pointerId); last = at(e); ctx.beginPath(); ctx.arc(last.x, last.y, 1, 0, 7); ctx.fill(); };
  cv.onpointermove = (e) => { if (!last) return; e.preventDefault(); const p = at(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; };
  cv.onpointerup = cv.onpointercancel = () => { if (!last) return; last = null; m.sig = cv.toDataURL("image/png"); m.receiver = gv("d-recv"); };
}

/* ---------- dragging stops (admin) ---------- */
let drag = null;
document.addEventListener("pointerdown", (e) => {
  const h = e.target.closest("[data-drag]"); if (!h || ui.busy || ui.routeBusy) return;
  const el = h.closest(".stop"), list = el.parentElement;
  e.preventDefault();
  drag = { el, list, day: h.dataset.day, pid: e.pointerId };
  h.setPointerCapture?.(e.pointerId);
  list.classList.add("dragging"); el.classList.add("lifted");
  list.querySelectorAll(".leg").forEach((x) => x.remove()); // drive times no longer match while moving
});
document.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.pid) return;
  e.preventDefault();
  const others = [...drag.list.querySelectorAll(".stop[data-sid]")].filter((x) => x !== drag.el);
  const before = others.find((x) => { const b = x.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
  if (before) { if (drag.el.nextElementSibling !== before) drag.list.insertBefore(drag.el, before); }
  else if (others.length && others[others.length - 1].nextElementSibling !== drag.el) others[others.length - 1].after(drag.el);
  if (e.clientY < 80) window.scrollBy(0, -14); else if (e.clientY > window.innerHeight - 80) window.scrollBy(0, 14);
}, { passive: false });
function endDrag(e) {
  if (!drag || e.pointerId !== drag.pid) return;
  const { list, day } = drag; drag = null;
  const ids = [...list.querySelectorAll(".stop[data-sid]")].map((x) => x.dataset.sid);
  const r = ui.routes[day];
  if (!r || ids.join() === deliverStops(day).map((o) => o.id).join()) { render(); return; }
  r.stop_ids = ids.concat(r.stop_ids.filter((id) => !ids.includes(id))); r.legs = []; r.remaining = null; r.optimized = false;
  render();
  routeCall(day, { action: "reorder", order: ids }, "הסדר נשמר");
}
document.addEventListener("pointerup", endDrag);
document.addEventListener("pointercancel", endDrag);

function diffOrders() { return live().filter((o) => o.kind === "private" && isPacked(o) && orderDiff(o) !== 0).sort((a, b) => (a.delivery_date < b.delivery_date ? -1 : 1)); }
function renderDiffs() {
  const os = diffOrders();
  const sum = round2(os.reduce((s, o) => s + orderDiff(o), 0));
  let h = '<div class="panel"><h2>הפרשי מחיר בהזמנות פרטיות</h2><p>חיובי = הלקוח צריך להשלים תשלום. שלילי = זיכוי ללקוח. דמי משלוח לא נכללים.</p>' +
    '<div class="toolbar" style="margin:0"><span class="total num">סה״כ נטו: <b>' + nis(sum) + '</b></span><span class="grow"></span><button class="btn small sea" data-act="diffcsv" ' + (os.length ? "" : "disabled") + ">ייצוא CSV</button></div>";
  if (!os.length) return h + '<div class="empty">אין עדיין הפרשים. הם יופיעו כאן אחרי אריזת הזמנות שמשקלן הסופי שונה מההזמנה.</div></div>';
  h += '<div class="tscroll"><table class="t"><thead><tr><th>הזמנה</th><th>יום</th><th>לקוח</th><th>טלפון</th><th>פירוט</th><th>הפרש</th></tr></thead><tbody>';
  for (const o of os) {
    const lines = o.order_items.filter((it) => Math.abs(itemDiff(o, it)) >= 0.01).map((it) => it.name + ": " + (it.removed_at ? "הוסר" : (it.added_during_packing ? "נוסף " : amtText(it, orderedAmount(it)) + " → ") + amtText(it, it.final_amount)));
    const d = orderDiff(o);
    h += '<tr><td class="num">#' + esc(o.number) + '</td><td class="num">' + esc(dayParts(o.delivery_date).base) + "</td><td>" + esc(o.customer_name) + '</td><td class="num" dir="ltr">' + esc(o.phone) + '</td><td style="font-size:13px;color:var(--muted)">' + lines.map(esc).join("<br>") + '</td><td class="num" style="font-weight:700;color:' + (d > 0 ? "var(--danger)" : "var(--ok)") + '">' + (d > 0 ? "+" : "") + nis(d) + "</td></tr>";
  }
  return h + "</tbody></table></div></div>";
}

function renderTrash() {
  const os = D.orders.filter((o) => o.deleted_at).sort((a, b) => (b.deleted_at > a.deleted_at ? 1 : -1));
  let h = '<div class="panel"><h2>נמחקו לאחרונה</h2><p>הזמנות שנמחקו נשמרות ' + KEEP_DELETED_DAYS + " ימים ואפשר לשחזר אותן. אחר כך הן נמחקות לצמיתות.</p>";
  if (!os.length) return h + '<div class="empty">אין הזמנות שנמחקו</div></div>';
  h += '<div class="tscroll"><table class="t"><thead><tr><th>הזמנה</th><th>לקוח</th><th>יום</th><th>נמחקה</th><th></th></tr></thead><tbody>';
  for (const o of os) {
    const hours = Math.max(0, Math.ceil((new Date(o.deleted_at).getTime() + KEEP_DELETED_DAYS * 864e5 - Date.now()) / 36e5));
    const left = hours > 24 ? "נותרו " + Math.ceil(hours / 24) + " ימים" : hours > 1 ? "נותרו " + hours + " שעות" : "נמחקת הלילה";
    h += '<tr><td class="num">' + esc(o.kind === "private" ? "#" + o.number : o.number) + (o.status === "fired" ? ' <span class="chip sea">הופקה</span>' : "") + "</td><td>" + esc(oName(o)) + '</td><td class="num">' + esc(dayParts(o.delivery_date).base) + '</td><td class="num">' + left + '</td><td><button class="btn small" data-act="restore:' + o.id + '">שחזור</button></td></tr>';
  }
  return h + "</tbody></table></div></div>";
}

function renderReview() {
  const rs = D.review || [];
  let h = '<div class="panel"><h2>מיילים לבדיקה</h2><p>הזמנות מהאתר שהאפליקציה לא קלטה אוטומטית. בדקו את המייל, צרו הזמנה ידנית אם צריך, וסמנו כטופל.</p>';
  if (!rs.length) return h + '<div class="empty">אין מיילים לבדיקה</div></div>';
  const f = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  h += '<div class="list">';
  for (const r of rs) {
    const p = r.parsed;
    h += '<div class="panel" style="gap:8px"><div class="l1"><b>' + esc(r.subject || "מייל") + '</b></div><div class="stamp num">התקבל ' + (r.received_at ? esc(f.format(new Date(r.received_at))) : "") + "</div>" +
      '<div class="msg bad">' + esc(r.problem || "") + "</div>";
    if (p) h += '<div class="imeta num">' + esc([p.customer_name, p.phone, p.delivery_date && dayLabel(p.delivery_date), p.pickup ? "איסוף עצמי" : fullAddr(p.address)].filter(Boolean).join(" · ")) + "</div>" +
      '<div class="imeta">' + (p.items || []).map((i) => esc(i.name + " ×" + i.count + (i.kg ? " (" + i.kg + " ק״ג)" : ""))).join("<br>") + "</div>";
    h += '<div class="obar"><a class="btn small" href="https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(r.gmail_id) + '" target="_blank" rel="noopener">פתיחה בג׳ימייל</a>' +
      (p ? '<button class="btn small sea" data-act="review-create:' + r.id + '">יצירת הזמנה ידנית</button>' : "") +
      '<span class="grow"></span><button class="btn small" data-act="review-done:' + r.id + '">סומן כטופל</button></div></div>';
  }
  return h + "</div></div>";
}
function openFormFromEmail(rid) {
  const r = (D.review || []).find((x) => x.id === rid); const p = r && r.parsed; if (!p) return;
  const byName = Object.fromEntries(catalog("private").map((x) => [x.name, x]));
  const d = p.delivery_date && p.delivery_date >= TODAY() ? p.delivery_date : nextDeliveryDay(TODAY(), { inclusive: true, holidays: holidays() });
  ui.modal = { type: "form", kind: "private", id: null, wide: true,
    values: { customer_name: p.customer_name, phone: p.phone, pickup: !!p.pickup, delivery_date: d, time_window: p.time_window, ...(p.address || {}) },
    rows: (p.items || []).map((i) => { const pr = byName[i.name]; return { p: pr ? pr.id : "", a: pr && pr.unit === "kg" ? i.kg : i.count }; }).concat(p.items && p.items.length ? [] : [{}]) };
  render();
}

const ACTIONS = { unit_changed: "שינוי יחידה (ק״ג/יח׳)", delivered: "סימן כנמסרה", undelivered: "ביטל סימון מסירה", email_imported: "נקלטה ממייל", email_updated: "עודכנה ממייל", packed: "סימן כארוזה", unpacked: "ביטל אריזה", weight_changed: "שינה משקל", item_added: "הוסיף פריט", item_removed: "הסיר פריט", pickup_on: "סימן איסוף עצמי", picked_up: "סימן נאסף (בדרך)", unpicked: "ביטל סימון נאסף", rescheduled: "שינה את המשלוח", eta_message: "נשלחה ללקוח הודעה שההזמנה בדרך", pickup_off: "ביטל איסוף עצמי", deleted: "מחק", reopened: "פתח לעריכה אחרי הפקה", restored: "שחזר", edited: "ערך פרטים", created: "יצר הזמנה", fired: "הפיק במורנינג" };
const ACTORS = { employee: "עובד", admin: "מנהל", whatsapp: "וואטסאפ", system: "מערכת" };
function renderLog() {
  let h = '<div class="panel"><h2>יומן פעולות</h2><p>בשלב זה יש כניסה משותפת לעובדים, לכן היומן מציין "עובד" או "מנהל".</p>';
  if (!ui.log) { loadLog(); return h + '<div class="loading">טוען…</div></div>'; }
  if (!ui.log.length) return h + '<div class="empty">אין עדיין פעולות</div></div>';
  h += '<div class="tscroll"><table class="t"><thead><tr><th>זמן</th><th>מי</th><th>פעולה</th><th>הזמנה</th></tr></thead><tbody>';
  const f = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  for (const e of ui.log) {
    let what = ACTIONS[e.action] || e.action;
    if (e.details && e.details.item) what += " · " + e.details.item + (e.details.from != null ? " " + fmt(Number(e.details.from)) + " → " + fmt(Number(e.details.to)) : "");
    h += '<tr><td class="num">' + esc(f.format(new Date(e.at))) + "</td><td>" + esc(ACTORS[e.actor] || e.actor) + "</td><td>" + esc(what) + '</td><td class="num">' + esc(e.order_number || "") + "</td></tr>";
  }
  return h + "</tbody></table></div></div>";
}
async function loadLog() { try { ui.log = await B.loadLog(); } catch (e) { ui.log = []; toast(e.message); } render(); }

/** " · מוצרים: עודכן 23/11 14:00" from the sync result the morning function saves in settings. */
function syncStamp(key, label) {
  const v = setting(key, null); if (!v || !v.at) return "";
  const t = new Intl.DateTimeFormat("he-IL", { timeZone: TZ, day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(v.at));
  return " " + label + ": עודכן " + esc(t) + (v.added ? " (" + v.added + " חדשים)" : "") + ".";
}
function renderSettings() {
  const prods = D.products.slice().sort((a, b) => a.name.localeCompare(b.name, "he"));
  let h = '<div class="setgrid">';
  // holidays
  h += '<div class="panel"><h2>חגים וימי סגירה</h2><p>בימים האלה אין משלוחים ואין איסוף.</p><div class="rowform"><div class="field"><label for="hol-d">תאריך</label><input id="hol-d" type="date"></div><div class="field"><label for="hol-n">הערה</label><input id="hol-n" placeholder="למשל: יום כיפור"></div><button class="btn small sea" data-act="hol-add">הוספה</button></div>';
  h += D.holidays.length ? '<div class="tscroll"><table class="t"><tbody>' + D.holidays.map((x) => '<tr><td class="num">' + esc(dayParts(x.day).base) + " " + esc(x.day.slice(0, 4)) + "</td><td>" + esc(x.note) + '</td><td><button class="linkbtn danger" data-act="hol-del:' + x.day + '">הסרה</button></td></tr>').join("") + "</tbody></table></div>" : '<p class="muted">אין ימי סגירה מתוכננים.</p>';
  h += "</div>";
  // route end
  const re = setting("route_end", "shop");
  h += '<div class="panel"><h2>סוף מסלול המשלוחים</h2><div class="seg" role="group"><button data-act="route:shop" aria-pressed="' + (re === "shop") + '">חזרה לחנות</button><button data-act="route:last_stop" aria-pressed="' + (re === "last_stop") + '">בעצירה האחרונה</button><button data-act="route:custom" aria-pressed="' + (re === "custom") + '">כתובת אחרת</button></div>' +
    (re === "custom" ? '<div class="rowform"><div class="field"><label for="end-addr">כתובת סיום (רחוב, מספר, עיר)</label><input id="end-addr" value="' + esc(setting("route_end_address", "")) + '" placeholder="למשל: הרצל 10, ראשון לציון"></div><button class="btn small sea" data-act="end-addr-save">שמירה</button></div>' +
      (setting("route_end_address", "") ? "" : '<div class="msg bad">הזינו כתובת ושמרו, אחרת לא ניתן לחשב מסלול.</div>') : "") +
    '<h2>מרכז תל אביב קודם</h2><p>הסידור האוטומטי מתחיל בכל העצירות שקרובות לחנות, ורק אחר כך יוצא לעצירות הרחוקות.</p>' +
    '<div class="rowform"><div class="field"><label for="center-km">מרכז = עד כמה ק״מ מהחנות</label><input id="center-km" inputmode="decimal" dir="ltr" value="' + esc(setting("route_center_km", "4")) + '"></div><button class="btn small sea" data-act="center-km-save">שמירה</button></div>' +
    '<p class="muted">4 ק״מ מכסה בערך מיפו ועד הירקון. השינוי חל על המסלול הבא שמחשבים.</p></div>';
  // clients
  h += '<div class="panel"><h2>מורנינג</h2><p>לקוחות עסקיים ומוצרים עסקיים מגיעים ממורנינג. הסנכרון מוסיף חדשים ומעדכן קיימים. שמות העסקים שערכתם כאן נשמרים.</p>' +
    '<div class="rowform"><button class="btn small sea" data-act="morning-sync">סנכרון לקוחות ממורנינג</button><button class="btn small sea" data-act="morning-items">סנכרון מוצרים ממורנינג</button><button class="btn small" data-act="morning-test">בדיקת חיבור</button></div>' +
    '<p class="muted">הסנכרון רץ גם לבד: מוצרים כל שעה (05:00–20:00), לקוחות פעמיים ביום.' + syncStamp("morning_items_synced", "מוצרים") + syncStamp("morning_clients_synced", "לקוחות") + "</p></div>";
  const prepSplit = setting("prep_split", true) !== false;
  h += '<div class="panel" id="prep-set"><h2>הכנה</h2><p>במסך ההכנה: כמויות לכל מוצר, מופרד לפרטי ועסקי או הכול ביחד. מוצר עם אותו שם בשני החלקים מתאחד לשורה אחת.</p>' +
    '<div class="seg" role="group" aria-label="תצוגת הכנה"><button data-act="prep-split:1" aria-pressed="' + prepSplit + '">פרטי ועסקי בנפרד</button><button data-act="prep-split:0" aria-pressed="' + !prepSplit + '">הכול ביחד</button></div></div>';
  // "your order is on the way" WhatsApp message to private customers (migration 0026)
  const tpl = setting("eta_template", null), etaOn = setting("eta_notify", false) === true;
  const tplState = !tpl ? "עוד לא נשלח לאישור של Meta" : tpl.status === "APPROVED" ? "✓ מאושר על ידי Meta" : tpl.status === "REJECTED" ? "נדחה על ידי Meta" + (tpl.reason ? " (" + tpl.reason + ")" : "") : "ממתין לאישור של Meta (" + tpl.status + ")";
  h += '<div class="panel" id="eta-msg"><h2>הודעת "ההזמנה בדרך" ללקוחות פרטיים ' + (etaOn ? '<span class="chip ok">פועלת</span>' : '<span class="chip">כבויה</span>') + "</h2>" +
    "<p>כשהנהג בדרך והזמנה של לקוח פרטי נמצאת 3 שעות או פחות ממנו (לפי המסירה האחרונה, תנועה בזמן אמת ו-3.5 דק׳ לכל עצירה), הלקוח מקבל הודעת WhatsApp אחת.</p>" +
    '<p class="muted">"' + esc((tpl && tpl.text) || "שלום {{1}}, ההזמנה שלך מבסטה דגים יצאה לדרך ותגיע אליך בשלוש השעות הקרובות 🐟") + '" · ' + esc(tplState) + "</p>" +
    '<div class="msg info">עד ש-Meta מאמתת את העסק, המספר של אמילי יכול לשלוח רק למספרי ניסיון. כדאי להפעיל אחרי האימות.</div>' +
    '<div class="rowform"><button class="btn small ' + (etaOn ? "" : "sea") + '" data-act="eta-toggle">' + (etaOn ? "כיבוי" : "הפעלה") + "</button>" +
    '<button class="btn small" data-act="eta-setup">' + (tpl ? "בדיקת אישור מול Meta" : "שליחת הנוסח לאישור Meta") + "</button>" +
    '<button class="btn small" data-act="eta-test" ' + (tpl && tpl.status === "APPROVED" ? "" : "disabled") + ">שליחת ניסיון אליי</button></div></div>";
  const mem = D.memory || [];
  h += '<div class="panel" id="emily-memory"><h2>מה אמילי זוכרת</h2><p>דברים שלימדו את אמילי בוואטסאפ. היא פועלת לפיהם תמיד, עד שאומרים לה לשכוח או מסירים כאן.</p>' +
    (mem.length ? '<div class="tscroll"><table class="t"><tbody>' + mem.map((m) => "<tr><td>" + esc(m.fact) + (m.clients?.business_name ? ' <span class="chip">' + esc(m.clients.business_name) + "</span>" : "") + '</td><td class="num muted">' + esc(String(m.created_at || "").slice(0, 10).split("-").reverse().join("/")) + '</td><td><button class="linkbtn danger" data-act="mem-del:' + m.id + '">הסרה</button></td></tr>').join("") + "</tbody></table></div>"
      : '<p class="muted">עוד לא לימדו אותה כלום. כותבים לה למשל: "תזכרי ש…".</p>') + "</div>";
  const reqs = D.requests || [], openReqs = reqs.filter((r) => r.status === "open"), doneReqs = reqs.filter((r) => r.status !== "open").slice(0, 8);
  const dmy = (t) => esc(String(t || "").slice(0, 10).split("-").reverse().join("/"));
  h += '<div class="panel" id="app-requests"><h2>בקשות לשינוי' + (openReqs.length ? ' <span class="chip warn">' + openReqs.length + " פתוחות</span>" : "") + "</h2>" +
    "<p>שינויים באפליקציה עצמה שביקשו מאמילי בוואטסאפ. הם נכנסים לאפליקציה בפעם הבאה שעובדים עליה עם Claude.</p>" +
    (openReqs.length ? '<div class="tscroll"><table class="t"><tbody>' + openReqs.map((r) => "<tr><td><b>" + esc(r.title) + "</b>" + (r.details && r.details !== r.title ? '<div class="muted">' + esc(r.details) + "</div>" : "") + '</td><td class="num muted">' + dmy(r.created_at) +
      '</td><td><button class="linkbtn" data-act="req-done:' + r.id + '">בוצע</button> · <button class="linkbtn danger" data-act="req-decline:' + r.id + '">ביטול</button></td></tr>').join("") + "</tbody></table></div>"
      : '<p class="muted">אין בקשות פתוחות. כותבים לאמילי למשל: "תוסיפי לאפליקציה…".</p>') +
    (doneReqs.length ? '<details><summary class="muted">טופלו לאחרונה (' + doneReqs.length + ")</summary><ul>" + doneReqs.map((r) => "<li>" + (r.status === "done" ? "✓ " : "✕ ") + esc(r.title) + (r.note ? ' <span class="muted">· ' + esc(r.note) + "</span>" : "") +
      ' <span class="muted num">' + dmy(r.done_at) + '</span> <button class="linkbtn" data-act="req-open:' + r.id + '">פתיחה מחדש</button></li>').join("") + "</ul></details>" : "") + "</div>";
  h += '<div class="panel"><h2>לקוחות עסקיים</h2><p>אפשר גם להוסיף לקוח ידנית. כדי להפיק לו תעודות משלוח הוא צריך להיות קיים גם במורנינג.</p>' +
    '<div class="rowform"><div class="field"><label for="cl-b">שם העסק</label><input id="cl-b"></div><div class="field"><label for="cl-c">איש קשר</label><input id="cl-c"></div><div class="field"><label for="cl-p">טלפון</label><input id="cl-p" dir="ltr"></div></div>' +
    '<div class="rowform"><div class="field"><label for="cl-l">שם החברה</label><input id="cl-l"></div><div class="field"><label for="cl-h">ח.פ.</label><input id="cl-h" dir="ltr"></div><div class="field"><label for="cl-city">עיר</label><input id="cl-city"></div><div class="field"><label for="cl-st">רחוב ומספר</label><input id="cl-st"></div><button class="btn small sea" data-act="client-add">הוספה</button></div>';
  const shown = clientMatches(ui.clientQ);
  h += '<div class="field"><label for="cl-search">חיפוש לקוח (' + D.clients.length.toLocaleString("he-IL") + ' לקוחות)</label><input id="cl-search" data-search="clients" value="' + esc(ui.clientQ || "") + '" placeholder="שם, ח.פ. או טלפון" autocomplete="off"></div>' +
    (!ui.clientQ ? '<p class="muted">' + (shown.length ? "מוצגים לקוחות שיש להם מחירון. חפשו כדי למצוא אחרים." : "חפשו לקוח כדי לראות או לערוך את המחירון שלו.") + "</p>" : !shown.length ? '<p class="muted">לא נמצא לקוח</p>' : "");
  if (shown.length) h += '<div class="tscroll"><table class="t"><thead><tr><th>עסק</th><th>איש קשר</th><th>טלפון</th><th>כתובת</th><th>מחירים</th></tr></thead><tbody>' +
    shown.map((c) => "<tr><td>" + esc(c.business_name) + "</td><td>" + esc(c.contact_name || "") + '</td><td class="num" dir="ltr">' + esc(c.phone || "") + "</td><td>" + esc(fullAddr(c.address)) + '</td><td><button class="btn small" data-act="prices:' + c.id + '">מחירון: ' + (c.price_mode === "regular" ? "רגיל" : c.price_mode === "special" ? "מיוחד (" + Object.keys(D.priceMap[c.id] || {}).length + ")" : "לא נקבע") + "</button></td></tr>").join("") + "</tbody></table></div>";
  h += "</div>";
  // products
  const biz = prods.filter((p) => p.catalog === "business");
  h += '<div class="panel"><h2>מוצרים עסקיים (ממורנינג)</h2><p>הרשימה מגיעה מהפריטים במורנינג ומשמשת רק להזמנות עסקיות. מורנינג לא שומר יחידת מידה, אז בדקו שכל מוצר מסומן נכון: ק״ג או יחידה.</p>' +
    (biz.length ? '<div class="tscroll"><table class="t"><thead><tr><th>מוצר</th><th>מק״ט</th><th>יחידה</th><th>מחיר במורנינג</th><th>ארגז (לאגרה)</th><th></th></tr></thead><tbody>' +
      biz.map((p) => '<tr class="' + (p.active ? "" : "muted") + '"><td>' + esc(p.name) + '</td><td class="num">' + esc(p.sku || "") + '</td><td><div class="seg small" role="group"><button data-act="prod-unit:' + p.id + ':kg" aria-pressed="' + (p.unit === "kg") + '">ק״ג</button><button data-act="prod-unit:' + p.id + ':unit" aria-pressed="' + (p.unit === "unit") + '">יחידה</button></div></td><td class="num">' + (p.list_price != null ? nis(Number(p.list_price)) : "") + "</td><td>" +
        (p.unit === "unit" ? (p.box_units ? '<span class="num">' + p.box_units + " יח׳ = " + Number(p.box_kg) + " ק״ג</span> " : "") + '<button class="linkbtn" data-act="prod-box:' + p.id + '">' + (p.box_units ? "שינוי" : "הגדרה") + "</button>" : "") +
        "</td><td>" + (p.active ? "" : '<span class="chip warn">נמחק במורנינג</span>') + "</td></tr>").join("") + "</tbody></table></div>"
      : '<p class="muted">עדיין לא סונכרנו מוצרים. לחצו "סנכרון מוצרים ממורנינג" למעלה.</p>') + "</div>";
  h += '<div class="panel"><h2>מוצרים מהאתר (הזמנות פרטיות)</h2><p>מחיר באתר משמש לחישוב הפרש כשמוסיפים מוצר בזמן האריזה. היחידה קובעת איך נכנסות הזמנות מהאתר, ושינוי שלה מעדכן גם פריטים שעוד לא נארזו בהזמנות הקרובות.</p>' +
    '<div class="rowform"><div class="field"><label for="pr-n">שם המוצר</label><input id="pr-n"></div><div class="field"><label for="pr-u">יחידה</label><select id="pr-u"><option value="kg">ק״ג</option><option value="unit">יחידה</option></select></div><div class="field"><label for="pr-p">מחיר באתר (₪)</label><input id="pr-p" inputmode="decimal" dir="ltr"></div><button class="btn small sea" data-act="prod-add">הוספה</button></div>' +
    '<div class="tscroll"><table class="t"><thead><tr><th>מוצר</th><th>יחידה</th><th>מחיר באתר</th><th></th></tr></thead><tbody>' +
    prods.filter((p) => (p.catalog || "private") === "private").map((p) => '<tr class="' + (p.active ? "" : "muted") + '"><td>' + esc(p.name) + '</td><td><div class="seg small" role="group" aria-label="יחידה ל' + esc(p.name) + '"><button data-act="prod-unit:' + p.id + ':kg" aria-pressed="' + (p.unit === "kg") + '">ק״ג</button><button data-act="prod-unit:' + p.id + ':unit" aria-pressed="' + (p.unit === "unit") + '">יחידה</button></div></td><td class="num">' + (p.site_price != null ? nis(Number(p.site_price)) : "") + '</td><td><button class="linkbtn" data-act="prod-toggle:' + p.id + '">' + (p.active ? "השבתה" : "הפעלה") + "</button></td></tr>").join("") +
    "</tbody></table></div></div>";
  return h + "</div>";
}

/* ---------- modals ---------- */
let modalRun = null;
function openConfirm({ title, body, ok, danger, run, alarm, lines }) { ui.modal = { type: "confirm", title, body, ok, danger, alarm, lines, wide: !!alarm }; modalRun = run; render(); setTimeout(() => document.getElementById("m-ok")?.focus(), 0); }
function closeModal() { ui.modal = null; modalRun = null; render(); }

const COLS = [
  ["number", "מספר הזמנה", 1], ["kind", "סוג", 1], ["date", "יום", 1], ["mode", "משלוח / איסוף", 1], ["window", "חלון זמן", 0],
  ["name", "לקוח / איש קשר", 1], ["business", "עסק", 1], ["company", "חברה וח.פ.", 0], ["phone", "טלפון", 1], ["address", "כתובת", 1],
  ["item", "פריט", 1], ["option", "אפשרות", 0], ["note", "הערת לקוח", 0], ["ordered", "כמות שהוזמנה", 1], ["unit", "יחידה", 1],
  ["final", "משקל / כמות סופית", 1], ["ppu", "מחיר ליחידה", 0], ["diff", "הפרש מחיר (₪)", 1], ["status", "סטטוס", 1], ["doc", "מסמך במורנינג", 1],
];
const DIFF_COLS = [
  ["number", "מספר הזמנה", 1], ["date", "יום", 1], ["name", "לקוח", 1], ["phone", "טלפון", 1], ["item", "פריט", 1], ["ordered", "כמות שהוזמנה", 1],
  ["unit", "יחידה", 1], ["final", "משקל / כמות סופית", 1], ["ppu", "מחיר ליחידה", 1], ["diff", "הפרש פריט (₪)", 1], ["odiff", "הפרש הזמנה (₪)", 1],
];
const STATUS = { new: "חדשה", packed: "ארוזה", fired: "הופקה" };

function renderModal() {
  const m = ui.modal;
  let h = '<div class="scrim" data-act="scrim"><div class="modal ' + (m.wide ? "wide" : "") + (m.alarm ? " alarm" : "") + '" role="dialog" aria-modal="true" aria-labelledby="m-title">';
  if (m.type === "confirm") {
    if (m.alarm) h += '<div class="alarm-head" aria-hidden="true">אזהרה</div><h3 id="m-title">' + esc(m.title) + "</h3>" + (m.body ? '<p class="alarm-body">' + esc(m.body) + "</p>" : "") +
      (m.lines ? '<ul class="alarm-list">' + m.lines.map((l) => "<li>" + esc(l) + "</li>").join("") + "</ul>" : "") +
      '<div class="mact alarm-act"><button id="m-ok" class="btn danger big" data-act="m-ok">' + esc(m.ok) + '</button><button class="btn" data-act="m-close">ביטול</button></div>';
    else h += '<h3 id="m-title">' + esc(m.title) + "</h3><p>" + esc(m.body) + '</p><div class="mact"><button id="m-ok" class="btn ' + (m.danger ? "danger" : "primary") + '" data-act="m-ok">' + esc(m.ok) + '</button><button class="btn" data-act="m-close">ביטול</button></div>';
  } else if (m.type === "csv") {
    const cols = m.mode === "diffs" ? DIFF_COLS : COLS;
    h += '<h3 id="m-title">ייצוא CSV</h3>';
    if (m.mode === "orders") h += '<p>מה לייצא?</p><div class="checks"><label><input type="checkbox" id="x-private" ' + (m.counts.private ? "checked" : "disabled") + "> פרטיות (" + m.counts.private + ')</label><label><input type="checkbox" id="x-business" ' + (m.counts.business ? "checked" : "disabled") + "> עסקיות (" + m.counts.business + ")</label></div><p>כשמייצאים את שתיהן, הן באותו קובץ: פרטיות, שתי שורות ריקות, ואז עסקיות.</p>";
    h += '<p>עמודות:</p><div class="checks">' + cols.map((c) => '<label><input type="checkbox" id="col-' + c[0] + '" ' + (c[2] ? "checked" : "") + "> " + esc(c[1]) + "</label>").join("") + "</div>" +
      (m.err ? '<div class="err">' + esc(m.err) + "</div>" : "") + '<div class="mact"><button class="btn primary" data-act="m-csv">ייצוא</button><button class="btn" data-act="m-close">ביטול</button></div>';
  } else if (m.type === "csvtext") {
    h += '<h3 id="m-title">הקובץ מוכן</h3><p>הדפדפן לא אפשר הורדה. העתיקו את התוכן והדביקו בגיליון.</p><textarea class="csv" id="csvtext" readonly>' + esc(m.text) + '</textarea><div class="mact"><button class="btn primary" data-act="m-copy">העתקה</button><button class="btn" data-act="m-close">סגירה</button></div>';
  } else if (m.type === "user") {
    h += renderUserModal(m);
  } else if (m.type === "doc") {
    h += renderDocModal(m);
  } else if (m.type === "bulkedit") {
    h += renderBulkEdit(m);
  } else if (m.type === "box") {
    h += renderBoxModal(m);
  } else if (m.type === "fire") {
    const o = byId(m.id), c = client(o.client_id), bt = bizTotal(o);
    h += '<h3 id="m-title">הפקת תעודת משלוח במורנינג</h3><p>' + esc(o.number) + " · " + esc(c.business_name) + (c.legal_name ? " · " + esc(c.legal_name) : "") + (c.company_number ? " (ח.פ. " + esc(c.company_number) + ")" : "") + "</p>" +
      '<div class="tscroll"><table class="t"><thead><tr><th>פריט</th><th>כמות</th><th>מחיר</th><th>סה״כ</th></tr></thead><tbody>' +
      items(o).map((it) => { const p = unitPrice(o, it); const amt = it.confirmed ? it.final_amount : orderedAmount(it); return "<tr><td>" + esc(it.name) + '</td><td class="num">' + amtText(it, amt) + '</td><td class="num">' + (p == null ? '<span class="chip warn">חסר</span>' : nis(p)) + '</td><td class="num">' + (p == null ? "" : nis(bt.lines[it.id])) + "</td></tr>"; }).join("") +
      (bt.fee ? "<tr><td>" + esc(feeName()) + '</td><td class="num">' + kg(bt.fee.kg) + ' ק״ג</td><td class="num">' + nis(bt.fee.price) + '</td><td class="num">' + nis(bt.fee.amount) + "</td></tr>" : "") +
      (bt.shipping ? "<tr><td>" + esc(SHIP_NAME) + ' <span class="muted">(מתחת ל-' + nis(SHIP_UNDER) + ')</span></td><td class="num">1</td><td class="num">' + nis(bt.shipping.price) + '</td><td class="num">' + nis(bt.shipping.amount) + "</td></tr>" : "") +
      '</tbody></table></div><div class="total num">סה״כ לפני מע״מ: <b>' + nis(bt.total) + "</b></div>" +
      '<p class="muted">כל שורה מעוגלת לשקל שלם. מורנינג ישלח את התעודה במייל ללקוח, לכתובות המייל שלו במורנינג.</p>' +
      (!isPacked(o) ? '<div class="msg bad">יש לארוז את ההזמנה לפני ההפקה.</div>' : "") +
      (bt.missing.length ? '<div class="msg bad">אין מחיר ללקוח וגם לא מחיר רגיל במורנינג עבור: ' + esc(bt.missing.join(", ")) + '. הוסיפו מחיר ב"פרטי הזמנה".</div>' : "") +
      (!c.morning_id ? '<div class="msg bad">הלקוח לא מקושר למורנינג. הריצו "סנכרון לקוחות ממורנינג" בהגדרות.</div>' : "") +
      (m.err ? '<div class="msg bad">' + esc(m.err) + "</div>" : "") +
      '<p>ההפקה יוצרת תעודת משלוח אמיתית במורנינג ונועלת את ההזמנה.</p>' +
      '<div class="mact"><button class="btn sea" data-act="m-fire" ' + (isPacked(o) && !bt.missing.length && c.morning_id && !ui.busy ? "" : "disabled") + ">" + (ui.busy ? "מפיק…" : "הפקת תעודת משלוח") + '</button><button class="btn" data-act="m-close">ביטול</button></div>';
  } else if (m.type === "prices") {
    const c = client(m.cid);
    const mode = m.mode !== undefined ? m.mode : c.price_mode || null;
    h += '<h3 id="m-title">מחירון · ' + esc(c.business_name) + '</h3>' +
      '<div class="seg small" role="group" aria-label="סוג מחירון"><button data-act="pmode:regular" aria-pressed="' + (mode === "regular") + '">מחירים רגילים</button><button data-act="pmode:special" aria-pressed="' + (mode === "special") + '">מחירים מיוחדים</button><button data-act="pmode:" aria-pressed="' + (!mode) + '">לא נקבע</button></div>' +
      '<p class="muted">' + (mode === "regular" ? "הלקוח משלם תמיד את המחיר הרגיל ממורנינג. מחיר שתכתבו כאן גובר עליו." : mode === "special" ? "ללקוח מחירים משלו. אמילי תשאל על כל מוצר שאין לו מחיר כאן." : "אמילי תשאל בפעם הבאה: \"יש לו מחירים מיוחדים?\"") + '</p>' +
      '<p>מחיר לפני מע״מ, לק״ג או ליחידה. נשמר עד שמשנים אותו.</p>' +
      '<div class="rowform"><button class="btn small sea" data-act="m-pasthist"' + (ui.busy ? " disabled" : "") + '>' + (ui.busy ? "קורא ממורנינג…" : "מילוי לפי מה ששילם במורנינג") + '</button></div>' +
      (m.info ? '<p class="msg info">' + esc(m.info) + "</p>" : "") + '<div class="pricegrid">' +
      (catalog("business").length ? "" : '<p class="msg info">' + esc(NO_BIZ_PRODUCTS) + "</p>") +
      catalog("business").map((p) => { const v = m.fill && m.fill[p.id] != null ? m.fill[p.id] : (D.priceMap[m.cid] || {})[p.id]; return '<label for="cp-' + p.id + '">' + esc(prodLabel(p)) + " <span class=\"muted\">(" + (p.unit === "kg" ? "ק״ג" : "יח׳") + ')</span></label><input id="cp-' + p.id + '" data-cprice="' + p.id + '" inputmode="decimal" value="' + esc(v ?? "") + '" placeholder="' + (p.list_price != null ? "רגיל " + esc(String(Number(p.list_price))) : "—") + '">'; }).join("") +
      "</div>" + (m.err ? '<div class="err">' + esc(m.err) + "</div>" : "") + '<div class="mact"><button class="btn primary" data-act="m-prices">שמירה</button><button class="btn" data-act="m-close">ביטול</button></div>';
  } else if (m.type === "deliver") h += renderDeliveryModal(m);
  else if (m.type === "proof") h += renderProofModal(m);
  else if (m.type === "dedit") h += renderDeliveryEdit(m);
  else if (m.type === "form") h += renderOrderForm(m);
  return h + "</div></div>";
}

function dateOptions(sel) {
  const days = upcomingOpenDays(14, TODAY(), holidays());
  if (sel && !days.includes(sel)) days.unshift(sel);
  return days.map((d) => '<option value="' + d + '" ' + (d === sel ? "selected" : "") + ">" + esc(dayLabel(d)) + (weekday(d) === 0 ? " (איסוף בלבד)" : "") + "</option>").join("");
}
const fld = (id, label, val, dir) => '<div class="field"><label for="' + id + '">' + esc(label) + '</label><input id="' + id + '" ' + (dir ? 'dir="' + dir + '"' : "") + ' value="' + esc(val || "") + '"></div>';
const gv = (id) => { const el = document.getElementById(id); return el ? el.value.trim() : ""; };

function renderOrderForm(m) {
  const v = m.values, isNew = !m.id;
  let h = '<h3 id="m-title">' + (isNew ? "הזמנה " + (m.kind === "private" ? "פרטית" : "עסקית") + " חדשה" : "פרטי הזמנה " + esc(byId(m.id).number)) + '</h3><div class="grid2">';
  if (m.kind === "private") {
    h += fld("f-name", "שם לקוח", v.customer_name) + fld("f-phone", "טלפון", v.phone, "ltr") +
      '<div class="field"><label for="f-type">סוג</label><select id="f-type"><option value="delivery" ' + (!v.pickup ? "selected" : "") + '>משלוח</option><option value="pickup" ' + (v.pickup ? "selected" : "") + ">איסוף עצמי</option></select></div>" +
      '<div class="field"><label for="f-date">יום</label><select id="f-date">' + dateOptions(v.delivery_date) + "</select></div>" +
      fld("f-window", "חלון זמן", v.time_window, "ltr") + fld("f-city", "עיר", v.city) + fld("f-street", "רחוב", v.street) + fld("f-building", "מספר בניין", v.building) +
      fld("f-entrance", "כניסה", v.entrance) + fld("f-floor", "קומה", v.floor) + fld("f-apt", "דירה", v.apt);
  } else {
    const chosen = v.client_id ? client(v.client_id) : null;
    h += '<div class="field" style="grid-column:1/-1"><label for="f-client-q">לקוח</label><input type="hidden" id="f-client" value="' + esc(v.client_id || "") + '">' +
      (chosen ? '<div class="rowform"><b>' + esc(chosen.business_name) + '</b>' + (chosen.company_number ? ' <span class="muted num">ח.פ. ' + esc(chosen.company_number) + "</span>" : "") + '<button class="linkbtn" data-act="client-clear">החלפה</button></div>'
        : '<input id="f-client-q" data-search="formclient" value="' + esc(v.client_q || "") + '" placeholder="הקלידו שם לקוח, ח.פ. או טלפון" autocomplete="off">' +
          (v.client_q ? '<div class="picklist">' + (clientMatches(v.client_q, 8).map((c) => '<button class="clientpick" data-act="pick-client:' + c.id + '">' + esc(c.business_name) + (c.company_number ? ' <span class="muted num">' + esc(c.company_number) + "</span>" : "") + "</button>").join("") || '<span class="muted">לא נמצא לקוח</span>') + "</div>" : "")) + "</div>" +
      '<div class="field"><label for="f-date">יום</label><select id="f-date">' + dateOptions(v.delivery_date) + "</select></div>" +
      '<div class="field"><label for="f-pick">איסוף עצמי</label><select id="f-pick"><option value="0" ' + (!v.pickup ? "selected" : "") + '>לא, משלוח</option><option value="1" ' + (v.pickup ? "selected" : "") + ">כן</option></select></div>";
    if (!isNew && v.caddr) {
      // the client's delivery address: saved on the client, for all his orders, and kept by the morning sync
      h += '<p style="grid-column:1/-1;margin:8px 0 0"><b>כתובת הלקוח</b> <span class="muted">(לכל ההזמנות שלו, נשמרת גם אחרי סנכרון ממורנינג)</span></p>' + fld("f-ccity", "עיר", v.caddr.city) + fld("f-cstreet", "רחוב", v.caddr.street) + fld("f-cbuilding", "מספר בניין", v.caddr.building) +
        fld("f-centrance", "כניסה", v.caddr.entrance) + fld("f-cfloor", "קומה", v.caddr.floor) + fld("f-capt", "דירה", v.caddr.apt) +
        fld("f-ccontact", "איש קשר", v.ccontact) + fld("f-cphone", "טלפון הלקוח", v.cphone);
    }
  }
  h += '<div class="field" style="grid-column:1/-1"><label for="f-notes">הערות</label><textarea id="f-notes" rows="2" placeholder="הערה להזמנה כולה, למשל שעה או הוראת מסירה">' + esc(v.notes || "") + "</textarea></div>";
  h += "</div>";
  if (isNew) {
    h += '<p class="irows-head">' + (m.kind === "business" ? "פריטים ממורנינג. המחיר ללקוח נשמר ונשאר עד שמשנים אותו." : "פריטים") + "</p>";
    if (m.kind === "business" && !catalog("business").length) h += '<div class="msg bad">' + esc(NO_BIZ_PRODUCTS) + "</div>";
    h += '<div class="irows">';
    m.rows.forEach((r, i) => {
      const p = D.productsById[r.p];
      const saved = m.kind === "business" && r.p ? (D.priceMap[v.client_id] || {})[r.p] : null;
      h += '<div class="irow ' + (m.kind === "business" ? "" : "np") + '"><div class="field f-prod"><label for="r-p-' + i + '">מוצר</label><select id="r-p-' + i + '" data-row="' + i + '"><option value="">בחירה…</option>' + catalog(m.kind).map((x) => '<option value="' + x.id + '" ' + (x.id === r.p ? "selected" : "") + ">" + esc(prodLabel(x)) + "</option>").join("") + "</select></div>" +
        '<div class="field"><label for="r-a-' + i + '">' + (p && p.unit === "unit" ? "יח׳" : "ק״ג") + '</label><input id="r-a-' + i + '" inputmode="decimal" dir="ltr" value="' + esc(r.a || "") + '"></div>' +
        (m.kind === "business" ? '<div class="field"><label for="r-c-' + i + '">₪ ל' + (p && p.unit === "unit" ? "יח׳" : "ק״ג") + '</label><input id="r-c-' + i + '" inputmode="decimal" dir="ltr" placeholder="' + (saved == null ? "אין שמור" : "") + '" value="' + esc(r.c != null && r.c !== "" ? r.c : saved ?? "") + '"></div>' : "") +
        '<button class="rm" data-act="m-rmrow:' + i + '" aria-label="הסרת שורה">×</button></div>';
    });
    h += '</div><div><button class="linkbtn" data-act="m-addrow">+ שורה</button></div>';
  } else if (m.kind === "business") {
    const o = byId(m.id);
    h += "<p>מחירים שמורים ללקוח עבור הפריטים בהזמנה:</p><div class=\"grid2\">" + items(o).filter((it) => it.product_id).map((it) => { const sp = (D.priceMap[v.client_id] || {})[it.product_id]; return '<div class="field"><label for="pp-' + it.id + '">' + esc(it.name) + " (₪ ל" + unitLbl(it) + ')</label><input id="pp-' + it.id + '" data-pprod="' + it.product_id + '" inputmode="decimal" dir="ltr" value="' + esc(sp ?? "") + '" placeholder="אין שמור"></div>'; }).join("") + "</div>";
  }
  if (m.err) h += '<div class="err">' + esc(m.err) + "</div>";
  h += '<div class="mact"><button class="btn primary" data-act="m-save">' + (isNew ? "יצירת הזמנה" : "שמירה") + '</button><button class="btn" data-act="m-close">ביטול</button></div>';
  return h;
}
function syncForm() {
  const m = ui.modal; if (!m || m.type !== "form") return;
  const v = m.values;
  if (m.kind === "private") Object.assign(v, { customer_name: gv("f-name"), phone: gv("f-phone"), pickup: gv("f-type") === "pickup", delivery_date: gv("f-date"), time_window: gv("f-window"), city: gv("f-city"), street: gv("f-street"), building: gv("f-building"), entrance: gv("f-entrance"), floor: gv("f-floor"), apt: gv("f-apt") });
  else {
    Object.assign(v, { client_id: gv("f-client") || null, delivery_date: gv("f-date"), pickup: gv("f-pick") === "1" });
    if (v.caddr && document.getElementById("f-cstreet")) { v.caddr = { city: gv("f-ccity"), street: gv("f-cstreet"), building: gv("f-cbuilding"), entrance: gv("f-centrance"), floor: gv("f-cfloor"), apt: gv("f-capt") }; v.cphone = gv("f-cphone"); v.ccontact = gv("f-ccontact"); }
  }
  v.notes = gv("f-notes");
  if (!m.id) m.rows.forEach((r, i) => { r.p = gv("r-p-" + i); r.a = gv("r-a-" + i); if (m.kind === "business") r.c = gv("r-c-" + i); });
}
function openForm(kind, id) {
  let values;
  if (id) {
    const o = byId(id);
    values = kind === "private" ? { customer_name: o.customer_name, phone: o.phone, pickup: o.pickup, delivery_date: o.delivery_date, time_window: o.time_window, ...(o.address || {}) } : { client_id: o.client_id, delivery_date: o.delivery_date, pickup: o.pickup };
    values.notes = o.notes || "";
    if (kind === "business") { const c = client(o.client_id); values.caddr = { ...(c.address || {}) }; values.cphone = c.phone || ""; values.ccontact = c.contact_name || ""; }
  } else {
    if (kind === "business" && !D.clients.length) { toast("אין עדיין לקוחות עסקיים. הוסיפו לקוח בהגדרות."); return; }
    const d = nextDeliveryDay(TODAY(), { inclusive: true, holidays: holidays() });
    values = kind === "private" ? { pickup: false, delivery_date: d, time_window: "09:00-16:00", city: "תל אביב-יפו" } : { client_id: null, client_q: "", delivery_date: d, pickup: false };
  }
  ui.modal = { type: "form", kind, id, values, rows: [{}], wide: true };
  render();
}
const toNum = (s) => { const n = Number(String(s ?? "").replace(",", ".")); return String(s ?? "").trim() !== "" && Number.isFinite(n) ? n : null; };
async function saveForm() {
  syncForm();
  const m = ui.modal, v = m.values;
  const err = (t) => { m.err = t; render(); };
  const hol = holidays();
  if (hol.includes(v.delivery_date)) return err("היום הזה מסומן כחג או יום סגירה");
  if (m.kind === "private") {
    if (!v.customer_name) return err("חסר שם לקוח");
    if (!/^[0-9+\-\s]{9,}$/.test(v.phone)) return err("מספר טלפון לא תקין");
    if (!v.pickup && (!v.city || !v.street || !v.building)) return err("למשלוח צריך עיר, רחוב ומספר בניין");
  }
  if (m.kind === "business" && !v.client_id) return err("בחרו לקוח");
  if (!v.pickup && !isDeliveryDay(v.delivery_date, hol)) return err("ביום ראשון יש איסוף עצמי בלבד. סמנו איסוף עצמי או בחרו יום אחר");
  const address = m.kind === "private" && !v.pickup ? { city: v.city, street: v.street, building: v.building, entrance: v.entrance, floor: v.floor, apt: v.apt } : {};
  if (m.id) {
    const p = m.kind === "private" ? { customer_name: v.customer_name, phone: v.phone, pickup: v.pickup, delivery_date: v.delivery_date, time_window: v.time_window, address } : { client_id: v.client_id, delivery_date: v.delivery_date, pickup: v.pickup };
    p.notes = (v.notes || "").trim() || null;
    const prices = [];
    document.querySelectorAll("[data-pprod]").forEach((el) => { const n = toNum(el.value); if (n != null && n > 0 && (D.priceMap[v.client_id] || {})[el.dataset.pprod] !== n) prices.push({ client_id: v.client_id, product_id: el.dataset.pprod, price: n, updated_by: "admin" }); });
    // the client's address changed: saved on the client (for all his orders)
    const was = client(v.client_id).address || {}, ca = v.caddr;
    const clean = (a) => Object.fromEntries(Object.entries(a || {}).map(([k, x]) => [k, String(x ?? "").trim()]).filter(([, x]) => x));
    const differs = (x, y) => [...new Set([...Object.keys(x), ...Object.keys(y)])].some((k) => (x[k] || "") !== (y[k] || ""));
    const addrChanged = m.kind === "business" && ca && v.client_id === byId(m.id).client_id && differs(clean(ca), clean(was));
    if (addrChanged && !String(ca.street || "").trim()) return err("לכתובת הלקוח צריך לפחות רחוב");
    // phone / contact name of the client: also kept by the morning sync (migration 0025)
    const sameClient = m.kind === "business" && ca && v.client_id === byId(m.id).client_id, cl = client(v.client_id);
    const contactPatch = {};
    if (sameClient && (v.cphone || "").trim() !== (cl.phone || "")) contactPatch.phone = (v.cphone || "").trim() || null;
    if (sameClient && (v.ccontact || "").trim() !== (cl.contact_name || "")) contactPatch.contact_name = (v.ccontact || "").trim() || null;
    if (contactPatch.phone && !/^\+?[\d\s-]{9,16}$/.test(contactPatch.phone)) return err("מספר הטלפון של הלקוח לא תקין");
    ui.modal = null;
    await act(async () => {
      await B.rpc("update_order", { p_order: m.id, p });
      if (prices.length) await B.upsertClientPrices(prices);
      if (addrChanged || Object.keys(contactPatch).length) await B.updateClient(v.client_id, { ...contactPatch, ...(addrChanged ? { address: { ...clean(ca), city: clean(ca).city || "תל אביב" } } : {}) });
    }, { okToast: addrChanged || Object.keys(contactPatch).length ? "נשמר. פרטי הלקוח עודכנו" : "נשמר" });
    return;
  }
  const rows = m.rows.filter((r) => r.p);
  if (!rows.length) return err("הוסיפו לפחות מוצר אחד");
  for (const r of rows) { const p = D.productsById[r.p]; const n = toNum(r.a); if (n == null || n <= 0 || (p.unit === "unit" && !Number.isInteger(n))) return err("כמות לא תקינה עבור " + p.name); }
  const payload = { kind: m.kind, delivery_date: v.delivery_date, pickup: v.pickup, notes: (v.notes || "").trim() || null, items: rows.map((r) => ({ product_id: r.p, amount: toNum(r.a), ...(m.kind === "business" && toNum(r.c) ? { price: toNum(r.c) } : {}) })) };
  if (m.kind === "private") Object.assign(payload, { customer_name: v.customer_name, phone: v.phone, time_window: v.time_window || null, address, delivery_fee: v.pickup ? 0 : 30 });
  else payload.client_id = v.client_id;
  ui.modal = null;
  let newId = null;
  const ok = await act(async () => { newId = await B.rpc("create_manual_order", { p: payload }); }, { okToast: "ההזמנה נוצרה" });
  if (ok && newId) { const o = byId(newId); if (o) { ui.dayOpen[o.kind + ":" + o.delivery_date] = true; ui.open.add(o.id); ui.scrollTo = o.id; render(); } }
  else if (!ok) { ui.modal = m; render(); }
}

/* ---------- CSV ---------- */
function csvRows(o, diffMode) {
  const c = o.kind === "business" ? client(o.client_id) : null;
  const base = {
    number: o.number, kind: o.kind === "private" ? "פרטי" : "עסקי", date: o.delivery_date, mode: o.pickup ? "איסוף עצמי" : "משלוח", window: o.time_window || "",
    name: c ? c.contact_name || "" : o.customer_name, business: c ? c.business_name : "", company: c ? [c.legal_name, c.company_number].filter(Boolean).join(" ") : "",
    phone: c ? c.phone || "" : o.phone, address: fullAddr(dAddr(o)), status: statusText(o), doc: o.morning_doc_number || "", odiff: orderDiff(o).toFixed(2),
  };
  return o.order_items.slice().sort((a, b) => a.position - b.position)
    .filter((it) => !diffMode || Math.abs(itemDiff(o, it)) >= 0.01)
    .filter((it) => !it.removed_at || o.kind === "private")
    .map((it) => {
      const p = unitPrice(o, it);
      return { ...base, item: it.name + (it.removed_at ? " (הוסר)" : it.added_during_packing ? " (נוסף)" : ""), option: it.option, note: it.note,
        ordered: it.added_during_packing ? "" : orderedAmount(it) ?? "", unit: unitLbl(it), final: it.removed_at ? 0 : it.confirmed ? it.final_amount : "",
        ppu: p == null ? "" : round2(p), diff: o.kind === "private" && (it.confirmed || it.removed_at) ? itemDiff(o, it).toFixed(2) : "" };
    });
}
async function runCSV() {
  const m = ui.modal;
  const cols = (m.mode === "diffs" ? DIFF_COLS : COLS).filter((c) => document.getElementById("col-" + c[0])?.checked).map((c) => ({ key: c[0], label: c[1] }));
  if (!cols.length) { m.err = "בחרו לפחות עמודה אחת"; render(); return; }
  let sections, name;
  if (m.mode === "diffs") { sections = [diffOrders().flatMap((o) => csvRows(o, true))]; name = "basta-price-differences-" + TODAY() + ".csv"; }
  else {
    const wantP = document.getElementById("x-private")?.checked, wantB = document.getElementById("x-business")?.checked;
    if (!wantP && !wantB) { m.err = "בחרו פרטיות, עסקיות או את שתיהן"; render(); return; }
    const sel = [...ui.selected].map(byId).filter(Boolean);
    sections = [];
    if (wantP) sections.push(sortDay(sel.filter((o) => o.kind === "private")).flatMap((o) => csvRows(o)));
    if (wantB) sections.push(sortDay(sel.filter((o) => o.kind === "business")).flatMap((o) => csvRows(o)));
    name = "basta-orders-" + TODAY() + ".csv";
  }
  const text = buildCsv(sections, cols);
  try {
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    ui.modal = null; toast("הקובץ ירד: " + name);
  } catch { ui.modal = { type: "csvtext", text: text.replace(/^﻿/, ""), wide: true }; render(); }
  window.__bastapack.lastCsv = text;
}

/* ---------- events ---------- */
function login(u, p) {
  ui.loginUser = u; ui.busy = true; ui.loginErr = ""; render();
  B.signIn(u, p).then(async (role) => { ui.role = role; ui.screen = "home"; await reload(); startScreen(); })
    .catch((e) => { ui.loginErr = e.message; ui.focusId = "lp"; })
    .finally(() => { ui.busy = false; render(); });
}
/** A user with one screen only (a driver: משלוחים) goes straight to it. */
function startScreen() {
  if (!D || ui.screen !== "home") return;
  const s = myScreens();
  if (s.length === 1 && !["prices", "edit", "settings", "users"].some(can)) ui.screen = s[0];
}
function logout() { B.signOut(); ui.role = null; ui.screen = "login"; ui.selectMode = false; ui.selected.clear(); ui.loaded = false; D = null; render(); }

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-act]");
  if (!t) return;
  const act_ = t.dataset.act;
  if (act_ === "scrim") { if (e.target === t) closeModal(); return; }
  const i = act_.indexOf(":");
  const a = i < 0 ? act_ : act_.slice(0, i), rest = i < 0 ? "" : act_.slice(i + 1);
  const [b, c] = rest.split(":");
  if (ui.busy && !a.startsWith("m-close")) return;
  switch (a) {
    case "logout": logout(); break;
    case "go": if (b === "users") ui.users = null; ui.screen = b; if (b === "home") ui.selectMode = false; if (b === "log") ui.log = null; window.scrollTo(0, 0); render(); break;
    case "day": { const key = rest.slice(b.length + 1); ui.dayOpen[b + ":" + key] = !dayIsOpen(b, key); render(); break; }
    case "hist-toggle": { const st = histState(b); st.open = !st.open; render(); if (st.open && !st.orders) loadHistory(b); break; }
    case "hist-load": { const st = histState(b); st.from = gv("hf-" + b) || st.from; st.to = gv("ht-" + b) || st.to; loadHistory(b); break; }
    case "htoggle": { const k = "h:" + b; if (ui.open.has(k)) ui.open.delete(k); else ui.open.add(k); render(); break; }
    case "toggle": if (ui.open.has(b)) ui.open.delete(b); else { ui.open.add(b); ui.opening = b; } render(); break;
    case "ok": confirmItem(b, c); break;
    case "pack": tryPack(b); break;
    case "edit": if (ui.editing.has(b)) ui.editing.delete(b); else { ui.editing.add(b); ui.open.add(b); } render(); break;
    case "oos": act(() => B.rpc("set_out_of_stock", { p_item: c, p_out: true }), { noteFor: b }); break;
    case "instock": act(() => B.rpc("set_out_of_stock", { p_item: c, p_out: false }), { noteFor: b }); break;
    case "rm": { const o = byId(b), it = o.order_items.find((x) => x.id === c); openConfirm({ title: "להסיר את " + it.name + "?", body: "הפריט יוסר מהזמנה " + o.number + ".", ok: "הסרה", danger: true, run: () => act(() => B.rpc("remove_item", { p_item: c }), { noteFor: b }) }); break; }
    case "add": addItem(b); break;
    case "pickup": { const o = byId(b); act(() => B.rpc("set_pickup", { p_order: b, p_pickup: !o.pickup }), { okToast: !o.pickup ? "סומן כאיסוף עצמי. ההזמנה הוצאה ממסלול המשלוח" : "ההזמנה חזרה למשלוח", noteFor: b }); break; }
    case "details": openForm(byId(b).kind, b); break;
    case "del": {
      const o = byId(b);
      const run = () => { ui.open.delete(b); ui.selected.delete(b); ui.editing.delete(b); return act(() => B.rpc("delete_orders", { p_ids: [b] }), { okToast: "ההזמנה נמחקה. אפשר לשחזר אותה " + KEEP_DELETED_DAYS + " ימים" }); };
      if (isFired(o)) openConfirm({ alarm: true, title: "למחוק את הזמנה " + o.number + " שכבר הופקה?", body: oName(o) + " · תעודת משלוח #" + o.morning_doc_number + " במורנינג.",
        lines: ["תעודת המשלוח #" + o.morning_doc_number + " לא תימחק מהמורנינג. צריך לבטל אותה שם.", "ההזמנה תיעלם מהאפליקציה ומדף המשלוחים. הנהג יראה שהיא נמחקה ושלא למסור.", "אפשר לשחזר אותה " + KEEP_DELETED_DAYS + " ימים ב\"נמחקו לאחרונה\". אחר כך היא נמחקת לצמיתות."], ok: "כן, למחוק", run });
      else openConfirm({ title: "למחוק את הזמנה " + o.number + "?", body: oName(o) + ". ההזמנה תעבור ל\"נמחקו לאחרונה\" ותישמר שם " + KEEP_DELETED_DAYS + " ימים." + (isPacked(o) && !o.pickup ? " הנהג יראה שהיא נמחקה ושלא למסור." : ""), ok: "מחיקה", danger: true, run });
      break;
    }
    case "reopen": {
      const o = byId(b);
      openConfirm({ alarm: true, title: "לפתוח לעריכה את הזמנה " + o.number + " שכבר הופקה?", body: oName(o) + " · תעודת משלוח #" + o.morning_doc_number + " במורנינג.",
        lines: ["שינוי באפליקציה לא משנה את תעודת המשלוח #" + o.morning_doc_number + " במורנינג.", "ההזמנה תחזור ל\"ארוזה\" ואפשר יהיה לערוך פריטים, משקלים ופרטים.", "צריך לבטל את תעודה #" + o.morning_doc_number + " במורנינג, ובסיום ללחוץ FIRE כדי להפיק תעודה חדשה.", "בדף המשלוחים הנהג יראה שהתעודה המודפסת לא בתוקף."],
        ok: "הבנתי, לפתוח לעריכה",
        run: async () => { if (await act(() => B.rpc("reopen_order", { p_order: b }), { okToast: "ההזמנה פתוחה לעריכה", noteFor: b })) { ui.open.add(b); ui.editing.add(b); render(); } } });
      break;
    }
    case "fire": ui.modal = { type: "fire", id: b }; render(); break;
    case "new": openForm(b); break;
    case "selmode": ui.selectMode = !ui.selectMode; if (!ui.selectMode) ui.selected.clear(); render(); break;
    case "sel": if (t.checked) ui.selected.add(b); else ui.selected.delete(b); render(); break;
    case "selday": { const key = rest.slice(b.length + 1); const g = sectionGroups(b).find((x) => x.key === key); if (g) g.orders.forEach((o) => (t.checked ? ui.selected.add(o.id) : ui.selected.delete(o.id))); render(); break; }
    case "selall": sectionGroups(b).forEach((g) => g.orders.forEach((o) => ui.selected.add(o.id))); render(); break;
    case "selclear": ui.selected.clear(); render(); break;
    case "bulkdel": {
      const sel = [...ui.selected].map(byId).filter(Boolean), fired = sel.filter(isFired);
      const run = () => act(async () => { const n = await B.rpc("delete_orders", { p_ids: sel.map((o) => o.id) }); ui.selected.clear(); toast(n + " הזמנות נמחקו. אפשר לשחזר אותן " + KEEP_DELETED_DAYS + " ימים"); });
      const body = "ההזמנות יעברו ל\"נמחקו לאחרונה\" ויישמרו שם " + KEEP_DELETED_DAYS + " ימים.";
      if (fired.length) openConfirm({ alarm: true, title: "למחוק " + sel.length + " הזמנות, מתוכן " + fired.length + " שכבר הופקו?", body,
        lines: ["תעודות המשלוח במורנינג לא יימחקו (" + fired.map((o) => "#" + o.morning_doc_number).join(", ") + "). צריך לבטל אותן שם."], ok: "כן, למחוק", run });
      else openConfirm({ title: "למחוק " + sel.length + " הזמנות?", body, ok: "מחיקה", danger: true, run });
      break;
    }
    case "user-new": openUserForm(null); break;
    case "user-edit": openUserForm(b); break;
    case "m-user-save": saveUser(false); break;
    case "m-user-del": openConfirm({ title: "למחוק את המשתמש " + (ui.modal.v.display_name || ui.modal.v.username) + "?", body: "הוא לא יוכל להיכנס יותר. אפשר גם רק להשבית אותו.", ok: "מחיקה", danger: true,
      run: ((keep) => () => { ui.modal = keep; return saveUser(true); })(ui.modal) }); break;
    case "bulkedit": ui.modal = { type: "bulkedit", ids: [...ui.selected], wide: true }; render(); break;
    case "m-bulkedit": saveBulkEdit(); break;
    case "docpdf": openDocPdf(b); break;
    case "doc-share": shareDoc(); break;
    case "doc-zoom": { const m = ui.modal; if (!m) break; const steps = [1, 1.5, 2, 3], k = steps.indexOf(m.zoom || 1);
      m.zoom = steps[Math.max(0, Math.min(steps.length - 1, k + (b === "in" ? 1 : -1)))]; render(); break; }
    case "prod-box": ui.modal = { type: "box", id: b }; render(); break;
    case "m-box": case "m-box-clear": {
      const m = ui.modal, clear = a === "m-box-clear";
      const u = Number(gv("bx-u")), w = Number(String(gv("bx-kg")).replace(",", "."));
      if (!clear && !(Number.isInteger(u) && u > 0 && w > 0 && w < 200)) { m.err = "הזינו מספר יחידות שלם ומשקל בק״ג"; render(); break; }
      ui.modal = null;
      act(() => B.updateProduct(m.id, clear ? { box_units: null, box_kg: null } : { box_units: u, box_kg: w }), { okToast: clear ? "הארגז הוסר" : "נשמר: ארגז = " + u + " יח׳ = " + w + " ק״ג" });
      break;
    }
    case "bulkcsv": { const sel = [...ui.selected].map(byId).filter(Boolean); ui.modal = { type: "csv", mode: "orders", wide: true, counts: { private: sel.filter((o) => o.kind === "private").length, business: sel.filter((o) => o.kind === "business").length } }; render(); break; }
    case "diffcsv": ui.modal = { type: "csv", mode: "diffs", wide: true }; render(); break;
    case "restore": act(() => B.rpc("restore_order", { p_order: b }), { okToast: "ההזמנה שוחזרה" }); break;
    case "dday": ui.deliverDay = b; render(); break;
    case "route-opt": routeCall(b, { action: "optimize" }, "המסלול סודר"); break;
    case "route-pdf": window.print(); break;
    case "dlist": exportDlist(rest); break;
    case "pday": ui.prepDay = b; render(); break;
    case "prep-split": act(() => B.setSetting("prep_split", b === "1"), { okToast: "נשמר" }); break;
    case "dlv": openDelivery(b); break;
    case "pick": act(() => B.rpc("mark_picked_up", { p_orders: [b] }), { okToast: "סומן כנאסף · בדרך" }).then((ok) => ok && refreshEta()); break;
    case "pickall": {
      const ids = deliverStops(b).filter((o) => isPacked(o) && !o.picked_up_at && !delivered(o.id)).map((o) => o.id);
      act(() => B.rpc("mark_picked_up", { p_orders: ids }), { okToast: ids.length + " הזמנות סומנו כנאספו" }).then((ok) => ok && refreshEta());
      break;
    }
    case "unpick": act(() => B.rpc("mark_picked_up", { p_orders: [b], p_undo: true }), { okToast: "הסימון בוטל" }); break;
    case "dedit": ui.modal = { type: "dedit", id: b }; render(); break;
    case "eta-toggle": { const on = setting("eta_notify", false) === true; act(() => B.setSetting("eta_notify", !on), { okToast: on ? "ההודעה כבויה" : "ההודעה פועלת" }); break; }
    case "eta-setup": act(async () => { const t = await B.route({ action: "eta_setup", day: TODAY() }); toast(t.status === "APPROVED" ? "הנוסח מאושר" : "הנוסח נשלח ל-Meta וממתין לאישור (בדרך כלל עד יום)"); }); break;
    case "eta-test": act(() => B.route({ action: "eta_test", day: TODAY() }), { okToast: "נשלחה הודעת ניסיון לוואטסאפ שלך" }); break;
    case "de-pickup": saveDeliveryEdit({ pickup: true }, "ההזמנה עברה לאיסוף עצמי"); break;
    case "de-date": { const d = gv("de-date"); if (!d) { ui.modal.err = "בחרו תאריך"; render(); break; } saveDeliveryEdit({ delivery_date: d }, "ההזמנה הועברה ל" + dayLabel(d)); break; }
    case "de-addr": {
      const street = gv("de-street");
      if (!street) { ui.modal.err = "צריך לפחות רחוב"; render(); break; }
      saveDeliveryEdit({ address_override: { street, building: gv("de-building"), city: gv("de-city") } }, "הכתובת לפעם הזו נשמרה");
      break;
    }
    case "de-addr-clear": saveDeliveryEdit({ address_override: null }, "חזרה לכתובת הקבועה"); break;
    case "proof": openProof(b); break;
    case "sig-clear": if (ui.modal) { ui.modal.sig = null; ui.modal.receiver = gv("d-recv"); render(); } break;
    case "m-deliver": submitDelivery(); break;
    case "m-proof-pdf": shareProof(ui.modal); break;
    case "m-undeliver": { const id = ui.modal.id, o = byId(id); openConfirm({ title: "ביטול סימון מסירה", body: "ההזמנה תחזור למסלול כלא נמסרה.", ok: "ביטול הסימון", danger: true,
      run: async () => { await act(() => B.rpc("unmark_delivered", { p_order: id }), { okToast: "הסימון בוטל" }); if (o) routeProgress(o.delivery_date); } }); break; }
    case "hol-add": { const d = gv("hol-d"); if (!d) { toast("בחרו תאריך"); break; } act(() => B.addHoliday(d, gv("hol-n")), { okToast: "נוסף" }); break; }
    case "hol-del": act(() => B.removeHoliday(rest), { okToast: "הוסר" }); break;
    case "route": act(() => B.setSetting("route_end", b), { okToast: "נשמר" }); break;
    case "center-km-save": { const v = toNum(gv("center-km")); if (v == null || v <= 0 || v > 40) { toast("הזינו מספר ק״מ בין 0 ל-40"); break; } act(() => B.setSetting("route_center_km", String(v)), { okToast: "נשמר" }); break; }
    case "end-addr-save": { const v = gv("end-addr"); if (!v) { toast("הזינו כתובת"); break; } act(() => B.setSetting("route_end_address", v), { okToast: "כתובת הסיום נשמרה" }); break; }
    case "client-add": {
      const name = gv("cl-b"); if (!name) { toast("חסר שם העסק"); break; }
      const st = gv("cl-st"), m = st.match(/^(.*?)\s+(\d+\S*)$/);
      act(() => B.addClient({ business_name: name, contact_name: gv("cl-c") || null, phone: gv("cl-p") || null, legal_name: gv("cl-l") || null, company_number: gv("cl-h") || null,
        address: { city: gv("cl-city"), street: m ? m[1] : st, building: m ? m[2] : "" } }), { okToast: "הלקוח נוסף" });
      break;
    }
    case "prices": ui.modal = { type: "prices", cid: b, wide: true }; render(); break;
    case "m-fire": {
      const m = ui.modal, id = m.id; ui.busy = true; m.err = null; render();
      B.morning({ action: "fire", order_id: id })
        .then(async (r) => {
          ui.modal = null; await reload();
          toast("תעודת משלוח " + (r.number || "") + " נוצרה במורנינג" + (r.emailed && r.emailed.length ? " ונשלחה במייל ל-" + r.emailed.join(", ") : ". ללקוח אין מייל במורנינג, אז היא לא נשלחה במייל") +
            (r.not_whole && r.not_whole.length ? ". שימו לב: מורנינג לא עיגל את השורות " + r.not_whole.join(", ") : ""));
        })
        .catch((e) => { if (ui.modal) ui.modal.err = e.message; })
        .finally(() => { ui.busy = false; render(); });
      break;
    }
    case "morning-test": act(async () => { const r = await B.morning({ action: "test" }); toast(r.sandbox ? "החיבור למורנינג (סביבת ניסיון) תקין" : "החיבור למורנינג תקין"); }); break;
    case "morning-sync": act(async () => { const r = await B.morning({ action: "sync_clients" }); toast("סונכרנו " + r.total + " לקוחות (" + r.added + " חדשים)"); }); break;
    case "morning-items": act(async () => { const r = await B.morning({ action: "sync_items" }); toast("סונכרנו " + r.total + " מוצרים (" + r.added + " חדשים" + (r.deactivated ? ", " + r.deactivated + " הוסרו" : "") + ")"); }); break;
    case "pick-client": syncForm(); ui.modal.values.client_id = b; ui.modal.values.client_q = ""; render(); break;
    case "client-clear": syncForm(); ui.modal.values.client_id = null; ui.focusId = "f-client-q"; render(); break;
    case "review-done": act(() => B.rpc("mark_email_handled", { p_id: b }), { okToast: "סומן כטופל" }); break;
    case "review-create": openFormFromEmail(b); break;
    case "prod-add": {
      const n = gv("pr-n"); if (!n) { toast("חסר שם המוצר"); break; }
      act(() => B.addProduct({ name: n, unit: gv("pr-u") || "kg", site_price: toNum(gv("pr-p")) }), { okToast: "המוצר נוסף" });
      break;
    }
    case "prod-toggle": { const p = D.productsById[b]; act(() => B.updateProduct(b, { active: !p.active })); break; }
    case "prod-unit": act(() => B.updateProduct(b, { unit: c === "unit" ? "unit" : "kg" })); break;
    case "m-close": closeModal(); break;
    case "pmode": ui.modal.mode = b || null; render(); break;
    case "m-pasthist": {
      const m = ui.modal;
      // keep what was typed, then fill in the last price paid for each product (nothing is saved until שמירה)
      const typed = {}; document.querySelectorAll("[data-cprice]").forEach((el) => { typed[el.dataset.cprice] = el.value; });
      ui.busy = true; render();
      B.morning({ action: "price_history", client_id: m.cid }).then((r) => {
        m.fill = { ...typed };
        for (const p of r.prices || []) m.fill[p.product_id] = String(p.price);
        const diff = (r.prices || []).filter((p) => p.regular != null && p.price !== p.regular).length;
        m.info = r.prices?.length ? "נמצאו " + r.prices.length + " מחירים ב-" + r.documents + " מסמכים מהשנה האחרונה (" + diff + " שונים מהרגיל). בדקו ולחצו שמירה." : "לא נמצאו מסמכים עם מוצרים מהקטלוג בשנה האחרונה.";
        if (r.prices?.length && m.mode === undefined && !client(m.cid).price_mode) m.mode = "special";
      }).catch((e) => { m.err = e.message; }).finally(() => { ui.busy = false; render(); });
      break;
    }
    case "mem-del": act(() => B.forgetMemory(b), { okToast: "הוסר מהזיכרון של אמילי" }); break;
    case "req-done": act(() => B.setRequestStatus(b, "done"), { okToast: "הבקשה סומנה כבוצעה" }); break;
    case "req-decline": act(() => B.setRequestStatus(b, "declined"), { okToast: "הבקשה בוטלה" }); break;
    case "req-open": act(() => B.setRequestStatus(b, "open"), { okToast: "הבקשה פתוחה שוב" }); break;
    case "m-ok": { const run = modalRun; ui.modal = null; modalRun = null; render(); if (run) run(); break; }
    case "m-csv": runCSV(); break;
    case "m-copy": { const ta = document.getElementById("csvtext"); try { navigator.clipboard.writeText(ta.value).then(() => toast("הועתק"), () => { ta.select(); toast("סמנו והעתיקו ידנית"); }); } catch { ta.select(); } break; }
    case "m-prices": {
      const m = ui.modal, rows = [];
      for (const el of document.querySelectorAll("[data-cprice]")) {
        const raw = el.value.trim(); if (!raw) continue;
        const n = toNum(raw); if (n == null || n <= 0) { m.err = "מחיר לא תקין: " + D.productsById[el.dataset.cprice].name; render(); return; }
        if ((D.priceMap[m.cid] || {})[el.dataset.cprice] !== n) rows.push({ client_id: m.cid, product_id: el.dataset.cprice, price: n, updated_by: "admin" });
      }
      const modeChanged = m.mode !== undefined && m.mode !== (client(m.cid).price_mode || null);
      ui.modal = null;
      if (rows.length || modeChanged) act(async () => { if (modeChanged) await B.updateClient(m.cid, { price_mode: m.mode }); if (rows.length) await B.upsertClientPrices(rows); }, { okToast: "המחירון נשמר" }); else render();
      break;
    }
    case "m-save": saveForm(); break;
    case "m-addrow": syncForm(); ui.modal.rows.push({}); render(); break;
    case "m-rmrow": syncForm(); ui.modal.rows.splice(Number(b), 1); if (!ui.modal.rows.length) ui.modal.rows.push({}); render(); break;
  }
});
document.addEventListener("input", (e) => {
  const el = e.target;
  if (el.dataset.key) { ui.drafts[el.dataset.key] = el.value; delete ui.errs[el.dataset.key]; }
  if (el.dataset.adda) (ui.adding[el.dataset.adda] ||= {}).a = el.value;
  if (el.dataset.search === "clients") { ui.clientQ = el.value; render(); }
  if (el.dataset.search === "formclient" && ui.modal) { syncForm(); ui.modal.values.client_q = el.value; render(); }
});
document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.dataset.addp) { (ui.adding[el.dataset.addp] ||= {}).p = el.value; render(); }
  if (el.dataset.row != null && ui.modal?.type === "form") { syncForm(); render(); }
  // a new tag: its default permissions (only those this admin may give)
  if (el.dataset.utag && ui.modal?.type === "user") { syncUserForm(); const ok = allowedPerms(me()); ui.modal.v.perms = defaultPerms(ui.modal.v.tag).filter((k) => ok.includes(k)); render(); }
  if (el.id === "f-client" && ui.modal && !ui.modal.id) { syncForm(); render(); }
  if (el.id === "d-photo" && ui.modal?.type === "deliver" && el.files && el.files[0]) {
    const m = ui.modal; m.receiver = gv("d-recv");
    if (m.photoUrl) URL.revokeObjectURL(m.photoUrl);
    m.photo = el.files[0]; m.photoUrl = URL.createObjectURL(m.photo); render();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && ui.modal) { closeModal(); return; }
  const el = e.target;
  if (e.key === "Enter" && el.dataset?.key) { e.preventDefault(); const [o, i] = el.dataset.key.split(":"); confirmItem(o, i); }
  if (e.key === "Enter" && el.dataset?.adda) { e.preventDefault(); addItem(el.dataset.adda); }
});
document.addEventListener("submit", (e) => {
  if (e.target.id !== "loginForm") return;
  e.preventDefault();
  login(gv("lu"), document.getElementById("lp").value);
});

/* ---------- start ---------- */
// Pick up changes made on other devices. Skipped while a form is open so nothing typed is lost.
setInterval(async () => {
  if (!ui.role || document.hidden || ui.modal || ui.busy) return;
  await reload(); if (!ui.modal && !ui.busy) render();
}, REFRESH_MS);
document.addEventListener("visibilitychange", async () => { if (!document.hidden && ui.role) { await reload(); render(); } });

(async () => {
  const role = await B.restore();
  if (role) { ui.role = role; ui.screen = "home"; await reload(); startScreen(); }
  else ui.screen = "login";
  render();
})();
