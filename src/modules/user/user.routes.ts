import { Router } from "express";
import { verifyToken, verifyAdmin } from "../../middleware/auth";
import { userCtl } from "./user.controller";

const r = Router();
const admin = [verifyToken, verifyAdmin];
r.get("/users/me", verifyToken, userCtl.me);
r.patch("/users/me", verifyToken, userCtl.updateMe);
r.get("/admin/users", ...admin, userCtl.adminList);
r.patch("/admin/users/:id/verify", ...admin, userCtl.verify);
r.patch("/admin/users/:id/status", ...admin, userCtl.status);
r.patch("/admin/users/:id/role", ...admin, userCtl.role);
export default r;
