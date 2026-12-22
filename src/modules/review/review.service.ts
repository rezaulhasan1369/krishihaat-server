import type { Types } from "mongoose";
import { Batch, Order } from "../../models";
import type { AuthUser } from "../../middleware/auth";
import { conflict, invalidState, notFound } from "../../utils/errors";
import { oid, pageOf } from "../../utils/helpers";

/** "Rahim Uddin" -> "Rahim U." ; never an e-mail or a full surname. */
export function reviewerLabel(name: string | undefined): string {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "Buyer";
  const first = parts[0].slice(0, 24);
  return parts.length > 1 ? `${first} ${Array.from(parts[parts.length - 1])[0]}.` : first;
}

export const isReviewable = (o: { status?: string; paymentState?: string }) => o.status === "delivered" && o.paymentState === "paid";

export const reviewDto = (r: { rating: number; comment?: string; createdAt: Date; updatedAt: Date }) => ({
  rating: r.rating, comment: r.comment ?? "", createdAt: new Date(r.createdAt).toISOString(), updatedAt: new Date(r.updatedAt).toISOString(),
});

/** One query: average + count of reviews per operator (the farm's rating shown on batch cards). */
export async function farmRatings(operatorIds: Array<Types.ObjectId | string>) {
  const ids = [...new Set(operatorIds.map(String))].map((x) => oid(x));
  const map = new Map<string, { average: number; count: number }>();
  if (!ids.length) return map;
  const rows = await Order.aggregate<{ _id: Types.ObjectId; avg: number; n: number }>([
    { $match: { operatorId: { $in: ids }, "review.rating": { $exists: true } } },
    { $group: { _id: "$operatorId", avg: { $avg: "$review.rating" }, n: { $sum: 1 } } },
  ]);
  for (const r of rows) map.set(String(r._id), { average: Math.round(r.avg * 10) / 10, count: r.n });
  return map;
}

/** Adds `farmRating` ({average,count} or null) to batch DTOs. */
export async function withFarmRatings<T extends { operatorId: string }>(items: T[]): Promise<Array<T & { farmRating: { average: number; count: number } | null }>> {
  const m = await farmRatings(items.map((i) => i.operatorId));
  return items.map((i) => ({ ...i, farmRating: m.get(i.operatorId) ?? null }));
}

export async function createReview(actor: AuthUser, orderId: string, input: { rating: number; comment: string }) {
  const _id = oid(orderId, "Order");
  const now = new Date();
  const doc = await Order.findOneAndUpdate(
    { _id, buyerId: oid(actor.id), status: "delivered", paymentState: "paid", "review.rating": { $exists: false } },
    { $set: { review: { rating: input.rating, comment: input.comment, createdAt: now, updatedAt: now } } },
    { returnDocument: "after" },
  ).lean();
  if (doc) return reviewDto(doc.review!);
  const o = await Order.findOne({ _id, buyerId: oid(actor.id) }).lean();
  if (!o) throw notFound("Order"); // another buyer's order looks identical to a missing one
  if (o.review?.rating) throw conflict("You have already reviewed this order. You can edit or delete your review.");
  throw invalidState("You can review an order only after it has been delivered and paid.");
}

export async function updateReview(actor: AuthUser, orderId: string, input: { rating: number; comment: string }) {
  const doc = await Order.findOneAndUpdate(
    { _id: oid(orderId, "Order"), buyerId: oid(actor.id), "review.rating": { $exists: true } },
    { $set: { "review.rating": input.rating, "review.comment": input.comment, "review.updatedAt": new Date() } },
    { returnDocument: "after" },
  ).lean();
  if (!doc) throw notFound("Review");
  return reviewDto(doc.review!);
}

export async function deleteReview(actor: AuthUser, orderId: string) {
  const r = await Order.updateOne({ _id: oid(orderId, "Order"), buyerId: oid(actor.id), "review.rating": { $exists: true } }, { $unset: { review: "" } });
  if (!r.matchedCount) throw notFound("Review");
  return { deleted: true };
}

/** Public: reviews of one batch (reviewer first name + initial, rating, comment, date). No e-mails, phones or order data. */
export async function listBatchReviews(batchId: string, f: { page: number; perPage: number }) {
  const _id = oid(batchId, "Batch");
  if (!(await Batch.exists({ _id }))) throw notFound("Batch");
  const match = { batchId: _id, "review.rating": { $exists: true } };
  const [sum] = await Order.aggregate<{ avg: number; n: number; d1: number; d2: number; d3: number; d4: number; d5: number }>([
    { $match: match },
    { $group: { _id: null, avg: { $avg: "$review.rating" }, n: { $sum: 1 }, ...Object.fromEntries([1, 2, 3, 4, 5].map((k) => [`d${k}`, { $sum: { $cond: [{ $eq: ["$review.rating", k] }, 1, 0] } }])) } },
  ]);
  const total = sum?.n ?? 0;
  const meta = pageOf(f.page, f.perPage, total);
  const rows = await Order.find(match, { review: 1, buyerName: 1, contactName: 1 }).sort({ "review.createdAt": -1, _id: 1 }).skip((meta.page - 1) * f.perPage).limit(f.perPage).lean();
  return {
    summary: { average: total ? Math.round(sum.avg * 10) / 10 : 0, count: total, distribution: { 1: sum?.d1 ?? 0, 2: sum?.d2 ?? 0, 3: sum?.d3 ?? 0, 4: sum?.d4 ?? 0, 5: sum?.d5 ?? 0 } },
    items: rows.map((o) => ({ ...reviewDto(o.review!), reviewer: reviewerLabel(o.buyerName ?? o.contactName) })),
    total: meta.total, page: meta.page, pageCount: meta.pageCount, perPage: f.perPage,
  };
}
