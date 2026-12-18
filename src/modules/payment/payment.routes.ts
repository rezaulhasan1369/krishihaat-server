import { Router } from "express";
import { authenticate, requireRole } from "../../middleware/auth";
import { paymentCtl } from "./payment.controller";

// Gateway callbacks are mounted separately in app.ts: public by necessity, verified server-to-server.
const r = Router();
const admin = [authenticate, requireRole("admin")];
const buyer = [authenticate, requireRole("user")];
r.post("/payments/initiate", ...buyer, paymentCtl.initiate);
r.get("/payments/verify/:transactionId", authenticate, paymentCtl.verify);
r.get("/payments/me", ...buyer, paymentCtl.mine);
r.get("/admin/payments", ...admin, paymentCtl.admin);
r.post("/admin/payments/reconcile-pending", ...admin, paymentCtl.reconcilePending);
r.post("/admin/payments/:id/reconcile-refund", ...admin, paymentCtl.reconcileRefund);
r.post("/admin/payments/:id/risk-decision", ...admin, paymentCtl.decideHeld);
r.get("/payments/:id", authenticate, paymentCtl.get);
export default r;
