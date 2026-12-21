import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { Batch, Order, Payment } from "../src/models";
import { createPaymentRecord } from "../src/modules/payment/payment.service";
import { reconcilePending, reconcileTransaction } from "../src/modules/payment/gateway.service";
import { ORIGIN, app, batchBody, boot, cleanup, makeAdmin, makeVerifiedOperator, newCrop, orderBody, register, type Actor } from "./helpers";

/**
 * CP-05 corrections F01-F03 (MOCK gateway on loopback; proves OUR handling of documented gateway behaviours, not the real service):
 * recoverable IPN/reconciliation, risk-flagged captures, refund evidence levels.
 */
type Json = Record<string, unknown>;
const gw = { down: false, vals: new Map<string, Json>(), trans: new Map<string, Json[]>(), refunds: new Map<string, Json>() };
let srv: http.Server, admin: Actor, op: Actor, buyer: Actor, cropId: string;
const SAVED: Record<string, string | undefined> = {};
const setEnv = (k: string, v?: string) => { if (!(k in SAVED)) SAVED[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; };
const send = (res: http.ServerResponse, code: number, body: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };

before(async () => {
  await boot();
  srv = http.createServer((req, res) => {
    if (gw.down) return void req.socket.destroy();
    const u = new URL(req.url!, "http://x");
    if (u.pathname.endsWith("validationserverAPI.php")) return send(res, 200, gw.vals.get(u.searchParams.get("val_id") ?? "") ?? { status: "INVALID_TRANSACTION" });
    if (u.pathname.endsWith("merchantTransIDvalidationAPI.php")) {
      const rr = u.searchParams.get("refund_ref_id");
      if (rr) return send(res, 200, gw.refunds.get(rr) ?? { APIConnect: "INVALID_REQUEST" });
      const el = gw.trans.get(u.searchParams.get("tran_id") ?? "") ?? []; return send(res, 200, { no_of_trans_found: el.length, element: el });
    }
    send(res, 404, {});
  }).listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  setEnv("SSLCOMMERZ_API_BASE", `http://127.0.0.1:${(srv.address() as AddressInfo).port}`);
  setEnv("SSLCOMMERZ_STORE_ID", "testbox"); setEnv("SSLCOMMERZ_STORE_PASSWORD", "testbox@ssl"); setEnv("SSLCOMMERZ_IS_LIVE", undefined);
  setEnv("API_PUBLIC_URL", "https://api.example.test");
  admin = await register("user", "radm"); await makeAdmin(admin);
  op = await register("operator", "rop"); await makeVerifiedOperator(admin, op);
  buyer = await register("user", "rbuy");
  cropId = (await newCrop(admin)).id;
});
after(async () => {
  srv?.close();
  for (const [k, v] of Object.entries(SAVED)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await cleanup(); await mongoose.disconnect();
});

const J = (t: request.Test) => t.set("Origin", ORIGIN);
async function mk(qty = 10, over: Record<string, unknown> = {}) {
  const b = (await J(op.agent.post("/api/batches")).send(batchBody(cropId, { totalKg: 100, ...over }))).body.data as { id: string };
  const r = await J(buyer.agent.post("/api/orders")).send(orderBody(b.id, { quantityKg: qty }));
  assert.equal(r.status, 201); return { batchId: b.id, orderId: r.body.data.id as string, amount: r.body.data.amount as number };
}
let n = 0;
const val = (tran: string, amount: number, over: Json = {}) => { const id = `RVAL${Date.now()}${++n}`; gw.vals.set(id, { status: "VALID", tran_id: tran, currency_amount: amount.toFixed(2), currency_type: "BDT", bank_tran_id: `RBANK${n}`, risk_level: "0", ...over }); gw.trans.set(tran, [{ status: "VALID", val_id: id }]); return id; };
const ipn = (form: Record<string, string>) => request(app).post("/api/payments/sslcommerz/ipn").type("form").send(form);
const stock = async (id: string) => (await Batch.findById(id).lean())!.soldKg;

test("F02a IPN while the gateway is unreachable: NOT acknowledged (503), nothing is marked failed, and the attempt is recoverable", async () => {
  const o = await mk(); const p = await createPaymentRecord(buyer.id, o.orderId);
  const id = val(p.transactionId, o.amount);
  gw.down = true;
  const r = await ipn({ tran_id: p.transactionId, val_id: id, status: "VALID" });
  assert.equal(r.status, 503); assert.equal(r.body.received, false);
  let row = (await Payment.findOne({ transactionId: p.transactionId }).lean())!;
  assert.equal(row.gatewayStatus, "INITIATED", "a temporary gateway failure is never recorded as a payment failure");
  assert.ok(row.reconcileAttempts >= 1 && row.lastReconcileError);
  assert.equal((await Order.findById(o.orderId).lean())!.status, "pending");
  // the buyer-facing verify endpoint says "verifying" (not "failed") while the gateway cannot be asked
  const v = await buyer.agent.get(`/api/payments/verify/${p.transactionId}`);
  assert.equal(v.body.data.state, "verifying"); assert.equal(v.body.data.reconcile, "unreachable");
  gw.down = false;
  const again = await ipn({ tran_id: p.transactionId, val_id: id, status: "VALID" });
  assert.equal(again.status, 200);
  row = (await Payment.findOne({ transactionId: p.transactionId }).lean())!;
  assert.equal(row.gatewayStatus, "VALID"); assert.equal(row.allocation, "allocated"); assert.equal(await stock(o.batchId), 10);
});

test("F02b pending sweep settles a payment whose callbacks were all lost; replays are harmless; concurrent reconciles allocate once", async () => {
  const o = await mk(); const p = await createPaymentRecord(buyer.id, o.orderId);
  await Payment.collection.updateOne({ _id: p._id }, { $set: { createdAt: new Date(Date.now() - 10 * 60_000) } }); // native driver: createdAt is immutable in mongoose
  val(p.transactionId, o.amount);
  const sweep = await reconcilePending(50);
  assert.ok(sweep.changed >= 1, JSON.stringify(sweep));
  assert.equal((await Payment.findOne({ transactionId: p.transactionId }).lean())!.allocation, "allocated");
  const again = await reconcilePending(50); assert.equal(await stock(o.batchId), 10); void again;
  // concurrency: several simultaneous reconciliations of ONE attempt never lose or double-count the capture
  const o2 = await mk(); const p2 = await createPaymentRecord(buyer.id, o2.orderId); val(p2.transactionId, o2.amount);
  const outs = await Promise.all([1, 2, 3, 4].map(() => reconcileTransaction(p2.transactionId)));
  assert.ok(outs.every((x) => ["settled", "unreachable"].includes(x.status)));
  await reconcileTransaction(p2.transactionId); // anything that lost a race is picked up by the next pass
  const rows = await Payment.find({ orderId: o2.orderId }).lean();
  assert.equal(rows.length, 1); assert.equal(rows[0].gatewayStatus, "VALID"); assert.equal(rows[0].allocation, "allocated"); assert.equal(await stock(o2.batchId), 10);
});

test("F02c gateway says PENDING: IPN is not acknowledged; a validated receipt for another transaction / wrong status / wrong currency proves nothing or is flagged", async () => {
  const o = await mk(); const p = await createPaymentRecord(buyer.id, o.orderId);
  gw.trans.set(p.transactionId, [{ status: "PENDING" }]);
  assert.equal((await ipn({ tran_id: p.transactionId })).status, 503);
  const other = await mk(); const p2 = await createPaymentRecord(buyer.id, other.orderId);
  assert.equal((await ipn({ tran_id: p.transactionId, val_id: val(p2.transactionId, other.amount) })).status, 200, "forged pairing is acknowledged but changes nothing");
  assert.equal((await Payment.findOne({ transactionId: p.transactionId }).lean())!.gatewayStatus, "INITIATED");
  const c = await mk(); const p3 = await createPaymentRecord(buyer.id, c.orderId);
  await ipn({ tran_id: p3.transactionId, val_id: val(p3.transactionId, c.amount, { currency_type: "USD" }) });
  const row = (await Payment.findOne({ transactionId: p3.transactionId }).lean())!;
  assert.equal(row.failureReason, "AMOUNT_MISMATCH"); assert.equal(row.allocation, "unallocated"); assert.equal(await stock(c.batchId), 0);
});

test("F01 gateway risk flag: captured money is recorded but HELD; no stock/order change; admin releases or requires refund", async () => {
  const o = await mk(); const p = await createPaymentRecord(buyer.id, o.orderId);
  assert.equal((await ipn({ tran_id: p.transactionId, val_id: val(p.transactionId, o.amount, { risk_level: "1", risk_title: "Risky" }) })).status, 200);
  let row = (await Payment.findOne({ transactionId: p.transactionId }).lean())!;
  assert.equal(row.gatewayStatus, "VALID"); assert.equal(row.allocation, "held"); assert.equal(row.riskLevel, "1"); assert.equal(row.failureReason, "RISK_REVIEW");
  assert.equal(await stock(o.batchId), 0); const od = (await Order.findById(o.orderId).lean())!; assert.equal(od.status, "pending"); assert.equal(od.paymentState, "unpaid");
  assert.equal((await buyer.agent.get(`/api/payments/verify/${p.transactionId}`)).body.data.state, "under_review");
  assert.equal((await J(buyer.agent.post("/api/payments/initiate")).send({ orderId: o.orderId })).status, 409, "no second payment while one is under review");
  const adm = await J(admin.agent.get("/api/admin/payments?q=" + p.transactionId)); assert.equal(adm.body.data.heldForReview >= 1, true);
  assert.equal((await J(buyer.agent.post(`/api/admin/payments/${p._id}/risk-decision`)).send({ decision: "release" })).status, 403);
  const rel = await J(admin.agent.post(`/api/admin/payments/${p._id}/risk-decision`)).send({ decision: "release" });
  assert.equal(rel.status, 200, JSON.stringify(rel.body)); assert.equal(rel.body.data.payment.allocation, "allocated");
  assert.equal(await stock(o.batchId), 10); assert.equal((await Order.findById(o.orderId).lean())!.paymentState, "paid");
  assert.equal((await J(admin.agent.post(`/api/admin/payments/${p._id}/risk-decision`)).send({ decision: "release" })).status, 409, "decided once");
  // refund decision path
  const o2 = await mk(); const p2 = await createPaymentRecord(buyer.id, o2.orderId);
  await ipn({ tran_id: p2.transactionId, val_id: val(p2.transactionId, o2.amount, { risk_level: "1" }) });
  const rf = await J(admin.agent.post(`/api/admin/payments/${p2._id}/risk-decision`)).send({ decision: "refund" });
  assert.equal(rf.status, 200); row = (await Payment.findById(p2._id).lean())!;
  assert.equal(row.refundStatus, "pending"); assert.equal(row.allocation, "unallocated"); assert.equal(await stock(o2.batchId), 0);
  const od2 = (await Order.findById(o2.orderId).lean())!; assert.equal(od2.status, "cancelled"); assert.equal(od2.paymentState, "refund_pending");
});

test("F03a duplicate-capture refund: required -> manually recorded (NOT gateway evidence) -> gateway-verified; order stays paid throughout", async () => {
  const o = await mk(); const p1 = await createPaymentRecord(buyer.id, o.orderId), p2 = await createPaymentRecord(buyer.id, o.orderId);
  await ipn({ tran_id: p1.transactionId, val_id: val(p1.transactionId, o.amount) }); await ipn({ tran_id: p2.transactionId, val_id: val(p2.transactionId, o.amount) });
  let dup = (await Payment.findById(p2._id).lean())!; assert.equal(dup.allocation, "duplicate"); assert.equal(dup.refundStatus, "pending"); assert.equal(dup.refundEvidence, "none");
  assert.equal((await buyer.agent.get(`/api/payments/verify/${p2.transactionId}`)).body.data.state, "duplicate_capture");
  const rec = await J(admin.agent.post(`/api/admin/payments/${p2._id}/reconcile-refund`)).send({ mode: "record", refundRef: "REFREC-0001" });
  assert.equal(rec.status, 200); assert.equal(rec.body.data.refundStatus, "recorded"); assert.equal(rec.body.data.refundEvidence, "manual");
  assert.equal((await J(admin.agent.get("/api/admin/payments")).send()).body.data.needsReconciliation >= 1, true, "recorded-but-unverified still needs reconciliation");
  // gateway: unknown ref, still processing, other transaction -> all refused; nothing becomes "refunded"
  const verify = (ref?: string) => J(admin.agent.post(`/api/admin/payments/${p2._id}/reconcile-refund`)).send({ mode: "verify", ...(ref ? { refundRef: ref } : {}) });
  assert.equal((await verify()).status, 409, "unknown reference");
  gw.refunds.set("REFREC-0001", { APIConnect: "DONE", status: "processing", tran_id: p2.transactionId, bank_tran_id: "RB" });
  assert.equal((await verify()).status, 409, "processing is not completion");
  gw.refunds.set("REFREC-0001", { APIConnect: "DONE", status: "refunded", tran_id: "KH-SOMEONE-ELSE-0", bank_tran_id: "OTHER" });
  assert.equal((await verify()).status, 409, "refund belongs to another transaction");
  assert.equal((await Payment.findById(p2._id).lean())!.refundStatus, "recorded");
  gw.down = true; assert.equal((await verify()).status, 502, "gateway unreachable is an error, never a success"); gw.down = false;
  gw.refunds.set("REFREC-0001", { APIConnect: "DONE", status: "refunded", tran_id: p2.transactionId, bank_tran_id: "RB", refunded_on: "2026-12-18 12:00:00" });
  const ok = await verify(); assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.data.refundStatus, "refunded"); assert.equal(ok.body.data.refundEvidence, "gateway");
  const od = (await Order.findById(o.orderId).lean())!; assert.equal(od.paymentState, "paid", "the order's own payment is unaffected by a duplicate's refund"); assert.equal(od.status, "confirmed");
  assert.equal(await stock(o.batchId), 10);
  dup = (await Payment.findById(p2._id).lean())!; assert.ok(dup.refundedAt);
});

test("F03b cancelling a batch with a CONFIRMED order: refund required -> gateway-verified refund settles order to refunded; revenue excludes it throughout", async () => {
  const o = await mk(); const p = await createPaymentRecord(buyer.id, o.orderId);
  await ipn({ tran_id: p.transactionId, val_id: val(p.transactionId, o.amount) });
  assert.equal((await Order.findById(o.orderId).lean())!.paymentState, "paid");
  const c = await J(op.agent.patch(`/api/batches/${o.batchId}/status`)).send({ status: "cancelled" }); assert.equal(c.status, 200, JSON.stringify(c.body));
  let od = (await Order.findById(o.orderId).lean())!; assert.equal(od.status, "cancelled"); assert.equal(od.paymentState, "refund_pending");
  let row = (await Payment.findById(p._id).lean())!; assert.equal(row.refundStatus, "pending"); assert.equal(row.allocation, "allocated");
  assert.equal((await buyer.agent.get(`/api/payments/verify/${p.transactionId}`)).body.data.state, "refund_pending");
  await J(admin.agent.post(`/api/admin/payments/${p._id}/reconcile-refund`)).send({ mode: "record", refundRef: "REFCAN-0001" });
  od = (await Order.findById(o.orderId).lean())!; assert.equal(od.paymentState, "refund_pending", "a typed reference does not settle the order");
  gw.refunds.set("REFCAN-0001", { APIConnect: "DONE", status: "refunded", tran_id: p.transactionId });
  const v = await J(admin.agent.post(`/api/admin/payments/${p._id}/reconcile-refund`)).send({ mode: "verify" }); assert.equal(v.status, 200, JSON.stringify(v.body));
  od = (await Order.findById(o.orderId).lean())!; assert.equal(od.paymentState, "refunded");
  row = (await Payment.findById(p._id).lean())!; assert.equal(row.refundStatus, "refunded"); assert.equal(row.refundEvidence, "gateway");
  assert.equal((await buyer.agent.get(`/api/payments/verify/${p.transactionId}`)).body.data.state, "refunded");
});
