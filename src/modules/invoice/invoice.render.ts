import { Page, buildPdf, hex, textWidth, wrap, type RGB } from "./pdf";

export type InvoiceStatus = "PAID" | "REFUND PENDING" | "REFUNDED";
export type InvoiceMode = "sandbox" | "synthetic" | "live";

/** Everything printed on the invoice. Built on the server from stored records only; the client supplies nothing but an order id. */
export interface InvoiceData {
  invoiceNumber: string;
  orderRef: string;
  orderDate: Date;
  paidAt: Date | null;
  buyerName: string;
  deliveryName: string;
  deliveryAddress: string;
  deliveryDistrict: string;
  deliveryPhone: string;
  farmerGroup: string;
  batchTitle: string;
  cropName: string;
  quantityKg: number;
  pricePerKg: number;
  subtotal: number;
  deliveryCharge: number;
  total: number;
  currency: string;
  transactionId: string;
  status: InvoiceStatus;
  mode: InvoiceMode;
  paymentMethod: string;
  refundNote?: string;
  generatedAt: Date;
}

const C = {
  forest: hex("#234C3D"), forestDeep: hex("#17382B"), sage: hex("#7BA16B"), sageSoft: hex("#E7EFE3"), amber: hex("#C98A45"), amberSoft: hex("#F8ECD9"),
  amberInk: hex("#86561F"), ivory: hex("#F7F5EF"), ink: hex("#1F2A24"), muted: hex("#5E6B63"), line: hex("#D9DDD2"), white: hex("#FFFFFF"), watermark: hex("#E4E9DF"), gold: hex("#E2B27A"),
};

export const money = (n: number, currency: string) => `${currency} ${new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)}`;
const dateFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", day: "2-digit", month: "short", year: "numeric" });
const dateTimeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const fDate = (d: Date) => dateFmt.format(d);
const fDateTime = (d: Date) => `${dateTimeFmt.format(d)} (Dhaka)`;

const MODE_LABEL: Record<InvoiceMode, string> = {
  sandbox: "SSLCommerz Sandbox (test money)",
  synthetic: "Demonstration record (seeded data)",
  live: "SSLCommerz",
};

/** KrishiHaat mark, drawn as vector art from the same 64x64 geometry as the website logo. (x, y) = bottom-left corner. */
function logo(p: Page, x: number, y: number, size: number, dark: boolean) {
  const bg = dark ? C.ivory : C.forest, stem = dark ? C.forest : C.ivory, k = size / 64;
  p.roundRect(x, y, size, size, 16 * k, bg);
  const X = (u: number) => (x + u * k).toFixed(2), Y = (v: number) => (y + size - v * k).toFixed(2);
  const rgb = (c: RGB) => c.map((v) => v.toFixed(3)).join(" ");
  p.raw(`${rgb(stem)} RG ${(3.2 * k).toFixed(2)} w 1 J ${X(32)} ${Y(49)} m ${X(32)} ${Y(27)} l S`);
  p.raw(`${rgb(C.sage)} rg ${X(32)} ${Y(33)} m ${X(23.5)} ${Y(33)} ${X(18.5)} ${Y(28)} ${X(18.5)} ${Y(20.5)} c ${X(27)} ${Y(20.5)} ${X(32)} ${Y(25.5)} ${X(32)} ${Y(33)} c f`);
  p.raw(`${rgb(stem)} rg ${X(32)} ${Y(28)} m ${X(32)} ${Y(20.5)} ${X(37)} ${Y(15.5)} ${X(45.5)} ${Y(15.5)} c ${X(45.5)} ${Y(23)} ${X(40.5)} ${Y(28)} ${X(32)} ${Y(28)} c f`);
  p.raw(`${rgb(C.amber)} RG ${(3.2 * k).toFixed(2)} w 1 J ${X(17)} ${Y(49)} m ${X(47)} ${Y(49)} l S`);
}

