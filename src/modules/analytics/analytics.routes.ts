import { Router } from "express";
import { verifyToken, requireRole, verifyAdmin, verifyUser } from "../../middleware/auth";
import { dashCtl } from "./analytics.controller";

const r = Router();
const admin = [verifyToken, verifyAdmin];
r.get("/dashboard/user", verifyToken, verifyUser, dashCtl.user);
r.get(["/dashboard/operator", "/operator/stats"], verifyToken, requireRole("operator"), dashCtl.operator);
r.get(["/dashboard/admin", "/admin/stats"], ...admin, dashCtl.admin);
r.get("/dashboard/admin/analytics", ...admin, dashCtl.analytics);
export default r;
