import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { Batch, Order, Payment } from "../src/models";
import { ORIGIN, app, batchBody, boot, cleanup, makeAdmin, makeVerifiedOperator, newCrop, orderBody, register, rnd, type Actor } from "./helpers";

/**
 * CP-06 optional feature 3: downloadable PDF invoice (R42, R43).
 * Orders/payments are placed with the real API; payment states are written directly because the invoice only READS trusted server records.
 */
let admin: Actor, op: Actor, buyer: Actor, buyer2: Actor, cropId: string;
before(async () => {
  await boot();
  admin = await register("user", "iadm"); await makeAdmin(admin);
  op = await register("operator", "iop"); await makeVerifiedOperator(admin, op);
  buyer = await register("user", "ibuy"); buyer2 = await register("user", "ibuy2");
  cropId = (await newCrop(admin)).id;
});
after(async () => { await cleanup(); await mongoose.disconnect(); });

const J = (t: request.Test) => t.set("Origin", ORIGIN);
// PDFs stay a Buffer; JSON error bodies are parsed so the standard error envelope can be asserted.
const binary = (t: request.Test) => t.buffer(true).parse((res, cb) => {
  const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d));
  res.on("end", () => { const b = Buffer.concat(c); cb(null, /json/.test(String(res.headers["content-type"])) ? JSON.parse(b.toString("utf8")) : b); });
});
const dl = (who: Actor | null, orderId: string) => binary(who ? who.agent.get(`/api/orders/${orderId}/invoice`) : request(app).get(`/api/orders/${orderId}/invoice`));
/** All text drawn on the page, in order; wrapped lines are joined with a space so sentences can be matched. */
const text = (b: Buffer) => {
  const raw = b.toString("latin1");
  const drawn = [...raw.matchAll(/\(((?:[^()\\]|\\.)*)\) Tj/g)].map((m) => m[1]).join(" ");
  return `${drawn}\n${raw}`;
};

async function place(who: Actor, over: Record<string, unknown> = {}, batchOver: Record<string, unknown> = {}) {
  const b = (await J(op.agent.post("/api/batches")).send(batchBody(cropId, batchOver))).body.data as { id: string };
  const r = await J(who.agent.post("/api/orders")).send(orderBody(b.id, over));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { batchId: b.id, orderId: r.body.data.id as string, amount: r.body.data.amount as number, order: r.body.data };
}
let seq = 0;
/** Writes a gateway capture the way the payment service would leave it (state only; the invoice never calls a gateway). */
async function capture(orderId: string, o: { source?: "sandbox" | "synthetic" | "live"; refundStatus?: "none" | "pending" | "recorded" | "refunded"; refundEvidence?: "none" | "manual" | "gateway"; gatewayStatus?: "VALID" | "FAILED" | "CANCELLED"; allocation?: "allocated" | "none" } = {}) {
  const ord = (await Order.findById(orderId).lean())!;
  const gatewayStatus = o.gatewayStatus ?? "VALID";
  await Payment.create({
    transactionId: `KH-INV-${Date.now()}-${++seq}-${rnd()}`.toUpperCase(), orderId: ord._id, batchId: ord.batchId, buyerId: ord.buyerId, operatorId: ord.operatorId, amount: ord.amount,
    currency: "BDT", gatewayStatus, allocation: o.allocation ?? (gatewayStatus === "VALID" ? "allocated" : "none"), source: o.source ?? "sandbox", verifiedAt: new Date(),
    refundStatus: o.refundStatus ?? "none", refundEvidence: o.refundEvidence ?? "none", method: "VISA",
  });
  return (await Payment.findOne({ orderId: ord._id }).lean())!;
}
const markPaid = (orderId: string) => Order.updateOne({ _id: orderId }, { $set: { status: "confirmed", paymentState: "paid" } });

