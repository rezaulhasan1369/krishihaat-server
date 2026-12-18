import { connectDatabase } from "../src/config/database";
import { Batch, Crop, Order, Payment, User } from "../src/models";
(async () => {
  await connectDatabase();
  const g = async (m: any, f: string, match: object = { isDemo: true }) => Object.fromEntries((await m.aggregate([{ $match: match }, { $group: { _id: "$" + f, n: { $sum: 1 } } }, { $sort: { _id: 1 } }])).map((r: any) => [String(r._id), r.n]));
  const out = {
    users: { total: await User.countDocuments({ isDemo: true }), byRole: await g(User, "role"), operatorsVerified: await g(User, "verified", { isDemo: true, role: "operator" }) },
    crops: { total: await Crop.countDocuments({ isDemo: true }), byCategory: await g(Crop, "category"), byActive: await g(Crop, "active") },
    batches: { total: await Batch.countDocuments({ isDemo: true }), byStatus: await g(Batch, "status"), districts: Object.keys(await g(Batch, "district")).length },
    orders: { total: await Order.countDocuments({ isDemo: true }), byStatus: await g(Order, "status"), byPaymentState: await g(Order, "paymentState") },
    payments: { total: await Payment.countDocuments({ isDemo: true }), byGateway: await g(Payment, "gatewayStatus"), byRefund: await g(Payment, "refundStatus"), synthetic: await Payment.countDocuments({ synthetic: true }), nonDemo: await Payment.countDocuments({ isDemo: { $ne: true } }) },
    nonDemoUsers: await User.countDocuments({ isDemo: { $ne: true } }),
  };
  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
})();
