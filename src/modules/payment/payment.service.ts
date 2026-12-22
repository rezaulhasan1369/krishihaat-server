/* eslint-disable @typescript-eslint/no-explicit-any -- id->document lookup maps over heterogeneous lean results */
import crypto from "node:crypto";
import mongoose from "mongoose";
import { CURRENCY, DEMO_REVENUE, PAYMENT_MAX_BDT, PAYMENT_MIN_BDT, paymentLimitMessage, VERIFIED_REVENUE, type GatewayStatus } from "../../constants";
import { Batch, Order, Payment, User, type PaymentDoc } from "../../models";
import type { AuthUser } from "../../middleware/auth";
import { AppError, conflict, invalidState, notFound } from "../../utils/errors";
import { dhakaDayKey, escapeRegex, oid, pageOf, round2 } from "../../utils/helpers";
import { queryRefund } from "./sslcommerz";
import { toPaymentDto } from "../../shared/dto";

/* ------------------------------------------------------------------------------------------------
 * Payment persistence + the secure confirmation contract that CP-04 (SSLCommerz) will call.
 * NOTHING in this file is reachable from a public HTTP route: there is deliberately no endpoint that can
 * mark a payment as paid. Only server code that has verified a gateway result may call applyGatewayResult.
 * ---------------------------------------------------------------------------------------------- */