/** Verifies the PDF container: header, EOF marker, and that every xref offset really points at its object. */
function assertValidPdf(buf: Buffer) {
  const s = buf.toString("latin1");
  assert.ok(s.startsWith("%PDF-1."), "PDF header");
  assert.ok(s.trimEnd().endsWith("%%EOF"), "EOF marker");
  const sx = Number(/startxref\n(\d+)\n%%EOF/.exec(s)![1]);
  assert.ok(s.slice(sx).startsWith("xref"), "startxref points at the xref table");
  const m = /xref\n0 (\d+)\n([\s\S]*?)trailer/.exec(s.slice(sx))!;
  const entries = m[2].trim().split("\n").slice(1);
  entries.forEach((line, i) => assert.ok(s.slice(Number(line.slice(0, 10))).startsWith(`${i + 1} 0 obj`), `xref entry ${i + 1}`));
  assert.equal((s.match(/\/Type \/Page /g) ?? []).length, 1, "single page");
}
const has = (s: string, t: string) => s.includes(`(${t})`);

test("I01 valid paid sandbox order: PDF download with the trusted amounts, ids and sandbox marking", async () => {
  const o = await place(buyer, { quantityKg: 7 });
  await markPaid(o.orderId); const pay = await capture(o.orderId);
  const r = await dl(buyer, o.orderId);
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"], /^application\/pdf/);
  assert.match(r.headers["content-disposition"], /^attachment; filename="KrishiHaat-Invoice-KH-\d{8}-[A-F0-9]{6}\.pdf"$/);
  assert.match(r.headers["cache-control"], /private/); assert.match(r.headers["cache-control"], /no-store/);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  // A cross-origin deployment (NEXT_PUBLIC_API_BASE_URL) can only read the filename if the header is CORS-exposed.
  const cors = await binary(buyer.agent.get(`/api/orders/${o.orderId}/invoice`).set("Origin", ORIGIN));
  assert.match(String(cors.headers["access-control-expose-headers"]), /Content-Disposition/i);
  const buf = r.body as Buffer; assertValidPdf(buf);
  assert.equal(Number(r.headers["content-length"]), buf.length);
  const s = text(buf);
  for (const t of ["BDT 700.00", "BDT 50.00", "BDT 750.00", "BDT 100.00", pay.transactionId, "ZZ Test ibuy", "ZZ Test Farm", "PAID", "SANDBOX PAYMENT. Paid through the SSLCommerz sandbox with test money; no real funds moved. This document is not a tax invoice."]) assert.ok(s.includes(`(${t}`) || s.includes(t), `missing ${t}`);
  assert.ok(s.includes("SANDBOX - TEST"), "sandbox watermark");
  assert.ok(s.includes("KH-") && s.includes("Invoice no."), "invoice identifier");
  assert.ok(s.includes("Krishi") && s.includes("Haat"), "brand");
  assert.ok(!/GATEWAY|STORE_PASSWORD|BETTER_AUTH|mongodb\+srv/i.test(s), "no credentials");
});

test("I02 financial calculations are exact (decimal price, delivery, quantity) and match the order", async () => {
  const o = await place(buyer, { quantityKg: 8 }, { pricePerKg: 120.5, deliveryCharge: 75, totalKg: 50, minOrderKg: 2 });
  await markPaid(o.orderId); await capture(o.orderId);
  const buf = (await dl(buyer, o.orderId)).body as Buffer; const s = text(buf);
  assert.equal(o.amount, 1039);
  for (const t of ["BDT 964.00", "BDT 75.00", "BDT 1,039.00", "BDT 120.50"]) assert.ok(has(s, t), t);
});

