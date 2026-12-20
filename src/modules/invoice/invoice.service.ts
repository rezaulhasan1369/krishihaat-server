import type { AuthUser } from "../../middleware/auth";
import { Order, Payment, User } from "../../models";
import { AppError, notFound } from "../../utils/errors";
import { dhakaDayKey, oid, round2 } from "../../utils/helpers";
import { batchById } from "../batch/batch.service";
import { renderInvoice, type InvoiceData, type InvoiceMode, type InvoiceStatus } from "./invoice.render";

const STATUS_BY_PAYMENT_STATE: Record<string, InvoiceStatus | undefined> = { paid: "PAID", refund_pending: "REFUND PENDING", refunded: "REFUNDED" };

/**
 * Builds the invoice for ONE of the caller's own orders, entirely from stored records.
 * - The only client input is the order id; amounts, names, status and mode are never accepted from the request.
 * - Someone else's order id is answered exactly like an unknown id (404), so ids cannot be probed.
 * - Unpaid, failed and cancelled-unpaid orders get no invoice (409). A paid order that was later cancelled keeps a document that is
 *   clearly labelled REFUND PENDING / REFUNDED instead of a successful receipt.
 */
export async function buildInvoice(actor: AuthUser, orderId: string): Promise<{ data: InvoiceData; pdf: Buffer; filename: string }> {
  const order = await Order.findOne({ _id: oid(orderId, "Order"), buyerId: oid(actor.id) }).lean();
  if (!order) throw notFound("Order");
  const status = STATUS_BY_PAYMENT_STATE[order.paymentState];
  if (!status) throw new AppError("INVALID_STATE", "An invoice is only available after a successful payment. This order has not been paid.");

  const captures = await Payment.find({ orderId: order._id, gatewayStatus: "VALID" }).sort({ createdAt: 1 }).lean();
  const payment = captures.find((p) => p.allocation === "allocated") ?? captures[0];
  if (!payment) throw new AppError("INVALID_STATE", "No verified payment is recorded for this order, so no invoice can be issued.");

  const subtotal = round2(order.quantityKg * order.unitPrice);
  const total = round2(subtotal + order.deliveryCharge);
  if (Math.abs(total - order.amount) > 0.005) throw new AppError("INTERNAL_ERROR", "The stored order amounts are inconsistent; the invoice was not issued.");

  // Historical truth: an invoice is built from the SNAPSHOTS stored on the order when it was placed (buyer, farm, crop). The live batch / profile
  // is consulted only for orders that pre-date the snapshots and could not be backfilled, so renaming a crop or a farm never rewrites a past invoice.
  const needsLookup = !order.buyerName || !order.farmName || !order.cropName;
  const [buyer, batch] = needsLookup ? await Promise.all([User.findById(order.buyerId, { name: 1 }).lean(), batchById(order.batchId)]) : [null, null];
  const source = (payment.source ?? (payment.synthetic ? "synthetic" : "sandbox")) as InvoiceMode;
  const issued = payment.verifiedAt ?? payment.createdAt;
  const generatedAt = new Date();
  const invoiceNumber = `KH-${dhakaDayKey(issued).replace(/-/g, "")}-${String(order._id).slice(-6).toUpperCase()}`;

  const data: InvoiceData = {
    invoiceNumber,
    orderRef: String(order._id).slice(-8).toUpperCase(),
    orderDate: order.createdAt,
    paidAt: issued ?? null,
    buyerName: order.buyerName ?? buyer?.name ?? order.contactName,
    deliveryName: order.contactName,
    deliveryAddress: order.deliveryAddress,
    deliveryDistrict: order.deliveryDistrict,
    deliveryPhone: order.contactPhone,
    farmerGroup: order.farmName || batch?.farmName || batch?.operatorName || "Farmer group",
    batchTitle: order.batchTitle,
    cropName: order.cropName || batch?.cropName || "-",
    quantityKg: order.quantityKg,
    pricePerKg: order.unitPrice,
    subtotal,
    deliveryCharge: order.deliveryCharge,
    total,
    currency: payment.currency || "BDT",
    transactionId: payment.transactionId,
    status,
    mode: source,
    paymentMethod: payment.method || "",
    ...(status === "REFUNDED" ? { refundNote: payment.refundEvidence === "gateway" ? "REFUNDED. The payment gateway confirmed that this payment was refunded. This document is a record only, not a receipt of a completed sale." : undefined } : {}),
    generatedAt,
  };
  return { data, pdf: renderInvoice(data), filename: `KrishiHaat-Invoice-${invoiceNumber}.pdf` };
}
