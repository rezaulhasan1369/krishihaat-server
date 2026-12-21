import type { QueryFilter as FilterQuery } from "mongoose";
import { Batch, Crop, Order, Payment, User, type OrderDoc } from "../../models";
import type { AuthUser } from "../../middleware/auth";
import { AppError, conflict, forbidden, invalidState, notFound } from "../../utils/errors";
import { dhakaDayKey, oid, pageOf, round2 } from "../../utils/helpers";
import { inTx } from "../../utils/tx";
import { batchById } from "../batch/batch.service";
import { toOrderDto } from "../../shared/dto";
import { PAYMENT_MAX_BDT, PAYMENT_MIN_BDT, paymentLimitMessage } from "../../constants";

const MAX_OPEN_PENDING_PER_BATCH = 5;

/**
 * Creates a PENDING, UNPAID order. Every monetary value is computed here from the database record:
 * the request body carries no price, total, status or payment fields. Pending orders do NOT reserve stock;
 * stock is committed atomically only when a verified payment is applied (payment.service.applyGatewayResult).
 */
export async function createOrder(buyer: AuthUser, input: { batchId: string; quantityKg: number; deliveryAddress: string; deliveryDistrict: string; contactName: string; contactPhone: string; requestKey?: string }) {
  const buyerOid = oid(buyer.id);
  if (input.requestKey) {
    const prior = await Order.findOne({ buyerId: buyerOid, requestKey: input.requestKey }).lean();
    if (prior) return { ...toOrderDto(prior), idempotentReplay: true };
  }
  try {
    return await inTx(async (session) => {
      const batch = await Batch.findById(oid(input.batchId, "Batch"), null, { session }).lean();
      if (!batch) throw new AppError("VALIDATION_ERROR", "The selected harvest batch does not exist.", [{ path: "batchId", message: "Unknown batch." }]);
      const operator = await User.findById(batch.operatorId, { status: 1, verified: 1, email: 1, farmName: 1 }, { session }).lean();
      const unavailable = (why: string) => invalidState(`This batch cannot accept orders: ${why}.`);
      if (batch.status !== "open") throw unavailable(`it is ${batch.status}`);
      if (!operator || operator.status !== "active" || !operator.verified) throw unavailable("the operator is not currently active");
      if (dhakaDayKey(batch.harvestDate) < dhakaDayKey()) throw unavailable("the harvest date has passed");
      const remaining = round2(batch.totalKg - batch.soldKg);
      if (remaining <= 0) throw unavailable("it is sold out");
      const fail = (msg: string) => new AppError("VALIDATION_ERROR", msg, [{ path: "quantityKg", message: msg }]);
      if (input.quantityKg < batch.minOrderKg) throw fail(`The minimum order for this batch is ${batch.minOrderKg} kg.`);
      if (input.quantityKg > remaining) throw fail(`Only ${remaining} kg is still available.`);
      const stale = await Order.countDocuments({ buyerId: buyerOid, batchId: batch._id, status: { $in: ["pending", "failed"] }, paymentState: "unpaid" }, { session });
      if (stale >= MAX_OPEN_PENDING_PER_BATCH) throw conflict("You already have several unpaid orders for this batch. Pay or cancel them first.");
      // Touch the parent so a concurrent delete of this batch (or of the operator-visible state) conflicts instead of orphaning the order.
      const touched = await Batch.updateOne({ _id: batch._id, status: "open" }, { $currentDate: { updatedAt: true } }, { session });
      if (!touched.matchedCount) throw unavailable("it is no longer open");
      const amount = round2(input.quantityKg * batch.pricePerKg + batch.deliveryCharge);
      if (amount < PAYMENT_MIN_BDT || amount > PAYMENT_MAX_BDT) throw fail(paymentLimitMessage(amount));
      // Snapshots: copied from the batch (which holds the crop/operator snapshots); older batches fall back to the live crop record.
      const cropName = batch.cropName ?? (await Crop.findById(batch.cropId, { name: 1 }, { session }).lean())?.name;
      const [doc] = await Order.create([{
        buyerId: buyerOid, batchId: batch._id, operatorId: batch.operatorId, batchTitle: batch.title,
        cropName, image: batch.image, harvestDate: batch.harvestDate, operatorEmail: batch.operatorEmail ?? operator.email, farmName: batch.farmName ?? operator.farmName,
        buyerName: buyer.name, buyerEmail: buyer.email,
        contactName: input.contactName, contactPhone: input.contactPhone, deliveryAddress: input.deliveryAddress, deliveryDistrict: input.deliveryDistrict,
        quantityKg: input.quantityKg, unitPrice: batch.pricePerKg, deliveryCharge: batch.deliveryCharge, amount, status: "pending", paymentState: "unpaid",
        ...(input.requestKey ? { requestKey: input.requestKey } : {}),
      }], { session });
      return toOrderDto(doc.toObject());
    });
  } catch (e) {
    if ((e as { code?: number }).code === 11000 && input.requestKey) {
      const prior = await Order.findOne({ buyerId: buyerOid, requestKey: input.requestKey }).lean();
      if (prior) return { ...toOrderDto(prior), idempotentReplay: true };
    }
    throw e;
  }
}

