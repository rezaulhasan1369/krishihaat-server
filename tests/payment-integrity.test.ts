import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { Batch, Crop, Order, Payment, User } from "../src/models";
import { applyGatewayResult, createPaymentRecord, reconcileRefund } from "../src/modules/payment/payment.service";
import { ORIGIN, app, batchBody, boot, cleanup, makeAdmin, makeVerifiedOperator, newCrop, orderBody, register, type Actor } from "./helpers";

/** CP-04 Phase A regression tests (R01-R06). The gateway is the INTERNAL service contract driven with already-verified results. */
let admin: Actor, op: Actor, buyer: Actor, buyer2: Actor, cropId: string;
before(async () => {
  await boot();
  admin = await register("user", "padm"); await makeAdmin(admin);
  op = await register("operator", "pop"); await makeVerifiedOperator(admin, op);
  buyer = await register("user", "pbuy"); buyer2 = await register("user", "pbuy2");
  cropId = (await newCrop(admin)).id;
});
after(async () => { await cleanup(); await mongoose.disconnect(); });
const J = (t: request.Test) => t.set("Origin", ORIGIN);
async function mkBatch(over: Record<string, unknown> = {}) {
  const r = await J(op.agent.post("/api/batches")).send(batchBody(cropId, over));
  assert.equal(r.status, 201); return r.body.data as { id: string };
}
async function order(b: { id: string }, who = buyer, qty = 10) {
  const r = await J(who.agent.post("/api/orders")).send(orderBody(b.id, { quantityKg: qty }));
  assert.equal(r.status, 201); return r.body.data as { id: string; amount: number };
}
const valid = (tx: string, amount: number, extra: Record<string, unknown> = {}) => applyGatewayResult({ transactionId: tx, status: "VALID", amount, ...extra });

test("R01a two attempts for one order: both captures stay recorded, exactly one is allocated, stock is consumed once", async () => {
  const b = await mkBatch({ totalKg: 100 }); const o = await order(b);
  const p1 = await createPaymentRecord(buyer.id, o.id, "bKash"), p2 = await createPaymentRecord(buyer.id, o.id, "Nagad");
  assert.notEqual(p1.transactionId, p2.transactionId);
  const r1 = await valid(p1.transactionId, o.amount), r2 = await valid(p2.transactionId, o.amount);
  assert.equal(r1.outcome, "confirmed"); assert.equal(r2.outcome, "duplicate_capture");
  const rows = await Payment.find({ orderId: o.id }).lean();
  assert.equal(rows.filter((p) => p.gatewayStatus === "VALID").length, 2, "both verified captures remain recorded");
  assert.equal(rows.filter((p) => p.allocation === "allocated").length, 1);
  const dupRow = rows.find((p) => p.allocation === "duplicate")!;
  assert.equal(dupRow.refundStatus, "pending"); assert.equal(dupRow.failureReason, "DUPLICATE_PAYMENT");
  assert.equal((await Batch.findById(b.id).lean())!.soldKg, 10, "inventory consumed once");
  const od = (await Order.findById(o.id).lean())!; assert.equal(od.status, "confirmed"); assert.equal(od.paymentState, "paid");
  // replaying either callback changes nothing
  assert.equal((await valid(p2.transactionId, o.amount)).outcome, "duplicate");
  assert.equal((await Batch.findById(b.id).lean())!.soldKg, 10);
});

test("R01b concurrent captures of different attempts for one order allocate exactly once", async () => {
  const b = await mkBatch({ totalKg: 100 }); const o = await order(b);
  const ps = await Promise.all([1, 2, 3, 4].map(() => createPaymentRecord(buyer.id, o.id)));
  const res = await Promise.allSettled(ps.map((p) => valid(p.transactionId, o.amount)));
  const kinds = res.map((r) => (r.status === "fulfilled" ? r.value.outcome : "rejected"));
  assert.equal(kinds.filter((k) => k === "confirmed").length, 1, JSON.stringify(kinds));
  assert.ok(kinds.every((k) => ["confirmed", "duplicate_capture"].includes(k)), JSON.stringify(kinds));
  assert.equal((await Batch.findById(b.id).lean())!.soldKg, 10);
  assert.equal(await Payment.countDocuments({ orderId: o.id, allocation: "allocated" }), 1);
  assert.equal(await Payment.countDocuments({ orderId: o.id, gatewayStatus: "VALID", refundStatus: "pending" }), 3);
});

