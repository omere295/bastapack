// Users and permissions (migration 0029). Shared by the app, the demo, the tests and the `users` Edge Function
// (supabase/functions/_shared/users.js must be an exact copy; tests/logic.test.mjs checks it).
//
// Every user has a tag (Super Admin, Admin, Employee, Driver) that gives default permissions, and the permissions can
// then be changed user by user. The super admin always has everything, including managing users and admins.
// The database knows two levels, from the login's role: "admin" (manager actions) and "employee" (packing and
// deliveries). A user gets "admin" when his tag is Admin/Super Admin or any manager permission is ticked.

export const PERMS = [
  ["private", "הזמנות פרטיות"],
  ["business", "צפייה בהזמנות עסקיות"],
  ["business_pack", "אריזת הזמנות עסקיות"],
  ["prep", "הכנה"],
  ["deliver", "משלוחים"],
  ["prices", "מחירים, סכומים והפרשי מחיר"],
  ["edit", "יצירה, עריכה ומחיקה של הזמנות"],
  ["fire", "הפקה במורנינג (FIRE)"],
  ["settings", "הגדרות"],
  ["users", "ניהול משתמשים"],
];
export const PERM_KEYS = PERMS.map(([k]) => k);
/** Permissions that need the manager level in the database. */
export const MANAGER_PERMS = ["prices", "edit", "fire", "settings", "users"];

export const TAGS = [
  ["super_admin", "סופר אדמין"],
  ["admin", "מנהל"],
  ["employee", "עובד"],
  ["driver", "נהג"],
];
export const tagName = (t) => (TAGS.find(([k]) => k === t) || [null, t || ""])[1];

const DEFAULTS = {
  super_admin: PERM_KEYS,
  admin: PERM_KEYS.filter((k) => k !== "users"),
  employee: ["private", "business", "business_pack", "prep", "deliver"],
  driver: ["deliver"],
};
export const defaultPerms = (tag) => [...(DEFAULTS[tag] || [])];

/** Clean permission list for a tag: the super admin always has all of them. */
export function cleanPerms(tag, perms) {
  if (tag === "super_admin") return [...PERM_KEYS];
  const p = perms || [];
  // packing business orders means seeing them too
  return PERM_KEYS.filter((k) => p.includes(k) || (k === "business" && p.includes("business_pack")));
}

/** The role the database sees for this user. */
export const roleFor = (tag, perms) =>
  tag === "super_admin" || tag === "admin" || cleanPerms(tag, perms).some((k) => MANAGER_PERMS.includes(k)) ? "admin" : "employee";

/** Who may change whom: only the super admin manages admins and super admins; a user with "users" manages
 *  employees and drivers, and may only give them the permissions he has himself (no manager permissions). */
export function canManage(caller, targetTag) {
  if (!caller || caller.active === false) return false;
  if (caller.tag === "super_admin") return true;
  return (caller.perms || []).includes("users") && (targetTag === "employee" || targetTag === "driver");
}
export function allowedPerms(caller) {
  if (!caller) return [];
  if (caller.tag === "super_admin") return [...PERM_KEYS];
  return PERM_KEYS.filter((k) => !MANAGER_PERMS.includes(k) && (caller.perms || []).includes(k));
}

/** A username: Hebrew or English letters, digits, dot, dash, underscore; 2–30 characters (Hebrew names up to 15). */
export const validUsername = (u) => /^[\p{L}\p{N}._-]{2,30}$/u.test(String(u || "").trim()) && usernameEmail(u).split("@")[0].length <= 64;
export const normUsername = (u) => String(u || "").trim().toLowerCase();

/** The login email behind a username. The two first logins keep their own addresses; other usernames become
 *  <name>@team.bastadagim.co.il (non-English names are written as hex, since email addresses cannot hold Hebrew). */
export const FIXED_LOGINS = { basta: "staff@bastadagim.co.il", admin: "admin@bastadagim.co.il" };
export function usernameEmail(u) {
  const n = normUsername(u);
  if (FIXED_LOGINS[n]) return FIXED_LOGINS[n];
  const local = /^[a-z0-9._-]+$/.test(n) ? n : "u-" + [...new TextEncoder().encode(n)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return local + "@team.bastadagim.co.il";
}

/**
 * Checks a change to the users list against the rules, for the app (demo) and the users Edge Function alike.
 * caller: the signed-in user's row. users: all rows. req: {action: "create" | "update" | "delete", id?, username?,
 * display_name?, password?, tag?, perms?, active?}.
 * Returns {error} or {row, role} (row: the user's new username, display_name, tag, perms, active).
 */
export function checkUserChange(caller, users, req) {
  const err = (error) => ({ error });
  if (!caller || caller.active === false) return err("אין הרשאה");
  if (caller.tag !== "super_admin" && !(caller.perms || []).includes("users")) return err("אין הרשאה לנהל משתמשים");
  const before = req.id ? users.find((u) => u.id === req.id) : null;
  if (req.action !== "create" && !before) return err("המשתמש לא נמצא");
  const self = before && before.id === caller.id;
  const tag = req.tag ?? before?.tag;
  if (!TAGS.some(([k]) => k === tag)) return err("תפקיד לא תקין");
  if (before && !canManage(caller, before.tag)) return err("רק סופר אדמין יכול לשנות את " + tagName(before.tag) + " " + (before.display_name || before.username));
  if (!canManage(caller, tag)) return err("רק סופר אדמין יכול לתת תפקיד " + tagName(tag));
  const otherSupers = users.filter((u) => u.tag === "super_admin" && u.active !== false && u.id !== before?.id).length;
  if (req.action === "delete") {
    if (self) return err("אי אפשר למחוק את המשתמש שלך");
    if (before.tag === "super_admin" && !otherSupers) return err("חייב להישאר לפחות סופר אדמין אחד");
    return { row: before, role: roleFor(before.tag, before.perms) };
  }
  if (req.password != null && req.password !== "" && String(req.password).length < 6) return err("סיסמה של 6 תווים לפחות");
  let username = before?.username;
  if (req.action === "create") {
    username = normUsername(req.username);
    if (!validUsername(username)) return err("שם משתמש: 2–30 אותיות (עברית או אנגלית), ספרות, נקודה או מקף");
    if (users.some((u) => normUsername(u.username) === username) || FIXED_LOGINS[username]) return err("שם המשתמש תפוס");
    if (!req.password) return err("חסרה סיסמה");
  }
  let perms = cleanPerms(tag, req.perms ?? (before && tag === before.tag ? before.perms : defaultPerms(tag)));
  if (caller.tag !== "super_admin") {
    const ok = allowedPerms(caller);
    if (perms.some((k) => !ok.includes(k))) return err("אפשר לתת רק הרשאות שיש לך, בלי הרשאות מנהל");
  }
  const active = req.active ?? before?.active ?? true;
  if (self && (tag !== before.tag || active === false || perms.join() !== cleanPerms(before.tag, before.perms).join()))
    return err("אי אפשר לשנות את התפקיד, ההרשאות או ההשבתה של המשתמש שלך");
  if (before && before.tag === "super_admin" && (tag !== "super_admin" || active === false) && !otherSupers) return err("חייב להישאר לפחות סופר אדמין אחד");
  const display_name = String(req.display_name ?? before?.display_name ?? "").trim().slice(0, 60);
  return { row: { username, display_name, tag, perms, active }, role: roleFor(tag, perms) };
}
