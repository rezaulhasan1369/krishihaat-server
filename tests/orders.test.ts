import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { Batch, Order, Payment } from "../src/models";
import { applyGatewayResult, createPaymentRecord } from "../src/modules/payment/payment.service";
import { seedId } from "../scripts/seed/run";
import { ORIGIN, app, batchBody, boot, cleanup, makeAdmin, makeVerifiedOperator, money, newCrop, orderBody, register, type Actor } from "./helpers";

let admin: Actor, op: Actor, op2: Actor, buyer: Actor, buyer2: Actor, cropId: string;
before(async () => {
  await boot();
  admin = await register("user", "oadm"); await makeAdmin(admin);
  op = await register("operator", "oop"); await makeVerifiedOperator(admin, op);
  op2 = await register("operator", "oop2"); await makeVerifiedOperator(admin, op2);
  buyer = await register("user", "obuy"); buyer2 = await register("user", "obuy2");
  cropId = (await newCrop(admin)).id;
});
after(async () => { await cleanup(); await mongoose.disconnect(); });
const J = (t: request.Test) => t.set("Origin", ORIGIN);
async function mkBatch(over: Record<string, unknown> = {}) {
  const r = await J(op.agent.post("/api/batches")).send(batchBody(cropId, over));
  assert.equal(r.status, 201); return r.body.data as { id: string; pricePerKg: number; deliveryCharge: number };
}
const place = (who: Actor, batchId: string, over: Record<string, unknown> = {}) => J(who.agent.post("/api/orders")).send(orderBody(batchId, over));

test("B38 valid pending order creation (no stock is consumed by a pending order)", async () => {
  const b = await mkBatch({ pricePerKg: 120.5, deliveryCharge: 75, totalKg: 50, minOrderKg: 2 });
  const r = await place(buyer, b.id, { quantityKg: 8 });
  assert.equal(r.status, 201);
  const o = r.body.data;
  assert.equal(o.status, "pending"); assert.equal(o.paymentState, "unpaid"); assert.equal(o.buyerId, buyer.id);
  assert.equal(o.amount, money(8 * 120.5 + 75)); assert.equal(o.unitPrice, 120.5); assert.equal(o.deliveryCharge, 75);
  assert.equal((await Batch.findById(b.id).lean())!.soldKg, 0, "pending/unpaid orders are not confirmed sales");
  assert.equal((await Payment.countDocuments({ orderId: o.id })), 0);
});

test("B39 invalid order quantity / input rejection", async () => {
  const b = await mkBatch({ totalKg: 20, minOrderKg: 5 });
  for (const [over, why] of [[{ quantityKg: 4 }, "below minimum"], [{ quantityKg: 21 }, "above available"], [{ quantityKg: 0 }, "zero"], [{ quantityKg: -3 }, "negative"], [{ quantityKg: "10" }, "string"], [{ quantityKg: 5.123 }, "3 decimals"], [{ quantityKg: 5.5 }, "fractional kilograms"], [{ quantityKg: 0.5 }, "fraction below one"], [{ quantityKg: null }, "null"], [{ quantityKg: 1e9 }, "huge"], [{ deliveryDistrict: "Mars" }, "district"], [{ contactPhone: "123" }, "phone"], [{ deliveryAddress: "x" }, "short address"], [{ batchId: "nope" }, "bad batch id"]] as const) {
    const r = await place(buyer, over.batchId ? "nope" : b.id, over as Record<string, unknown>);
    assert.ok(r.status === 400 || r.status === 404, `${why}: ${r.status}`);
  }
  assert.equal((await place(buyer, "000000000000000000000000")).status, 400);
  assert.equal(await Order.countDocuments({ batchId: b.id }), 0);
});

test("B40 backend-calculated price enforcement (client price/amount/status fields are rejected)", async () => {
  const b = await mkBatch({ pricePerKg: 100, deliveryCharge: 50 });
  for (const extra of [{ amount: 1 }, { pricePerKg: 1 }, { unitPrice: 1 }, { total: 1 }, { deliveryCharge: 0 }, { status: "confirmed" }, { paymentState: "paid" }, { buyerId: buyer2.id }]) {
    const r = await place(buyer, b.id, extra);
    assert.equal(r.status, 400, JSON.stringify(extra));
  }
  const ok = await place(buyer, b.id, { quantityKg: 10 });
  assert.equal(ok.body.data.amount, 1050);
  // later price changes never rewrite history
  await J(op.agent.patch(`/api/batches/${b.id}`)).send({ pricePerKg: 999, deliveryCharge: 999 });
  const again = await buyer.agent.get(`/api/orders/${ok.body.data.id}`);
  assert.equal(again.body.data.amount, 1050); assert.equal(again.body.data.unitPrice, 100);
  assert.equal((await place(buyer, b.id, { quantityKg: 10 })).body.data.amount, 10 * 999 + 999);
});

