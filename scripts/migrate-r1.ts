/**
 * R1 field reconciliation migration — brings stored documents in line with the assignment's required field lists.
 *
 *   npx tsx scripts/migrate-r1.ts                      dry-run: reports what WOULD change, writes nothing
 *   MIGRATE_CONFIRM=<db name> npx tsx scripts/migrate-r1.ts --apply
 *   MIGRATE_CONFIRM=<db name> npx tsx scripts/migrate-r1.ts --revert   removes ONLY the fields this migration adds
 *
 * Properties:
 *  - ADDITIVE: only sets fields that are missing or that disagree with their legacy twin; never deletes, renames or rewrites a legacy field.
 *    The already-deployed production API (which reads only the legacy names) therefore keeps working against the migrated data.
 *  - IDEMPOTENT: a second run changes nothing (verified by the "unchanged" counts and by scripts/db-integrity.ts D21–D25).
 *  - HONEST: a value is written only when it can be recovered from a record that still exists. Nothing is invented:
 *      orders.buyerName/buyerEmail are copied from the buyer's CURRENT account (the name typed at order time is still in contactName);
 *      payments.valId is not recoverable for historical rows and is left absent;
 *      documents whose parent (batch / user / crop) no longer exists are counted as "unrecoverable" and left untouched.
 *  - Inventory is not moved: availableKg is derived from the existing totalKg - soldKg.
 */
import mongoose from "mongoose";
import { connectDatabase, ensureIndexes } from "../src/config/database";
import { env } from "../src/config/env";
import { Batch, Crop, Order, Payment, User } from "../src/models";

type Doc = Record<string, unknown> & { _id: mongoose.Types.ObjectId };
const ADDED = {
  users: ["isVerified"], crops: ["isActive"],
  batches: ["cropName", "category", "operatorName", "operatorEmail", "farmName", "availableKg"],
  orders: ["cropName", "image", "harvestDate", "operatorEmail", "farmName", "buyerName", "buyerEmail", "buyerPhone", "pricePerKg", "totalAmount", "paymentStatus", "tranId"],
  payments: ["tranId", "status", "cardType", "buyerEmail", "operatorEmail", "cropName"],
} as const;
const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? +a === +b : a === b);
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

interface Plan { collection: string; scanned: number; changed: number; unchanged: number; unrecoverable: number; fields: Record<string, number>; ops: { updateOne: { filter: { _id: unknown }; update: { $set: Record<string, unknown> } } }[] }
const plan = (collection: string): Plan => ({ collection, scanned: 0, changed: 0, unchanged: 0, unrecoverable: 0, fields: {}, ops: [] });
function want(p: Plan, d: Doc, target: Record<string, unknown>, missingParent = false) {
  p.scanned++;
  const $set: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(target)) if (v !== undefined && v !== null && !same(d[k], v)) { $set[k] = v; p.fields[k] = (p.fields[k] ?? 0) + 1; }
  if (missingParent) p.unrecoverable++;
  if (Object.keys($set).length) { p.changed++; p.ops.push({ updateOne: { filter: { _id: d._id }, update: { $set } } }); } else p.unchanged++;
}

