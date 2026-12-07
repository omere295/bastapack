// Users and permissions (migration 0029). Called by the app with the signed-in user's login.
//   {action: "list"}                                         → every user (for whoever may manage users)
//   {action: "create", username, display_name, password, tag, perms}
//   {action: "update", id, display_name?, password?, tag?, perms?, active?}
//   {action: "delete", id}
// The rules (who may change whom, which permissions) are in ../_shared/users.js (a copy of web/lib/users.js).
// A user's login gets app_metadata {role, tag, perms}: role "admin" or "employee" is what the database checks.
// Switching a user off blocks his login (ban) and the app signs him out on its next refresh.

import { checkUserChange, usernameEmail } from "../_shared/users.js";

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
class UserError extends Error {}

async function sb(path: string, init: RequestInit = {}) {
  const res = await fetch(SB_URL + path, { ...init, headers: { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json", ...(init.headers || {}) } });
  const t = await res.text(); let d: any = null; try { d = t ? JSON.parse(t) : null; } catch { d = { raw: t }; }
  if (!res.ok) {
    const m = String(d?.msg || d?.message || d?.error_description || d?.error || res.status);
    throw new UserError(/already.*registered|exists/i.test(m) ? "שם המשתמש תפוס" : /password/i.test(m) ? "הסיסמה לא התקבלה: " + m : "שגיאה: " + m);
  }
  return d;
}

/** The signed-in caller, checked with Supabase Auth (not just decoded). */
async function callerId(req: Request) {
  const auth = req.headers.get("authorization") || "";
  const r = await fetch(SB_URL + "/auth/v1/user", { headers: { apikey: SB_KEY, Authorization: auth } });
  if (!r.ok) return null;
  return (await r.json())?.id || null;
}

const meta = (row: any, role: string) => ({ app_metadata: { role, tag: row.tag, perms: row.perms }, user_metadata: { display_name: row.display_name } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "בקשה לא תקינה" }, 400); }
  try {
    const uid = await callerId(req);
    if (!uid) return json({ error: "צריך להתחבר מחדש" }, 401);
    const users: any[] = await sb("/rest/v1/staff_users?select=*&order=created_at");
    const caller = users.find((u) => u.id === uid);
    if (!caller || caller.active === false || (caller.tag !== "super_admin" && !(caller.perms || []).includes("users")))
      return json({ error: "אין הרשאה לנהל משתמשים" }, 403);

    if (b.action === "list") {
      const auth = await sb("/auth/v1/admin/users?per_page=500");
      const last = new Map((auth?.users || []).map((u: any) => [u.id, u.last_sign_in_at]));
      return json({ users: users.map((u) => ({ ...u, last_sign_in_at: last.get(u.id) || null })) });
    }
    if (!["create", "update", "delete"].includes(b.action)) return json({ error: "פעולה לא מוכרת" }, 400);
    const check: any = checkUserChange(caller, users, b);
    if (check.error) return json({ error: check.error }, 400);
    const row = check.row;

    if (b.action === "create") {
      const made = await sb("/auth/v1/admin/users", { method: "POST", body: JSON.stringify({ email: usernameEmail(row.username), password: String(b.password), email_confirm: true, ...meta(row, check.role) }) });
      try {
        await sb("/rest/v1/staff_users", { method: "POST", body: JSON.stringify({ id: made.id, ...row }) });
      } catch (e) {
        await sb("/auth/v1/admin/users/" + made.id, { method: "DELETE" }).catch(() => {});
        throw e;
      }
      return json({ ok: true, id: made.id });
    }
    if (b.action === "update") {
      await sb("/auth/v1/admin/users/" + b.id, { method: "PUT", body: JSON.stringify({ ...meta(row, check.role),
        ...(b.password ? { password: String(b.password) } : {}), ban_duration: row.active ? "none" : "876000h" }) });
      await sb("/rest/v1/staff_users?id=eq." + b.id, { method: "PATCH", body: JSON.stringify({ display_name: row.display_name, tag: row.tag, perms: row.perms, active: row.active, updated_at: new Date().toISOString() }) });
      return json({ ok: true });
    }
    await sb("/auth/v1/admin/users/" + b.id, { method: "DELETE" }); // the staff_users row goes with it (on delete cascade)
    return json({ ok: true });
  } catch (e) {
    return json({ error: e instanceof UserError ? e.message : "שגיאה: " + (e as Error).message }, e instanceof UserError ? 400 : 500);
  }
});
