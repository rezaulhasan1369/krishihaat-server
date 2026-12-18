import { Router } from "express";
import { authenticate, requireRole, requireVerifiedOperator } from "../../middleware/auth";
import { batchCtl } from "./batch.controller";

const r = Router();
const admin = [authenticate, requireRole("admin")];
const operatorOrAdmin = [authenticate, requireVerifiedOperator];
r.get("/batches", batchCtl.list);
r.get("/batches/latest", batchCtl.latest);
r.get("/operator/batches", authenticate, requireRole("operator"), batchCtl.mine);
r.get("/admin/batches", ...admin, batchCtl.admin);
r.post("/batches", ...operatorOrAdmin, batchCtl.create);
r.get("/batches/:id", batchCtl.get);
r.patch("/batches/:id", ...operatorOrAdmin, batchCtl.update);
r.patch("/batches/:id/status", ...operatorOrAdmin, batchCtl.status);
r.delete("/batches/:id", ...operatorOrAdmin, batchCtl.remove);
r.get("/batches/:id/orders", authenticate, requireRole("operator", "admin"), batchCtl.orders);
export default r;
