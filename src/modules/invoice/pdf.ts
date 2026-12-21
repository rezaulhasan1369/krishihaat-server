/**
 * Minimal dependency-free PDF 1.4 writer (single or multi page, standard-14 fonts, vector graphics).
 * Only what the invoice needs: text, rectangles, lines, bezier paths, rotation. Content streams are not compressed so
 * the document stays inspectable. Text is encoded as WinAnsi (Latin-1 range); characters outside it are replaced by "?"
 * because no font is embedded.
 */
export type FontKey = "F1" | "F2" | "F3" | "F4";
const FONT_NAMES: Record<FontKey, string> = { F1: "Helvetica", F2: "Helvetica-Bold", F3: "Times-Bold", F4: "Times-Roman" };

// Helvetica advance widths (1/1000 em) for ASCII 32..126.
const HELV = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const HELV_B = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

export function textWidth(s: string, font: FontKey, size: number): number {
  const table = font === "F2" || font === "F3" ? HELV_B : HELV;
  const k = font === "F3" || font === "F4" ? 0.93 : 1; // Times is slightly narrower than Helvetica on average
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 63;
    w += c >= 32 && c <= 126 ? table[c - 32] : 556;
  }
  return (w * size * k) / 1000;
}

/** Replace anything WinAnsi cannot represent; control characters become spaces. */
export function winAnsi(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFC")) {
    const c = ch.codePointAt(0)!;
    if (c === 0x2013 || c === 0x2014) out += "-";
    else if (c === 0x2018 || c === 0x2019) out += "'";
    else if (c === 0x201c || c === 0x201d) out += '"';
    else if (c === 0x2022) out += "-";
    else if (c < 32 || c === 127) out += " ";
    else if (c <= 126 || (c >= 160 && c <= 255)) out += ch;
    else out += "?";
  }
  return out;
}

/** Word-wrap to `maxWidth` points; long unbroken words are hard-split; the last line gets an ellipsis if text is cut. */
export function wrap(text: string, font: FontKey, size: number, maxWidth: number, maxLines: number): string[] {
  const clean = winAnsi(text).replace(/\s+/g, " ").trim();
  if (!clean) return [""];
  const words = clean.split(" ");
  const lines: string[] = [];
  let cur = "";
  const push = (l: string) => lines.push(l);
  for (let w of words) {
    while (textWidth(w, font, size) > maxWidth) {
      let cut = w.length;
      while (cut > 1 && textWidth(w.slice(0, cut), font, size) > maxWidth) cut--;
      if (cur) { push(cur); cur = ""; }
      push(w.slice(0, cut));
      w = w.slice(cut);
    }
    const next = cur ? `${cur} ${w}` : w;
    if (textWidth(next, font, size) <= maxWidth) cur = next;
    else { push(cur); cur = w; }
  }
  if (cur) push(cur);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last.length > 1 && textWidth(`${last}...`, font, size) > maxWidth) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last}...`;
  return kept;
}

const esc = (s: string) => Array.from(winAnsi(s), (ch) => { const c = ch.charCodeAt(0); return ch === "\\" || ch === "(" || ch === ")" ? "\\" + ch : c > 126 ? "\\" + c.toString(8).padStart(3, "0") : ch; }).join("");
const num = (n: number) => (Math.round(n * 100) / 100).toString();
export type RGB = readonly [number, number, number];
export const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const col = (c: RGB) => c.map((v) => num(v)).join(" ");

export class Page {
  private ops: string[] = [];
  constructor(readonly width = 595.28, readonly height = 841.89) {}
  /** Raw operator escape hatch for vector art. */
  raw(op: string) { this.ops.push(op); return this; }
  fillRect(x: number, y: number, w: number, h: number, c: RGB) { return this.raw(`${col(c)} rg ${num(x)} ${num(y)} ${num(w)} ${num(h)} re f`); }
  strokeRect(x: number, y: number, w: number, h: number, c: RGB, lw = 0.75) { return this.raw(`${col(c)} RG ${num(lw)} w ${num(x)} ${num(y)} ${num(w)} ${num(h)} re S`); }
  line(x1: number, y1: number, x2: number, y2: number, c: RGB, lw = 0.75) { return this.raw(`${col(c)} RG ${num(lw)} w ${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S`); }
  roundRect(x: number, y: number, w: number, h: number, r: number, c: RGB) {
    const k = 0.5523 * r;
    return this.raw(`${col(c)} rg ${num(x + r)} ${num(y)} m ${num(x + w - r)} ${num(y)} l ${num(x + w - r + k)} ${num(y)} ${num(x + w)} ${num(y + r - k)} ${num(x + w)} ${num(y + r)} c ${num(x + w)} ${num(y + h - r)} l ${num(x + w)} ${num(y + h - r + k)} ${num(x + w - r + k)} ${num(y + h)} ${num(x + w - r)} ${num(y + h)} c ${num(x + r)} ${num(y + h)} l ${num(x + r - k)} ${num(y + h)} ${num(x)} ${num(y + h - r + k)} ${num(x)} ${num(y + h - r)} c ${num(x)} ${num(y + r)} l ${num(x)} ${num(y + r - k)} ${num(x + r - k)} ${num(y)} ${num(x + r)} ${num(y)} c f`);
  }
  text(x: number, y: number, s: string, font: FontKey, size: number, c: RGB, align: "left" | "right" | "center" = "left") {
    const w = textWidth(s, font, size);
    const px = align === "right" ? x - w : align === "center" ? x - w / 2 : x;
    return this.raw(`BT ${col(c)} rg /${font} ${num(size)} Tf ${num(px)} ${num(y)} Td (${esc(s)}) Tj ET`);
  }
  /** Centered text rotated by `deg` around (cx, cy). */
  rotatedText(cx: number, cy: number, s: string, font: FontKey, size: number, c: RGB, deg: number) {
    const a = (deg * Math.PI) / 180, w = textWidth(s, font, size);
    const cos = Math.cos(a), sin = Math.sin(a);
    const ox = cx - (w / 2) * cos + (size * 0.35) * sin, oy = cy - (w / 2) * sin - (size * 0.35) * cos;
    return this.raw(`BT ${col(c)} rg /${font} ${num(size)} Tf ${num(cos)} ${num(sin)} ${num(-sin)} ${num(cos)} ${num(ox)} ${num(oy)} Tm (${esc(s)}) Tj ET`);
  }
  content() { return this.ops.join("\n"); }
}

export function buildPdf(pages: Page[], info: { title: string; author: string; subject: string }): Buffer {
  const objs: string[] = [];
  const add = (body: string) => { objs.push(body); return objs.length; };
  const catalog = add("");
  const pagesObj = add("");
  const fonts = (Object.keys(FONT_NAMES) as FontKey[]).map((k) => [k, add(`<< /Type /Font /Subtype /Type1 /BaseFont /${FONT_NAMES[k]} /Encoding /WinAnsiEncoding >>`)] as const);
  const fontRes = fonts.map(([k, n]) => `/${k} ${n} 0 R`).join(" ");
  const kids: number[] = [];
  for (const p of pages) {
    const stream = p.content();
    const c = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${num(p.width)} ${num(p.height)}] /Resources << /Font << ${fontRes} >> >> /Contents ${c} 0 R >>`));
  }
  const infoObj = add(`<< /Title (${esc(info.title)}) /Author (${esc(info.author)}) /Subject (${esc(info.subject)}) /Producer (KrishiHaat server) >>`);
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] >>`;

  let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [];
  objs.forEach((body, i) => { offsets.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
