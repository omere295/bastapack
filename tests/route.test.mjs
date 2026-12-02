import test from "node:test";
import assert from "node:assert/strict";
import { metres, firstRouteDay, routeLocked, allowedMetres, deliveryBlock, routeLegs } from "../web/lib/route.js";
import { addDays } from "../web/lib/days.js";

test("distance in metres", () => {
  const shop = { lat: 32.0626, lng: 34.7761 };
  assert.equal(Math.round(metres(shop, shop)), 0);
  const d = metres(shop, { lat: 32.0716, lng: 34.7761 }); // 0.009° north ≈ 1 km
  assert.ok(d > 990 && d < 1010, String(d));
});

test("from 22:00 today's route is over: the page starts tomorrow and today's order is locked", () => {
  assert.equal(firstRouteDay("2026-11-26", 21, addDays), "2026-11-26");
  assert.equal(firstRouteDay("2026-11-26", 22, addDays), "2026-11-27");
  assert.equal(routeLocked("2026-11-26", "2026-11-26", 21), false);
  assert.equal(routeLocked("2026-11-26", "2026-11-26", 22), true);
  assert.equal(routeLocked("2026-11-27", "2026-11-26", 23), false, "tomorrow can still be arranged late at night");
  assert.equal(routeLocked("2026-11-25", "2026-11-26", 9), true, "past days are locked");
});

test("a driver must be near the address; an admin can mark from anywhere", () => {
  const point = { lat: 32.0626, lng: 34.7761 };
  const near = { lat: 32.0640, lng: 34.7761, accuracy: 20 };  // ~155 m
  const far = { lat: 32.0716, lng: 34.7761, accuracy: 20 };   // ~1 km
  assert.equal(deliveryBlock({ admin: false, pos: near, point }), null);
  assert.match(deliveryBlock({ admin: false, pos: far, point }), /רק מנהל/);
  assert.equal(deliveryBlock({ admin: true, pos: far, point }), null);
  assert.equal(deliveryBlock({ admin: true, pos: null, point }), null);
  assert.match(deliveryBlock({ admin: false, pos: null, point }), /מיקום/);
  assert.equal(deliveryBlock({ admin: false, pos: far, point: null }), null, "address not on the map: nothing to compare");
  assert.equal(allowedMetres(1000), 500, "GPS accuracy counts up to 200 m");
});

const route = {
  stop_ids: ["a", "b", "c"], unfound: [], points: { a: { lat: 1, lng: 1 }, b: { lat: 2, lng: 2 }, c: { lat: 3, lng: 3 } },
  legs: [{ seconds: 600, meters: 3000 }, { seconds: 300, meters: 1500 }, { seconds: 420, meters: 2000 }, { seconds: 900, meters: 5000 }],
  total_seconds: 2220, total_meters: 11500, remaining: null,
};

test("before any delivery each stop shows its planned leg, and the end gets the last one", () => {
  const r = routeLegs(["a", "b", "c"], new Set(), route);
  assert.deepEqual(r.into, { a: route.legs[0], b: route.legs[1], c: route.legs[2] });
  assert.deepEqual(r.end, route.legs[3]);
  assert.deepEqual(r.totals, { stops: 3, seconds: 2220, meters: 11500 });
  assert.equal(routeLegs(["b", "a", "c"], new Set(), route).totals, null, "after a manual move the old times are not shown");
});

test("after a delivery the legs and totals come from the recalculated rest of the route", () => {
  const stale = routeLegs(["a", "b", "c"], new Set(["a"]), route);
  assert.equal(stale.stale, true);
  const withRest = { ...route, remaining: { after: "a", ids: ["b", "c"], legs: [{ seconds: 240, meters: 1200 }, { seconds: 420, meters: 2000 }, { seconds: 900, meters: 5000 }], total_seconds: 1560, total_meters: 8200 } };
  const r = routeLegs(["a", "b", "c"], new Set(["a"]), withRest);
  assert.equal(r.stale, false);
  assert.deepEqual(r.into, { b: { seconds: 240, meters: 1200 }, c: { seconds: 420, meters: 2000 } });
  assert.deepEqual(r.end, { seconds: 900, meters: 5000 });
  assert.deepEqual(r.totals, { stops: 2, seconds: 1560, meters: 8200 });
  assert.equal(r.fromDelivery, "b");
});

test("when everything is delivered only the drive to the end is left", () => {
  const all = { ...route, remaining: { after: "c", ids: [], legs: [{ seconds: 900, meters: 5000 }], total_seconds: 900, total_meters: 5000 } };
  const r = routeLegs(["a", "b", "c"], new Set(["a", "b", "c"]), all);
  assert.deepEqual(r.end, { seconds: 900, meters: 5000 });
  assert.equal(r.totals.stops, 0);
});

import { imagesToPdf, sha256Hex, canonicalJson } from "../web/lib/pdf.js";

test("the delivery PDF is a valid PDF with one image per page and a correct cross-reference table", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]); // smallest JPEG markers; the structure is what is checked
  const pdf = imagesToPdf([{ jpeg, width: 10, height: 20 }, { jpeg, width: 10, height: 20 }], { title: "אישור מסירה 981", created: new Date("2026-12-02T10:00:00Z") });
  const text = new TextDecoder("latin1").decode(pdf);
  assert.ok(text.startsWith("%PDF-1.4"));
  assert.ok(text.trimEnd().endsWith("%%EOF"));
  assert.equal((text.match(/\/Type \/Page /g) || []).length, 2);
  assert.match(text, /\/Title <FEFF05D005D905E905D505E8/); // "אישור" in UTF-16
  const xref = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.ok(text.slice(xref).startsWith("xref"), "startxref points at the table");
  const offs = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offs.forEach((o, i) => assert.ok(text.slice(o).startsWith(i + 1 + " 0 obj"), "object " + (i + 1) + " is where the table says"));
});

test("fingerprints: same record in any field order gives the same SHA-256", async () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: null }] }), '{"a":[2,{"c":null,"d":3}],"b":1}');
  assert.equal(await sha256Hex(canonicalJson({ x: 1, y: 2 })), await sha256Hex(canonicalJson({ y: 2, x: 1 })));
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
