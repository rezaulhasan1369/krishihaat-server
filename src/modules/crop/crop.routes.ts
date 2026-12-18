import { Router } from "express";
import { authenticate, optionalAuth, requireRole } from "../../middleware/auth";
import { cropCtl } from "./crop.controller";

const r = Router();
const admin = [authenticate, requireRole("admin")];
r.get("/crops", optionalAuth, cropCtl.list);
r.get("/crops/:id", cropCtl.get);
r.post("/crops", ...admin, cropCtl.create);
r.patch("/crops/:id", ...admin, cropCtl.update);
r.delete("/crops/:id", ...admin, cropCtl.remove);
export default r;
