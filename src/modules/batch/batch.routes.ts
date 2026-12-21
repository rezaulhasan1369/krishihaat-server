import { Router } from "express";
import { verifyToken, requireRole, verifyOperator, verifyAdmin } from "../../middleware/auth";
import { batchCtl } from "./batch.controller";

const r = Router();
const admin = [verifyToken, verifyAdmin];
const operatorOnly = [verifyToken, verifyOperator];
r.get("/batches", batchCtl.list);
r.get("/batches/latest", batchCtl.latest);
r.get("/operator/batches", verifyToken, requireRole("operator"), batchCtl.mine);
r.get("/admin/batches", ...admin, batchCtl.admin);
r.post("/batches", ...operatorOnly, batchCtl.create);
r.get("/batches/:id", batchCtl.get);
r.patch("/batches/:id", ...operatorOnly, batchCtl.update);
r.patch("/batches/:id/status", ...operatorOnly, batchCtl.status);
r.delete("/batches/:id", ...operatorOnly, batchCtl.remove);
r.get("/batches/:id/orders", verifyToken, requireRole("operator", "admin"), batchCtl.orders);
export default r;