test("R01c attempt limits, retry after failure, and late/out-of-order callbacks", async () => {
  const b = await mkBatch({ totalKg: 100 }); const o = await order(b);
  const ps: Awaited<ReturnType<typeof createPaymentRecord>>[] = [];
  for (let i = 0; i < 5; i++) ps.push(await createPaymentRecord(buyer.id, o.id));
  await assert.rejects(createPaymentRecord(buyer.id, o.id), /Too many/);
  await assert.rejects(createPaymentRecord(buyer2.id, o.id), /not found/i, "another buyer cannot pay this order");
  // a failed attempt does not stop a later success; a late failure cannot reverse a confirmed payment
  await applyGatewayResult({ transactionId: ps[0].transactionId, status: "FAILED" });
  assert.equal((await Order.findById(o.id).lean())!.status, "pending", "other attempts still in flight: order stays payable");
  assert.equal((await valid(ps[1].transactionId, o.amount)).outcome, "confirmed");
  assert.equal((await applyGatewayResult({ transactionId: ps[1].transactionId, status: "FAILED" })).outcome, "duplicate");
  assert.equal((await applyGatewayResult({ transactionId: ps[1].transactionId, status: "CANCELLED" })).outcome, "duplicate");
  assert.equal((await Payment.findById(ps[1]._id).lean())!.gatewayStatus, "VALID");
  // out-of-order: failure reported first, then the verified success for the SAME attempt -> the capture is recorded (as a duplicate here)
  assert.equal((await applyGatewayResult({ transactionId: ps[2].transactionId, status: "CANCELLED" })).outcome, "cancelled");
  const late = await valid(ps[2].transactionId, o.amount);
  assert.equal(late.outcome, "duplicate_capture"); assert.equal(late.payment.gatewayStatus, "VALID");
  // a failed order can be retried and paid
  const o2 = await order(b, buyer, 5); const f = await createPaymentRecord(buyer.id, o2.id);
  await applyGatewayResult({ transactionId: f.transactionId, status: "FAILED" });
  assert.equal((await Order.findById(o2.id).lean())!.status, "failed");
  const retry = await createPaymentRecord(buyer.id, o2.id);
  assert.equal((await valid(retry.transactionId, o2.amount)).outcome, "confirmed");
  assert.equal((await Batch.findById(b.id).lean())!.soldKg, 15);
});

test("R02 confirmation re-checks the batch, harvest date and operator at payment time", async () => {
  const cases: [string, (b: { id: string }) => Promise<void>, string][] = [
    ["batch cancelled", async (b) => { await Batch.updateOne({ _id: b.id }, { $set: { status: "cancelled" } }); }, "BATCH_UNAVAILABLE"],
    ["operator suspended", async () => { await User.updateOne({ _id: op.id }, { $set: { status: "suspended" } }); }, "OPERATOR_INELIGIBLE"],
    ["operator verification withdrawn", async () => { await User.updateOne({ _id: op.id }, { $set: { verified: false } }); }, "OPERATOR_INELIGIBLE"],
    ["harvest date passed", async (b) => { await Batch.updateOne({ _id: b.id }, { $set: { harvestDate: new Date(Date.now() - 3 * 86_400_000) } }); }, "HARVEST_CLOSED"],
    ["inventory sold elsewhere", async (b) => { await Batch.updateOne({ _id: b.id }, { $set: { soldKg: 95 } }); }, "INVENTORY_UNAVAILABLE"],
  ];
  for (const [name, mutate, reason] of cases) {
    const b = await mkBatch({ totalKg: 100 }); const o = await order(b); const p = await createPaymentRecord(buyer.id, o.id);
    await mutate(b);
    const r = await valid(p.transactionId, o.amount);
    assert.equal(r.outcome, "refund_pending", name);
    assert.equal(r.payment.gatewayStatus, "VALID", `${name}: capture stays recorded`);
    assert.equal(r.payment.allocation, "unallocated"); assert.equal(r.payment.refundStatus, "pending"); assert.equal(r.payment.failureReason, reason, name);
    const od = (await Order.findById(o.id).lean())!; assert.equal(od.status, "cancelled"); assert.equal(od.paymentState, "refund_pending");
    const sold = (await Batch.findById(b.id).lean())!.soldKg;
    assert.ok(sold === 0 || sold === 95, `${name}: no stock consumed`);
    await User.updateOne({ _id: op.id }, { $set: { status: "active", verified: true } });
  }
});

