import { DEMO_REVENUE, VERIFIED_REVENUE } from "../../constants";
import { Batch, Order, Payment, User } from "../../models";
import { oid, round2 } from "../../utils/helpers";
import { listAdminBatches, listOperatorBatches } from "../batch/batch.service";
import { listMyOrders } from "../order/order.service";
import { listMyPayments } from "../payment/payment.service";

/**
 * Business definitions (documented in docs/dashboard-aggregation.md):
 *  - Verified revenue = SUM(payments.amount) where gatewayStatus = VALID, allocation = allocated, refundStatus = none and source != synthetic
 *    (SSLCommerz sandbox/live captures only). Seeded demonstration rows are reported separately as demoRevenue and never counted as verified.
 *    FAILED, CANCELLED, INITIATED, duplicate/unallocated captures and refund pending/refunded payments are excluded.
 *  - Kilograms bought/sold = SUM(orders.quantityKg) where paymentState = paid (status confirmed/dispatched/delivered).
 *  - Active order = status confirmed | dispatched (original specification: "Active Orders (confirmed + dispatched)"; pending orders are NOT active).
 */
export const ACTIVE_ORDER_STATUSES = ["confirmed", "dispatched"] as const;
const REVENUE = VERIFIED_REVENUE;
const SOLD = { paymentState: "paid", status: { $in: ["confirmed", "dispatched", "delivered"] } } as const;
const sum = async (model: typeof Order | typeof Payment, match: Record<string, unknown>, field: string) => {
  const [r] = await (model as typeof Order).aggregate([{ $match: match }, { $group: { _id: null, t: { $sum: `$${field}` } } }]);
  return round2(r?.t ?? 0);
};

export async function buyerDashboard(buyerId: string) {
  const buyer = oid(buyerId);
  const [totalOrders, activeOrders, totalKg, totalSpent, recentOrders, recentPayments, demoSpent] = await Promise.all([
    Order.countDocuments({ buyerId: buyer }),
    Order.countDocuments({ buyerId: buyer, status: { $in: [...ACTIVE_ORDER_STATUSES] } }),
    sum(Order, { buyerId: buyer, ...SOLD }, "quantityKg"),
    sum(Payment, { buyerId: buyer, ...REVENUE }, "amount"),
    listMyOrders(buyerId, { page: 1, perPage: 5 }),
    listMyPayments(buyerId, { page: 1, perPage: 5 }),
    sum(Payment, { buyerId: buyer, ...DEMO_REVENUE }, "amount"),
  ]);
  return { stats: { totalOrders, activeOrders, totalKg, totalSpent, demoSpent }, recentOrders: recentOrders.items, recentPayments: recentPayments.items };
}

export async function operatorDashboard(operatorId: string) {
  const op = oid(operatorId);
  const [totalBatches, openBatches, kgSold, revenue, pendingOrders, recent, recentOrders, demoRevenue] = await Promise.all([
    Batch.countDocuments({ operatorId: op }),
    Batch.countDocuments({ operatorId: op, status: "open" }),
    sum(Order, { operatorId: op, ...SOLD }, "quantityKg"),
    sum(Payment, { operatorId: op, ...REVENUE }, "amount"),
    Order.countDocuments({ operatorId: op, status: "pending" }),
    listOperatorBatches(operatorId, { page: 1, perPage: 5 }),
    Order.find({ operatorId: op }).sort({ createdAt: -1, _id: 1 }).limit(5).lean(),
    sum(Payment, { operatorId: op, ...DEMO_REVENUE }, "amount"),
  ]);
  return {
    stats: { totalBatches, openBatches, kgSold, revenue, pendingOrders, demoRevenue },
    recentBatches: recent.items,
    recentOrders: recentOrders.map((o) => ({ id: String(o._id), batchId: String(o.batchId), batchTitle: o.batchTitle, buyerName: o.contactName, quantityKg: o.quantityKg, amount: o.amount, status: o.status, paymentState: o.paymentState, createdAt: o.createdAt.toISOString() })),
  };
}

export async function adminDashboard() {
  const [totalUsers, totalOperators, pendingVerification, totalBuyers, totalBatches, totalOrders, validRevenue, demoRevenue, needsReconciliation] = await Promise.all([
    User.countDocuments({}),
    User.countDocuments({ role: "operator" }),
    User.countDocuments({ role: "operator", verified: false, status: "active" }),
    User.countDocuments({ role: "user" }),
    Batch.countDocuments({}),
    Order.countDocuments({}),
    sum(Payment, REVENUE, "amount"),
    sum(Payment, DEMO_REVENUE, "amount"),
    Payment.countDocuments({ refundStatus: { $in: ["pending", "recorded"] }, source: { $ne: "synthetic" } }),
  ]);
  const recent = await listAdminBatches({ page: 1, perPage: 5 });
  return { stats: { totalUsers, totalBuyers, totalOperators, pendingVerification, totalBatches, totalOrders, validRevenue, demoRevenue, needsReconciliation }, recentBatches: recent.items };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export async function adminAnalytics(months: number) {
  const revenueByCategory = await Payment.aggregate<{ category: string; revenue: number; demoRevenue: number }>([
    { $match: { gatewayStatus: "VALID", allocation: "allocated", refundStatus: "none" } },
    { $lookup: { from: "batches", localField: "batchId", foreignField: "_id", as: "b" } }, { $unwind: "$b" },
    { $lookup: { from: "crops", localField: "b.cropId", foreignField: "_id", as: "c" } }, { $unwind: "$c" },
    { $group: { _id: "$c.category", revenue: { $sum: { $cond: [{ $eq: ["$source", "synthetic"] }, 0, "$amount"] } }, demoRevenue: { $sum: { $cond: [{ $eq: ["$source", "synthetic"] }, "$amount", 0] } } } },
    { $project: { _id: 0, category: "$_id", revenue: { $round: ["$revenue", 2] }, demoRevenue: { $round: ["$demoRevenue", 2] } } },
    { $sort: { demoRevenue: -1, revenue: -1, category: 1 } },
  ]);
  // Month buckets in Asia/Dhaka, oldest -> newest, zero-filled so the chart axis is continuous.
  const now = new Date();
  const keyOf = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, "0")}`;
  const dh = new Date(now.getTime() + 6 * 3600_000);
  const slots: { key: string; month: string; start: Date }[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(dh.getUTCFullYear(), dh.getUTCMonth() - i, 1));
    slots.push({ key: keyOf(d.getUTCFullYear(), d.getUTCMonth()), month: MONTHS[d.getUTCMonth()], start: new Date(`${keyOf(d.getUTCFullYear(), d.getUTCMonth())}-01T00:00:00+06:00`) });
  }
  const grouped = await Order.aggregate<{ _id: string; orders: number }>([
    { $match: { createdAt: { $gte: slots[0].start } } },
    { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: "Asia/Dhaka" } }, orders: { $sum: 1 } } },
  ]);
  const gm = new Map(grouped.map((g) => [g._id, g.orders]));
  const ordersOverTime = slots.map((s) => ({ key: s.key, month: s.month, orders: gm.get(s.key) ?? 0 }));
  return { revenueByCategory, ordersOverTime };
}
