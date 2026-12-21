import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Types } from "mongoose";
import { getAuth } from "../../src/modules/auth/auth";
import { connectDatabase, ensureIndexes } from "../../src/config/database";
import { Batch, Crop, Order, Payment, User } from "../../src/models";
import { round2 } from "../../src/utils/helpers";
import { batchRows, cropRows, PAY_METHODS, SEED_NS, storyOrders, userRows } from "./data";

/** Deterministic ObjectId from a stable key => re-running the seed can never create duplicates. */
export const seedId = (key: string) => new Types.ObjectId(crypto.createHash("sha1").update(`${SEED_NS}:${key}`).digest("hex").slice(0, 24));

const DAY = 86_400_000;
export interface SeedReport { users: number; crops: number; batches: number; orders: number; payments: number; created: Record<string, number>; credentialsFile?: string }

function password(name: string): { value: string; generated: boolean } {
  const v = process.env[name]?.trim();
  if (v) return { value: v, generated: false };
  return { value: `Kh${crypto.randomBytes(9).toString("base64url")}9a`, generated: true };
}

export async function runSeed(opts: { anchor?: string } = {}): Promise<SeedReport> {
  const anchor = new Date(`${opts.anchor ?? process.env.SEED_ANCHOR_DATE ?? "2026-12-19"}T00:00:00+06:00`);
  const at = (days: number, hours = 10) => new Date(anchor.getTime() + days * DAY + hours * 3600_000);
  await connectDatabase();
  await ensureIndexes();
  const auth = await getAuth();
  const ctx = await auth.$context;
  const created: Record<string, number> = { users: 0, crops: 0, batches: 0, orders: 0, payments: 0 };

  // ---- users (Better Auth internal adapter hashes the password; existing accounts are never touched) ----
  const adminPw = password("SEED_ADMIN_PASSWORD"), demoPw = password("SEED_DEMO_PASSWORD");
  const creds: string[] = [];
  const userIds = new Map<string, Types.ObjectId>();
  for (const u of userRows) {
    const existing = await User.findOne({ email: u.email }).lean();
    if (existing) { userIds.set(u.key, existing._id); continue; }
    const pw = u.role === "admin" ? adminPw : demoPw;
    const made = await ctx.internalAdapter.createUser({ name: u.name, email: u.email, emailVerified: true } as never, undefined as never);
    await ctx.internalAdapter.linkAccount({ userId: made.id, providerId: "credential", accountId: made.id, password: await ctx.password.hash(pw.value) });
    const _id = new Types.ObjectId(String(made.id));
    await User.updateOne({ _id }, { $set: { role: u.role, verified: u.role === "operator" ? !!u.verified : false, status: "active", isDemo: true, phone: u.phone, district: u.district, address: u.address, farmName: u.farmName, createdAt: at(-u.joinedDaysAgo), updatedAt: at(-u.joinedDaysAgo) } });
    userIds.set(u.key, _id);
    created.users++;
  }
  if (adminPw.generated || demoPw.generated) {
    const file = path.resolve(__dirname, "../../.seed-credentials.local");
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, `# Generated demo passwords (git-ignored, never printed). Admin: ${adminPw.value}\n# Demo buyers/operators: ${demoPw.value}\n`, { mode: 0o600 });
    }
    creds.push(file);
  }

  // ---- crops ----
  const cropIds = new Map<string, Types.ObjectId>();
  for (const c of cropRows) {
    const _id = seedId(c.key); cropIds.set(c.key, _id);
    const r = await Crop.updateOne({ _id }, { $setOnInsert: { name: c.name, category: c.category, image: c.image, season: c.season, description: c.description, active: c.active, isDemo: true } }, { upsert: true, timestamps: false });
    created.crops += r.upsertedCount;
  }

  // ---- batches (soldKg is DERIVED from paid orders below so inventory always reconciles) ----
  const paidKg = new Map<string, number>();
  type O = { key: string; batch: string; buyer: string; kg: number; status: string; pay: string; age: number };
  const orderList: O[] = storyOrders.map(([key, batch, buyer, kg, status, pay, age]) => ({ key, batch, buyer, kg, status, pay, age }));
  const isPaidish = (o: O) => o.pay === "paid" || o.pay === "refund_pending";
  for (const o of orderList) if (isPaidish(o)) paidKg.set(o.batch, (paidKg.get(o.batch) ?? 0) + o.kg);
  // Filler orders (synthetic buyers' history) top each batch up to its target sold quantity.
  const fillBuyers = ["u-buyer", "u-buyer2", "u-buyer3", "u-buyer4"];
  let n = 0;
  for (const b of batchRows) {
    const [key, , , , , , sold, , min] = b;
    let need = sold - (paidKg.get(key) ?? 0);
    while (need > 0) {
      const kg = need <= 80 ? need : Math.max(min, 50 + ((n * 7) % 30));
      const take = Math.min(kg, need);
      const status = b[10] === "dispatched" ? "dispatched" : b[10] === "delivered" ? "delivered" : b[10] === "cancelled" ? "cancelled" : "confirmed";
      orderList.push({ key: `f-${key}-${n}`, batch: key, buyer: fillBuyers[n % fillBuyers.length], kg: take, status, pay: b[10] === "cancelled" ? "refund_pending" : "paid", age: 6 + ((n * 11) % 160) });
      paidKg.set(key, (paidKg.get(key) ?? 0) + take);
      need -= take; n++;
    }
  }
  const batchMap = new Map(batchRows.map((b) => [b[0], b]));
  const batchIds = new Map<string, Types.ObjectId>();
  for (const [key, cropKey, title, district, off, totalKg, soldKg, price, min, delivery, status, op, desc] of batchRows) {
    const _id = seedId(key); batchIds.set(key, _id);
    const crop = cropRows.find((c) => c.key === cropKey)!;
    const r = await Batch.updateOne({ _id }, { $setOnInsert: { title, cropId: cropIds.get(cropKey), operatorId: userIds.get(op), description: desc, harvestDate: at(off, 0), district, image: crop.image, totalKg, soldKg, pricePerKg: price, minOrderKg: min, deliveryCharge: delivery, status, isDemo: true, createdAt: at(-30 - parseInt(key.slice(2), 10), 9) } }, { upsert: true, timestamps: false });
    created.batches += r.upsertedCount;
  }

  // ---- orders & synthetic payments ----
  const buyerRow = new Map(userRows.map((u) => [u.key, u]));
  let pi = 0;
  for (const o of orderList) {
    const b = batchMap.get(o.batch)!; const bu = buyerRow.get(o.buyer)!;
    const _id = seedId(`order:${o.key}`);
    const amount = round2(o.kg * b[7] + b[9]);
    const createdAt = at(-o.age, 11);
    const r = await Order.updateOne({ _id }, { $setOnInsert: { buyerId: userIds.get(o.buyer), batchId: batchIds.get(o.batch), operatorId: userIds.get(b[11]), batchTitle: b[2], contactName: bu.name, contactPhone: bu.phone, deliveryAddress: bu.address, deliveryDistrict: bu.district, quantityKg: o.kg, unitPrice: b[7], deliveryCharge: b[9], amount, status: o.status, paymentState: o.pay, isDemo: true, createdAt, updatedAt: createdAt } }, { upsert: true, timestamps: false });
    created.orders += r.upsertedCount;
    const hasPay = o.pay !== "unpaid" || o.status === "failed" || o.key === "o-1005";
    if (!hasPay) continue;
    const gateway = o.status === "failed" ? "FAILED" : o.key === "o-1005" ? "CANCELLED" : "VALID";
    const pr = await Payment.updateOne({ _id: seedId(`payment:${o.key}`) }, { $setOnInsert: {
      transactionId: `KH-DEMO-${o.key.toUpperCase()}`, orderId: _id, batchId: batchIds.get(o.batch), buyerId: userIds.get(o.buyer), operatorId: userIds.get(b[11]),
      amount, currency: "BDT", method: PAY_METHODS[pi++ % PAY_METHODS.length], gatewayStatus: gateway, verifiedAt: new Date(createdAt.getTime() + 4 * 60_000),
      refundStatus: o.pay === "refund_pending" ? "pending" : "none", failureReason: gateway === "FAILED" ? "DEMO_GATEWAY_FAILED" : undefined,
      source: "synthetic", synthetic: true, allocation: gateway === "VALID" ? (o.pay === "refund_pending" ? "unallocated" : "allocated") : "none", isDemo: true, createdAt, updatedAt: createdAt } }, { upsert: true, timestamps: false });
    created.payments += pr.upsertedCount;
  }
  return { users: await User.countDocuments({ isDemo: true }), crops: await Crop.countDocuments({ isDemo: true }), batches: await Batch.countDocuments({ isDemo: true }), orders: await Order.countDocuments({ isDemo: true }), payments: await Payment.countDocuments({ isDemo: true }), created, credentialsFile: creds[0] };
}

