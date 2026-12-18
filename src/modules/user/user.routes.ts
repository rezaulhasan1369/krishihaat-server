import { Router } from "express";
import { authenticate, requireRole } from "../../middleware/auth";
import { userCtl } from "./user.controller";

const r = Router();
const admin = [authenticate, requireRole("admin")];
r.get("/users/me", authenticate, userCtl.me);
r.patch("/users/me", authenticate, userCtl.updateMe);
r.get("/admin/users", ...admin, userCtl.adminList);
r.patch("/admin/users/:id/verify", ...admin, userCtl.verify);
r.patch("/admin/users/:id/status", ...admin, userCtl.status);
r.patch("/admin/users/:id/role", ...admin, userCtl.role);
export default r;
