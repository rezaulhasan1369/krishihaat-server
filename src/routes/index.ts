import { Router } from "express";
import { assistantCtl, batchCtl, cropCtl, dashCtl, orderCtl, paymentCtl, uploadCtl, userCtl } from "../controllers";
import { authenticate, optionalAuth, requireRole, requireVerifiedOperator } from "../middleware/auth";
import health from "./health.routes";

const router = Router();
const admin = [authenticate, requireRole("admin")];
const buyer = [authenticate, requireRole("user")];
const operatorOrAdmin = [authenticate, requireVerifiedOperator];

router.use("/health", health);

// Profile & administration of users
router.get("/users/me", authenticate, userCtl.me);
router.patch("/users/me", authenticate, userCtl.updateMe);
router.get("/admin/users", ...admin, userCtl.adminList);
router.patch("/admin/users/:id/verify", ...admin, userCtl.verify);
router.patch("/admin/users/:id/status", ...admin, userCtl.status);
router.patch("/admin/users/:id/role", ...admin, userCtl.role);

// Crops
router.get("/crops", optionalAuth, cropCtl.list);
router.get("/crops/:id", cropCtl.get);
router.post("/crops", ...admin, cropCtl.create);
router.patch("/crops/:id", ...admin, cropCtl.update);
router.delete("/crops/:id", ...admin, cropCtl.remove);

// Harvest batches
router.get("/batches", batchCtl.list);
router.get("/batches/latest", batchCtl.latest);
router.get("/operator/batches", authenticate, requireRole("operator"), batchCtl.mine);
router.get("/admin/batches", ...admin, batchCtl.admin);
router.post("/batches", ...operatorOrAdmin, batchCtl.create);
router.get("/batches/:id", batchCtl.get);
router.patch("/batches/:id", ...operatorOrAdmin, batchCtl.update);
router.patch("/batches/:id/status", ...operatorOrAdmin, batchCtl.status);
router.delete("/batches/:id", ...operatorOrAdmin, batchCtl.remove);
router.get("/batches/:id/orders", authenticate, requireRole("operator", "admin"), batchCtl.orders);

// Orders
router.post("/orders", ...buyer, orderCtl.create);
router.get("/orders/me", ...buyer, orderCtl.mine);
router.get("/orders/:id", authenticate, orderCtl.get);
router.patch("/orders/:id/status", authenticate, orderCtl.status);

// Payments (gateway callbacks are mounted separately in app.ts: public by necessity, verified server-to-server)
router.post("/payments/initiate", ...buyer, paymentCtl.initiate);
router.get("/payments/verify/:transactionId", authenticate, paymentCtl.verify);
router.get("/payments/me", ...buyer, paymentCtl.mine);
router.get("/admin/payments", ...admin, paymentCtl.admin);
router.post("/admin/payments/reconcile-pending", ...admin, paymentCtl.reconcilePending);
router.post("/admin/payments/:id/reconcile-refund", ...admin, paymentCtl.reconcileRefund);
router.post("/admin/payments/:id/risk-decision", ...admin, paymentCtl.decideHeld);
router.get("/payments/:id", authenticate, paymentCtl.get);

// Dashboards
router.get("/dashboard/user", ...buyer, dashCtl.user);
router.get("/dashboard/operator", authenticate, requireRole("operator"), dashCtl.operator);
router.get("/dashboard/admin", ...admin, dashCtl.admin);
router.get("/dashboard/admin/analytics", ...admin, dashCtl.analytics);

router.post("/assistant/chat", optionalAuth, assistantCtl.chat);
router.post("/uploads/image", authenticate, uploadCtl.image);

export default router;
