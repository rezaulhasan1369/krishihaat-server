/**
 * CP-04 schema migration (idempotent, non-destructive to data):
 *  1. backfill payments.source / payments.allocation from the CP-03 shape;
 *  2. replace the CP-03 index uniq_valid_per_order with uniq_allocated_per_order (the same "one payment per order" guarantee,
 *     but expressed on ALLOCATION so that every verified capture can stay recorded);
 *  3. build the other CP-04 indexes.
 * Requires MIGRATE_CONFIRM=krishihaat_a10.
 */

import mongoose from "mongoose";
import { connectDatabase, ensureIndexes } from "../src/config/database";
import { env } from "../src/config/env";
import { Payment } from "../src/models";

async function main() {
  if (process.env.MIGRATE_CONFIRM !== env.dbName) throw new Error(`Set MIGRATE_CONFIRM=${env.dbName} to run this migration.`);
  await connectDatabase();
  const col = Payment.collection;
  const r1 = await col.updateMany({ source: { $exists: false } }, [{ $set: { source: { $cond: [{ $eq: ["$synthetic", true] }, "synthetic", "sandbox"] } } }]);
  const r2 = await col.updateMany({ allocation: { $exists: false } }, [{ $set: { allocation: { $cond: [{ $eq: ["$gatewayStatus", "VALID"] }, { $cond: [{ $eq: ["$refundStatus", "none"] }, "allocated", "unallocated"] }, "none"] } } }]);
  const idx = await col.indexes();
  if (idx.some((i) => i.name === "uniq_valid_per_order")) await col.dropIndex("uniq_valid_per_order");
  await ensureIndexes(); // creates uniq_allocated_per_order etc. (fails loudly if backfilled data violates it)
  console.log(JSON.stringify({ sourceBackfilled: r1.modifiedCount, allocationBackfilled: r2.modifiedCount, indexes: (await col.indexes()).map((i) => i.name) }));
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
