import { test } from "node:test";
import assert from "node:assert/strict";
import { todayIL, addDays, weekday, isDeliveryDay, isOpenDay, nextDeliveryDay, dayParts, dayLabel } from "../web/lib/days.js";
import { privateUnitPrice, privateItemDiff, privateOrderDiff, businessTotal, handlingFee, parseAmount, formatShekel, round2, lineTotal, wholeShekel, priceForTotal, perUnitKgOf } from "../web/lib/money.js";
import { readFileSync } from "node:fs";
import { buildCsv, csvCell } from "../web/lib/csv.js";

// ---------- days ----------
test("today is computed in Israel time", () => {
  // 23:30 UTC on 26/10 is already 27/10 in Israel (UTC+2)
  assert.equal(todayIL(new Date("2026-10-26T23:30:00Z")), "2026-10-27");
});

test("working days: Mon–Fri deliver, Sunday pickup only, Saturday closed", () => {
  assert.equal(weekday("2026-11-15"), 0);           // Sunday
  assert.equal(isDeliveryDay("2026-11-15"), false);
  assert.equal(isOpenDay("2026-11-15"), true);
  assert.equal(isOpenDay("2026-11-14"), false);       // Saturday
  assert.equal(isDeliveryDay("2026-11-20"), true);    // Friday
  assert.equal(isDeliveryDay("2026-11-16", ["2026-11-16"]), false); // holiday
});

test("next delivery day skips the weekend and holidays", () => {
  assert.equal(nextDeliveryDay("2026-11-20"), "2026-11-23");                    // Fri → Mon
  assert.equal(nextDeliveryDay("2026-11-15", { inclusive: true }), "2026-11-16"); // Sun → Mon
  assert.equal(nextDeliveryDay("2026-11-17", { holidays: ["2026-11-18"] }), "2026-11-19");
});

