import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import { Batch, Crop, Order, Payment, User } from "../src/models";
import { applyGatewayResult, createPaymentRecord } from "../src/modules/payment/payment.service";
import { ORIGIN, batchBody, boot, cleanup, makeAdmin, makeVerifiedOperator, money, newCrop, orderBody, register, type Actor } from "./helpers";

let admin: Actor, op: Actor, buyer: Actor, buyerNew: Actor;
const J = (t: import("supertest").Test) => t.set("Origin", ORIGIN);
const ids: { vBatch?: string; amounts: Record<string, number> } = { amounts: {} };

before(async () => {
  await boot();
  admin = await register("user", "dadm"); await makeAdmin(admin);
  op = await register("operator", "dop"); await makeVerifiedOperator(admin, op);
  buyer = await register("user", "dbuy"); buyerNew = await register("user", "dnew");
  const crop = (await newCrop(admin)).id;
  const mk = async (over: Record<string, unknown>) => (await J(op.agent.post("/api/batches")).send(batchBody(crop, over))).body.data.id as string;
  const b1 = await mk({ totalKg: 100, pricePerKg: 100, deliveryCharge: 40, minOrderKg: 5 });
  const b2 = await mk({ totalKg: 50, pricePerKg: 200, deliveryCharge: 60, minOrderKg: 5 });
  ids.vBatch = b1;
  const order = async (b: string, kg: number) => (await J(buyer.agent.post("/api/orders")).send(orderBody(b, { quantityKg: kg }))).body.data;
  const pay = async (o: { id: string; amount: number }, status: "VALID" | "FAILED" | "CANCELLED") => {
    const p = await createPaymentRecord(buyer.id, o.id, "Nagad");
    return applyGatewayResult({ transactionId: p.transactionId, status, amount: o.amount });
  };
  const o1 = await order(b1, 10); await pay(o1, "VALID");          // 10 kg paid  = 1040
  const o2 = await order(b2, 5); await pay(o2, "VALID");           // 5 kg paid   = 1060
  const o3 = await order(b1, 20); await pay(o3, "FAILED");         // failed: no revenue
  const o4 = await order(b2, 10); await pay(o4, "CANCELLED");      // cancelled gateway: still pending
  await order(b1, 8);                                              // pending, never paid
  const o6 = await order(b1, 6); await pay(o6, "VALID");           // 6 kg paid = 640 ...
  await J(op.agent.patch(`/api/batches/${b1}/status`)).send({ status: "cancelled" }); // ... then refunded: excluded from revenue
});
after(async () => { await cleanup(); await mongoose.disconnect(); });

test("B46 buyer dashboard calculations reconcile with the records", async () => {
  const r = await buyer.agent.get("/api/dashboard/user");
  assert.equal(r.status, 200);
  const s = r.body.data.stats;
  const orders = await Order.find({ buyerId: buyer.id }).lean(), pays = await Payment.find({ buyerId: buyer.id }).lean();
  assert.equal(s.totalOrders, orders.length);
  assert.equal(s.activeOrders, orders.filter((o) => ["pending", "confirmed", "dispatched"].includes(o.status)).length);
  assert.equal(s.totalKg, money(orders.filter((o) => o.paymentState === "paid" && ["confirmed", "dispatched", "delivered"].includes(o.status)).reduce((a, o) => a + o.quantityKg, 0)));
  assert.equal(s.totalSpent, money(pays.filter((p) => p.gatewayStatus === "VALID" && p.refundStatus === "none").reduce((a, p) => a + p.amount, 0)));
  // concrete expectation from the scenario: only the 5 kg order on the (still live) second batch is valid spend
  assert.equal(s.totalSpent, 1060); assert.equal(s.totalKg, 5); assert.equal(s.totalOrders, 6);
  assert.ok(r.body.data.recentOrders.length <= 5 && r.body.data.recentPayments.every((p: { status: string }) => p.status !== "INITIATED"));
  const empty = (await buyerNew.agent.get("/api/dashboard/user")).body.data;
  assert.deepEqual(empty.stats, { totalOrders: 0, activeOrders: 0, totalKg: 0, totalSpent: 0, demoSpent: 0 });
  assert.equal(empty.recentOrders.length, 0);
});

