import mongoose, { type PipelineStage, type Types } from "mongoose";
import { BATCH_TRANSITIONS, DEFAULT_PER_PAGE, type BatchStatus } from "../../constants";
import { Batch, Crop, Order, Payment, User } from "../../models";
import type { AuthUser } from "../../middleware/auth";
import { AppError, conflict, forbidden, invalidState, notFound } from "../../utils/errors";
import { dhakaDayKey, escapeRegex, oid, pageOf, round2, startOfDhakaDay } from "../../utils/helpers";
import { toBatchDto, toOrderDto } from "../../shared/dto";
import { inTx } from "../../utils/tx";

/** Joins crop + operator onto batches. Pure database work; no in-memory collection scans. */
export const batchLookup: PipelineStage[] = [
  { $lookup: { from: "crops", localField: "cropId", foreignField: "_id", as: "crop" } },
  { $unwind: "$crop" },
  { $lookup: { from: "users", localField: "operatorId", foreignField: "_id", as: "operator" } },
  { $unwind: "$operator" },
];

export interface ListQuery { q?: string; category?: string; district?: string; sort: "price-asc" | "price-desc" | "date-asc" | "date-desc"; page: number; perPage?: number }

/**
 * Public marketplace listing - executed entirely in MongoDB:
 *  - only status "open" batches of active operators are listed
 *  - price sorts are strictly monotonic over the whole result set (sold-out lots keep their price position and show a Sold Out badge)
 *  - date sorts rank orderable lots (stock left AND harvest day not past) ahead of sold-out/closed lots, so "Soonest" means the soonest UPCOMING harvest
 *  - search is a case-insensitive, regex-escaped match on title, crop, district and farm name
 *  - deterministic ordering (rank, requested key, _id) so pages never overlap or skip
 */
export async function listPublicBatches(q: ListQuery) {
  const perPage = q.perPage ?? DEFAULT_PER_PAGE;
  const today = startOfDhakaDay();
  const base: Record<string, unknown> = { status: "open" };
  if (q.district) base.district = q.district;
  const post: Record<string, unknown>[] = [{ "operator.status": "active" }];
  if (q.category) post.push({ "crop.category": q.category });
  if (q.q?.trim()) {
    const re = { $regex: escapeRegex(q.q.trim()), $options: "i" };
    post.push({ $or: [{ title: re }, { "crop.name": re }, { district: re }, { "operator.farmName": re }] });
  }
  const sortKey: Record<string, 1 | -1> =
    q.sort === "price-asc" ? { pricePerKg: 1 } : q.sort === "price-desc" ? { pricePerKg: -1 } : q.sort === "date-desc" ? { harvestDate: -1 } : { harvestDate: 1 };
  const priceSort = q.sort === "price-asc" || q.sort === "price-desc";
  const head: PipelineStage[] = [{ $match: base }, ...batchLookup, { $match: { $and: post } }];
  const [{ n } = { n: 0 }] = await Batch.aggregate<{ n: number }>([...head, { $count: "n" }]);
  const meta = pageOf(q.page, perPage, n);
  const rows = await Batch.aggregate([
    ...head,
    { $addFields: { rank: priceSort ? 0 : { $cond: [{ $and: [{ $lt: ["$soldKg", "$totalKg"] }, { $gte: ["$harvestDate", today] }] }, 0, 1] } } },
    { $sort: { rank: 1, ...sortKey, _id: 1 } },
    { $skip: (meta.page - 1) * perPage },
    { $limit: perPage },
  ]);
  const items = rows.map(toBatchDto);
  // `batches` and `totalPages` mirror the response shape named in the assignment (Challenge 3); items/pageCount are what the client reads.
  return { items, batches: items, total: meta.total, page: meta.page, pageCount: meta.pageCount, totalPages: meta.pageCount, perPage };
}

export async function latestBatches(limit: number) {
  const rows = await Batch.aggregate([
    { $match: { status: "open", harvestDate: { $gte: startOfDhakaDay() }, $expr: { $lt: ["$soldKg", "$totalKg"] } } },
    ...batchLookup,
    { $match: { "operator.status": "active", "crop.active": true } },
    { $sort: { createdAt: -1, _id: 1 } },
    { $limit: limit },
  ]);
  return rows.map(toBatchDto);
}

async function oneJoined(_id: Types.ObjectId) {
  const [row] = await Batch.aggregate([{ $match: { _id } }, ...batchLookup]);
  return row ? toBatchDto(row) : null;
}

export async function getBatch(id: string) {
  const b = await oneJoined(oid(id, "Batch"));
  if (!b) throw notFound("Batch");
  return b;
}

