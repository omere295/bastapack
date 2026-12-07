// Talks to Supabase over plain HTTPS (no extra libraries).
//   Auth:     /auth/v1/token
//   Tables:   /rest/v1/<table>
//   Actions:  /rest/v1/rpc/<function>   (rules live in supabase/migrations/0002_packing_functions.sql)
// Errors from the database come back in Hebrew and are shown to staff as-is.

const STORE_KEY = "bastapack-session";

const store = {
  get() { try { return JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch { return null; } },
  set(v) { try { localStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch { /* private mode */ } },
  clear() { try { localStorage.removeItem(STORE_KEY); } catch { /* ignore */ } },
};

import { usernameEmail } from "./users.js";

/** The signed-in user's id (the token's "sub"). */
export function userIdFromToken(token) {
  try { return JSON.parse(decodeURIComponent(escape(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))))).sub || null; } catch { return null; }
}

export function roleFromToken(token) {
  try {
    const payload = JSON.parse(decodeURIComponent(escape(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")))));
    return (payload.app_metadata && payload.app_metadata.role) || null;
  } catch { return null; }
}

export class SupabaseBackend {
  constructor({ url, key, logins }) {
    this.url = url; this.key = key; this.logins = logins;
    this.session = store.get();
  }

  get role() { return this.session ? roleFromToken(this.session.access_token) : null; }

  async signIn(username, password) {
    const u = String(username || "").trim().toLowerCase();
    if (!u) throw new Error("שם משתמש או סיסמה שגויים");
    // the two first logins have fixed addresses; users added in the app use usernameEmail() (web/lib/users.js)
    const email = u.includes("@") ? u : (this.logins && this.logins[u]) || usernameEmail(u);
    const res = await fetch(this.url + "/auth/v1/token?grant_type=password", {
      method: "POST", headers: { apikey: this.key, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) throw new Error(res.status === 400 ? "שם משתמש או סיסמה שגויים" : "אין חיבור לשרת. נסו שוב.");
    this._save(await res.json());
    if (!this.role) { this.signOut(); throw new Error("למשתמש הזה אין הרשאה לאפליקציה"); }
    return this.role;
  }

  async restore() {
    if (!this.session) return null;
    try { await this._fresh(); } catch { this.signOut(); return null; }
    return this.role;
  }

  signOut() { this.session = null; store.clear(); }

  _save(s) {
    this.session = { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: Date.now() + (s.expires_in || 3600) * 1000 };
    store.set(this.session);
  }

  async _fresh() {
    if (!this.session) throw new Error("נא להתחבר מחדש");
    if (Date.now() < this.session.expires_at - 60000) return;
    const res = await fetch(this.url + "/auth/v1/token?grant_type=refresh_token", {
      method: "POST", headers: { apikey: this.key, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: this.session.refresh_token }),
    });
    if (!res.ok) throw new Error("נא להתחבר מחדש");
    this._save(await res.json());
  }

  async _req(path, { method = "GET", body, prefer } = {}) {
    await this._fresh();
    const headers = { apikey: this.key, Authorization: "Bearer " + this.session.access_token, "Content-Type": "application/json" };
    if (prefer) headers.Prefer = prefer;
    let res;
    try { res = await fetch(this.url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch { throw new Error("אין חיבור לאינטרנט. השינוי לא נשמר."); }
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error((data && (data.message || data.error_description)) || "שגיאה בשמירה");
    return data;
  }

  /** Everything the screens need. Admin also receives deleted orders (for Trash). */
  async loadAll(sinceDate) {
    const admin = this.role === "admin";
    const q = (t, s) => this._req("/rest/v1/" + t + s);
    const uid = this.session ? userIdFromToken(this.session.access_token) : null;
    const [orders, products, clients, holidays, settings, prices, review, memory, deliveries, requests, me] = await Promise.all([
      q("orders", "?select=*,order_items(*)&or=(delivery_date.gte." + sinceDate + ",status.eq.new)&order=delivery_date,number"),
      q("products", "?select=*&order=name"),
      this._all("/rest/v1/clients?select=*&order=business_name"),
      q("holidays", "?select=*&order=day"),
      q("settings", "?select=*"),
      admin ? q("client_prices", "?select=*") : Promise.resolve([]),
      admin ? q("email_inbox", "?select=id,gmail_id,received_at,subject,problem,parsed&status=eq.review&order=received_at.desc") : Promise.resolve([]),
      admin ? q("assistant_memory", "?select=id,fact,client_id,taught_by,created_at,clients(business_name)&deleted_at=is.null&order=created_at") : Promise.resolve([]),
      q("deliveries", "?select=*&delivered_at=gte." + sinceDate),
      admin ? q("app_requests", "?select=*&order=created_at.desc&limit=60") : Promise.resolve([]),
      // this user's tag and permissions (migration 0029); none yet → the app uses the role's defaults
      uid ? q("staff_users", "?select=*&id=eq." + uid).then((r) => r[0] || null).catch(() => null) : Promise.resolve(null),
    ]);
    return { orders, products, clients, holidays, settings, prices, review, memory, deliveries, requests, me };
  }

  /** Reads every row of a list, 1000 at a time (the server returns at most 1000 per request). */
  async _all(path) {
    const out = [];
    for (let from = 0; from < 50000; from += 1000) {
      const page = await this._req(path + "&limit=1000&offset=" + from);
      out.push(...page);
      if (page.length < 1000) break;
    }
    return out;
  }

  /** Past orders of one kind between two dates (inclusive), newest day first. Read only. */
  loadHistory(kind, from, to) {
    return this._all("/rest/v1/orders?select=*,order_items(*)&deleted_at=is.null&kind=eq." + kind + "&delivery_date=gte." + from + "&delivery_date=lte." + to + "&order=delivery_date.desc,number");
  }

  loadLog() { return this._req("/rest/v1/activity_log?select=*&order=at.desc&limit=200"); }

  rpc(name, args) { return this._req("/rest/v1/rpc/" + name, { method: "POST", body: args }); }

  async loadRoute(day) {
    const rows = await this._req("/rest/v1/delivery_routes?day=eq." + day + "&select=*");
    return rows[0] || null;
  }

  /** Uploads a delivery proof file (photo or signature) to the private "deliveries" bucket. */
  async upload(path, blob, type) {
    await this._fresh();
    let res;
    try {
      res = await fetch(this.url + "/storage/v1/object/deliveries/" + path, { method: "POST",
        headers: { apikey: this.key, Authorization: "Bearer " + this.session.access_token, "Content-Type": type, "x-upsert": "false" }, body: blob });
    } catch { throw new Error("אין חיבור לאינטרנט. הקובץ לא עלה."); }
    if (!res.ok) throw new Error("העלאת הקובץ נכשלה");
  }

  /** A link (valid one hour) to a delivery proof file. Only admins may open them. */
  async fileUrl(path) {
    const d = await this._req("/storage/v1/object/sign/deliveries/" + path, { method: "POST", body: { expiresIn: 3600 } });
    return this.url + "/storage/v1" + d.signedURL;
  }

  /** A link (one hour) to an order's morning delivery note, served by us so it opens in the browser (docs function, 0030). */
  async noteLink(orderId) { return (await this._fn("docs", { action: "note", order_id: orderId }, "לא הצלחתי לפתוח את התעודה")).url; }

  /** Saves a PDF the app made in the private "docs" bucket (replacing the last one at that path) and returns a link (one hour). */
  async docLink(path, blob) {
    await this._fresh();
    let res;
    try {
      res = await fetch(this.url + "/storage/v1/object/docs/" + path, { method: "POST",
        headers: { apikey: this.key, Authorization: "Bearer " + this.session.access_token, "Content-Type": "application/pdf", "x-upsert": "true", "cache-control": "60" }, body: blob });
    } catch { throw new Error("אין חיבור לאינטרנט"); }
    if (!res.ok) throw new Error("שמירת הקובץ נכשלה");
    const d = await this._req("/storage/v1/object/sign/docs/" + path, { method: "POST", body: { expiresIn: 3600 } });
    return this.url + "/storage/v1" + d.signedURL;
  }

  /** Users and permissions (users Edge Function): {action: "list" | "create" | "update" | "delete", ...}. */
  users(body) { return this._fn("users", body, "ניהול המשתמשים נכשל"); }

  /** Calls the route Edge Function: {action: "optimize" | "reorder" | "progress", day, order?}. */
  route(body) { return this._fn("route", body, "חישוב המסלול נכשל"); }

  async _fn(name, body, fallback) {
    await this._fresh();
    let res;
    try {
      res = await fetch(this.url + "/functions/v1/" + name, {
        method: "POST", headers: { apikey: this.key, Authorization: "Bearer " + this.session.access_token, "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
    } catch { throw new Error("אין חיבור לאינטרנט"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || fallback);
    return data;
  }

  /** Calls the morning Edge Function: {action: "test" | "sync_clients" | "sync_items" | "fire" | "price_history", order_id?, client_id?}. */
  async morning(body) {
    await this._fresh();
    let res;
    try {
      res = await fetch(this.url + "/functions/v1/morning", {
        method: "POST", headers: { apikey: this.key, Authorization: "Bearer " + this.session.access_token, "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
    } catch { throw new Error("אין חיבור לאינטרנט"); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "החיבור למורנינג נכשל");
    return data;
  }

  /** The order's delivery note (תעודת משלוח) as a PDF from morning: {blob, url}. Staff and admin. */
  async deliveryNote(orderId) {
    await this._fresh();
    let res;
    try {
      res = await fetch(this.url + "/functions/v1/morning", {
        method: "POST", headers: { apikey: this.key, Authorization: "Bearer " + this.session.access_token, "Content-Type": "application/json" }, body: JSON.stringify({ action: "doc_pdf", order_id: orderId }),
      });
    } catch { throw new Error("אין חיבור לאינטרנט"); }
    if (!res.ok) { const data = await res.json().catch(() => ({})); throw new Error(data.error || "לא הצלחנו לפתוח את התעודה"); }
    return { blob: await res.blob(), url: res.headers.get("X-Doc-Url") };
  }

  upsertClientPrices(rows) {
    return this._req("/rest/v1/client_prices?on_conflict=client_id,product_id", { method: "POST", body: rows, prefer: "resolution=merge-duplicates" });
  }
  addClient(row) { return this._req("/rest/v1/clients", { method: "POST", body: row, prefer: "return=representation" }); }
  /** A change request Emily recorded (migration 0025): status done / declined / open again. */
  setRequestStatus(id, status) { return this._req("/rest/v1/app_requests?id=eq." + id, { method: "PATCH", body: { status, done_at: status === "open" ? null : new Date().toISOString() } }); }
  forgetMemory(id) { return this._req("/rest/v1/assistant_memory?id=eq." + id, { method: "PATCH", body: { deleted_at: new Date().toISOString() } }); }
  updateClient(id, patch) { return this._req("/rest/v1/clients?id=eq." + id, { method: "PATCH", body: patch }); }
  addProduct(row) { return this._req("/rest/v1/products", { method: "POST", body: row }); }
  updateProduct(id, patch) { return this._req("/rest/v1/products?id=eq." + id, { method: "PATCH", body: patch }); }
  addHoliday(day, note) { return this._req("/rest/v1/holidays", { method: "POST", body: { day, note } }); }
  removeHoliday(day) { return this._req("/rest/v1/holidays?day=eq." + day, { method: "DELETE" }); }
  setSetting(key, value) {
    return this._req("/rest/v1/settings?on_conflict=key", { method: "POST", body: { key, value }, prefer: "resolution=merge-duplicates" });
  }
}
