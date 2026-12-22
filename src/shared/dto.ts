/* eslint-disable @typescript-eslint/no-explicit-any -- DTO mappers accept lean/aggregated Mongo documents of several shapes */
import type { Types } from "mongoose";
import { dhakaDayKey } from "../utils/helpers";

type Id = Types.ObjectId | string;
const s = (v: Id) => String(v);
const iso = (d: Date | string | undefined) => (d ? new Date(d).toISOString() : undefined);

/** Shapes match krishihaat-client/src/types/domain.ts so the UI adapter can be swapped without component changes. */
export function toUserDto(u: any) {
  return {
    id: s(u._id), name: u.name, email: u.email, role: u.role, phone: u.phone ?? "", district: u.district ?? "", address: u.address ?? "",
    photo: u.image || undefined, farmName: u.farmName || undefined, verified: u.role === "operator" ? !!u.verified : undefined,
    status: u.status, joinedAt: iso(u.createdAt),
  };
}

export function toCropDto(c: any, inUse: boolean) {
  return { id: s(c._id), name: c.name, category: c.category, image: c.image, season: c.season ?? "", description: c.description ?? "", active: !!c.active, inUse };
}

/** `b` is a batch document joined with `crop` and `operator` (see batchLookup in batch.service). */
export function toBatchDto(b: any) {
  const status = b.status as string;
  const availableKg = Math.max(0, +(b.totalKg - b.soldKg).toFixed(2));
  let displayStatus = status;
  if (status === "open") displayStatus = availableKg <= 0 ? "sold_out" : dhakaDayKey(b.harvestDate) < dhakaDayKey() ? "harvest_closed" : "open";
  return {
    id: s(b._id), title: b.title, cropId: s(b.cropId), cropName: b.crop?.name ?? "", category: b.crop?.category ?? "", image: b.image,
    description: b.description ?? "", district: b.district, harvestDate: iso(b.harvestDate), totalKg: b.totalKg, soldKg: b.soldKg,
    pricePerKg: b.pricePerKg, minOrderKg: b.minOrderKg, deliveryCharge: b.deliveryCharge, status,
    operatorId: s(b.operatorId), operatorName: b.operator?.name ?? "", farmName: b.operator?.farmName ?? "", operatorVerified: !!b.operator?.verified,
    // Public-safe: the operator's district only (never phone, e-mail or address).
    operatorDistrict: b.operator?.district ?? "",
    createdAt: iso(b.createdAt), availableKg, displayStatus,
  };
}

export function toOrderDto(o: any, extra: { buyerName?: string; buyerPhone?: string } = {}) {
  return {
    id: s(o._id), batchId: s(o.batchId), buyerId: s(o.buyerId), buyerName: extra.buyerName ?? o.contactName, buyerPhone: extra.buyerPhone ?? o.contactPhone,
    deliveryDistrict: o.deliveryDistrict, deliveryAddress: o.deliveryAddress, quantityKg: o.quantityKg, unitPrice: o.unitPrice,
    deliveryCharge: o.deliveryCharge, amount: o.amount, status: o.status, paymentState: o.paymentState, batchTitle: o.batchTitle, createdAt: iso(o.createdAt),
    // Snapshots stored on the order (absent only for orders whose parents no longer exist).
    ...(o.cropName ? { cropName: o.cropName } : {}), ...(o.farmName ? { farmName: o.farmName } : {}), ...(o.harvestDate ? { harvestDate: iso(o.harvestDate) } : {}),
    ...(o.image ? { image: o.image } : {}), ...(o.tranId ? { tranId: o.tranId } : {}),
    // Rating & review (buyer's own view): present once written; canReview is true only for a delivered, paid, not-yet-reviewed order.
    ...(o.review?.rating ? { review: { rating: o.review.rating, comment: o.review.comment ?? "", createdAt: iso(o.review.createdAt), updatedAt: iso(o.review.updatedAt) } } : {}),
    canReview: o.status === "delivered" && o.paymentState === "paid" && !o.review?.rating,
  };
}

export function toPaymentDto(p: any, ctx: { buyerName?: string; operatorName?: string; cropName?: string; batchTitle?: string } = {}) {
  return {
    id: s(p._id), transactionId: p.transactionId, orderId: s(p.orderId), buyerName: ctx.buyerName ?? "", operatorName: ctx.operatorName ?? "",
    cropName: p.cropName ?? ctx.cropName ?? "", batchTitle: ctx.batchTitle ?? "", amount: p.amount, currency: p.currency, method: p.method,
    status: p.gatewayStatus, refundStatus: p.refundStatus, paidAt: iso(p.verifiedAt ?? p.createdAt), synthetic: p.source === "synthetic" || !!p.synthetic,
    source: p.source ?? (p.synthetic ? "synthetic" : "sandbox"), allocation: p.allocation ?? "none", reason: p.failureReason ?? undefined, refundRef: p.refundRef ?? undefined, refundEvidence: p.refundEvidence ?? "none", riskLevel: p.riskLevel ?? undefined,
  };
}
