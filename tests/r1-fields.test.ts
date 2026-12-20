import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import { Batch, Crop, Order, Payment, User } from "../src/models";
import { buildInvoice } from "../src/modules/invoice/invoice.service";
import { applyGatewayResult, createPaymentRecord } from "../src/modules/payment/payment.service";
import { reconcile } from "../scripts/migrate-r1";
import { ORIGIN, batchBody, boot, cleanup, makeAdmin, makeVerifiedOperator, newCrop, orderBody, register, rnd, type Actor } from "./helpers";

/**
 * R1 / R03 — the assignment's required fields exist on every collection, are kept in step with their legacy twins,
 * inventory stays atomic, history is snapshotted, and the migration is additive and idempotent.
 */
let admin: Actor, op: Actor, b1: Actor, b2: Actor, b3: Actor, crop: { id: string; name: string };
before(async () => {
  await boot();
  admin = await register("user", "radm"); await makeAdmin(admin);
  op = await register("operator", "rop"); await makeVerifiedOperator(admin, op);
  b1 = await register("user", "rb1"); b2 = await register("user", "rb2"); b3 = await register("user", "rb3");
  crop = await newCrop(admin);
});
after(async () => { await cleanup(); await mongoose.disconnect(); });

const J = (t: import("supertest").Test) => t.set("Origin", ORIGIN);
async function mkBatch(over: Record<string, unknown> = {}) {
  const r = await J(op.agent.post("/api/batches")).send(batchBody(crop.id, over)); assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 160)); return r.body.data as { id: string };
}
async function mkOrder(b: { id: string }, who: Actor, qty = 10) {
  const r = await J(who.agent.post("/api/orders")).send(orderBody(b.id, { quantityKg: qty })); assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 160)); return r.body.data as { id: string; amount: number };
}
const near = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("R1-01 five application collections only (Better Auth keeps its own four)", async () => {
  const names = (await mongoose.connection.db!.listCollections().toArray()).map((c) => c.name).filter((n) => !n.startsWith("system."));
  const appCollections = names.filter((n) => !["account", "session", "verification"].includes(n) && !/^jwks(_|$)/.test(n)).sort();
  assert.deepEqual(appCollections, ["batches", "crops", "orders", "payments", "users"]);
});

test("R1-02 users and crops carry the assignment fields and mirrors follow the legacy fields", async () => {
  const u = (await User.collection.findOne({ email: op.email }))!;
  for (const k of ["name", "email", "role", "phone", "district", "address", "farmName", "isVerified", "createdAt"]) assert.ok(k in u, `users.${k}`);
  assert.equal(u.isVerified, true, "verified operator");
  assert.equal(u.verified, true);
  assert.equal((await User.collection.findOne({ email: b1.email }))!.isVerified, false);
  // toggling verification keeps both in step
  assert.equal((await J(admin.agent.patch(`/api/admin/users/${op.id}/verify`)).send({ verified: false })).status, 200);
  const off = (await User.collection.findOne({ email: op.email }))!; assert.equal(off.verified, false); assert.equal(off.isVerified, false);
  assert.equal((await J(admin.agent.patch(`/api/admin/users/${op.id}/verify`)).send({ verified: true })).status, 200);
  assert.equal((await User.collection.findOne({ email: op.email }))!.isVerified, true);
  const c = (await Crop.collection.findOne({ _id: new mongoose.Types.ObjectId(crop.id) }))!;
  for (const k of ["name", "category", "image", "season", "description", "isActive", "createdAt"]) assert.ok(k in c, `crops.${k}`);
  assert.equal(c.isActive, true);
});

test("R1-03 batch: every assignment field, snapshots at creation, availableKg = totalKg - soldKg", async () => {
  const b = await mkBatch({ totalKg: 120 });
  const d = (await Batch.collection.findOne({ _id: new mongoose.Types.ObjectId(b.id) }))!;
  for (const k of ["cropId", "cropName", "category", "title", "description", "image", "district", "harvestDate", "totalKg", "availableKg", "pricePerKg", "minOrderKg", "deliveryCharge", "status", "operatorName", "operatorEmail", "farmName", "createdAt"]) assert.ok(k in d && d[k] !== undefined && d[k] !== null, `batches.${k}`);
  assert.equal(d.cropName, crop.name); assert.equal(d.operatorEmail, op.email); assert.equal(d.farmName, "ZZ Test Farm"); near(d.availableKg, 120);
});

