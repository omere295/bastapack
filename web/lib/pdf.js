// A small PDF writer: one full-page JPEG per page (A4). Pages are drawn by the browser on a canvas, so Hebrew text
// and right-to-left layout come out exactly as on screen, without embedding fonts. No outside libraries.

const A4 = { w: 595.28, h: 841.89 }; // points

/** Hex SHA-256 of bytes (Uint8Array / ArrayBuffer) or a string. */
export async function sha256Hex(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data instanceof Uint8Array ? data : new Uint8Array(data);
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The same JSON for the same record, whatever order its fields came in (for a fingerprint). */
export function canonicalJson(v) {
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
  return JSON.stringify(v ?? null);
}

/** PDF text string in UTF-16BE hex, so Hebrew titles show correctly in the document properties. */
const pdfText = (s) => "<FEFF" + [...String(s)].map((ch) => { const c = ch.codePointAt(0); const hex = (n) => n.toString(16).padStart(4, "0").toUpperCase();
  if (c < 0x10000) return hex(c); const v = c - 0x10000; return hex(0xd800 + (v >> 10)) + hex(0xdc00 + (v & 0x3ff)); }).join("") + ">";
const pdfDate = (d) => "D:" + d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z";

/**
 * pages: [{ jpeg: Uint8Array, width, height }] (pixel size of each JPEG). meta: { title, subject, created: Date }.
 * Returns the PDF file as a Uint8Array.
 */
export function imagesToPdf(pages, meta = {}) {
  const enc = new TextEncoder();
  const chunks = [];
  let len = 0;
  const offsets = [];
  const put = (x) => { const b = typeof x === "string" ? enc.encode(x) : x; chunks.push(b); len += b.length; };
  const obj = (n, write) => { offsets[n] = len; put(n + " 0 obj\n"); write(); put("\nendobj\n"); };
  put(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // %PDF-1.4 + binary marker
  const pageObj = (i) => 4 + i * 3;
  obj(1, () => put("<< /Type /Catalog /Pages 2 0 R >>"));
  obj(2, () => put("<< /Type /Pages /Count " + pages.length + " /Kids [" + pages.map((_, i) => pageObj(i) + " 0 R").join(" ") + "] >>"));
  const created = meta.created || new Date();
  obj(3, () => put("<< /Producer (BastaPack) /Title " + pdfText(meta.title || "") + " /Subject " + pdfText(meta.subject || "") +
    " /CreationDate (" + pdfDate(created) + ") /ModDate (" + pdfDate(created) + ") >>"));
  pages.forEach((p, i) => {
    const n = pageObj(i);
    // a page drawn wider than tall is an A4 landscape page
    const pw = p.width > p.height ? A4.h : A4.w, ph = p.width > p.height ? A4.w : A4.h;
    const content = "q " + pw + " 0 0 " + ph + " 0 0 cm /Im0 Do Q";
    obj(n, () => put("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + pw + " " + ph + "] /Resources << /XObject << /Im0 " + (n + 1) + " 0 R >> >> /Contents " + (n + 2) + " 0 R >>"));
    obj(n + 1, () => { put("<< /Type /XObject /Subtype /Image /Width " + p.width + " /Height " + p.height + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + p.jpeg.length + " >>\nstream\n"); put(p.jpeg); put("\nendstream"); });
    obj(n + 2, () => put("<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream"));
  });
  const size = 4 + pages.length * 3;
  const xref = len;
  put("xref\n0 " + size + "\n0000000000 65535 f \n");
  for (let n = 1; n < size; n++) put(String(offsets[n]).padStart(10, "0") + " 00000 n \n");
  put("trailer\n<< /Size " + size + " /Root 1 0 R /Info 3 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
  const out = new Uint8Array(len);
  let at = 0; for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