export function renderInvoice(d: InvoiceData): Buffer {
  const p = new Page();
  const W = p.width, H = p.height, M = 42, RIGHT = W - M;
  p.fillRect(0, 0, W, H, C.ivory);

  // Watermark first so everything else prints over it.
  if (d.mode !== "live") {
    const label = d.mode === "sandbox" ? "SANDBOX - TEST" : "DEMO DATA";
    p.rotatedText(W / 2, H / 2 - 20, label, "F2", d.mode === "sandbox" ? 54 : 70, C.watermark, 35);
  }

  // Header band
  p.fillRect(0, H - 104, W, 104, C.forest);
  p.fillRect(0, H - 108, W, 4, C.amber);
  logo(p, M, H - 84, 46, true);
  p.text(M + 58, H - 62, "Krishi", "F3", 27, C.ivory);
  p.text(M + 58 + textWidth("Krishi", "F3", 27), H - 62, "Haat", "F3", 27, C.gold);
  p.text(M + 58, H - 80, "Farm-fresh harvests, pre-ordered directly", "F1", 8.5, hex("#CFE0C8"));
  p.text(RIGHT, H - 56, "INVOICE", "F3", 26, C.ivory, "right");
  p.text(RIGHT, H - 74, d.invoiceNumber, "F2", 10, C.gold, "right");
  p.text(RIGHT, H - 88, `Issued ${fDate(d.generatedAt)}`, "F1", 8.5, hex("#CFE0C8"), "right");

  // Status chip + banner
  let y = H - 138;
  const chip = d.status === "PAID" ? { bg: C.sageSoft, fg: C.forest, label: "PAID" } : d.status === "REFUNDED" ? { bg: C.sageSoft, fg: C.forestDeep, label: "REFUNDED" } : { bg: C.amberSoft, fg: C.amberInk, label: "REFUND PENDING" };
  const cw = textWidth(chip.label, "F2", 10) + 26;
  p.roundRect(M, y - 6, cw, 22, 11, chip.bg);
  p.text(M + 13, y + 1, chip.label, "F2", 10, chip.fg);
  p.text(RIGHT, y + 1, `Currency: ${d.currency}`, "F2", 9.5, C.muted, "right");

  // Two info columns
  y -= 34;
  const colW = (RIGHT - M - 24) / 2, x2 = M + colW + 24;
  const label = (x: number, yy: number, s: string) => p.text(x, yy, s.toUpperCase(), "F2", 7.5, C.amberInk);
  label(M, y, "Billed to"); label(x2, y, "Invoice details");
  p.line(M, y - 5, M + colW, y - 5, C.line); p.line(x2, y - 5, RIGHT, y - 5, C.line);
  let ly = y - 20;
  p.text(M, ly, wrap(d.buyerName, "F2", 11, colW, 1)[0], "F2", 11, C.ink); ly -= 15;
  p.text(M, ly, "Deliver to", "F1", 8, C.muted); ly -= 11;
  for (const line of [`${d.deliveryName}`, ...wrap(d.deliveryAddress, "F1", 9.5, colW, 3), `${d.deliveryDistrict}`, d.deliveryPhone]) {
    for (const l of wrap(line, "F1", 9.5, colW, 1)) { p.text(M, ly, l, "F1", 9.5, C.ink); ly -= 12.5; }
  }
  const kv: [string, string][] = [
    ["Invoice no.", d.invoiceNumber], ["Order date", fDateTime(d.orderDate)], ["Order ref.", d.orderRef],
    ["Payment date", d.paidAt ? fDateTime(d.paidAt) : "-"], ["Transaction ID", d.transactionId], ["Payment mode", d.mode === "sandbox" ? "SSLCommerz Sandbox" : MODE_LABEL[d.mode]],
    ["Payment status", d.status],
  ];
  let ry = y - 20;
  for (const [k, v] of kv) {
    p.text(x2, ry, k, "F1", 8.5, C.muted);
    const avail = colW - 84, bold = k === "Transaction ID" || k === "Payment status";
    // An identifier is never split across lines: it shrinks to fit instead (down to 6.5 pt).
    const size = k === "Transaction ID" ? Math.max(6.5, Math.min(9.5, (9.5 * avail) / Math.max(1, textWidth(v, "F2", 9.5)))) : 9.5;
    const lines = k === "Transaction ID" ? [v] : wrap(v, bold ? "F2" : "F1", 9.5, avail, 2);
    lines.forEach((l, i) => p.text(RIGHT, ry - i * 11.5, l, bold ? "F2" : "F1", size, C.ink, "right"));
    ry -= 14.5 + (lines.length - 1) * 11.5;
  }
  y = Math.min(ly, ry) - 14;

  // Line item table
  const tx = { item: M + 10, farm: M + 196, qty: M + 316, price: M + 404, amt: RIGHT - 10 };
  p.fillRect(M, y - 22, RIGHT - M, 24, C.forest);
  const th = (x: number, s: string, a: "left" | "right" = "left") => p.text(x, y - 14, s.toUpperCase(), "F2", 7.5, C.ivory, a);
  th(tx.item, "Harvest batch / crop"); th(tx.farm, "Farmer group"); th(tx.qty, "Qty (kg)", "right"); th(tx.price, "Price / kg", "right"); th(tx.amt, "Amount", "right");
  const rowTop = y - 24;
  const titleLines = wrap(d.batchTitle, "F2", 10, 172, 3);
  const cropLine = wrap(`Crop: ${d.cropName}`, "F1", 9, 172, 1)[0];
  const farmLines = wrap(d.farmerGroup, "F1", 9.5, 108, 3);
  const rowH = Math.max(titleLines.length + 1, farmLines.length) * 12.5 + 18;
  p.fillRect(M, rowTop - rowH, RIGHT - M, rowH, C.white);
  p.strokeRect(M, rowTop - rowH, RIGHT - M, rowH + 0, C.line, 0.6);
  titleLines.forEach((l, i) => p.text(tx.item, rowTop - 17 - i * 12.5, l, "F2", 10, C.ink));
  p.text(tx.item, rowTop - 17 - titleLines.length * 12.5, cropLine, "F1", 9, C.muted);
  farmLines.forEach((l, i) => p.text(tx.farm, rowTop - 17 - i * 12.5, l, "F1", 9.5, C.ink));
  p.text(tx.qty, rowTop - 17, String(d.quantityKg), "F1", 10, C.ink, "right");
  p.text(tx.price, rowTop - 17, money(d.pricePerKg, d.currency), "F1", 9.5, C.ink, "right");
  p.text(tx.amt, rowTop - 17, money(d.subtotal, d.currency), "F1", 9.5, C.ink, "right");
  y = rowTop - rowH - 22;

  // Totals
  const tw = 230, tx0 = RIGHT - tw;
  const trow = (k: string, v: string, yy: number, bold = false) => { p.text(tx0, yy, k, bold ? "F2" : "F1", bold ? 11 : 9.5, bold ? C.forestDeep : C.muted); p.text(RIGHT, yy, v, bold ? "F2" : "F1", bold ? 12 : 9.5, C.ink, "right"); };
  trow("Subtotal", money(d.subtotal, d.currency), y);
  trow("Delivery charge", money(d.deliveryCharge, d.currency), y - 16);
  p.line(tx0, y - 24, RIGHT, y - 24, C.line);
  p.roundRect(tx0 - 8, y - 56, tw + 16, 26, 6, C.sageSoft);
  trow("Total amount", money(d.total, d.currency), y - 46, true);
  y -= 78;

  // Notice
  const notes: string[] = [];
  if (d.status === "REFUND PENDING") notes.push("REFUND PENDING. This order was cancelled after payment, so the amount above is owed back to the buyer. A refund has NOT been confirmed by the payment gateway; this document is a payment record, not a receipt of a completed sale.");
  if (d.status === "REFUNDED") notes.push(d.refundNote ?? "REFUNDED. The payment gateway confirmed that this payment was refunded. This document is a record only, not a receipt of a completed sale.");
  if (d.mode === "sandbox") notes.push("SANDBOX PAYMENT. Paid through the SSLCommerz sandbox with test money; no real funds moved. This document is not a tax invoice.");
  if (d.mode === "synthetic") notes.push("DEMONSTRATION DATA. This is a seeded sample record created for review; it does not represent a real transaction.");
  if (d.mode === "live") notes.push("Payment captured and verified server-to-server with the payment gateway.");
  for (const n of notes) {
    const lines = wrap(n, "F1", 9, RIGHT - M - 28, 4);
    const h = lines.length * 12 + 16;
    p.roundRect(M, y - h, RIGHT - M, h, 6, d.status === "PAID" ? C.sageSoft : C.amberSoft);
    p.fillRect(M, y - h + 6, 3, h - 12, d.status === "PAID" ? C.sage : C.amber);
    lines.forEach((l, i) => p.text(M + 14, y - 15 - i * 12, l, "F1", 9, d.status === "PAID" ? C.forestDeep : C.amberInk));
    y -= h + 10;
  }

  p.text(M, y - 6, "Thank you for buying directly from farmers.", "F4", 12, C.forest);

  // Footer
  p.line(M, 74, RIGHT, 74, C.line);
  p.text(M, 58, "KrishiHaat  -  direct farm-to-buyer pre-order marketplace  -  Bangladesh", "F2", 8.5, C.forest);
  p.text(M, 45, "Academic project (Programming Hero Assignment 10). Generated by the KrishiHaat server from stored order and payment records.", "F1", 7.5, C.muted);
  p.text(M, 34, `Amounts are in Bangladeshi Taka (${d.currency}). Document generated ${fDateTime(d.generatedAt)}. Questions: use the Harvest Assistant on the website.`, "F1", 7.5, C.muted);
  p.text(RIGHT, 58, d.invoiceNumber, "F2", 8.5, C.forest, "right");

  return buildPdf([p], { title: `KrishiHaat invoice ${d.invoiceNumber}`, author: "KrishiHaat", subject: `Invoice for order ${d.orderRef}` });
}