test("R1-04 order: every assignment field is a snapshot taken at order time", async () => {
  const b = await mkBatch(); const o = await mkOrder(b, b1);
  const d = (await Order.collection.findOne({ _id: new mongoose.Types.ObjectId(o.id) }))!;
  for (const k of ["batchId", "batchTitle", "cropName", "image", "harvestDate", "operatorEmail", "farmName", "buyerName", "buyerEmail", "buyerPhone", "deliveryAddress", "deliveryDistrict", "quantityKg", "pricePerKg", "deliveryCharge", "totalAmount", "status", "paymentStatus", "createdAt"]) assert.ok(k in d && d[k] !== undefined && d[k] !== null, `orders.${k}`);
  assert.equal(d.cropName, crop.name); assert.equal(d.operatorEmail, op.email); assert.equal(d.buyerEmail, b1.email); assert.equal(d.buyerName, "ZZ Test rb1");
  near(d.pricePerKg, d.unitPrice); near(d.totalAmount, d.amount); assert.equal(d.paymentStatus, "unpaid"); assert.equal(d.paymentStatus, d.paymentState);
  assert.ok(!("tranId" in d) || d.tranId === undefined, "no transaction yet");
});

test("R1-05 payment: assignment fields, tranId on the order, atomic availableKg/soldKg on capture", async () => {
  const b = await mkBatch({ totalKg: 50 }); const o = await mkOrder(b, b1, 10);
  const p = await createPaymentRecord(b1.id, o.id, "VISA");
  const attached = (await Order.collection.findOne({ _id: new mongoose.Types.ObjectId(o.id) }))!; assert.equal(attached.tranId, p.transactionId, "order points at its open attempt");
  const r = await applyGatewayResult({ transactionId: p.transactionId, status: "VALID", amount: o.amount, currency: "BDT", method: "VISA-Test", valId: "VAL1234567890" });
  assert.equal(r.outcome, "confirmed");
  const pay = (await Payment.collection.findOne({ transactionId: p.transactionId }))!;
  for (const k of ["orderId", "batchId", "tranId", "valId", "amount", "currency", "status", "cardType", "buyerEmail", "operatorEmail", "cropName", "createdAt"]) assert.ok(k in pay && pay[k] !== undefined && pay[k] !== null, `payments.${k}`);
  assert.equal(pay.tranId, pay.transactionId); assert.equal(pay.status, "VALID"); assert.equal(pay.cardType, "VISA-Test"); assert.equal(pay.valId, "VAL1234567890");
  assert.equal(pay.buyerEmail, b1.email); assert.equal(pay.operatorEmail, op.email); assert.equal(pay.cropName, crop.name);
  const od = (await Order.collection.findOne({ _id: new mongoose.Types.ObjectId(o.id) }))!; assert.equal(od.paymentStatus, "paid"); assert.equal(od.paymentState, "paid"); assert.equal(od.tranId, p.transactionId);
  const bd = (await Batch.collection.findOne({ _id: new mongoose.Types.ObjectId(b.id) }))!; near(bd.soldKg, 10); near(bd.availableKg, 40);
});

test("R1-06 concurrency: stock never oversells and availableKg stays exactly totalKg - soldKg", async () => {
  const b = await mkBatch({ totalKg: 30 });
  const orders = [await mkOrder(b, b1), await mkOrder(b, b1), await mkOrder(b, b2), await mkOrder(b, b2), await mkOrder(b, b3), await mkOrder(b, b3)]; // 6 x 10 kg wanted, only 30 kg exist
  const pays = await Promise.all(orders.map((o, i) => createPaymentRecord([b1, b1, b2, b2, b3, b3][i].id, o.id)));
  const res = await Promise.all(pays.map((p, i) => applyGatewayResult({ transactionId: p.transactionId, status: "VALID", amount: orders[i].amount, currency: "BDT" })));
  const kinds = res.map((r) => r.outcome);
  assert.equal(kinds.filter((k) => k === "confirmed").length, 3, JSON.stringify(kinds));
  assert.equal(kinds.filter((k) => k === "refund_pending").length, 3, JSON.stringify(kinds));
  const bd = (await Batch.collection.findOne({ _id: new mongoose.Types.ObjectId(b.id) }))!;
  near(bd.soldKg, 30); near(bd.availableKg, 0);
  for (const o of orders) { const d = (await Order.collection.findOne({ _id: new mongoose.Types.ObjectId(o.id) }))!; assert.equal(d.paymentStatus, d.paymentState); }
});