test("I03 unpaid, failed and cancelled orders never get a successful receipt", async () => {
  const unpaid = await place(buyer);
  const r1 = await dl(buyer, unpaid.orderId);
  assert.equal(r1.status, 409); assert.ok(!Buffer.isBuffer(r1.body)); assert.equal(r1.body.error.code, "INVALID_STATE");

  const failed = await place(buyer);
  await capture(failed.orderId, { gatewayStatus: "FAILED" }); await Order.updateOne({ _id: failed.orderId }, { $set: { status: "failed" } });
  assert.equal((await dl(buyer, failed.orderId)).status, 409, "failed payment");

  const cancelled = await place(buyer);
  assert.equal((await J(buyer.agent.patch(`/api/orders/${cancelled.orderId}/status`)).send({ status: "cancelled" })).status, 200);
  assert.equal((await dl(buyer, cancelled.orderId)).status, 409, "cancelled unpaid order");
});

test("I04 a paid order whose batch was cancelled is labelled REFUND PENDING, never as a normal paid receipt", async () => {
  const o = await place(buyer);
  await markPaid(o.orderId); await capture(o.orderId);
  assert.equal((await J(op.agent.patch(`/api/batches/${o.batchId}/status`)).send({ status: "cancelled" })).status, 200);
  assert.equal((await Order.findById(o.orderId).lean())!.paymentState, "refund_pending");
  const r = await dl(buyer, o.orderId); assert.equal(r.status, 200);
  const s = text(r.body as Buffer); assertValidPdf(r.body as Buffer);
  assert.ok(has(s, "REFUND PENDING"), "status chip");
  assert.ok(!has(s, "PAID"), "must not show the PAID chip");
  assert.ok(s.includes("A refund has NOT been confirmed by the payment gateway"));
});

test("I05 gateway-verified refund is labelled REFUNDED; a manual record alone is still REFUND PENDING", async () => {
  const a = await place(buyer);
  await Order.updateOne({ _id: a.orderId }, { $set: { status: "cancelled", paymentState: "refunded" } });
  await capture(a.orderId, { refundStatus: "refunded", refundEvidence: "gateway" });
  const sa = text((await dl(buyer, a.orderId)).body as Buffer);
  assert.ok(has(sa, "REFUNDED") && !has(sa, "PAID"));
  const b = await place(buyer);
  await Order.updateOne({ _id: b.orderId }, { $set: { status: "cancelled", paymentState: "refund_pending" } });
  await capture(b.orderId, { refundStatus: "recorded", refundEvidence: "manual" });
  const sb = text((await dl(buyer, b.orderId)).body as Buffer);
  assert.ok(has(sb, "REFUND PENDING") && !has(sb, "REFUNDED"));
});

test("I06 another buyer cannot download the invoice; the answer is identical to an unknown id", async () => {
  const o = await place(buyer); await markPaid(o.orderId); await capture(o.orderId);
  const foreign = await dl(buyer2, o.orderId);
  const unknown = await dl(buyer2, "000000000000000000000000");
  assert.equal(foreign.status, 404); assert.equal(unknown.status, 404);
  assert.deepEqual(foreign.body.error.code, unknown.body.error.code);
  assert.ok(!Buffer.isBuffer(foreign.body) || !text(foreign.body).startsWith("%PDF"));
  assert.equal((await dl(buyer2, "not-an-id")).status, 404);
  assert.equal((await dl(buyer, o.orderId)).status, 200, "owner still can");
});

test("I07 authentication and role are enforced", async () => {
  const o = await place(buyer); await markPaid(o.orderId); await capture(o.orderId);
  assert.equal((await dl(null, o.orderId)).status, 401, "anonymous");
  assert.equal((await binary(request(app).get(`/api/orders/${o.orderId}/invoice`).set("Authorization", "Bearer not.a.jwt"))).status, 401, "garbage bearer");
  assert.equal((await binary(request(app).get(`/api/orders/${o.orderId}/invoice`).set("Cookie", "better-auth.session_token=forged.value"))).status, 401, "forged cookie");
  assert.equal((await dl(op, o.orderId)).status, 403, "operator");
  assert.equal((await dl(admin, o.orderId)).status, 403, "admin");
  // the same session after logout is revoked
  const tmp = await register("user", "ilogout");
  const t = await place(tmp); await markPaid(t.orderId); await capture(t.orderId);
  assert.equal((await dl(tmp, t.orderId)).status, 200);
  await J(tmp.agent.post("/api/auth/sign-out")).send({});
  assert.equal((await dl(tmp, t.orderId)).status, 401, "after logout");
});

