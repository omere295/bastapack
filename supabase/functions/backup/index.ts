// Full data backup (migration 0031). Called from SQL by the operator: `select public.backup_cron();`
//   → reads every public table and the login list, saves one JSON file in the private "backups" bucket
//     (backups/<UTC time>.json) and returns a signed link valid for 7 days, to open and save the file.
// Not called by the app. Only calls carrying the Vault cron key (x-cron-key) are accepted.
// Not included: login passwords (Supabase keeps them hashed; staff set new ones after a restore), function secrets
// (they stay in Supabase), Storage files (delivery proof expires after 5 days; notes are fetched again from morning).
// Restore: insert each table's rows in the order of TABLES below, with `set session_replication_role = replica`
// (docs/OPERATIONS.md §8).

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const sb = { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

/** Every table in the public schema, parents before children (the restore order). */
export const TABLES = [
  "settings", "holidays", "products", "clients", "client_prices", "orders", "order_items", "activity_log",
  "email_inbox", "delivery_routes", "deliveries", "geocode_cache", "staff_users", "whatsapp_allowed",
  "wa_messages", "wa_pending", "wa_locks", "assistant_memory", "app_requests",
];
const PAGE = 1000;

async function rows(table: string) {
  const out: unknown[] = [];
  for (let from = 0; ; from += PAGE) {
    const r = await fetch(`${SB_URL}/rest/v1/${table}?select=*`, { headers: { ...sb, Range: `${from}-${from + PAGE - 1}`, "Range-Unit": "items" } });
    if (!r.ok) throw new Error(`${table}: ${r.status} ${await r.text()}`);
    const page = await r.json();
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

async function logins() {
  const out: unknown[] = [];
  for (let page = 1; ; page++) {
    const r = await fetch(`${SB_URL}/auth/v1/admin/users?page=${page}&per_page=200`, { headers: sb });
    if (!r.ok) throw new Error(`auth users: ${r.status}`);
    const users = (await r.json()).users || [];
    for (const u of users) out.push({ id: u.id, email: u.email, created_at: u.created_at, last_sign_in_at: u.last_sign_in_at, banned_until: u.banned_until ?? null, app_metadata: u.app_metadata, user_metadata: u.user_metadata });
    if (users.length < 200) return out;
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const key = req.headers.get("x-cron-key") || "";
  const ok = key && await fetch(`${SB_URL}/rest/v1/rpc/check_cron_key`, { method: "POST", headers: { ...sb, "Content-Type": "application/json" }, body: JSON.stringify({ p_key: key }) }).then((r) => r.json()).catch(() => false);
  if (ok !== true) return json({ error: "forbidden" }, 403);

  try {
    const made = new Date().toISOString();
    const data: Record<string, unknown[]> = {};
    for (const t of TABLES) data[t] = await rows(t);
    const body = JSON.stringify({ app: "bastapack", made_at: made, project: new URL(SB_URL).hostname.split(".")[0], tables: TABLES, counts: Object.fromEntries(TABLES.map((t) => [t, data[t].length])), logins: await logins(), data });
    const path = `${made.replace(/[:.]/g, "-")}.json`;
    const up = await fetch(`${SB_URL}/storage/v1/object/backups/${path}`, { method: "POST", headers: { ...sb, "Content-Type": "application/json", "x-upsert": "true" }, body });
    if (!up.ok) throw new Error(`upload: ${up.status} ${await up.text()}`);
    const s = await fetch(`${SB_URL}/storage/v1/object/sign/backups/${path}`, { method: "POST", headers: { ...sb, "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: 7 * 24 * 3600 }) }).then((r) => r.json());
    return json({ file: path, bytes: body.length, counts: Object.fromEntries(TABLES.map((t) => [t, data[t].length])), url: s?.signedURL ? `${SB_URL}/storage/v1${s.signedURL}&download=${path}` : null });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