test("B47 operator dashboard calculations reconcile with the records", async () => {
  const r = await op.agent.get("/api/dashboard/operator");
  assert.equal(r.status, 200);
  const s = r.body.data.stats;
  const batches = await Batch.find({ operatorId: op.id }).lean(), orders = await Order.find({ operatorId: op.id }).lean(), pays = await Payment.find({ operatorId: op.id }).lean();
  assert.equal(s.totalBatches, batches.length); assert.equal(s.openBatches, batches.filter((b) => b.status === "open").length);
  assert.equal(s.kgSold, money(orders.filter((o) => o.paymentState === "paid").reduce((a, o) => a + o.quantityKg, 0)));
  assert.equal(s.revenue, money(pays.filter((p) => p.gatewayStatus === "VALID" && p.refundStatus === "none").reduce((a, p) => a + p.amount, 0)));
  assert.equal(s.revenue, 1060, "refunded, failed, cancelled and unpaid amounts are excluded");
  assert.equal(s.kgSold, 5); assert.equal(s.totalBatches, 2); assert.equal(s.openBatches, 1);
  assert.equal(s.pendingOrders, await Order.countDocuments({ operatorId: op.id, status: "pending" }));
  assert.ok(r.body.data.recentBatches.length > 0 && r.body.data.recentOrders.length > 0);
  // inventory reconciliation: live batch soldKg equals its paid orders
  const live = batches.find((b) => b.status === "open")!;
  assert.equal(live.soldKg, orders.filter((o) => String(o.batchId) === String(live._id) && o.paymentState === "paid").reduce((a, o) => a + o.quantityKg, 0));
});

test("B48 admin aggregation and reconciliation (stats, revenue by category, orders over time)", async () => {
  const d = (await admin.agent.get("/api/dashboard/admin")).body.data.stats;
  // independent recomputation: read raw documents and add up in JavaScript (not via the service's pipelines)
  const [users, batches, orders, pays] = await Promise.all([User.find().lean(), Batch.find().lean(), Order.find().lean(), Payment.find().lean()]);
  assert.equal(d.totalUsers, users.length);
  assert.equal(d.totalOperators, users.filter((u) => u.role === "operator").length);
  assert.equal(d.totalBuyers, users.filter((u) => u.role === "user").length);
  assert.equal(d.pendingVerification, users.filter((u) => u.role === "operator" && !u.verified && u.status === "active").length);
  assert.equal(d.totalBatches, batches.length); assert.equal(d.totalOrders, orders.length);
  // CP-04: verified revenue = captured + allocated + not refunded + NOT synthetic; seeded demo money is reported separately.
  const valid = pays.filter((p) => p.gatewayStatus === "VALID" && p.allocation === "allocated" && p.refundStatus === "none" && p.source !== "synthetic");
  const demo = pays.filter((p) => p.gatewayStatus === "VALID" && p.allocation === "allocated" && p.refundStatus === "none" && p.source === "synthetic");
  assert.equal(d.validRevenue, money(valid.reduce((a, p) => a + p.amount, 0)));
  assert.equal(d.demoRevenue, money(demo.reduce((a, p) => a + p.amount, 0)));

  const a = (await admin.agent.get("/api/dashboard/admin/analytics?months=6")).body.data;
  const batchCrop = new Map<string, string>(batches.map((b) => [String(b._id), String(b.cropId)]));
  const crops = new Map<string, string>((await Crop.find().lean()).map((c) => [String(c._id), String(c.category)]));
  const byCat = new Map<string, number>();
  const demoByCat = new Map<string, number>();
  for (const p of [...valid, ...demo]) { const c = crops.get(batchCrop.get(String(p.batchId))!)!; const m = p.source === "synthetic" ? demoByCat : byCat; m.set(c, (m.get(c) ?? 0) + p.amount); if (!byCat.has(c)) byCat.set(c, 0); }
  assert.deepEqual(Object.fromEntries(a.revenueByCategory.map((x: { category: string; revenue: number }) => [x.category, x.revenue])), Object.fromEntries([...byCat].map(([k, v]) => [k, money(v)])));
  assert.deepEqual(Object.fromEntries(a.revenueByCategory.map((x: { category: string; demoRevenue: number }) => [x.category, x.demoRevenue])), Object.fromEntries([...byCat.keys()].map((k) => [k, money(demoByCat.get(k) ?? 0)])));
  assert.equal(money(a.revenueByCategory.reduce((s: number, x: { revenue: number }) => s + x.revenue, 0)), d.validRevenue, "chart total == headline revenue");
  assert.equal(a.ordersOverTime.length, 6);
  const keys = a.ordersOverTime.map((x: { key: string }) => x.key);
  assert.deepEqual(keys, [...keys].sort());
  const startKey = keys[0];
  const inWindow = orders.filter((o) => new Date(o.createdAt).toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }).slice(0, 7) >= startKey).length;
  assert.equal(a.ordersOverTime.reduce((s: number, x: { orders: number }) => s + x.orders, 0), inWindow, "orders over time == orders in the window");
  assert.equal((await admin.agent.get("/api/dashboard/admin/analytics?months=99")).status, 400);
  assert.equal(ids.vBatch !== undefined, true);
});
