import { env } from "../../config/env";
import { Batch, Order, Payment, User, type PaymentDoc } from "../../models";
import type { AuthUser } from "../../middleware/auth";
import { gatewayConfigured, createSession, queryTransaction, validatePayment } from "./sslcommerz";
import { AppError, invalidState, notFound } from "../../utils/errors";
import { dhakaDayKey, oid } from "../../utils/helpers";
import { toPaymentDto } from "../../shared/dto";
import { applyGatewayResult, createPaymentRecord } from "./payment.service";

/** Orchestration between our database and the SSLCommerz sandbox. Public callbacks only ever trigger server-side verification. */
const REUSE_MS = 15 * 60_000;
export const TRAN_ID = /^KH-[A-Z0-9-]{6,40}$/;

export type ResultState = "confirmed" | "duplicate_capture" | "refund_pending" | "under_review" | "refunded" | "failed" | "cancelled" | "verifying";

/** Truthful, buyer-facing classification derived ONLY from stored (verified) state. */
export function resultState(p: Pick<PaymentDoc, "gatewayStatus" | "allocation" | "refundStatus">): ResultState {
  if (p.gatewayStatus === "VALID") {
    if (p.refundStatus === "refunded") return "refunded";
    if (p.allocation === "allocated" && p.refundStatus === "none") return "confirmed";
    if (p.allocation === "held") return "under_review";
    if (p.allocation === "duplicate") return p.refundStatus === "none" ? "confirmed" : "duplicate_capture";
    return "refund_pending";
  }
  if (p.gatewayStatus === "FAILED") return "failed";
  if (p.gatewayStatus === "CANCELLED") return "cancelled";
  return "verifying";
}

export async function initiatePayment(buyer: AuthUser, orderId: string) {
  if (!gatewayConfigured()) throw new AppError("PAYMENT_GATEWAY_UNAVAILABLE", "Online payment is not available on this deployment yet. Your order is saved and can be paid later.");
  const callbackBase = env.apiPublicUrl;
  if (!callbackBase) throw new AppError("PAYMENT_GATEWAY_UNAVAILABLE", "Online payment is not available on this deployment yet (no public callback address). Your order is saved and can be paid later.");
  const order = await Order.findById(oid(orderId, "Order")).lean();
  if (!order || String(order.buyerId) !== buyer.id) throw notFound("Order");
  if (!(order.status === "pending" || order.status === "failed") || order.paymentState !== "unpaid") throw invalidState("This order is not awaiting payment.");
  const batch = await Batch.findById(order.batchId).lean();
  const op = batch ? await User.findById(batch.operatorId, { status: 1, verified: 1 }).lean() : null;
  if (!batch || batch.status !== "open" || dhakaDayKey(batch.harvestDate) < dhakaDayKey() || batch.totalKg - batch.soldKg < order.quantityKg || !op || op.status !== "active" || !op.verified)
    throw invalidState("This harvest batch can no longer accept this order. Please cancel it and choose another batch.");

  if (await Payment.exists({ orderId: order._id, allocation: "held" })) throw invalidState("A payment for this order is under review. Please wait for the outcome.");
  const recent = await Payment.findOne({ orderId: order._id, buyerId: order.buyerId, gatewayStatus: "INITIATED", source: "sandbox", createdAt: { $gt: new Date(Date.now() - REUSE_MS) }, gatewayUrl: { $exists: true } }).select("+gatewayUrl").sort({ createdAt: -1 }).lean();
  if (recent?.gatewayUrl) return { transactionId: recent.transactionId, gatewayUrl: recent.gatewayUrl, amount: order.amount, currency: recent.currency, reused: true };

  const pay = await createPaymentRecord(buyer.id, orderId, "", "sandbox");
  try {
    const s = await createSession({
      transactionId: pay.transactionId, amount: order.amount, productName: order.batchTitle, callbackBase,
      customer: { name: order.contactName, email: buyer.email, phone: order.contactPhone, address: order.deliveryAddress, city: order.deliveryDistrict },
    });
    await Payment.updateOne({ _id: pay._id }, { $set: { gatewayUrl: s.gatewayUrl, gatewayRef: s.sessionKey } });
    return { transactionId: pay.transactionId, gatewayUrl: s.gatewayUrl, amount: order.amount, currency: pay.currency, reused: false };
  } catch (e) {
    // Truthful state: the attempt never reached the gateway, the order stays payable.
    await Payment.updateOne({ _id: pay._id, gatewayStatus: "INITIATED" }, { $set: { gatewayStatus: "FAILED", failureReason: "INIT_FAILED" } });
    throw e;
  }
}

/** settled = our record now matches the gateway (or already did); pending = gateway says not finished; unverified = gateway gave no proof (e.g. forged callback); unreachable = we could not ask / could not save — RETRY later. */
export type ReconcileStatus = "settled" | "pending" | "unverified" | "unreachable";

/**
 * Brings OUR record in line with what the gateway verifiably says. Never trusts callback payloads:
 * a val_id hint is re-validated server-to-server, and without one the gateway is queried by our own transaction id.
 * Temporary gateway/network/database trouble is reported as "unreachable" (never as a payment failure) so callers can retry;
 * only a gateway-verified FAILED/CANCELLED ever changes an attempt to failed/cancelled.
 */
