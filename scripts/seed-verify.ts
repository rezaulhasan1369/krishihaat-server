/**
 * READ-ONLY check (seeded demo records only: isDemo=true) that the target database satisfies the submission's seed-data minimums and shows every lifecycle state.
 * Writes nothing. Prints counts only (no emails, ids or secrets).   Usage: npx tsx scripts/seed-verify.ts
 */
import { connectDatabase } from "../src/config/database";
import { env } from "../src/config/env";
import { Batch, Crop, Order, Payment, User } from "../src/models";
import { toBatchDto } from "../src/shared/dto";

const MIN = { crops: 8, verifiedOperators: 2, batches: 10, paidOrders: 1 };

(async () => {
  await connectDatabase();
  const D = { isDemo: true };
  const batches = await Batch.aggregate([
    { $match: D },
    { $lookup: { from: "crops", localField: "cropId", foreignField: "_id", as: "crop" } }, { $unwind: { path: "$crop", preserveNullAndEmptyArrays: true } },
    { $lookup: { from: "users", localField: "operatorId", foreignField: "_id", as: "operator" } }, { $unwind: { path: "$operator", preserveNullAndEmptyArrays: true } },
  ]);
  const display: Record<string, number> = {};
  for (const b of batches) { const d = toBatchDto(b).displayStatus; display[d] = (display[d] ?? 0) + 1; }
  const [crops, activeCrops, verifiedOps, paidOrders, refundPendingOrders, refundPendingPayments, syntheticPayments, validPayments] = await Promise.all([
    Crop.countDocuments(D), Crop.countDocuments({ ...D, active: true }), User.countDocuments({ ...D, role: "operator", verified: true, status: "active" }),
    Order.countDocuments({ ...D, paymentState: "paid" }), Order.countDocuments({ ...D, paymentState: "refund_pending" }),
    Payment.countDocuments({ ...D, refundStatus: "pending" }), Payment.countDocuments({ ...D, source: "synthetic" }), Payment.countDocuments({ ...D, gatewayStatus: "VALID" }),
  ]);
  const orderStatus = Object.fromEntries((await Order.aggregate([{ $match: D }, { $group: { _id: "$status", n: { $sum: 1 } } }])).map((x) => [x._id, x.n]));
  const required = ["open", "sold_out", "harvest_closed", "dispatched", "delivered", "cancelled"];
  const checks: [string, boolean, string][] = [
    [`crops >= ${MIN.crops}`, crops >= MIN.crops, `${crops} (${activeCrops} active)`],
    [`verified operators >= ${MIN.verifiedOperators}`, verifiedOps >= MIN.verifiedOperators, String(verifiedOps)],
    [`batches >= ${MIN.batches}`, batches.length >= MIN.batches, String(batches.length)],
    ["paid orders present", paidOrders >= MIN.paidOrders, String(paidOrders)],
    ...required.map((r): [string, boolean, string] => [`batch state: ${r}`, (display[r] ?? 0) > 0, String(display[r] ?? 0)]),
    ["refund pending (order or payment)", refundPendingOrders + refundPendingPayments > 0, `orders ${refundPendingOrders}, payments ${refundPendingPayments}`],
  ];
  console.log(`Database ${env.dbName} (read-only)`);
  for (const [name, ok, v] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${v}`);
  console.log("batch display states:", JSON.stringify(display), "| order statuses:", JSON.stringify(orderStatus), "| VALID payments:", validPayments, "| synthetic payments:", syntheticPayments);
  process.exit(checks.every((c) => c[1]) ? 0 : 1);
})().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