test("B41 unavailable batch order rejection", async () => {
  const cases: [string, string][] = [["b-005", "sold out"], ["b-016", "harvest closed"], ["b-017", "dispatched"], ["b-018", "delivered"], ["b-019", "cancelled"]];
  const before = await Order.countDocuments({ buyerId: buyer.id });
  for (const [key, why] of cases) {
    const r = await place(buyer, seedId(key).toHexString(), { quantityKg: 5 });
    assert.equal(r.status, 409, `${why}: ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error.code, "INVALID_STATE");
  }
  const unv = await register("operator", "unvord");
  void unv;
  assert.equal(await Order.countDocuments({ buyerId: buyer.id }), before);
  assert.equal((await place(op, seedId("b-001").toHexString())).status, 403, "operators cannot order");
  assert.equal((await request(app).post("/api/orders").set("Origin", ORIGIN).send(orderBody(seedId("b-001").toHexString()))).status, 401);
  const b = await mkBatch({ totalKg: 10, minOrderKg: 1 });
  await Batch.updateOne({ _id: b.id }, { $set: { soldKg: 10 } });
  assert.equal((await place(buyer, b.id, { quantityKg: 1 })).status, 409, "sold out");
});

test("B42 buyer order ownership enforcement", async () => {
  const b = await mkBatch();
  const o = (await place(buyer, b.id)).body.data;
  assert.equal((await buyer.agent.get(`/api/orders/${o.id}`)).status, 200);
  assert.equal((await buyer2.agent.get(`/api/orders/${o.id}`)).status, 404, "another buyer cannot read it");
  assert.equal((await J(buyer2.agent.patch(`/api/orders/${o.id}/status`)).send({ status: "cancelled" })).status, 404);
  assert.equal((await op2.agent.get(`/api/orders/${o.id}`)).status, 404, "unrelated operator cannot read it");
  assert.equal((await op.agent.get(`/api/orders/${o.id}`)).status, 200, "the batch operator can");
  assert.equal((await admin.agent.get(`/api/orders/${o.id}`)).status, 200);
  assert.ok(!(await buyer2.agent.get("/api/orders/me")).body.data.items.some((x: { id: string }) => x.id === o.id));
  assert.equal((await buyer.agent.get("/api/orders/me")).body.data.items.some((x: { id: string }) => x.id === o.id), true);
  assert.equal((await buyer.agent.get("/api/orders/zzz")).status, 404);
  // buyer may cancel only their own pending, unpaid order; operators cannot cancel buyers' orders
  assert.equal((await J(op.agent.patch(`/api/orders/${o.id}/status`)).send({ status: "cancelled" })).status, 403);
  assert.equal((await J(buyer.agent.patch(`/api/orders/${o.id}/status`)).send({ status: "dispatched" })).status, 403);
  const c = await J(buyer.agent.patch(`/api/orders/${o.id}/status`)).send({ status: "cancelled" });
  assert.equal(c.status, 200); assert.equal(c.body.data.status, "cancelled");
  assert.equal((await J(buyer.agent.patch(`/api/orders/${o.id}/status`)).send({ status: "cancelled" })).status, 409);
});

test("B43 operator batch-order ownership enforcement", async () => {
  const b = await mkBatch();
  await place(buyer, b.id);
  const mine = await op.agent.get(`/api/batches/${b.id}/orders`);
  assert.equal(mine.status, 200); assert.equal(mine.body.data.items.length, 1); assert.equal(mine.body.data.items[0].buyerId, buyer.id);
  assert.equal((await op2.agent.get(`/api/batches/${b.id}/orders`)).status, 403);
  assert.equal((await buyer.agent.get(`/api/batches/${b.id}/orders`)).status, 403);
  assert.equal((await admin.agent.get(`/api/batches/${b.id}/orders`)).status, 403, "R10 G-10: no admin access to batch order lists");
  assert.equal((await request(app).get(`/api/batches/${b.id}/orders`)).status, 401);
});

/** Drives the internal payment service with SYNTHETIC gateway events (no public endpoint can do this). */
async function paidOrder(b: { id: string }, who = buyer, qty = 10) {
  const o = (await place(who, b.id, { quantityKg: qty })).body.data;
  const p = await createPaymentRecord(who.id, o.id, "bKash");
  return { o, p };
}

test("B44 payment record access control (and no public endpoint can mark a payment paid)", async () => {
  const b = await mkBatch({ totalKg: 100 });
  const { o, p } = await paidOrder(b);
  await applyGatewayResult({ transactionId: p.transactionId, status: "VALID", amount: o.amount, gatewayRef: "SYNTH-1" });
  const id = String(p._id);
  assert.equal((await buyer.agent.get(`/api/payments/${id}`)).status, 200);
  assert.equal((await buyer2.agent.get(`/api/payments/${id}`)).status, 404);
  assert.equal((await op2.agent.get(`/api/payments/${id}`)).status, 404);
  assert.equal((await op.agent.get(`/api/payments/${id}`)).status, 200);
  assert.equal((await admin.agent.get(`/api/payments/${id}`)).status, 200);
  assert.equal((await request(app).get(`/api/payments/${id}`)).status, 401);
  assert.ok((await buyer.agent.get("/api/payments/me")).body.data.items.some((x: { id: string }) => x.id === id));
  assert.ok(!(await buyer2.agent.get("/api/payments/me")).body.data.items.some((x: { id: string }) => x.id === id));
  assert.equal((await op.agent.get("/api/admin/payments")).status, 403);
  assert.equal((await buyer.agent.get("/api/admin/payments")).status, 403);
  const adm = await admin.agent.get("/api/admin/payments?perPage=5");
  assert.equal(adm.status, 200); assert.equal(typeof adm.body.data.validRevenue, "number");
  // there is no route that can mutate or create a payment
  for (const [m, u] of [["post", "/api/payments"], ["post", "/api/payments/success"], ["patch", `/api/payments/${id}`], ["put", `/api/payments/${id}`], ["post", `/api/payments/${id}/confirm`], ["delete", `/api/payments/${id}`], ["post", "/api/payments/ipn"]] as const) {
    const r = await J((admin.agent as never as Record<string, (u: string) => request.Test>)[m](u)).send({ status: "VALID", gatewayStatus: "VALID" });
    assert.ok([404, 405].includes(r.status), `${m} ${u} -> ${r.status}`);
  }
  assert.equal((await Payment.findById(id).lean())!.gatewayStatus, "VALID");
  // gateway-status fields are rejected on every public mutation
  assert.equal((await J(buyer.agent.patch(`/api/orders/${o.id}/status`)).send({ status: "confirmed", paymentState: "paid" })).status, 400);
});

test("B45 duplicate transaction, duplicate callback, amount and concurrency protection", async () => {
  // (a) duplicate callback is idempotent: stock is committed exactly once
  const b = await mkBatch({ totalKg: 100 });
  const { o, p } = await paidOrder(b, buyer, 10);
  const first = await applyGatewayResult({ transactionId: p.transactionId, status: "VALID", amount: o.amount });
  assert.equal(first.outcome, "confirmed");
  const dup = await applyGatewayResult({ transactionId: p.transactionId, status: "VALID", amount: o.amount });
  assert.equal(dup.outcome, "duplicate");
  assert.equal((await Batch.findById(b.id).lean())!.soldKg, 10);
  const conflicting = await applyGatewayResult({ transactionId: p.transactionId, status: "FAILED" });
  assert.equal(conflicting.outcome, "duplicate", "a later FAILED cannot undo a VALID");
  assert.equal((await Order.findById(o.id).lean())!.paymentState, "paid");

  // (b) database-level uniqueness: transactionId, and a single ALLOCATED payment per order (CP-04: captures stay recorded, allocation is unique)
  await assert.rejects(Payment.create({ ...(await Payment.findById(p._id).lean())!, _id: new mongoose.Types.ObjectId(), orderId: o.id, batchId: b.id }), /E11000|duplicate/);
  await assert.rejects(Payment.create({ transactionId: "KH-OTHER-TX", orderId: o.id, batchId: b.id, buyerId: buyer.id, operatorId: op.id, amount: o.amount, gatewayStatus: "VALID", allocation: "allocated" }), /E11000|duplicate/);

  // (c) amount mismatch is never confirmed
  const b2 = await mkBatch({ totalKg: 100 });
  const x = await paidOrder(b2, buyer, 10);
  const mis = await applyGatewayResult({ transactionId: x.p.transactionId, status: "VALID", amount: x.o.amount - 1 });
  assert.equal(mis.outcome, "amount_mismatch");
  assert.equal((await Batch.findById(b2.id).lean())!.soldKg, 0);
  assert.equal((await Order.findById(x.o.id).lean())!.paymentState, "unpaid");
  assert.equal(mis.payment.refundStatus, "pending");
  const wrongCur = await paidOrder(b2, buyer, 5);
  assert.equal((await applyGatewayResult({ transactionId: wrongCur.p.transactionId, status: "VALID", amount: wrongCur.o.amount, currency: "USD" })).outcome, "amount_mismatch");

  // (d) failed / cancelled outcomes
  const f = await paidOrder(b2, buyer, 5);
  assert.equal((await applyGatewayResult({ transactionId: f.p.transactionId, status: "FAILED" })).outcome, "failed");
  assert.equal((await Order.findById(f.o.id).lean())!.status, "failed");
  const c = await paidOrder(b2, buyer, 5);
  assert.equal((await applyGatewayResult({ transactionId: c.p.transactionId, status: "CANCELLED" })).outcome, "cancelled");
  // R10 (SCA-01 G-02): a gateway-verified CANCELLED report marks the order failed, exactly like FAILED; it stays unpaid and payable
  const cOrder = (await Order.findById(c.o.id).lean())!; assert.equal(cOrder.status, "failed"); assert.equal(cOrder.paymentState, "unpaid");
  assert.equal((await Batch.findById(b2.id).lean())!.soldKg, 0);
  await assert.rejects(applyGatewayResult({ transactionId: "KH-DOES-NOT-EXIST", status: "VALID", amount: 1 }), /not found/i);

  // (e) concurrent duplicate callbacks for ONE transaction: exactly one wins
  const b3 = await mkBatch({ totalKg: 100 });
  const y = await paidOrder(b3, buyer, 10);
  const outs = await Promise.allSettled(Array.from({ length: 6 }, () => applyGatewayResult({ transactionId: y.p.transactionId, status: "VALID", amount: y.o.amount })));
  const kinds = outs.map((r) => (r.status === "fulfilled" ? r.value.outcome : "rejected"));
  assert.equal(kinds.filter((k) => k === "confirmed").length, 1, JSON.stringify(kinds));
  assert.equal((await Batch.findById(b3.id).lean())!.soldKg, 10);
  assert.equal(await Payment.countDocuments({ orderId: y.o.id, gatewayStatus: "VALID" }), 1);

  // (f) concurrent purchases of a nearly sold-out batch can never oversell
  const b4 = await mkBatch({ totalKg: 10, minOrderKg: 4 });
  const racers = await Promise.all([0, 1, 2, 3, 4].map(() => paidOrder(b4, buyer, 4)));
  const res = await Promise.allSettled(racers.map((r) => applyGatewayResult({ transactionId: r.p.transactionId, status: "VALID", amount: r.o.amount })));
  const outcomes = res.map((r) => (r.status === "fulfilled" ? r.value.outcome : "rejected"));
  const confirmed = outcomes.filter((x) => x === "confirmed").length;
  const refunds = outcomes.filter((x) => x === "refund_pending").length;
  assert.equal(confirmed, 2, JSON.stringify(outcomes)); assert.equal(refunds, 3, JSON.stringify(outcomes));
  const fin = await Batch.findById(b4.id).lean();
  assert.equal(fin!.soldKg, 8); assert.ok(fin!.soldKg <= fin!.totalKg);
  assert.equal(await Order.countDocuments({ batchId: b4.id, paymentState: "refund_pending" }), 3);
  assert.equal(await Payment.countDocuments({ batchId: b4.id, refundStatus: "pending" }), 3);

  // (g) batch cancellation marks paid orders refund-pending atomically
  const b5 = await mkBatch({ totalKg: 100 });
  const paid = await paidOrder(b5, buyer, 10), unpaid = await place(buyer2, b5.id, { quantityKg: 5 });
  await applyGatewayResult({ transactionId: paid.p.transactionId, status: "VALID", amount: paid.o.amount });
  const cancel = await J(op.agent.patch(`/api/batches/${b5.id}/status`)).send({ status: "cancelled" });
  assert.equal(cancel.status, 200);
  const po = (await Order.findById(paid.o.id).lean())!;
  assert.equal(po.status, "cancelled"); assert.equal(po.paymentState, "refund_pending");
  assert.equal((await Payment.findById(paid.p._id).lean())!.refundStatus, "pending");
  assert.equal((await Order.findById(unpaid.body.data.id).lean())!.status, "cancelled");
});

test("R4-01 gateway amount limits: an order total outside ৳10 – ৳500,000 is rejected at order time with a clear message", async () => {
  const cheap = await mkBatch({ pricePerKg: 1, deliveryCharge: 0, totalKg: 100, minOrderKg: 2 });
  const low = await place(buyer, cheap.id, { quantityKg: 5 }); // 5 x 1 + 0 = 5 BDT  (< 10)
  assert.equal(low.status, 400, JSON.stringify(low.body));
  assert.match(JSON.stringify(low.body), /between ৳10 and ৳500,000/);
  const edge = await place(buyer, cheap.id, { quantityKg: 10 }); // exactly 10.00 BDT is accepted
  assert.equal(edge.status, 201, JSON.stringify(edge.body));
  assert.equal(await Order.countDocuments({ buyerId: new mongoose.Types.ObjectId(buyer.id), batchId: new mongoose.Types.ObjectId(cheap.id) }), 1, "the rejected order must not exist");
});
