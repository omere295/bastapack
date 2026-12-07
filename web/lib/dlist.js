// "רשימת משלוחים": the printed list the driver takes (the owner's format, 07/12/2026).
// Columns, right to left: #, שם, מס (order number), תאריך, טלפון, כתובת, עיר, חבילה (left empty, filled by hand).
// At least 15 numbered rows, like the paper form.

export const DLIST_COLS = [
  ["n", "", 0.05], ["name", "שם", 0.17], ["num", "מס", 0.08], ["date", "תאריך", 0.07],
  ["phone", "טלפון", 0.15], ["addr", "כתובת", 0.25], ["city", "עיר", 0.12], ["pkg", "חבילה", 0.11],
];
export const DLIST_MIN_ROWS = 15;

const CITY = {
  "תל אביב": "ת״א", "תל אביב יפו": "ת״א", "תל אביב-יפו": "ת״א", "תל-אביב": "ת״א", "תל-אביב-יפו": "ת״א", "יפו": "יפו", "tel aviv": "ת״א", "tel aviv-yafo": "ת״א",
  "רמת גן": "ר״ג", "רמת-גן": "ר״ג", "הוד השרון": "הוד״ש", "רמת השרון": "רמה״ש", "ראשון לציון": "ראשל״צ", "פתח תקווה": "פ״ת", "פתח תקוה": "פ״ת",
  "בני ברק": "ב״ב", "כפר סבא": "כ״ס", "ראש העין": "ר״ה", "קרית אונו": "קר״א", "קריית אונו": "קר״א", "באר שבע": "ב״ש", "בת ים": "ב״י",
  "גבעת שמואל": "גב״ש", "ראשל״צ": "ראשל״צ",
};
/** Short city names, as written on the paper form: תל אביב → ת״א, רמת גן → ר״ג, הוד השרון → הוד״ש. Others as they are. */
export function shortCity(c) {
  const t = String(c || "").trim();
  return CITY[t.toLowerCase().replace(/\s+/g, " ")] || CITY[t] || t;
}
/** Street, number, entrance, floor (ק) and flat (ד), as on the form: "בר יוחאי 16 ק6", "השדות 15 ד2". */
export function shortAddr(a) {
  if (!a || !a.street) return "";
  return [String(a.street).trim() + (a.building ? " " + String(a.building).trim() : ""), a.entrance && "כניסה " + a.entrance,
    a.floor && String(a.floor) !== "0" && "ק" + a.floor, a.apt && "ד" + a.apt].filter(Boolean).join(" ");
}
/** "07\12" */
export const shortDate = (d) => { const [, m, day] = String(d).split("-"); return day + "\\" + m; };

/** The rows of the list from the day's stops (already in route order). get(o) gives {name, phone, address}. */
export function dlistRows(stops, get) {
  const rows = stops.map((o, i) => {
    const x = get(o);
    return { n: String(i + 1), name: x.name || "", num: String(o.number || ""), date: shortDate(o.delivery_date), phone: x.phone || "",
      addr: shortAddr(x.address), city: shortCity(x.address && x.address.city), pkg: "" };
  });
  for (let i = rows.length; i < DLIST_MIN_ROWS; i++) rows.push({ n: String(i + 1), name: "", num: "", date: "", phone: "", addr: "", city: "", pkg: "" });
  return rows;
}