test("I08 the client cannot influence amounts or status; inconsistent stored data is never invoiced", async () => {
  const o = await place(buyer, { quantityKg: 5 }); await markPaid(o.orderId); await capture(o.orderId);
  const r = await binary(buyer.agent.get(`/api/orders/${o.orderId}/invoice?amount=1&total=1&price=1&status=PAID&mode=live&currency=USD`));
  assert.equal(r.status, 200); const s = text(r.body as Buffer);
  assert.ok(has(s, "BDT 550.00") && !s.includes("USD") && s.includes("SANDBOX - TEST"));
  assert.equal((await J(buyer.agent.post(`/api/orders/${o.orderId}/invoice`)).send({ amount: 1 })).status, 404, "no write verb exists");
  await Order.updateOne({ _id: o.orderId }, { $set: { amount: 1 } });
  const bad = await dl(buyer, o.orderId);
  assert.equal(bad.status, 500); assert.ok(!Buffer.isBuffer(bad.body) || !text(bad.body).startsWith("%PDF"), "inconsistent data must not yield a PDF");
});

test("I09 synthetic (seeded) records are watermarked as demo data", async () => {
  const o = await place(buyer); await markPaid(o.orderId); await capture(o.orderId, { source: "synthetic" });
  const s = text((await dl(buyer, o.orderId)).body as Buffer);
  assert.ok(s.includes("DEMO DATA") && s.includes("Demonstration record") && s.includes("DEMONSTRATION DATA. This is a seeded sample record"));
});

test("I10 very long names, addresses and titles keep a valid single-page PDF; non-Latin text cannot corrupt it", async () => {
  const long = "Abdur Rahman Chowdhury Al-Hasan bin Karim Uddin Ahmed Sarker ".repeat(2).trim().slice(0, 80);
  const addr = "Flat 7B, Building 112, Very Long Residential Complex Name With Many Words, Sector 14, Uttara Model Town, ".repeat(3).slice(0, 250);
  const o = await place(buyer, { contactName: long, deliveryAddress: addr }, { title: "Extremely long harvest batch title that goes on and on for the maximum allowed length ".repeat(2).slice(0, 120) });
  await markPaid(o.orderId); await capture(o.orderId);
  const r = await dl(buyer, o.orderId); assert.equal(r.status, 200); assertValidPdf(r.body as Buffer);
  const o2 = await place(buyer, { contactName: "রহিম উদ্দিন (Rahim) (", deliveryAddress: "বাড়ি ১২, রোড ৫ \\ ) ( Dhaka" });
  await markPaid(o2.orderId); await capture(o2.orderId);
  const r2 = await dl(buyer, o2.orderId); assert.equal(r2.status, 200); assertValidPdf(r2.body as Buffer);
});

test("I11 the invoice never leaks gateway fields and does not depend on the batch being editable later", async () => {
  const o = await place(buyer); await markPaid(o.orderId); const pay = await capture(o.orderId);
  await Payment.updateOne({ _id: pay._id }, { $set: { gatewayUrl: "https://secret.example/checkout", gatewayRef: "GW-SECRET-REF" } });
  await Batch.updateOne({ _id: o.batchId }, { $set: { pricePerKg: 999 } }); // later batch edits must not change an issued order's invoice
  const s = text((await dl(buyer, o.orderId)).body as Buffer);
  assert.ok(!s.includes("secret.example") && !s.includes("GW-SECRET-REF"));
  assert.ok(has(s, "BDT 100.00") && !s.includes("999"));
});