/** Referential, inventory and financial-classification checks. Returns a list of problems (empty = healthy). */
export async function verifyIntegrity(): Promise<string[]> {
  await connectDatabase();
  const bad: string[] = [];
  const [users, crops, batches, orders, payments] = await Promise.all([User.find().lean(), Crop.find().lean(), Batch.find().lean(), Order.find().lean(), Payment.find().lean()]);
  const uid = new Map(users.map((u) => [String(u._id), u])), cid = new Set(crops.map((c) => String(c._id))), bid = new Map(batches.map((b) => [String(b._id), b])), oid = new Map(orders.map((o) => [String(o._id), o]));
  for (const b of batches) {
    if (!cid.has(String(b.cropId))) bad.push(`batch ${b._id}: missing crop`);
    if (uid.get(String(b.operatorId))?.role !== "operator") bad.push(`batch ${b._id}: operator invalid`);
    if (b.soldKg < 0 || b.totalKg <= 0 || b.soldKg > b.totalKg) bad.push(`batch ${b._id}: quantities invalid`);
    if (b.minOrderKg > b.totalKg) bad.push(`batch ${b._id}: min > total`);
  }
  const paid = new Map<string, number>();
  for (const o of orders) {
    const b = bid.get(String(o.batchId));
    if (!b) { bad.push(`order ${o._id}: missing batch`); continue; }
    if (uid.get(String(o.buyerId))?.role !== "user") bad.push(`order ${o._id}: buyer invalid`);
    if (String(o.operatorId) !== String(b.operatorId)) bad.push(`order ${o._id}: operator mismatch`);
    if (round2(o.quantityKg * o.unitPrice + o.deliveryCharge) !== round2(o.amount)) bad.push(`order ${o._id}: amount != qty*unit+delivery`);
    if (o.paymentState === "paid" && !["confirmed", "dispatched", "delivered"].includes(o.status)) bad.push(`order ${o._id}: paid but status ${o.status}`);
    if (o.paymentState === "paid") paid.set(String(o.batchId), (paid.get(String(o.batchId)) ?? 0) + o.quantityKg);
  }
  for (const b of batches) {
    if (b.status === "cancelled") continue;
    if (round2(paid.get(String(b._id)) ?? 0) !== round2(b.soldKg)) bad.push(`batch ${b._id}: soldKg ${b.soldKg} != paid orders ${paid.get(String(b._id)) ?? 0}`);
  }
  const tx = new Set<string>(), validPerOrder = new Set<string>();
  for (const p of payments) {
    const o = oid.get(String(p.orderId));
    if (!o) { bad.push(`payment ${p._id}: missing order`); continue; }
    if (tx.has(p.transactionId)) bad.push(`payment ${p._id}: duplicate transactionId`); tx.add(p.transactionId);
    if (round2(p.amount) !== round2(o.amount)) bad.push(`payment ${p._id}: amount != order`);
    if (String(p.buyerId) !== String(o.buyerId) || String(p.operatorId) !== String(o.operatorId)) bad.push(`payment ${p._id}: party mismatch`);
    if (p.gatewayStatus === "VALID") { if (validPerOrder.has(String(p.orderId))) bad.push(`payment ${p._id}: second VALID for order`); validPerOrder.add(String(p.orderId)); }
    if (p.isDemo && !p.synthetic) bad.push(`payment ${p._id}: demo payment not marked synthetic`);
  }
  return bad;
}