test("R03 synthetic, sandbox and live payments are separated; revenue excludes synthetic; refunds are never auto-completed", async () => {
  const b = await mkBatch({ totalKg: 100 }); const o = await order(b); const p = await createPaymentRecord(buyer.id, o.id); const p2 = await createPaymentRecord(buyer.id, o.id);
  assert.equal(p.source, "sandbox"); assert.equal(p.synthetic, false);
  await valid(p.transactionId, o.amount);
  const rev = await admin.agent.get("/api/admin/payments?perPage=50");
  assert.equal(rev.status, 200);
  assert.equal(typeof rev.body.data.verifiedRevenue, "number"); assert.equal(typeof rev.body.data.demoRevenue, "number");
  const mine = (await buyer.agent.get("/api/payments/me")).body.data.items.find((x: { id: string }) => x.id === String(p._id));
  assert.equal(mine.source, "sandbox"); assert.equal(mine.synthetic, false); assert.equal(mine.allocation, "allocated");
  const bd = (await buyer.agent.get("/api/dashboard/user")).body.data.stats;
  const spent = await Payment.aggregate([{ $match: { buyerId: new mongoose.Types.ObjectId(buyer.id), gatewayStatus: "VALID", allocation: "allocated", refundStatus: "none", source: "sandbox" } }, { $group: { _id: null, t: { $sum: "$amount" } } }]);
  assert.equal(bd.totalSpent, spent[0].t); assert.ok(bd.totalSpent >= o.amount); assert.equal(typeof bd.demoSpent, "number");
  // the seed's rows are synthetic and never counted as verified revenue
  const demo = await Payment.find({ isDemo: true }).lean();
  assert.ok(demo.length > 0 && demo.every((d) => d.source === "synthetic" && d.synthetic === true));
  const verified = await Payment.aggregate([{ $match: { gatewayStatus: "VALID", allocation: "allocated", refundStatus: "none", source: { $ne: "synthetic" } } }, { $group: { _id: null, t: { $sum: "$amount" } } }]);
  assert.equal(rev.body.data.verifiedRevenue, Math.round((verified[0]?.t ?? 0) * 100) / 100);
  // refund: duplicate capture stays "pending" until an authorised reconciliation records it with a reference
  const r2 = await valid(p2.transactionId, o.amount);
  await assert.rejects(createPaymentRecord(buyer.id, o.id), /unpaid orders/, "no new attempt once the order is paid");
  assert.equal(r2.payment.refundStatus, "pending");
  assert.equal((await J(buyer.agent.post(`/api/admin/payments/${p2._id}/reconcile-refund`)).send({ mode: "record", refundRef: "X1234567" })).status, 403);
  assert.equal((await J(admin.agent.post(`/api/admin/payments/${p2._id}/reconcile-refund`)).send({ mode: "record" })).status, 400, "reference is mandatory");
  const ok = await J(admin.agent.post(`/api/admin/payments/${p2._id}/reconcile-refund`)).send({ mode: "record", refundRef: "REF-0001-ABC", note: "typed by admin" });
  assert.equal(ok.status, 200); assert.equal(ok.body.data.refundStatus, "recorded", "an admin-typed reference is NOT gateway evidence"); assert.equal(ok.body.data.refundEvidence, "manual");
  assert.equal((await J(admin.agent.post(`/api/admin/payments/${p2._id}/reconcile-refund`)).send({ mode: "record", refundRef: "REF-0001-ABC" })).status, 409, "cannot be recorded twice");
  await assert.rejects(reconcileRefund(admin.id, String(demo[0]._id), { mode: "record", refundRef: "REF-DEMO-1" }), /Synthetic/);
});