test("day labels put Today/Tomorrow first", () => {
  assert.deepEqual(dayParts("2026-10-27", "2026-10-27"), { rel: "היום", base: "שלישי 27/10" });
  assert.equal(dayLabel("2026-10-28", "2026-10-27"), "מחר · רביעי 28/10");
  assert.equal(dayLabel("2026-10-29", "2026-10-27"), "חמישי 29/10");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

// ---------- money: private (numbers from real ClickEat orders) ----------
const tuna = { unit: "kg", ordered_count: 4, ordered_kg: 0.4, line_price: 168, confirmed: true, final_amount: 0.45 };

test("private price per kg = line price ÷ ordered kg", () => {
  assert.equal(privateUnitPrice(tuna), 420);
  assert.equal(round2(privateUnitPrice({ unit: "kg", ordered_kg: 0.66, line_price: 156 })), 236.36);
});

test("private difference for extra and missing weight", () => {
  assert.equal(privateItemDiff(tuna), 21);                                     // +50 g × ₪420
  assert.equal(privateItemDiff({ ...tuna, final_amount: 0.38 }), -8);          // −20 g = −₪8.40, whole shekels
  assert.equal(privateItemDiff({ ...tuna, confirmed: false }), 0);             // not weighed yet
});

test("private difference for per-unit items, added items and removed items", () => {
  const gyoza = { unit: "unit", ordered_count: 2, line_price: 60, confirmed: true, final_amount: 3 };
  assert.equal(privateItemDiff(gyoza), 30);
  const added = { unit: "kg", added_during_packing: true, confirmed: true, final_amount: 0.2, product_id: "p" };
  assert.equal(privateItemDiff(added, { site_price: 155 }), 31);
  assert.equal(privateItemDiff({ ...tuna, removed_at: "2026-11-15" }), -168);
  assert.equal(privateOrderDiff([tuna, gyoza, { ...added }], { p: { site_price: 155 } }), 82);
});

test("business total uses client prices and lists missing ones", () => {
  const items = [
    { product_id: "a", name: "סלמון", unit: "kg", ordered_kg: 6, confirmed: true, final_amount: 6.15 },
    { product_id: "b", name: "טונה", unit: "kg", ordered_kg: 2, confirmed: false },
    { product_id: "c", name: "פונזו", unit: "unit", ordered_count: 6 },
    { product_id: "d", name: "הוסר", unit: "kg", ordered_kg: 1, removed_at: "x" },
  ];
  const t = businessTotal(items, { a: 128, b: 360 });
  assert.equal(t.total, 787 + 720);                                            // 6.15 × 128 = 787.20 → 787
  assert.deepEqual(t.missing, ["פונזו"]);
  assert.equal(t.fee, null);
  assert.equal(t.shipping, null, "no delivery line without the delivery product");
});

test("amount parsing accepts commas and rejects bad input", () => {
  assert.deepEqual(parseAmount("0,45", "kg"), { value: 0.45 });
  assert.ok(parseAmount("", "kg").error);
  assert.ok(parseAmount("1.5", "unit").error);
  assert.ok(parseAmount("0", "kg").error);
  assert.deepEqual(parseAmount("0", "unit"), { value: 0 });
});

test("shekel formatting", () => {
  assert.equal(formatShekel(21), "₪21");
  assert.equal(formatShekel(-8.4), "−₪8.40");
});

// ---------- csv ----------
test("CSV puts Private, two empty lines, then Business", () => {
  const cols = [{ key: "num", label: "מספר" }, { key: "addr", label: "כתובת" }];
  const text = buildCsv([[{ num: "981", addr: "פלורנטין 18, תל אביב" }], [{ num: "B-1001", addr: 'אלנבי "64"' }]], cols);
  const lines = text.replace(/^﻿/, "").split("\r\n");
  assert.deepEqual(lines, ["מספר,כתובת", '981,"פלורנטין 18, תל אביב"', "", "", "מספר,כתובת", 'B-1001,"אלנבי ""64"""']);
  assert.ok(text.startsWith("﻿"));
  assert.equal(csvCell(null), "");
});


test("business handling fee: per kg of weighed items, final weight once packed", () => {
  const items = [
    { product_id: "salmon", unit: "kg", ordered_kg: 2, confirmed: true, final_amount: 2.15 },
    { product_id: "tuna", unit: "kg", ordered_kg: 1.5, confirmed: false },
    { product_id: "sauce", unit: "unit", ordered_count: 3 },
    { product_id: "fillet", unit: "kg", ordered_kg: null, ordered_count: 4, confirmed: false }, // pieces, not weighed yet
    { product_id: "gone", unit: "kg", ordered_kg: 9, removed_at: "2026-12-01" },
  ];
  assert.deepEqual(handlingFee(items, "fee", 1.7), { kg: 3.65, price: 1.7, amount: 6 });
  assert.equal(handlingFee([...items, { product_id: "fee", unit: "kg", ordered_kg: 3 }], "fee", 1.7), null, "not twice when it is already a line");
  assert.equal(handlingFee(items, "fee", null), null);
  assert.equal(handlingFee([{ product_id: "sauce", unit: "unit", ordered_count: 2 }], "fee", 1.7), null, "no weighed items, no fee");
  const t = businessTotal(items.slice(0, 2), { salmon: 100, tuna: 200, fee: 1.7 }, "fee");
  assert.equal(t.total, 215 + 300 + 6);
  assert.deepEqual(t.fee, { kg: 3.65, price: 1.7, amount: 6 });
});

test("product line totals are whole shekels", () => {
  assert.equal(lineTotal(1.234, 89.9), 111);                   // 110.94
  assert.equal(lineTotal(0.45, 99), 45);                       // 44.55
  assert.equal(lineTotal(1, 12.5), 13);                        // halves go up
  assert.equal(wholeShekel(-8.4), -8);
  assert.equal(wholeShekel(-0.4), 0);
});

test("the price sent to morning makes each document line come out in whole shekels", () => {
  for (const [q, p] of [[1.234, 89.9], [3.45, 128], [6.15, 128], [0.45, 99], [12.345, 47.5], [48, 14.5], [27.85, 33.3], [2.05, 1.7]]) {
    const total = lineTotal(q, p), price = priceForTotal(q, total, p);
    assert.equal(round2(q * price), total, q + " × " + price);
    assert.ok(Math.abs(price - p) <= 0.5 / q + 0.04, "price stays close: " + price + " for " + p);
  }
  assert.equal(priceForTotal(48, 696, 14.5), 14.5, "already whole: the price is kept");
});

test("oysters: a box of 48 counts as 5.5 kg for the handling fee", () => {
  const per = perUnitKgOf([{ id: "oy", box_units: 48, box_kg: 5.5 }, { id: "sauce" }]);
  assert.deepEqual(Object.keys(per), ["oy"]);
  const items = [{ product_id: "oy", unit: "unit", ordered_count: 96 }, { product_id: "salmon", unit: "kg", ordered_kg: 2 }];
  assert.equal(handlingFee(items, "fee", 1.7, per).kg, 13);    // 2 boxes = 11 kg + 2 kg salmon
  assert.equal(handlingFee([{ product_id: "oy", unit: "unit", ordered_count: 48, confirmed: true, final_amount: 48 }], "fee", 1.7, per).amount, 9); // 5.5 × 1.7 = 9.35
});

test("business delivery: ₪50 under ₪1,200 before VAT, not for pickup, not twice", () => {
  const items = [{ id: "1", product_id: "salmon", unit: "kg", ordered_kg: 10 }];
  const o = (extra = {}) => businessTotal(items, { salmon: 100, ...extra }, null, { shipProductId: "ship" });
  assert.deepEqual(o().shipping, { price: 50, amount: 50 });
  assert.equal(o().total, 1050);
  assert.equal(o().subtotal, 1000);
  assert.equal(businessTotal(items, { salmon: 120 }, null, { shipProductId: "ship" }).shipping, null, "₪1,200 exactly: no delivery fee");
  assert.equal(businessTotal(items, { salmon: 100 }, null, { shipProductId: "ship", pickup: true }).shipping, null, "pickup");
  assert.equal(o({ ship: 30 }).shipping.amount, 30, "the client's own delivery price wins");
  assert.equal(o({ ship: 0 }).shipping, null, "a client price of 0 means free delivery");
  assert.equal(businessTotal([...items, { id: "2", product_id: "ship", unit: "unit", ordered_count: 1 }], { salmon: 100, ship: 50 }, null, { shipProductId: "ship" }).shipping, null, "already a line");
});

test("the morning function uses the same money rules as the app", () => {
  assert.equal(readFileSync(new URL("../supabase/functions/_shared/money.js", import.meta.url), "utf8"), readFileSync(new URL("../web/lib/money.js", import.meta.url), "utf8"));
});

import { prepSummary } from "../web/lib/prep.js";

const it = (name, unit, o) => ({ name, unit, product_id: "p-" + name, ordered_kg: null, ordered_count: null, final_amount: null, confirmed: false, removed_at: null, ...o });
const prepOrders = [
  { kind: "private", status: "packed", order_items: [it("פילה לברק", "kg", { ordered_kg: 2, final_amount: 2.1, confirmed: true }), it("גיוזה", "unit", { ordered_count: 2, final_amount: 2, confirmed: true })] },
  { kind: "private", status: "new", order_items: [it("פילה לברק", "kg", { ordered_kg: 3 })] },
  { kind: "business", status: "fired", order_items: [
    it("פילה לברק", "kg", { ordered_kg: 5, final_amount: 4.5, confirmed: true }),
    it("פילה סלמון", "kg", { ordered_count: 2, final_amount: 3.2, confirmed: true }),               // ordered in pieces
    it("סשימי טונה", "kg", { ordered_kg: 1, final_amount: 1, confirmed: true, removed_at: "2026-12-07T08:00:00Z" }), // removed
    it("משלוח", "unit", { product_id: "fee", ordered_count: 1, final_amount: 1, confirmed: true }),   // fee line
  ] },
];

test("prep: separated by private and business, the difference only for packed orders, in kg and %", () => {
  const s = prepSummary(prepOrders, { split: true, skipProducts: new Set(["fee"]) });
  assert.equal(s.orders, 3); assert.equal(s.packed, 2);
  assert.deepEqual(s.groups.map((g) => g.kind), ["private", "business"]);
  const lavrak = s.groups[0].rows.find((r) => r.name === "פילה לברק");
  assert.equal(lavrak.planned, 5, "all private orders: 2 + 3 kg");
  assert.equal(lavrak.packedPlanned, 2); assert.equal(lavrak.packed, 2.1);
  assert.equal(lavrak.diff, 0.1); assert.equal(lavrak.pct, 5);
  const biz = s.groups[1];
  assert.equal(biz.rows.some((r) => r.name === "סשימי טונה" || r.name === "משלוח"), false, "removed items and fee lines are left out");
  const salmon = biz.rows.find((r) => r.name === "פילה סלמון");
  assert.equal(salmon.pieces, 2); assert.equal(salmon.planned, 0); assert.equal(salmon.weighed, 3.2); assert.equal(salmon.pct, null);
  assert.deepEqual([biz.totals.planned, biz.totals.packed, biz.totals.diff, biz.totals.pct, biz.totals.weighed], [5, 4.5, -0.5, -10, 7.7]);
});

test("prep: together, the same product from both sections is one row", () => {
  const s = prepSummary(prepOrders, { split: false, skipProducts: new Set(["fee"]) });
  assert.equal(s.groups.length, 1);
  const lavrak = s.groups[0].rows.find((r) => r.name === "פילה לברק");
  assert.deepEqual([lavrak.planned, lavrak.packedPlanned, lavrak.packed, lavrak.diff], [10, 7, 6.6, -0.4]);
  assert.equal(lavrak.pct, -5.7);
  const gyoza = s.groups[0].rows.find((r) => r.unit === "unit");
  assert.deepEqual([gyoza.planned, gyoza.packed, gyoza.diff], [2, 2, 0]);
  assert.equal(prepSummary([{ kind: "private", status: "new", order_items: [it("x", "kg", { ordered_kg: 1 })] }]).groups[0].rows[0].diff, null, "nothing packed yet: no difference");
});

// ---------- users and permissions (0029) ----------
import { checkUserChange, roleFor, defaultPerms, usernameEmail, validUsername, PERM_KEYS } from "../web/lib/users.js";
const SU = { id: "s", username: "admin", tag: "super_admin", perms: [], active: true };
const AD = { id: "a", username: "dana", tag: "admin", perms: defaultPerms("admin"), active: true };
const EM = { id: "e", username: "basta", tag: "employee", perms: defaultPerms("employee"), active: true };
const ALL = [SU, AD, EM];

test("tags give default permissions; a manager permission makes the database role admin", () => {
  assert.deepEqual(defaultPerms("driver"), ["deliver"]);
  assert.ok(!defaultPerms("admin").includes("users") && defaultPerms("super_admin").includes("users"));
  assert.equal(roleFor("driver", ["deliver"]), "employee");
  assert.equal(roleFor("employee", ["private", "fire"]), "admin");
  assert.equal(roleFor("admin", []), "admin");
});

test("only the super admin manages admins; someone with 'users' manages employees and drivers with his own permissions", () => {
  assert.ok(checkUserChange(SU, ALL, { action: "create", username: "yossi", password: "secret1", tag: "admin" }).row);
  const mgr = { ...EM, id: "m", perms: [...defaultPerms("employee"), "users"] };
  assert.match(checkUserChange(mgr, [...ALL, mgr], { action: "create", username: "x2", password: "secret1", tag: "admin" }).error, /סופר אדמין/);
  assert.ok(checkUserChange(mgr, [...ALL, mgr], { action: "create", username: "x2", password: "secret1", tag: "driver" }).row);
  assert.match(checkUserChange(mgr, [...ALL, mgr], { action: "create", username: "x2", password: "secret1", tag: "driver", perms: ["deliver", "fire"] }).error, /רק הרשאות שיש לך/);
  assert.match(checkUserChange(mgr, [...ALL, mgr], { action: "update", id: "a", display_name: "x" }).error, /סופר אדמין/);
  assert.match(checkUserChange(EM, ALL, { action: "list" }).error, /אין הרשאה/);
});

test("users cannot lock themselves out, and one super admin always stays", () => {
  assert.match(checkUserChange(SU, ALL, { action: "update", id: "s", tag: "admin" }).error, /המשתמש שלך/);
  assert.match(checkUserChange(SU, ALL, { action: "delete", id: "s" }).error, /המשתמש שלך/);
  assert.ok(checkUserChange(SU, ALL, { action: "update", id: "s", display_name: "עומר", password: "newpass1" }).row, "own name and password can change");
  const su2 = { ...SU, id: "s2", username: "boss2" };
  assert.ok(checkUserChange(su2, [...ALL, su2], { action: "update", id: "s", tag: "admin" }).row, "with another super admin it is fine");
  assert.match(checkUserChange(SU, ALL, { action: "create", username: "basta", password: "secret1", tag: "driver" }).error, /תפוס/);
  assert.match(checkUserChange(SU, ALL, { action: "create", username: "new one", password: "secret1", tag: "driver" }).error, /שם משתמש/);
  assert.match(checkUserChange(SU, ALL, { action: "create", username: "nn", password: "123", tag: "driver" }).error, /6 תווים/);
  assert.deepEqual(checkUserChange(SU, ALL, { action: "update", id: "e", tag: "super_admin" }).row.perms, PERM_KEYS, "a super admin has everything");
});

test("usernames: the first two logins keep their addresses; Hebrew names work", () => {
  assert.equal(usernameEmail("Admin"), "admin@bastadagim.co.il");
  assert.equal(usernameEmail("basta"), "staff@bastadagim.co.il");
  assert.equal(usernameEmail("yossi"), "yossi@team.bastadagim.co.il");
  assert.match(usernameEmail("יוסי"), /^u-[0-9a-f]+@team\.bastadagim\.co\.il$/);
  assert.ok(validUsername("יוסי") && !validUsername("a") && !validUsername("שם עם רווח"));
});

test("the users function uses the same rules as the app", () => {
  assert.equal(readFileSync(new URL("../supabase/functions/_shared/users.js", import.meta.url), "utf8"), readFileSync(new URL("../web/lib/users.js", import.meta.url), "utf8"));
});

// ---------- רשימת משלוחים ----------
import { dlistRows, shortCity, shortAddr, shortDate } from "../web/lib/dlist.js";
test("delivery list: the paper form's short cities and addresses, at least 15 rows", () => {
  assert.equal(shortCity("תל אביב-יפו"), "ת״א");
  assert.equal(shortCity("Tel Aviv-Yafo"), "ת״א");
  assert.equal(shortCity("רמת גן"), "ר״ג");
  assert.equal(shortCity("הוד השרון"), "הוד״ש");
  assert.equal(shortCity("חוות רונית"), "חוות רונית");
  assert.equal(shortAddr({ street: "בר יוחאי", building: "16", floor: "6" }), "בר יוחאי 16 ק6");
  assert.equal(shortAddr({ street: "השדות", building: "15", apt: "2" }), "השדות 15 ד2");
  assert.equal(shortDate("2026-12-07"), "07\\12");
  const rows = dlistRows([{ number: "B-1", delivery_date: "2026-12-07" }], () => ({ name: "בראסרי", phone: "050-9251425", address: { street: "מקווה ישראל", building: "22", city: "תל אביב" } }));
  assert.equal(rows.length, 15);
  assert.deepEqual(rows[0], { n: "1", name: "בראסרי", num: "B-1", date: "07\\12", phone: "050-9251425", addr: "מקווה ישראל 22", city: "ת״א", pkg: "" });
  assert.equal(rows[14].n, "15");
});