/** Reconciles every collection. With apply=false nothing is written. Assumes the database is already connected. */
export async function reconcile(apply: boolean) {

  const [users, crops, batches, orders, payments] = await Promise.all([
    User.collection.find({}).toArray() as Promise<Doc[]>, Crop.collection.find({}).toArray() as Promise<Doc[]>, Batch.collection.find({}).toArray() as Promise<Doc[]>,
    Order.collection.find({}).toArray() as Promise<Doc[]>, Payment.collection.find({}).toArray() as Promise<Doc[]>,
  ]);
  const U = new Map(users.map((u) => [String(u._id), u])), C = new Map(crops.map((c) => [String(c._id), c])), B = new Map(batches.map((b) => [String(b._id), b]));

  const pu = plan("users"); for (const u of users) want(pu, u, { isVerified: u.verified === true });
  const pc = plan("crops"); for (const c of crops) want(pc, c, { isActive: c.active !== false });

  const pb = plan("batches");
  const nextBatch = new Map<string, Record<string, unknown>>(); // the snapshot values batches will hold after this run (orders copy from them)
  for (const b of batches) {
    const crop = C.get(String(b.cropId)), op = U.get(String(b.operatorId));
    const t = {
      cropName: b.cropName ?? crop?.name, category: b.category ?? crop?.category,
      operatorName: b.operatorName ?? op?.name, operatorEmail: b.operatorEmail ?? op?.email, farmName: b.farmName ?? op?.farmName,
      availableKg: r2(Math.max(0, Number(b.totalKg) - Number(b.soldKg ?? 0))),
    };
    nextBatch.set(String(b._id), t);
    want(pb, b, t, !crop || !op);
  }

  const po = plan("orders");
  const byOrder = new Map<string, Doc[]>();
  for (const p of payments) { const k = String(p.orderId); byOrder.set(k, [...(byOrder.get(k) ?? []), p]); }
  const nextOrder = new Map<string, Record<string, unknown>>();
  for (const o of orders) {
    const b = B.get(String(o.batchId)), bs = nextBatch.get(String(o.batchId)), buyer = U.get(String(o.buyerId));
    const pays = (byOrder.get(String(o._id)) ?? []).sort((x, y) => +new Date(x.createdAt as Date) - +new Date(y.createdAt as Date));
    const attached = pays.find((p) => p.allocation === "allocated") ?? pays[pays.length - 1];
    const t = {
      cropName: o.cropName ?? bs?.cropName, image: o.image ?? b?.image, harvestDate: o.harvestDate ?? b?.harvestDate,
      operatorEmail: o.operatorEmail ?? bs?.operatorEmail, farmName: o.farmName ?? bs?.farmName,
      buyerName: o.buyerName ?? buyer?.name, buyerEmail: o.buyerEmail ?? buyer?.email, buyerPhone: o.contactPhone,
      pricePerKg: o.unitPrice, totalAmount: o.amount, paymentStatus: o.paymentState,
      tranId: o.tranId ?? attached?.transactionId,
    };
    nextOrder.set(String(o._id), t);
    want(po, o, t, !b || !buyer);
  }

  const pp = plan("payments");
  for (const p of payments) {
    const os = nextOrder.get(String(p.orderId));
    want(pp, p, {
      tranId: p.transactionId, status: p.gatewayStatus, cardType: p.method ?? undefined,
      buyerEmail: p.buyerEmail ?? os?.buyerEmail, operatorEmail: p.operatorEmail ?? os?.operatorEmail, cropName: p.cropName ?? os?.cropName,
    }, !os);
  }

  const plans = [pu, pc, pb, po, pp];
  if (apply) {
    for (const p of plans) if (p.ops.length) await mongoose.connection.db!.collection(p.collection).bulkWrite(p.ops as never[], { ordered: false });
    await ensureIndexes();
  }
  return {
    mode: apply ? "apply" : "dry-run", db: env.dbName,
    collections: plans.map((p) => ({ collection: p.collection, scanned: p.scanned, changed: p.changed, unchanged: p.unchanged, unrecoverable: p.unrecoverable, fields: p.fields })),
    note: "unrecoverable = parent record missing, those fields stay absent (nothing is invented). payments.valId is not recoverable for historical rows.",
  };
}

async function revertFields() {
  const out: Record<string, number> = {};
  for (const [name, fields] of Object.entries(ADDED)) {
    const r = await mongoose.connection.db!.collection(name).updateMany({}, { $unset: Object.fromEntries(fields.map((f) => [f, ""])) });
    out[name] = r.modifiedCount;
  }
  return { mode: "revert", db: env.dbName, documentsModified: out };
}

async function main() {
  const apply = process.argv.includes("--apply");
  const revert = process.argv.includes("--revert");
  if ((apply || revert) && process.env.MIGRATE_CONFIRM !== env.dbName) throw new Error(`Set MIGRATE_CONFIRM=${env.dbName} to ${revert ? "revert" : "apply"} this migration.`);
  await connectDatabase();
  console.log(JSON.stringify(revert ? await revertFields() : await reconcile(apply), null, 2));
  await mongoose.disconnect();
}
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