export async function listOperatorBatches(operatorId: string, f: { q?: string; status?: string; page: number; perPage?: number }) {
  return listJoined({ operatorId: oid(operatorId) }, f, 50);
}
export async function listAdminBatches(f: { q?: string; status?: string; page: number; perPage?: number }) {
  return listJoined({}, f, 50);
}
async function listJoined(base: Record<string, unknown>, f: { q?: string; status?: string; page: number; perPage?: number }, defPer: number) {
  const perPage = f.perPage ?? defPer;
  if (f.status) base.status = f.status;
  const post: Record<string, unknown>[] = [];
  if (f.q?.trim()) { const re = { $regex: escapeRegex(f.q.trim()), $options: "i" }; post.push({ $or: [{ title: re }, { "crop.name": re }, { "operator.name": re }, { "operator.farmName": re }] }); }
  const head: PipelineStage[] = [{ $match: base }, ...batchLookup, ...(post.length ? [{ $match: { $and: post } }] : [])];
  const [{ n } = { n: 0 }] = await Batch.aggregate<{ n: number }>([...head, { $count: "n" }]);
  const meta = pageOf(f.page, perPage, n);
  const rows = await Batch.aggregate([...head, { $sort: { createdAt: -1, _id: 1 } }, { $skip: (meta.page - 1) * perPage }, { $limit: perPage }]);
  return { items: rows.map(toBatchDto), total: meta.total, page: meta.page, pageCount: meta.pageCount, perPage };
}

const harvestDateOf = (d: string) => new Date(`${d}T00:00:00+06:00`);

function assertFutureHarvest(d: string) {
  if (d <= dhakaDayKey()) throw new AppError("VALIDATION_ERROR", "The harvest date must be in the future.", [{ path: "harvestDate", message: "The harvest date must be in the future." }]);
}
function assertMinMax(min: number, total: number) {
  if (min > total) throw new AppError("VALIDATION_ERROR", "Minimum order cannot exceed the total quantity.", [{ path: "minOrderKg", message: "Minimum order cannot exceed the total quantity." }]);
}

export async function createBatch(actor: AuthUser, input: { cropId: string; harvestDate: string; totalKg: number; minOrderKg: number; [k: string]: unknown }) {
  assertFutureHarvest(input.harvestDate);
  assertMinMax(input.minOrderKg, input.totalKg);
  const crop = await Crop.findById(oid(input.cropId, "Crop")).lean();
  if (!crop) throw new AppError("VALIDATION_ERROR", "The selected crop does not exist.", [{ path: "cropId", message: "Unknown crop." }]);
  if (!crop.active) throw new AppError("VALIDATION_ERROR", "The selected crop is inactive.", [{ path: "cropId", message: "Crop is inactive." }]);
  const id = await inTx(async (session) => {
    const c = await Crop.findOneAndUpdate({ _id: oid(input.cropId, "Crop"), active: true }, { $currentDate: { updatedAt: true } }, { session }); // touch: a concurrent crop delete/deactivate conflicts
    if (!c) throw new AppError("VALIDATION_ERROR", "The selected crop is no longer available.", [{ path: "cropId", message: "Crop unavailable." }]);
    const [doc] = await Batch.create([{
      ...input, cropId: crop._id, harvestDate: harvestDateOf(input.harvestDate), operatorId: oid(actor.id), soldKg: 0, availableKg: input.totalKg, status: "open",
      // Snapshots (assignment fields): later edits of the crop or of the operator's profile never rewrite this batch's history.
      cropName: crop.name, category: crop.category, operatorName: actor.name, operatorEmail: actor.email, farmName: actor.doc.farmName,
    }], { session });
    return doc._id;
  });
  return (await oneJoined(id))!;
}

/** Mutations require the owning operator. Read-only access (e.g. listing a batch's orders) may also be granted to administrators via allowAdminRead. */
async function ownedBatch(actor: AuthUser, id: string, allowAdminRead = false) {
  const b = await Batch.findById(oid(id, "Batch")).lean();
  if (!b) throw notFound("Batch");
  // Ownership: an operator can only touch their own batches. A foreign batch id is reported as forbidden, not leaked.
  if (actor.role === "admin" && allowAdminRead) return b;
  if (actor.role !== "operator" || String(b.operatorId) !== actor.id) throw forbidden("You can only manage your own harvest batches.");
  return b;
}

