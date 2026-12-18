import { env } from "../config/env";
import { Batch, Order, Payment, User, type PaymentDoc } from "../models";
import type { AuthUser } from "../middleware/auth";
import { gatewayConfigured, createSession, queryTransaction, validatePayment } from "../payments/sslcommerz";
import { AppError, invalidState, notFound } from "../utils/errors";
import { dhakaDayKey, oid } from "../utils/helpers";
import { toPaymentDto } from "./dto";
import { applyGatewayResult, createPaymentRecord } from "./payment.service";

/** Orchestration between our database and the SSLCommerz sandbox. Public callbacks only ever trigger server-side verification. */
const REUSE_MS = 15 * 60_000;
export const TRAN_ID = /^KH-[A-Z0-9-]{6,40}$/;

export type ResultState = "confirmed" | "duplicate_capture" | "refund_pending" | "refunded" | "failed" | "cancelled" | "verifying";

/** Truthful, buyer-facing classification derived ONLY from stored (verified) state. */
export function resultState(p: Pick<PaymentDoc, "gatewayStatus" | "allocation" | "refundStatus">): ResultState {
  if (p.gatewayStatus === "VALID") {
    if (p.refundStatus === "refunded") return "refunded";
    if (p.allocation === "allocated" && p.refundStatus === "none") return "confirmed";
    if (p.allocation === "duplicate") return p.refundStatus === "pending" ? "duplicate_capture" : "confirmed";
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

/**
 * Brings OUR record in line with what the gateway verifiably says. Never trusts callback payloads:
 * a val_id hint is re-validated server-to-server, and without one the gateway is queried by our own transaction id.
 */
export async function reconcileTransaction(transactionId: string, hintValId?: string): Promise<PaymentDoc | null> {
  if (!TRAN_ID.test(transactionId)) return null;
  let pay = await Payment.findOne({ transactionId }).lean<PaymentDoc>();
  if (!pay) return null;
  if (pay.source === "synthetic" || pay.gatewayStatus === "VALID" || !gatewayConfigured()) return pay;
  try {
    let valId = hintValId;
    let status: "VALID" | "FAILED" | "CANCELLED" | null = null;
    if (!valId) {
      const q = await queryTransaction(transactionId);
      if (!q) return pay;
      if (q.status === "VALID" && q.valId) valId = q.valId;
      else if (["FAILED", "EXPIRED", "UNATTEMPTED"].includes(q.status)) status = "FAILED";
      else if (q.status === "CANCELLED") status = "CANCELLED";
      else return pay; // PENDING / unknown: leave the attempt open
    }
    if (valId) {
      const v = await validatePayment(valId);
      if (v.transactionId !== transactionId) return pay; // a valid receipt for a DIFFERENT transaction proves nothing about this one
      if (!["VALID", "VALIDATED"].includes(v.status)) return pay;
      await applyGatewayResult({ transactionId, status: "VALID", amount: v.amount, currency: v.currency, gatewayRef: v.bankTranId ?? v.valId, method: v.method });
    } else if (status) {
      await applyGatewayResult({ transactionId, status });
    }
  } catch (e) {
    if (!(e instanceof AppError)) throw e; // gateway/network problems leave the attempt open for a later retry
  }
  pay = await Payment.findOne({ transactionId }).lean<PaymentDoc>();
  return pay;
}

/** Buyer-facing verified result for the /payment/* pages. Only the paying buyer (or an admin) can read it. */
export async function verifiedResult(actor: AuthUser, transactionId: string) {
  if (!TRAN_ID.test(transactionId)) throw notFound("Transaction");
  const first = await Payment.findOne({ transactionId }).lean<PaymentDoc>();
  if (!first || (actor.role !== "admin" && String(first.buyerId) !== actor.id)) throw notFound("Transaction");
  const pay = (await reconcileTransaction(transactionId)) ?? first;
  const order = await Order.findById(pay.orderId, { batchTitle: 1, quantityKg: 1, amount: 1, status: 1, paymentState: 1 }).lean();
  return {
    state: resultState(pay),
    payment: toPaymentDto(pay, { batchTitle: order?.batchTitle }),
    order: order ? { id: String(order._id), batchTitle: order.batchTitle, quantityKg: order.quantityKg, amount: order.amount, status: order.status, paymentState: order.paymentState } : null,
    gateway: { configured: gatewayConfigured(), mode: "sandbox" as const },
  };
}
