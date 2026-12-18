/* eslint-disable @typescript-eslint/no-explicit-any -- id->document lookup maps over heterogeneous lean results */
import crypto from "node:crypto";
import mongoose from "mongoose";
import { CURRENCY } from "../constants";
import { Batch, Order, Payment, User, type PaymentDoc } from "../models";
import type { AuthUser } from "../middleware/auth";
import { AppError, conflict, invalidState, notFound } from "../utils/errors";
import { escapeRegex, oid, pageOf, round2 } from "../utils/helpers";
import { toPaymentDto } from "./dto";

/* ------------------------------------------------------------------------------------------------
 * Payment persistence + the secure confirmation contract that CP-04 (SSLCommerz) will call.
 * NOTHING in this file is reachable from a public HTTP route: there is deliberately no endpoint that can
 * mark a payment as paid. Only server code that has verified a gateway result may call applyGatewayResult.
 * ---------------------------------------------------------------------------------------------- */

const newTransactionId = () => `KH-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;

/** Creates an INITIATED payment for a buyer's own pending order. Amount is copied from the order, never from the caller. */
export async function createPaymentRecord(buyerId: string, orderId: string, method = "") {
  const o = await Order.findById(oid(orderId, "Order")).lean();
  if (!o || String(o.buyerId) !== buyerId) throw notFound("Order");
  if (o.status !== "pending" || o.paymentState !== "unpaid") throw invalidState("Only pending, unpaid orders can be paid.");
  const p = await Payment.create({
    transactionId: newTransactionId(), orderId: o._id, batchId: o.batchId, buyerId: o.buyerId, operatorId: o.operatorId,
    amount: o.amount, currency: CURRENCY, method, gatewayStatus: "INITIATED",
  });
  return p.toObject();
}

export interface GatewayResult {
  transactionId: string;
  status: "VALID" | "FAILED" | "CANCELLED";
  amount?: number;
  currency?: string;
  gatewayRef?: string;
  method?: string;
  verifiedAt?: Date;
}
export type ApplyOutcome = "confirmed" | "refund_pending" | "failed" | "cancelled" | "amount_mismatch" | "duplicate";

/**
 * Idempotent, concurrency-safe application of an ALREADY VERIFIED gateway result.
 *  - Duplicate callbacks: the payment moves INITIATED -> final exactly once (guarded update); later calls return "duplicate" with no side effects.
 *  - Amount: VALID results must match the order amount (2dp) and currency, otherwise nothing is confirmed and the payment is flagged.
 *  - Oversell: stock is committed with a single guarded atomic update (soldKg + qty <= totalKg, status open); if it fails the payment is
 *    kept as VALID but the order is cancelled and flagged refund_pending, matching the UI's refund-pending state.
 *  - Everything happens in one transaction, so order/payment/batch never disagree.
 */
export async function applyGatewayResult(r: GatewayResult): Promise<{ outcome: ApplyOutcome; payment: PaymentDoc }> {
  const session = await mongoose.startSession();
  try {
    let result!: { outcome: ApplyOutcome; payment: PaymentDoc };
    await session.withTransaction(async () => {
      const pay = await Payment.findOne({ transactionId: r.transactionId }, null, { session }).lean<PaymentDoc>();
      if (!pay) throw notFound("Transaction");
      if (pay.gatewayStatus !== "INITIATED") { result = { outcome: "duplicate", payment: pay }; return; }
      const order = await Order.findById(pay.orderId, null, { session }).lean();
      if (!order) throw notFound("Order");
      const verifiedAt = r.verifiedAt ?? new Date();
      const claim = (set: Record<string, unknown>) =>
        Payment.findOneAndUpdate({ _id: pay._id, gatewayStatus: "INITIATED" }, { $set: { ...set, method: r.method ?? pay.method, gatewayRef: r.gatewayRef, verifiedAt } }, { returnDocument: "after", session }).lean<PaymentDoc>();

      if (r.status === "CANCELLED") {
        const p = await claim({ gatewayStatus: "CANCELLED" });
        result = p ? { outcome: "cancelled", payment: p } : { outcome: "duplicate", payment: pay };
        return;
      }
      if (r.status === "FAILED") {
        const p = await claim({ gatewayStatus: "FAILED", failureReason: "GATEWAY_FAILED" });
        if (p) await Order.updateOne({ _id: order._id, status: "pending", paymentState: "unpaid" }, { $set: { status: "failed" } }, { session });
        result = p ? { outcome: "failed", payment: p } : { outcome: "duplicate", payment: pay };
        return;
      }
      // VALID
      const amountOk = r.amount !== undefined && round2(r.amount) === round2(order.amount) && round2(pay.amount) === round2(order.amount) && (r.currency ?? CURRENCY) === CURRENCY;
      if (!amountOk) {
        // Funds may have been captured for the wrong amount: never confirm; flag for reconciliation.
        const p = await claim({ gatewayStatus: "FAILED", failureReason: "AMOUNT_MISMATCH", refundStatus: "pending" });
        result = p ? { outcome: "amount_mismatch", payment: p } : { outcome: "duplicate", payment: pay };
        return;
      }
      const orderReady = order.status === "pending" && order.paymentState === "unpaid";
      const stock = orderReady
        ? await Batch.findOneAndUpdate(
            { _id: order.batchId, status: "open", $expr: { $lte: [{ $add: ["$soldKg", order.quantityKg] }, "$totalKg"] } },
            { $inc: { soldKg: order.quantityKg } }, { session })
        : null;
      if (stock) {
        const p = await claim({ gatewayStatus: "VALID" });
        if (!p) throw conflict("Payment was processed concurrently."); // aborts the transaction (stock increment rolled back)
        await Order.updateOne({ _id: order._id }, { $set: { status: "confirmed", paymentState: "paid" } }, { session });
        result = { outcome: "confirmed", payment: p };
      } else {
        const p = await claim({ gatewayStatus: "VALID", refundStatus: "pending", failureReason: "INVENTORY_UNAVAILABLE" });
        if (!p) throw conflict("Payment was processed concurrently.");
        await Order.updateOne({ _id: order._id }, { $set: { status: "cancelled", paymentState: "refund_pending" } }, { session });
        result = { outcome: "refund_pending", payment: p };
      }
    });
    return result;
  } finally {
    await session.endSession();
  }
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
  const [rev] = await Payment.aggregate([{ $match: { gatewayStatus: "VALID", refundStatus: "none" } }, { $group: { _id: null, t: { $sum: "$amount" } } }]);
  return { items: rows.map(map), ...meta, validRevenue: round2(rev?.t ?? 0) };
}

export async function getPayment(actor: AuthUser, id: string) {
  const p = await Payment.findById(oid(id, "Payment")).lean<PaymentDoc>();
  if (!p) throw notFound("Payment");
  const allowed = actor.role === "admin" || String(p.buyerId) === actor.id || (actor.role === "operator" && String(p.operatorId) === actor.id);
  if (!allowed) throw notFound("Payment");
  return (await ctxFor([p]))(p);
}
export { AppError };