async function rows(filter: FilterQuery<OrderDoc>, page: number, perPage: number) {
  const total = await Order.countDocuments(filter);
  const meta = pageOf(page, perPage, total);
  const orders = await Order.find(filter).sort({ createdAt: -1, _id: 1 }).skip((meta.page - 1) * perPage).limit(perPage).lean();
  const batches = await Promise.all([...new Set(orders.map((o) => String(o.batchId)))].map((id) => batchById(oid(id))));
  const bm = new Map(batches.filter(Boolean).map((b) => [b!.id, b!]));
  return { items: orders.map((o) => ({ ...toOrderDto(o), batch: bm.get(String(o.batchId)) ?? null })), ...meta };
}

export async function listMyOrders(buyerId: string, f: { status?: string; page: number; perPage?: number }) {
  const filter: FilterQuery<OrderDoc> = { buyerId: oid(buyerId) };
  if (f.status) filter.status = f.status as OrderDoc["status"];
  return rows(filter, f.page, f.perPage ?? 50);
}

export async function getOrder(actor: AuthUser, id: string) {
  const o = await Order.findById(oid(id, "Order")).lean();
  if (!o) throw notFound("Order");
  const allowed = actor.role === "admin" || String(o.buyerId) === actor.id || (actor.role === "operator" && String(o.operatorId) === actor.id);
  if (!allowed) throw notFound("Order"); // do not reveal that the id exists
  return { ...toOrderDto(o), batch: await batchById(o.batchId) };
}

/**
 * Permitted manual transitions:
 *  buyer    : own pending+unpaid order -> cancelled
 *  operator : own batch's confirmed -> dispatched, dispatched -> delivered
 *  admin    : the operator transitions above, plus cancelling a pending unpaid order
 * Anything touching money (paid/refund) happens only through payment.service or batch cancellation.
 */
export async function changeOrderStatus(actor: AuthUser, id: string, to: "cancelled" | "dispatched" | "delivered") {
  const o = await Order.findById(oid(id, "Order")).lean();
  if (!o) throw notFound("Order");
  const mine = String(o.buyerId) === actor.id;
  const owner = actor.role === "operator" && String(o.operatorId) === actor.id;
  if (!(actor.role === "admin" || mine || owner)) throw notFound("Order");
  let filter: FilterQuery<OrderDoc>;
  if (to === "cancelled") {
    if (!(mine || actor.role === "admin")) throw forbidden("Only the buyer or an administrator can cancel an order.");
    filter = { _id: o._id, status: { $in: ["pending", "failed"] }, paymentState: "unpaid" };
  } else if (to === "dispatched") {
    if (!(owner || actor.role === "admin")) throw forbidden("Only the batch operator can dispatch an order.");
    filter = { _id: o._id, status: "confirmed", paymentState: "paid" };
  } else {
    if (!(owner || actor.role === "admin")) throw forbidden("Only the batch operator can mark an order delivered.");
    filter = { _id: o._id, status: "dispatched", paymentState: "paid" };
  }
  const upd = await Order.findOneAndUpdate(filter, { $set: { status: to } }, { returnDocument: "after" }).lean();
  if (!upd) throw invalidState(`This order cannot move from ${o.status} to ${to}.`);
  return toOrderDto(upd);
}

export async function paymentsForOrder(orderId: string) {
  return Payment.find({ orderId: oid(orderId) }).lean();
}
