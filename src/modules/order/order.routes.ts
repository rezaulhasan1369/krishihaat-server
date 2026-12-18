import { Router } from "express";
import { authenticate, requireRole } from "../../middleware/auth";
import { orderCtl } from "./order.controller";

const r = Router();
const buyer = [authenticate, requireRole("user")];
r.post("/orders", ...buyer, orderCtl.create);
r.get("/orders/me", ...buyer, orderCtl.mine);
r.get("/orders/:id", authenticate, orderCtl.get);
r.patch("/orders/:id/status", authenticate, orderCtl.status);
export default r;