export async function updateBatch(actor: AuthUser, id: string, patch: { harvestDate?: string; totalKg?: number; minOrderKg?: number; cropId?: string; [k: string]: unknown }) {
  const b = await ownedBatch(actor, id);
  if (b.status !== "open") throw invalidState("Only open batches can be edited.");
  const next: Record<string, unknown> = { ...patch };
  if (patch.harvestDate) { assertFutureHarvest(patch.harvestDate); next.harvestDate = harvestDateOf(patch.harvestDate); }
  const total = patch.totalKg ?? b.totalKg;
  if (total < b.soldKg) throw new AppError("VALIDATION_ERROR", `Total quantity cannot be below the ${b.soldKg} kg already sold.`, [{ path: "totalKg", message: "Below sold quantity." }]);
  assertMinMax(patch.minOrderKg ?? b.minOrderKg, total);
  if (patch.cropId && String(patch.cropId) !== String(b.cropId)) {
    if (await Order.exists({ batchId: b._id })) throw conflict("The crop cannot be changed once the batch has orders.");
    const crop = await Crop.findOne({ _id: oid(patch.cropId, "Crop"), active: true }).lean();
    if (!crop) throw new AppError("VALIDATION_ERROR", "The selected crop does not exist or is inactive.", [{ path: "cropId", message: "Unknown crop." }]);
    next.cropId = crop._id;
    next.cropName = crop.name;
    next.category = crop.category;
  }
  // Stored availableKg moves with totalKg. The filter below pins soldKg to the value read here, so a sale that lands in between
  // makes this edit conflict (the operator reloads) instead of leaving availableKg inconsistent with soldKg.
  if (patch.totalKg !== undefined) next.availableKg = round2(total - b.soldKg);
  // Guard in the filter: concurrent sale/cancel cannot be overwritten by this edit.
  const upd = await Batch.findOneAndUpdate({ _id: b._id, status: "open", soldKg: b.soldKg }, { $set: next }, { returnDocument: "after", runValidators: true });
  if (!upd) throw conflict("The batch changed while you were editing it. Please reload and try again.");
  return (await oneJoined(b._id))!;
}

export async function deleteBatch(actor: AuthUser, id: string) {
  const b = await ownedBatch(actor, id);
  if (b.status !== "open" || b.soldKg > 0) throw invalidState("Only open batches with no sold quantity can be deleted.");
  await inTx(async (session) => {
    if (await Order.exists({ batchId: b._id }).session(session)) throw conflict("This batch has orders and cannot be deleted. Cancel it instead.");
    const r = await Batch.deleteOne({ _id: b._id, status: "open", soldKg: 0 }, { session });
    if (!r.deletedCount) throw conflict("The batch changed. Please reload.");
  });
  return { deleted: true };
}

/**
 * open -> dispatched | cancelled, dispatched -> delivered. Orders follow the batch inside one transaction:
 *  dispatched: confirmed orders -> dispatched; delivered: dispatched -> delivered;
 *  cancelled : unpaid pending orders -> cancelled; paid orders -> cancelled + refund_pending (payment refundStatus pending).
 */
export async function changeBatchStatus(actor: AuthUser, id: string, to: BatchStatus) {
  const b = await ownedBatch(actor, id);
  const from = b.status as BatchStatus;
  if (!BATCH_TRANSITIONS[from].includes(to)) throw invalidState(`A ${from} batch cannot move to ${to}.`);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const moved = await Batch.findOneAndUpdate({ _id: b._id, status: from }, { $set: { status: to } }, { session });
      if (!moved) throw conflict("The batch status changed. Please reload.");
      if (to === "dispatched") await Order.updateMany({ batchId: b._id, status: "confirmed" }, { $set: { status: "dispatched" } }, { session });
      if (to === "delivered") await Order.updateMany({ batchId: b._id, status: "dispatched" }, { $set: { status: "delivered" } }, { session });
      if (to === "cancelled") {
        const paid = await Order.find({ batchId: b._id, paymentState: "paid", status: { $in: ["confirmed", "dispatched"] } }, { _id: 1 }, { session }).lean();
        const paidIds = paid.map((o) => o._id);
        await Order.updateMany({ _id: { $in: paidIds } }, { $set: { status: "cancelled", paymentState: "refund_pending" } }, { session });
        await Payment.updateMany({ orderId: { $in: paidIds }, gatewayStatus: "VALID", refundStatus: "none" }, { $set: { refundStatus: "pending" } }, { session });
        await Order.updateMany({ batchId: b._id, status: { $in: ["pending", "failed"] }, paymentState: "unpaid" }, { $set: { status: "cancelled" } }, { session });
      }
    });
  } finally {
    await session.endSession();
  }
  return (await oneJoined(b._id))!;
}

export async function listBatchOrders(actor: AuthUser, id: string) {
  const b = await ownedBatch(actor, id, true);
  const orders = await Order.find({ batchId: b._id }).sort({ createdAt: -1, _id: 1 }).lean();
  const buyers = await User.find({ _id: { $in: orders.map((o) => o.buyerId) } }, { name: 1, phone: 1 }).lean();
  const bm = new Map(buyers.map((u) => [String(u._id), u]));
  return {
    batch: await oneJoined(b._id),
    items: orders.map((o) => ({ ...toOrderDto(o, { buyerName: o.contactName, buyerPhone: o.contactPhone }), buyerAccountName: bm.get(String(o.buyerId))?.name })),
    total: orders.length,
    confirmedKg: round2(orders.filter((o) => o.paymentState === "paid").reduce((a, o) => a + o.quantityKg, 0)),
  };
}
export { oneJoined as batchById };