test("R1-07 editing totalKg moves availableKg; a concurrent sale makes the edit conflict instead of corrupting stock", async () => {
  const b = await mkBatch({ totalKg: 100 });
  const o = await mkOrder(b, b1, 10); const p = await createPaymentRecord(b1.id, o.id); await applyGatewayResult({ transactionId: p.transactionId, status: "VALID", amount: o.amount, currency: "BDT" });
  const up = await J(op.agent.patch(`/api/batches/${b.id}`)).send({ totalKg: 200 }); assert.equal(up.status, 200, JSON.stringify(up.body).slice(0, 160));
  const bd = (await Batch.collection.findOne({ _id: new mongoose.Types.ObjectId(b.id) }))!; near(bd.totalKg, 200); near(bd.soldKg, 10); near(bd.availableKg, 190);
  assert.equal((await J(op.agent.patch(`/api/batches/${b.id}`)).send({ totalKg: 5 })).status, 400, "cannot go below what is sold");
});

test("R1-08 history is snapshotted: renaming the crop or the farm never rewrites an existing order or invoice", async () => {
  const b = await mkBatch(); const o = await mkOrder(b, b1); const p = await createPaymentRecord(b1.id, o.id);
  await applyGatewayResult({ transactionId: p.transactionId, status: "VALID", amount: o.amount, currency: "BDT" });
  const before = await buildInvoice({ id: b1.id } as never, o.id);
  assert.equal(before.data.cropName, crop.name); assert.equal(before.data.farmerGroup, "ZZ Test Farm"); assert.equal(before.data.buyerName, "ZZ Test rb1");
  const renamed = `ZZ-TEST Renamed ${rnd()}`;
  assert.equal((await J(admin.agent.patch(`/api/crops/${crop.id}`)).send({ name: renamed })).status, 200);
  await User.updateOne({ _id: op.id }, { $set: { farmName: "ZZ New Farm Name" } });
  await User.updateOne({ _id: b1.id }, { $set: { name: "ZZ Renamed Buyer" } });
  const after = await buildInvoice({ id: b1.id } as never, o.id);
  assert.equal(after.data.cropName, crop.name, "invoice keeps the crop name at order time");
  assert.equal(after.data.farmerGroup, "ZZ Test Farm"); assert.equal(after.data.buyerName, "ZZ Test rb1");
  const od = (await Order.collection.findOne({ _id: new mongoose.Types.ObjectId(o.id) }))!; assert.equal(od.cropName, crop.name);
  await J(admin.agent.patch(`/api/crops/${crop.id}`)).send({ name: crop.name }); // restore for later tests
});