export async function reconcileTransaction(transactionId: string, hintValId?: string): Promise<{ payment: PaymentDoc | null; status: ReconcileStatus }> {
  if (!TRAN_ID.test(transactionId)) return { payment: null, status: "unverified" };
  const pay = await Payment.findOne({ transactionId }).lean<PaymentDoc>();
  if (!pay) return { payment: null, status: "unverified" };
  if (pay.source === "synthetic" || pay.gatewayStatus === "VALID") return { payment: pay, status: "settled" };
  if (pay.gatewayStatus !== "INITIATED" && !hintValId && Date.now() - +pay.createdAt > 86_400_000) return { payment: pay, status: "settled" }; // FAILED/CANCELLED attempts stay re-checkable for a day (a late VALID is honoured)
  if (!gatewayConfigured()) return { payment: pay, status: "unreachable" };
  const note = (err?: string) => Payment.updateOne({ _id: pay._id }, { $inc: { reconcileAttempts: 1 }, $set: { lastReconcileAt: new Date(), ...(err ? { lastReconcileError: err } : {}) }, ...(err ? {} : { $unset: { lastReconcileError: "" } }) }).catch(() => undefined);
  try {
    let valId = hintValId;
    let verdict: "VALID" | "FAILED" | "CANCELLED" | null = null;
    if (!valId) {
      const q = await queryTransaction(transactionId);
      if (!q) { await note(); return { payment: pay, status: "unverified" }; }
      if (q.status === "VALID" && q.valId) valId = q.valId;
      else if (["FAILED", "EXPIRED", "UNATTEMPTED"].includes(q.status)) verdict = "FAILED";
      else if (q.status === "CANCELLED") verdict = "CANCELLED";
      else { await note(); return { payment: pay, status: "pending" }; }
    }
    if (valId) {
      const v = await validatePayment(valId);
      if (v.transactionId !== transactionId) { await note(); return { payment: pay, status: "unverified" }; } // a receipt for a DIFFERENT transaction proves nothing here
      if (!["VALID", "VALIDATED"].includes(v.status)) { await note(); return { payment: pay, status: "unverified" }; }
      await applyGatewayResult({ transactionId, status: "VALID", amount: v.amount, currency: v.currency, gatewayRef: v.bankTranId ?? v.valId, valId: v.valId, method: v.method, riskLevel: v.riskLevel });
    } else if (verdict) {
      await applyGatewayResult({ transactionId, status: verdict });
    }
    await note();
    return { payment: await Payment.findOne({ transactionId }).lean<PaymentDoc>(), status: "settled" };
  } catch (e) {
    await note(e instanceof AppError ? e.code : "RECONCILE_ERROR");
    return { payment: pay, status: "unreachable" };
  }
}

/** Retries unfinished sandbox attempts (callback lost, gateway was down, IPN never arrived). Safe to run repeatedly. */
export async function reconcilePending(limit = 25) {
  const now = Date.now();
  const rows = await Payment.find({ gatewayStatus: "INITIATED", source: "sandbox", createdAt: { $lt: new Date(now - 2 * 60_000), $gt: new Date(now - 3 * 86_400_000) }, $or: [{ lastReconcileAt: { $exists: false } }, { lastReconcileAt: { $lt: new Date(now - 2 * 60_000) } }] }, { transactionId: 1 }).sort({ createdAt: 1 }).limit(Math.min(limit, 50)).lean();
  const tally: Record<ReconcileStatus, number> = { settled: 0, pending: 0, unverified: 0, unreachable: 0 };
  let changed = 0;
  for (const r of rows) { const out = await reconcileTransaction(r.transactionId); tally[out.status]++; if (out.payment && out.payment.gatewayStatus !== "INITIATED") changed++; }
  return { examined: rows.length, changed, ...tally };
}

/** Buyer-facing verified result for the /payment/* pages. Only the paying buyer (or an admin) can read it. */
export async function verifiedResult(actor: AuthUser, transactionId: string) {
  if (!TRAN_ID.test(transactionId)) throw notFound("Transaction");
  const first = await Payment.findOne({ transactionId }).lean<PaymentDoc>();
  if (!first || (actor.role !== "admin" && String(first.buyerId) !== actor.id)) throw notFound("Transaction");
  const rec = await reconcileTransaction(transactionId);
  const pay = rec.payment ?? first;
  const order = await Order.findById(pay.orderId, { batchTitle: 1, quantityKg: 1, amount: 1, status: 1, paymentState: 1 }).lean();
  return {
    state: resultState(pay),
    payment: toPaymentDto(pay, { batchTitle: order?.batchTitle }),
    order: order ? { id: String(order._id), batchTitle: order.batchTitle, quantityKg: order.quantityKg, amount: order.amount, status: order.status, paymentState: order.paymentState } : null,
    reconcile: rec.status,
    gateway: { configured: gatewayConfigured(), mode: "sandbox" as const },
  };
}