const newTransactionId = () => `KH-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;

const MAX_OPEN_ATTEMPTS = 5;

/**
 * Creates a payment ATTEMPT (INITIATED) for a buyer's own unpaid order. The amount is copied from the order, never from the caller.
 * Several attempts per order are allowed (the buyer may retry, or abandon one gateway session and open another). That is safe because
 * allocation, not attempt creation, is what is guarded: see applyGatewayResult and the uniq_allocated_per_order index.
 */
export async function createPaymentRecord(buyerId: string, orderId: string, method = "", source: "sandbox" | "live" = "sandbox") {
  const o = await Order.findById(oid(orderId, "Order")).lean();
  if (!o || String(o.buyerId) !== buyerId) throw notFound("Order");
  if (!(o.status === "pending" || o.status === "failed") || o.paymentState !== "unpaid") throw invalidState("Only unpaid orders awaiting payment can be paid.");
  if (o.amount < PAYMENT_MIN_BDT || o.amount > PAYMENT_MAX_BDT) throw invalidState(paymentLimitMessage(o.amount));
  const open = await Payment.countDocuments({ orderId: o._id, gatewayStatus: "INITIATED" });
  if (open >= MAX_OPEN_ATTEMPTS) throw conflict("Too many unfinished payment attempts for this order. Please wait a few minutes and try again.");
  const tranId = newTransactionId();
  const p = await Payment.create({
    transactionId: tranId, orderId: o._id, batchId: o.batchId, buyerId: o.buyerId, operatorId: o.operatorId,
    amount: o.amount, currency: CURRENCY, method, gatewayStatus: "INITIATED", source,
    // Snapshots for the transaction table (taken from the order, which already holds the batch/buyer snapshots).
    buyerEmail: o.buyerEmail, operatorEmail: o.operatorEmail, cropName: o.cropName,
  });
  // The order points at its latest open attempt; once a capture is allocated it points at that capture (see applyGatewayResult).
  await Order.updateOne({ _id: o._id, paymentState: "unpaid" }, { $set: { tranId } });
  return p.toObject();
}

export interface GatewayResult {
  transactionId: string;
  status: "VALID" | "FAILED" | "CANCELLED";
  amount?: number;
  currency?: string;
  gatewayRef?: string;
  /** Gateway validation id (val_id) of the captured payment. */
  valId?: string;
  method?: string;
  verifiedAt?: Date;
  /** Gateway risk indicator from the validation API ("0" safe, "1" risky). A risky capture is recorded but HELD for manual review. */
  riskLevel?: string;
  /** Internal: an administrator released a held capture; re-run allocation for it. */
  releaseHeld?: boolean;
}
export type ApplyOutcome = "confirmed" | "refund_pending" | "duplicate_capture" | "held" | "failed" | "cancelled" | "amount_mismatch" | "duplicate";

/**
 * Idempotent, concurrency-safe application of an ALREADY VERIFIED gateway result (the caller has validated it with the gateway).
 *
 * Invariants:
 *  1. At most one allocation (inventory commit) per order: guarded by a transaction AND the uniq_allocated_per_order index.
 *  2. Every independently verified capture stays recorded as VALID with an allocation of allocated | duplicate | unallocated; a capture is never dropped.
 *  3. Replayed callbacks change nothing (a payment that is already VALID is returned as "duplicate").
 *  4. A FAILED/CANCELLED report can never overwrite a VALID payment; a verified VALID may supersede an earlier FAILED/CANCELLED (late/out-of-order callback).
 *  5. Confirmation re-checks the batch (open, harvest not closed, stock) and the operator (active, verified) at the moment of payment.
 *  6. Refunds are only ever flagged pending here; "refunded" is set solely by an authorised reconciliation (markRefundReconciled).
 */
export async function applyGatewayResult(r: GatewayResult): Promise<{ outcome: ApplyOutcome; payment: PaymentDoc }> {
  const session = await mongoose.startSession();
  try {
    let result!: { outcome: ApplyOutcome; payment: PaymentDoc };
    await session.withTransaction(async () => {
      const pay = await Payment.findOne({ transactionId: r.transactionId }, null, { session }).lean<PaymentDoc>();
      if (!pay) throw notFound("Transaction");
      if (pay.gatewayStatus === "VALID" && !(r.releaseHeld && pay.allocation === "held")) { result = { outcome: "duplicate", payment: pay }; return; }
      const verifiedAt = r.verifiedAt ?? new Date();
      const from: GatewayStatus[] = r.releaseHeld ? ["VALID"] : r.status === "VALID" ? ["INITIATED", "FAILED", "CANCELLED"] : ["INITIATED"];
      const claim = (set: Record<string, unknown>) =>
        Payment.findOneAndUpdate({ _id: pay._id, gatewayStatus: { $in: from }, ...(r.releaseHeld ? { allocation: "held" } : {}) }, { $set: { method: r.method ?? pay.method, gatewayRef: r.gatewayRef ?? pay.gatewayRef, ...(r.valId ? { valId: r.valId } : {}), verifiedAt: r.releaseHeld ? pay.verifiedAt ?? verifiedAt : verifiedAt, ...(r.riskLevel !== undefined ? { riskLevel: r.riskLevel } : {}), ...set } }, { returnDocument: "after", session }).lean<PaymentDoc>();
      const dup = () => { result = { outcome: "duplicate", payment: pay }; };

      if (r.status === "CANCELLED" || r.status === "FAILED") {
        if (pay.gatewayStatus !== "INITIATED") return dup();
        const p = await claim(r.status === "CANCELLED" ? { gatewayStatus: "CANCELLED" } : { gatewayStatus: "FAILED", failureReason: "GATEWAY_FAILED" });
        if (!p) return dup();
        // A gateway-verified FAILED or CANCELLED report marks the order "failed" (assignment: Fail / Cancel -> failed) unless another attempt
        // is still in flight; a failed unpaid order stays payable, so the buyer may retry either way. Confirmed orders are never touched (status filter).
        const other = await Payment.exists({ orderId: pay.orderId, _id: { $ne: pay._id }, gatewayStatus: { $in: ["INITIATED", "VALID"] } }).session(session);
        if (!other) await Order.updateOne({ _id: pay.orderId, status: "pending", paymentState: "unpaid" }, { $set: { status: "failed" } }, { session });
        result = { outcome: r.status === "CANCELLED" ? "cancelled" : "failed", payment: p };
        return;
      }

      // ---- VALID: money was captured by the gateway. Record it first, then decide what it pays for. ----
      const order = await Order.findById(pay.orderId, null, { session }).lean();
      if (!order) throw notFound("Order");
      const captured = { capturedAmount: r.amount, capturedCurrency: r.currency ?? CURRENCY, gatewayStatus: "VALID" as const };
      const amountOk = r.amount !== undefined && round2(r.amount) === round2(order.amount) && round2(pay.amount) === round2(order.amount) && (r.currency ?? CURRENCY) === CURRENCY;
      if (!amountOk) {
        const p = await claim({ ...captured, allocation: "unallocated", refundStatus: "pending", failureReason: "AMOUNT_MISMATCH" });
        if (!p) return dup();
        result = { outcome: "amount_mismatch", payment: p };
        return;
      }
      const allocatedElsewhere = await Payment.exists({ orderId: order._id, _id: { $ne: pay._id }, allocation: "allocated" }).session(session);
      if (allocatedElsewhere || order.paymentState === "paid") {
        const p = await claim({ ...captured, allocation: "duplicate", refundStatus: "pending", failureReason: "DUPLICATE_PAYMENT" });
        if (!p) return dup();
        result = { outcome: "duplicate_capture", payment: p };
        return;
      }
      // Gateway-flagged risky capture: the money is recorded, but neither stock nor the order is touched until an administrator decides.
      if (r.riskLevel === "1" && !r.releaseHeld) {
        const p = await claim({ ...captured, allocation: "held", failureReason: "RISK_REVIEW" });
        if (!p) return dup();
        result = { outcome: "held", payment: p };
        return;
      }
      // Eligibility is re-checked now, not at order time.
      const batch = await Batch.findById(order.batchId, null, { session }).lean();
      const operator = batch ? await User.findById(batch.operatorId, { status: 1, verified: 1 }, { session }).lean() : null;
      const orderReady = (order.status === "pending" || order.status === "failed") && order.paymentState === "unpaid";
      const eligible = orderReady && !!batch && batch.status === "open" && dhakaDayKey(batch.harvestDate) >= dhakaDayKey()
        && !!operator && operator.status === "active" && !!operator.verified;
      const stock = eligible
        ? await Batch.findOneAndUpdate(
            { _id: order.batchId, status: "open", $expr: { $lte: [{ $add: ["$soldKg", order.quantityKg] }, "$totalKg"] } },
            { $inc: { soldKg: order.quantityKg, availableKg: -order.quantityKg } }, { session })
        : null;
      if (stock) {
        const p = await claim({ ...captured, allocation: "allocated" });
        if (!p) throw conflict("Payment was processed concurrently."); // aborts the transaction (the stock increment is rolled back)
        await Order.updateOne({ _id: order._id }, { $set: { status: "confirmed", paymentState: "paid", tranId: pay.transactionId } }, { session });
        result = { outcome: "confirmed", payment: p };
      } else {
        const reason = !orderReady ? "ORDER_NOT_PAYABLE" : !batch || batch.status !== "open" ? "BATCH_UNAVAILABLE" : !operator || operator.status !== "active" || !operator.verified ? "OPERATOR_INELIGIBLE" : dhakaDayKey(batch.harvestDate) < dhakaDayKey() ? "HARVEST_CLOSED" : "INVENTORY_UNAVAILABLE";
        const p = await claim({ ...captured, allocation: "unallocated", refundStatus: "pending", failureReason: reason });
        if (!p) throw conflict("Payment was processed concurrently.");
        await Order.updateOne({ _id: order._id, paymentState: "unpaid" }, { $set: { status: "cancelled", paymentState: "refund_pending" } }, { session });
        result = { outcome: "refund_pending", payment: p };
      }
    });
    return result;
  } finally {
    await session.endSession();
  }
}

/** Administrator decision for a capture the gateway flagged as risky (held for review). Nothing here moves money. */
export async function decideHeldPayment(adminId: string, id: string, decision: "release" | "refund") {
  const p = await Payment.findById(oid(id, "Payment")).lean<PaymentDoc>();
  if (!p) throw notFound("Payment");
  if (p.source === "synthetic" || p.gatewayStatus !== "VALID" || p.allocation !== "held") throw invalidState("Only captures held for risk review can be decided.");
  if (decision === "release") {
    const r = await applyGatewayResult({ transactionId: p.transactionId, status: "VALID", amount: p.capturedAmount ?? undefined, currency: p.capturedCurrency ?? undefined, releaseHeld: true });
    return { outcome: r.outcome, payment: (await ctxFor([r.payment]))(r.payment) };
  }
  const session = await mongoose.startSession();
  try {
    let out!: PaymentDoc;
    await session.withTransaction(async () => {
      const upd = await Payment.findOneAndUpdate({ _id: p._id, allocation: "held" }, { $set: { allocation: "unallocated", refundStatus: "pending", failureReason: "RISK_REFUND", reconciledBy: oid(adminId), reconcileNote: "Risk review: refund required" } }, { returnDocument: "after", session }).lean<PaymentDoc>();
      if (!upd) throw conflict("The payment state changed. Please reload.");
      await Order.updateOne({ _id: upd.orderId, paymentState: "unpaid", status: { $in: ["pending", "failed"] } }, { $set: { status: "cancelled", paymentState: "refund_pending" } }, { session });
      out = upd;
    });
    return { outcome: "refund_required" as const, payment: (await ctxFor([out]))(out) };
  } finally { await session.endSession(); }
}

/**
 * Refund reconciliation. This system never moves money. Two distinct, honestly labelled outcomes:
 *  mode "record": an administrator typed a refund reference -> refundStatus "recorded", refundEvidence "manual". NOT gateway evidence.
 *  mode "verify": the gateway is asked about the refund reference; ONLY a gateway answer of "refunded" for THIS transaction
 *                 sets refundStatus "refunded" (refundEvidence "gateway") and settles the order.
 * Synthetic demonstration records have no gateway refund and are rejected.
 */
export async function reconcileRefund(adminId: string, id: string, input: { mode: "record" | "verify"; refundRef?: string; note?: string }) {
  const p = await Payment.findById(oid(id, "Payment")).lean<PaymentDoc>();
  if (!p) throw notFound("Payment");
  if (p.source === "synthetic") throw invalidState("Synthetic demonstration payments have no gateway refund.");
  if (p.gatewayStatus !== "VALID" || !["pending", "recorded"].includes(p.refundStatus)) throw invalidState("Only captured payments with a refund required or manually recorded can be reconciled.");
  const ref = (input.refundRef ?? p.refundRef ?? "").trim();
  if (!ref) throw new AppError("VALIDATION_ERROR", "A gateway refund reference is required.");

  if (input.mode === "record") {
    if (p.refundStatus !== "pending") throw invalidState("A refund reference has already been recorded for this payment.");
    const upd = await Payment.findOneAndUpdate({ _id: p._id, refundStatus: "pending" }, { $set: { refundStatus: "recorded", refundEvidence: "manual", refundRef: ref, reconciledBy: oid(adminId), reconcileNote: input.note ?? "" } }, { returnDocument: "after" }).lean<PaymentDoc>();
    if (!upd) throw conflict("The refund state changed. Please reload.");
    return (await ctxFor([upd]))(upd);
  }

  const g = await queryRefund(ref); // throws PAYMENT_GATEWAY_UNAVAILABLE / PAYMENT_GATEWAY_ERROR when the gateway cannot be asked
  if (!g) throw invalidState("The gateway does not know this refund reference.");
  const sameTxn = (g.transactionId && g.transactionId === p.transactionId) || (g.bankTranId && p.gatewayRef && g.bankTranId === p.gatewayRef);
  if (!sameTxn) throw invalidState("The gateway reports this refund reference belongs to a different transaction.");
  if (g.status !== "refunded") throw invalidState(`The gateway reports this refund as "${g.status || "unknown"}", not completed.`);
  const session = await mongoose.startSession();
  try {
    let out!: PaymentDoc;
    await session.withTransaction(async () => {
      const upd = await Payment.findOneAndUpdate({ _id: p._id, refundStatus: { $in: ["pending", "recorded"] } }, { $set: { refundStatus: "refunded", refundEvidence: "gateway", refundRef: ref, refundedAt: g.refundedOn ?? new Date(), reconciledBy: oid(adminId), reconcileNote: input.note ?? p.reconcileNote ?? "" } }, { returnDocument: "after", session }).lean<PaymentDoc>();
      if (!upd) throw conflict("The refund state changed. Please reload.");
      // The order is only "refunded" when nothing else for it still needs a refund.
      const open = await Payment.exists({ orderId: upd.orderId, _id: { $ne: upd._id }, refundStatus: { $in: ["pending", "recorded"] } }).session(session);
      if (!open) await Order.updateOne({ _id: upd.orderId, paymentState: "refund_pending" }, { $set: { paymentState: "refunded" } }, { session });
      out = upd;
    });
    return (await ctxFor([out]))(out);
  } finally { await session.endSession(); }
}

/* ------------------------------ read APIs (all access-controlled) ------------------------------ */
async function ctxFor(payments: PaymentDoc[]) {
  const [orders, buyers, ops, batches] = await Promise.all([
    Order.find({ _id: { $in: payments.map((p) => p.orderId) } }, { batchTitle: 1 }).lean(),
    User.find({ _id: { $in: payments.map((p) => p.buyerId) } }, { name: 1 }).lean(),
    User.find({ _id: { $in: payments.map((p) => p.operatorId) } }, { name: 1 }).lean(),
    Batch.aggregate([{ $match: { _id: { $in: payments.map((p) => p.batchId) } } }, { $lookup: { from: "crops", localField: "cropId", foreignField: "_id", as: "c" } }, { $project: { cropName: { $first: "$c.name" } } }]),
  ]);
  const m = (a: { _id: unknown }[]) => new Map(a.map((x) => [String(x._id), x as Record<string, any>]));
  const om = m(orders), bm = m(buyers), pm = m(ops), cm = m(batches);
  return (p: PaymentDoc) => toPaymentDto(p, { buyerName: bm.get(String(p.buyerId))?.name, operatorName: pm.get(String(p.operatorId))?.name, cropName: cm.get(String(p.batchId))?.cropName, batchTitle: om.get(String(p.orderId))?.batchTitle });
}

/** Buyer history shows settled gateway outcomes only (INITIATED sessions are internal). */
export async function listMyPayments(buyerId: string, f: { status?: string; page: number; perPage?: number }) {
  const perPage = f.perPage ?? 50;
  const filter: Record<string, unknown> = { buyerId: oid(buyerId), gatewayStatus: f.status ?? { $ne: "INITIATED" } };
  const total = await Payment.countDocuments(filter);
  const meta = pageOf(f.page, perPage, total);
  const rows = await Payment.find(filter).sort({ createdAt: -1, _id: 1 }).skip((meta.page - 1) * perPage).limit(perPage).lean<PaymentDoc[]>();
  const map = await ctxFor(rows);
  return { items: rows.map(map), ...meta };
}

export async function listAllPayments(f: { status?: string; q?: string; page: number; perPage?: number }) {
  const perPage = f.perPage ?? 50;
  const filter: Record<string, unknown> = { gatewayStatus: f.status ?? { $ne: "INITIATED" } };
  if (f.q?.trim()) filter.transactionId = { $regex: escapeRegex(f.q.trim()), $options: "i" };
  const total = await Payment.countDocuments(filter);
  const meta = pageOf(f.page, perPage, total);
  const rows = await Payment.find(filter).sort({ createdAt: -1, _id: 1 }).skip((meta.page - 1) * perPage).limit(perPage).lean<PaymentDoc[]>();
  const map = await ctxFor(rows);
  const tot = async (m: Record<string, unknown>) => round2((await Payment.aggregate([{ $match: m }, { $group: { _id: null, t: { $sum: "$amount" } } }]))[0]?.t ?? 0);
  const [verifiedRevenue, demoRevenue, needsReconciliation, heldForReview] = await Promise.all([tot(VERIFIED_REVENUE), tot(DEMO_REVENUE), Payment.countDocuments({ refundStatus: { $in: ["pending", "recorded"] }, source: { $ne: "synthetic" } }), Payment.countDocuments({ allocation: "held", source: { $ne: "synthetic" } })]);
  return { items: rows.map(map), ...meta, validRevenue: verifiedRevenue, verifiedRevenue, demoRevenue, needsReconciliation, heldForReview };
}

export async function getPayment(actor: AuthUser, id: string) {
  const p = await Payment.findById(oid(id, "Payment")).lean<PaymentDoc>();
  if (!p) throw notFound("Payment");
  const allowed = actor.role === "admin" || String(p.buyerId) === actor.id || (actor.role === "operator" && String(p.operatorId) === actor.id);
  if (!allowed) throw notFound("Payment");
  return (await ctxFor([p]))(p);
}
export { AppError };