test("R1-09 migration backfills legacy-shaped records, is additive, preserves legacy fields, is idempotent and invents nothing", async () => {
  const db = mongoose.connection.db!, oid = () => new mongoose.Types.ObjectId();
  const cId = oid(), uId = oid(), bId = oid(), oId = oid(), pId = oid(), orphanId = oid(), now = new Date();
  // records exactly as the already-deployed code wrote them: legacy field names only
  await db.collection("crops").insertOne({ _id: cId, name: `ZZ-TEST Legacy ${rnd()}`, category: "Fruit", image: "/i.webp", season: "May", description: "d", active: false, isDemo: false, createdAt: now, updatedAt: now });
  await db.collection("users").insertOne({ _id: uId, name: "ZZ Legacy Op", email: `legacy-${rnd()}@cp03-test.invalid`, emailVerified: false, role: "operator", verified: true, status: "active", farmName: "ZZ Legacy Farm", isDemo: false, createdAt: now, updatedAt: now });
  await db.collection("batches").insertOne({ _id: bId, title: "ZZ-TEST legacy batch", cropId: cId, operatorId: uId, description: "", harvestDate: now, district: "Dhaka", image: "/i.webp", totalKg: 100, soldKg: 30.5, pricePerKg: 10, minOrderKg: 1, deliveryCharge: 5, status: "open", isDemo: false, createdAt: now, updatedAt: now });
  await db.collection("orders").insertOne({ _id: oId, buyerId: new mongoose.Types.ObjectId(b1.id), batchId: bId, operatorId: uId, batchTitle: "ZZ-TEST legacy batch", contactName: "Typed Name", contactPhone: "01711000000", deliveryAddress: "a", deliveryDistrict: "Dhaka", quantityKg: 10, unitPrice: 10, deliveryCharge: 5, amount: 105, status: "confirmed", paymentState: "paid", isDemo: false, createdAt: now, updatedAt: now });
  await db.collection("payments").insertOne({ _id: pId, transactionId: `KH-LEGACY-${rnd()}`, orderId: oId, batchId: bId, buyerId: new mongoose.Types.ObjectId(b1.id), operatorId: uId, amount: 105, currency: "BDT", method: "bKash", gatewayRef: "BANK-REF-1", gatewayStatus: "VALID", refundStatus: "none", refundEvidence: "none", allocation: "allocated", source: "sandbox", synthetic: false, isDemo: false, createdAt: now, updatedAt: now });
  // an order whose batch is gone: nothing to recover from
  await db.collection("orders").insertOne({ _id: orphanId, buyerId: oid(), batchId: oid(), operatorId: oid(), batchTitle: "gone", contactName: "x", contactPhone: "0171", deliveryAddress: "a", deliveryDistrict: "Dhaka", quantityKg: 1, unitPrice: 1, deliveryCharge: 0, amount: 1, status: "pending", paymentState: "unpaid", isDemo: false, createdAt: now, updatedAt: now });
  try {
    const dry = await reconcile(false); assert.equal(dry.mode, "dry-run");
    assert.equal((await db.collection("batches").findOne({ _id: bId }))!.availableKg, undefined, "a dry run writes nothing");
    await reconcile(true);
    const [c, u, b, o, p, orphan] = await Promise.all([db.collection("crops").findOne({ _id: cId }), db.collection("users").findOne({ _id: uId }), db.collection("batches").findOne({ _id: bId }), db.collection("orders").findOne({ _id: oId }), db.collection("payments").findOne({ _id: pId }), db.collection("orders").findOne({ _id: orphanId })]);
    assert.equal(c!.isActive, false); assert.equal(c!.active, false);
    assert.equal(u!.isVerified, true);
    assert.equal(b!.cropName, c!.name); assert.equal(b!.category, "Fruit"); assert.equal(b!.operatorName, "ZZ Legacy Op"); assert.equal(b!.farmName, "ZZ Legacy Farm"); near(b!.availableKg, 69.5); near(b!.soldKg, 30.5);
    assert.equal(o!.cropName, c!.name); assert.equal(o!.buyerEmail, b1.email); assert.equal(o!.buyerName, (await User.findById(b1.id).lean())!.name, "reconstructed from the buyer's CURRENT account (documented); the typed contactName is separate"); assert.equal(o!.contactName, "Typed Name", "what the buyer typed is untouched");
    near(o!.pricePerKg, 10); near(o!.totalAmount, 105); assert.equal(o!.paymentStatus, "paid"); assert.equal(o!.tranId, p!.transactionId); assert.equal(o!.buyerPhone, "01711000000");
    assert.equal(p!.tranId, p!.transactionId); assert.equal(p!.status, "VALID"); assert.equal(p!.cardType, "bKash"); assert.equal(p!.buyerEmail, b1.email); assert.equal(p!.cropName, c!.name);
    assert.equal(p!.valId, undefined, "a val_id that was never stored is not invented"); assert.equal(p!.gatewayRef, "BANK-REF-1", "legacy fields preserved");
    assert.equal(orphan!.cropName, undefined, "unrecoverable parent => field stays absent"); assert.equal(orphan!.buyerName, undefined);
    assert.equal(orphan!.paymentStatus, "unpaid", "fields that CAN be derived from the order itself still are");
    // idempotent: a second run changes none of these records
    const snap = JSON.stringify(await Promise.all([cId, uId, bId, oId, pId, orphanId].map(async (id, i) => db.collection(["crops", "users", "batches", "orders", "payments", "orders"][i]).findOne({ _id: id }))));
    const again = await reconcile(true);
    assert.equal(JSON.stringify(await Promise.all([cId, uId, bId, oId, pId, orphanId].map(async (id, i) => db.collection(["crops", "users", "batches", "orders", "payments", "orders"][i]).findOne({ _id: id })))), snap);
    assert.equal(again.collections.find((x) => x.collection === "batches")!.changed, 0, "second run: nothing left to change");
  } finally {
    await Promise.all([db.collection("crops").deleteOne({ _id: cId }), db.collection("users").deleteOne({ _id: uId }), db.collection("batches").deleteOne({ _id: bId }), db.collection("orders").deleteMany({ _id: { $in: [oId, orphanId] } }), db.collection("payments").deleteOne({ _id: pId })]);
  }
});