test("R04 logout and suspension revoke JWTs immediately; JWTs are bound to their session", async () => {
  const u = await register("user", "jwt");
  const tok = (await u.agent.get("/api/auth/token")).body.token as string;
  assert.ok(tok);
  const bearer = (t: string) => request(app).get("/api/users/me").set("Authorization", `Bearer ${t}`);
  assert.equal((await bearer(tok)).status, 200);
  assert.equal((await J(u.agent.post("/api/auth/sign-out")).send({})).status, 200);
  assert.equal((await bearer(tok)).status, 401, "JWT must stop working right after logout");
  // suspension: sessions deleted + status enforced
  const v = await register("user", "jwt2");
  const t2 = (await v.agent.get("/api/auth/token")).body.token as string;
  assert.equal((await bearer(t2)).status, 200);
  assert.equal((await J(admin.agent.patch(`/api/admin/users/${v.id}/status`)).send({ status: "suspended" })).status, 200);
  assert.equal((await bearer(t2)).status, 401);
  assert.equal((await v.agent.get("/api/users/me")).status, 401);
  assert.equal((await request(app).get("/api/users/me").set("Authorization", `Bearer ${["eyJ", "hbGciOiJFZERTQSJ9"].join("")}.e30.AAAA` /* dummy token without a session id */)).status, 401);
});

test("R06 concurrent create/delete cannot leave orphaned references", async () => {
  for (let i = 0; i < 4; i++) {
    const b = await mkBatch({ totalKg: 100 });
    const [del, ord] = await Promise.allSettled([J(op.agent.delete(`/api/batches/${b.id}`)), J(buyer.agent.post("/api/orders")).send(orderBody(b.id, { quantityKg: 10 }))]);
    const gone = !(await Batch.exists({ _id: b.id }));
    const orders = await Order.countDocuments({ batchId: b.id });
    assert.ok(!(gone && orders > 0), `orphaned order (iteration ${i}): del=${del.status === "fulfilled" ? del.value.status : "x"} ord=${ord.status === "fulfilled" ? ord.value.status : "x"}`);
  }
  for (let i = 0; i < 4; i++) {
    const c = await newCrop(admin);
    const [del, bat] = await Promise.allSettled([J(admin.agent.delete(`/api/crops/${c.id}`)), J(op.agent.post("/api/batches")).send(batchBody(c.id))]);
    const gone = !(await Crop.exists({ _id: c.id }));
    const batches = await Batch.countDocuments({ cropId: c.id });
    assert.ok(!(gone && batches > 0), `orphaned batch (iteration ${i}): ${del.status} ${bat.status}`);
  }
});

test("R06b idempotent order submission: a repeated submit returns the same order", async () => {
  const b = await mkBatch({ totalKg: 100 });
  const body = orderBody(b.id, { requestKey: "req-abc12345-test" });
  const rs = await Promise.all([1, 2, 3].map(() => J(buyer.agent.post("/api/orders")).send(body)));
  assert.ok(rs.every((r) => r.status === 201 || r.status === 200), rs.map((r) => r.status).join());
  assert.equal(new Set(rs.map((r) => r.body.data.id)).size, 1);
  assert.equal(await Order.countDocuments({ batchId: b.id }), 1);
  assert.equal((await J(buyer.agent.post("/api/orders")).send(orderBody(b.id, { requestKey: "bad key!" }))).status, 400);
});
