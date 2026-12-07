// Opens a morning delivery note in a new browser tab (migration 0030). Called by the app (staff and admins).
//   {action: "note", order_id} → {url}: the note's PDF, copied into the private "docs" bucket and given a signed link
//   valid for one hour. morning's own link downloads the file ("attachment"), so phones did not show it; a link to
//   our copy opens in the phone's and the computer's own PDF viewer (zoom, share, print).
// Secrets: MORNING_API_KEY_ID, MORNING_API_KEY_SECRET (only to ask morning for a fresh link when the saved one fails).

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SANDBOX = Deno.env.get("MORNING_ENV") === "sandbox";
const TOKEN_URL = SANDBOX ? "https://api.sandbox.morning.dev/idp/v1/oauth/token" : "https://api.morning.co/idp/v1/oauth/token";
const API = SANDBOX ? "https://sandbox.d.greeninvoice.co.il/api/v1" : "https://api.greeninvoice.co.il/api/v1";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
class UserError extends Error {}

const sbHeaders = { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY };

/** The caller's role, checked with Supabase Auth. */
async function callerRole(req: Request) {
  const r = await fetch(SB_URL + "/auth/v1/user", { headers: { apikey: SB_KEY, Authorization: req.headers.get("authorization") || "" } });
  if (!r.ok) return null;
  return (await r.json())?.app_metadata?.role ?? null;
}

async function freshLink(docId: string) {
  const id = Deno.env.get("MORNING_API_KEY_ID"), secret = Deno.env.get("MORNING_API_KEY_SECRET");
  if (!id || !secret) return null;
  const t = await fetch(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ grant_type: "client_credentials", client_id: id, client_secret: secret }) }).then((r) => r.json()).catch(() => null);
  if (!t?.accessToken) return null;
  const l = await fetch(API + "/documents/" + docId + "/download/links", { headers: { Authorization: "Bearer " + t.accessToken } }).then((r) => r.json()).catch(() => null);
  return l?.he || l?.origin || null;
}

async function pdfFrom(url: string | null) {
  if (!url) return null;
  const r = await fetch(url).catch(() => null);
  if (!r || !r.ok) return null;
  const b = new Uint8Array(await r.arrayBuffer());
  return b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 ? b : null; // "%PDF"
}

async function note(orderId: string) {
  const r = await fetch(SB_URL + "/rest/v1/orders?id=eq." + encodeURIComponent(orderId) + "&select=id,number,morning_doc_id,morning_doc_number,morning_doc_url", { headers: sbHeaders });
  const [o] = r.ok ? await r.json() : [];
  if (!o?.morning_doc_id) throw new UserError("להזמנה אין תעודת משלוח במורנינג");
  const pdf = (await pdfFrom(o.morning_doc_url)) || (await pdfFrom(await freshLink(o.morning_doc_id)));
  if (!pdf) throw new UserError("לא הצלחנו להוריד את התעודה ממורנינג. נסו שוב בעוד רגע.");
  const path = "notes/" + o.id + ".pdf";
  const up = await fetch(SB_URL + "/storage/v1/object/docs/" + path, { method: "POST", headers: { ...sbHeaders, "Content-Type": "application/pdf", "x-upsert": "true", "cache-control": "60" }, body: pdf });
  if (!up.ok) throw new Error("storage " + up.status + " " + (await up.text()));
  const s = await fetch(SB_URL + "/storage/v1/object/sign/docs/" + path, { method: "POST", headers: { ...sbHeaders, "Content-Type": "application/json" }, body: JSON.stringify({ expiresIn: 3600 }) }).then((x) => x.json());
  if (!s?.signedURL) throw new Error("no signed link");
  return { url: SB_URL + "/storage/v1" + s.signedURL, number: o.morning_doc_number };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let b: any;
  try { b = await req.json(); } catch { return json({ error: "בקשה לא תקינה" }, 400); }
  try {
    const role = await callerRole(req);
    if (!["admin", "employee"].includes(role)) return json({ error: "אין הרשאה" }, 403);
    if (b.action === "note" && b.order_id) return json(await note(String(b.order_id)));
    return json({ error: "פעולה לא מוכרת" }, 400);
  } catch (e) {
    return json({ error: e instanceof UserError ? e.message : "שגיאה: " + (e as Error).message }, e instanceof UserError ? 400 : 500);
  }
});
