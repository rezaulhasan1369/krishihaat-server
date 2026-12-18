import { Router } from "express";
import { authenticate, requireRole } from "../../middleware/auth";
import { dashCtl } from "./analytics.controller";

const r = Router();
const admin = [authenticate, requireRole("admin")];
r.get("/dashboard/user", authenticate, requireRole("user"), dashCtl.user);
r.get("/dashboard/operator", authenticate, requireRole("operator"), dashCtl.operator);
r.get("/dashboard/admin", ...admin, dashCtl.admin);
r.get("/dashboard/admin/analytics", ...admin, dashCtl.analytics);
export default r;
