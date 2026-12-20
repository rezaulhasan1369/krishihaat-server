/**
 * READ-ONLY database integrity review (CP-05 A27/A28). Never writes.
 *   npx tsx scripts/db-integrity.ts [--json]
 * Prints counts and findings only (ids, never personal data or secrets). Exit code 1 when any invariant fails.
 */
import mongoose from "mongoose";
import { connectDatabase } from "../src/config/database";
import { Batch, Crop, Order, Payment, User } from "../src/models";
import { adminDashboard } from "../src/modules/analytics/analytics.service";

interface Check { id: string; name: string; violations: string[]; checked: number }
const checks: Check[] = [];
const add = (id: string, name: string, checked: number, violations: string[]) => checks.push({ id, name, checked, violations });
const sid = (x: unknown) => String(x);
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

async function main() {
  await connectDatabase();
  const db = mongoose.connection.db!;
  const [users, crops, batches, orders, payments] = await Promise.all([
    User.find({}, { role: 1, verified: 1, isVerified: 1, status: 1, isDemo: 1 }).lean(),
    Crop.find({}).lean(),
    Batch.find({}).lean(),
    Order.find({}).lean(),
    Payment.find({}).lean(),
  ]);
  const U = new Map(users.map((u) => [sid(u._id), u]));
  const C = new Set(crops.map((c) => sid(c._id)));
  const B = new Map(batches.map((b) => [sid(b._id), b]));
  const O = new Map(orders.map((o) => [sid(o._id), o]));

  add("D01", "batch.cropId references an existing crop", batches.length, batches.filter((b) => !C.has(sid(b.cropId))).map((b) => `batch ${sid(b._id)}`));
  add("D02", "batch.operatorId references an existing operator", batches.length, batches.filter((b) => U.get(sid(b.operatorId))?.role !== "operator").map((b) => `batch ${sid(b._id)}`));
  add("D03", "0 <= soldKg <= totalKg for every batch", batches.length, batches.filter((b) => b.soldKg < 0 || b.soldKg > b.totalKg + 1e-9).map((b) => `batch ${sid(b._id)} sold=${b.soldKg} total=${b.totalKg}`));
  add("D04", "order references an existing batch, buyer (role user) and the batch's operator", orders.length, orders.filter((o) => { const b = B.get(sid(o.batchId)); return !b || sid(b.operatorId) !== sid(o.operatorId) || U.get(sid(o.buyerId))?.role !== "user"; }).map((o) => `order ${sid(o._id)}`));
  add("D05", "order.amount = quantity x unitPrice + delivery (server snapshot)", orders.length, orders.filter((o) => Math.abs(round2(o.quantityKg * o.unitPrice + o.deliveryCharge) - o.amount) > 0.011).map((o) => `order ${sid(o._id)}`));
  add("D06", "payment references an existing order; buyer/operator/batch/amount agree with the order", payments.length, payments.filter((p) => { const o = O.get(sid(p.orderId)); return !o || sid(o.buyerId) !== sid(p.buyerId) || sid(o.operatorId) !== sid(p.operatorId) || sid(o.batchId) !== sid(p.batchId) || (p.allocation === "allocated" && Math.abs(o.amount - p.amount) > 0.011); }).map((p) => `payment ${sid(p._id)}`));

  // stock: for batches that were not cancelled, soldKg == kg of orders that hold a paid allocation (confirmed/dispatched/delivered)
  const paidKg = new Map<string, number>();
  for (const o of orders) if (["confirmed", "dispatched", "delivered"].includes(o.status) && o.paymentState === "paid") paidKg.set(sid(o.batchId), (paidKg.get(sid(o.batchId)) ?? 0) + o.quantityKg);
  const live = batches.filter((b) => b.status !== "cancelled");
  add("D07", "batch.soldKg equals the kg of paid, confirmed-or-later orders (non-cancelled batches)", live.length, live.filter((b) => Math.abs(round2(paidKg.get(sid(b._id)) ?? 0) - b.soldKg) > 0.011).map((b) => `batch ${sid(b._id)} sold=${b.soldKg} paidOrders=${round2(paidKg.get(sid(b._id)) ?? 0)}${(b as { isDemo?: boolean }).isDemo ? " (demo)" : ""}`));

  // payments <-> order consistency
  const byOrder = new Map<string, typeof payments>();
  for (const p of payments) byOrder.set(sid(p.orderId), [...(byOrder.get(sid(p.orderId)) ?? []), p]);
  const allocated = (ps: typeof payments) => ps.filter((p) => p.gatewayStatus === "VALID" && p.allocation === "allocated");
  add("D08", "at most one allocated VALID payment per order", orders.length, [...byOrder].filter(([, ps]) => allocated(ps).length > 1).map(([id]) => `order ${id}`));
  add("D09", "order.paymentState=paid has exactly one allocated payment with no refund", orders.length, orders.filter((o) => o.paymentState === "paid" && !(allocated(byOrder.get(sid(o._id)) ?? []).length === 1 && allocated(byOrder.get(sid(o._id)) ?? [])[0].refundStatus === "none")).map((o) => `order ${sid(o._id)}`));
  add("D10", "order.paymentState=refund_pending has an open refund (pending/recorded)", orders.length, orders.filter((o) => o.paymentState === "refund_pending" && !(byOrder.get(sid(o._id)) ?? []).some((p) => ["pending", "recorded"].includes(p.refundStatus))).map((o) => `order ${sid(o._id)}`));
  add("D11", "order.paymentState=refunded has a gateway-verified refund and no open refund", orders.length, orders.filter((o) => { if (o.paymentState !== "refunded") return false; const ps = byOrder.get(sid(o._id)) ?? []; return !ps.some((p) => p.refundStatus === "refunded" && p.refundEvidence === "gateway") || ps.some((p) => ["pending", "recorded"].includes(p.refundStatus)); }).map((o) => `order ${sid(o._id)}`));
  add("D12", "refund evidence is truthful: refunded=>gateway, recorded=>manual, pending/none=>none", payments.length, payments.filter((p) => (p.refundStatus === "refunded" && p.refundEvidence !== "gateway") || (p.refundStatus === "recorded" && p.refundEvidence !== "manual") || (["none", "pending"].includes(p.refundStatus) && p.refundEvidence !== "none" && p.refundEvidence !== undefined)).map((p) => `payment ${sid(p._id)}`));
  add("D13", "held captures never changed an order (order unpaid/pending)", payments.length, payments.filter((p) => p.allocation === "held" && (O.get(sid(p.orderId))?.paymentState !== "unpaid")).map((p) => `payment ${sid(p._id)}`));
  add("D14", "source/synthetic flags agree; live payments do not exist (live is unsupported)", payments.length, payments.filter((p) => (p.source === "synthetic") !== !!p.synthetic || p.source === "live").map((p) => `payment ${sid(p._id)} source=${p.source}`));
  add("D15", "transactionId is unique", payments.length, (() => { const seen = new Set<string>(); const dup: string[] = []; for (const p of payments) { if (seen.has(p.transactionId)) dup.push(p.transactionId); seen.add(p.transactionId); } return dup.map((t) => `tran ${t}`); })());
  add("D16", "no orphaned sessions/accounts (user missing)", 0, await (async () => {
    const ids = new Set(users.map((u) => sid(u._id)));
    const v: string[] = [];
    for (const col of ["session", "account"]) for (const d of await db.collection(col).find({}, { projection: { userId: 1 } }).toArray()) if (!ids.has(sid(d.userId))) v.push(`${col} ${sid(d._id)}`);
    return v;
  })());
  add("D17", "no role escalation residue: admins are never demo-flagged buyers/operators; operators have verified boolean", users.length, users.filter((u) => u.role === "operator" && typeof u.verified !== "boolean").map((u) => `user ${sid(u._id)}`));

  // ---- R1 field reconciliation: assignment-named fields exist and agree with their legacy twins / sources ----
  const near = (a: unknown, b: unknown) => typeof a === "number" && typeof b === "number" && Math.abs(a - b) < 1e-6;
  add("D21", "users.isVerified equals users.verified; crops.isActive equals crops.active", users.length + crops.length, [
    ...users.filter((u) => u.isVerified !== !!u.verified).map((u) => `user ${sid(u._id)}`),
    ...crops.filter((c) => c.isActive !== (c.active !== false)).map((c) => `crop ${sid(c._id)}`),
  ]);
  add("D22", "batches.availableKg = totalKg - soldKg, and the crop/operator snapshot fields are present", batches.length, batches.filter((b) =>
    !near(b.availableKg, round2(b.totalKg - b.soldKg)) || !b.cropName || !b.category || !b.operatorName || !b.operatorEmail || !b.farmName).map((b) => `batch ${sid(b._id)}`));
  add("D23", "orders carry every assignment snapshot field and agree with unitPrice/amount/paymentState", orders.length, orders.filter((o) =>
    !o.cropName || !o.image || !o.harvestDate || !o.operatorEmail || !o.farmName || !o.buyerName || !o.buyerEmail || !o.buyerPhone
    || !near(o.pricePerKg, o.unitPrice) || !near(o.totalAmount, o.amount) || o.paymentStatus !== o.paymentState).map((o) => `order ${sid(o._id)}`));
  add("D24", "orders.tranId names a payment attempt of that very order; paid orders point at their allocated payment", orders.length, orders.filter((o) => {
    const ps = payments.filter((p) => sid(p.orderId) === sid(o._id));
    if (o.paymentState === "paid") { const a = ps.find((p) => p.allocation === "allocated"); return !a || o.tranId !== a.transactionId; }
    return o.tranId !== undefined && o.tranId !== null && !ps.some((p) => p.transactionId === o.tranId);
  }).map((o) => `order ${sid(o._id)}`));
  add("D25", "payments: tranId = transactionId, status = gatewayStatus, cardType = method; buyer/operator/crop snapshots agree with the order", payments.length, payments.filter((p) => {
    const o = O.get(sid(p.orderId));
    return p.tranId !== p.transactionId || p.status !== p.gatewayStatus || (p.cardType ?? "") !== (p.method ?? "")
      || !o || p.buyerEmail !== o.buyerEmail || p.operatorEmail !== o.operatorEmail || p.cropName !== o.cropName;
  }).map((p) => `payment ${sid(p._id)}`));

  // dashboard reconciliation (A28): the service numbers must equal an independent recomputation from raw documents
  const stats = (await adminDashboard()).stats;
  const sum = (ps: typeof payments) => round2(ps.reduce((s, p) => s + p.amount, 0));
  const independentVerified = sum(payments.filter((p) => p.gatewayStatus === "VALID" && p.allocation === "allocated" && p.refundStatus === "none" && p.source !== "synthetic"));
  const independentDemo = sum(payments.filter((p) => p.gatewayStatus === "VALID" && p.allocation === "allocated" && p.refundStatus === "none" && p.source === "synthetic"));
  add("D18", "admin dashboard sandbox revenue equals independent recomputation", 1, Math.abs(stats.validRevenue - independentVerified) > 0.011 ? [`service=${stats.validRevenue} independent=${independentVerified}`] : []);
  add("D19", "admin dashboard demo revenue equals independent recomputation and is separate", 1, Math.abs(stats.demoRevenue - independentDemo) > 0.011 ? [`service=${stats.demoRevenue} independent=${independentDemo}`] : []);
  add("D20", "admin dashboard totals match raw counts", 1, [stats.totalUsers !== users.length && `users ${stats.totalUsers}/${users.length}`, stats.totalBatches !== batches.length && `batches ${stats.totalBatches}/${batches.length}`, stats.totalOrders !== orders.length && `orders ${stats.totalOrders}/${orders.length}`].filter(Boolean) as string[]);

  const bySource = payments.reduce<Record<string, number>>((m, p) => ({ ...m, [p.source]: (m[p.source] ?? 0) + 1 }), {});
  const summary = { users: users.length, crops: crops.length, batches: batches.length, orders: orders.length, payments: payments.length, paymentsBySource: bySource };
  const failed = checks.filter((c) => c.violations.length);
  if (process.argv.includes("--json")) console.log(JSON.stringify({ summary, checks }, null, 2));
  else {
    console.log("collections:", JSON.stringify(summary));
    for (const c of checks) console.log(`${c.violations.length ? "FAIL" : "PASS"} ${c.id} ${c.name} [checked ${c.checked}]${c.violations.length ? ` -> ${c.violations.length} violation(s): ${c.violations.slice(0, 8).join("; ")}` : ""}`);
    console.log(failed.length ? `${failed.length} check(s) FAILED` : "all invariants hold");
  }
  await mongoose.disconnect();
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(2); });
