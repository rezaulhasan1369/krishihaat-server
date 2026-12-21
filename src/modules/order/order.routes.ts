import { Router } from "express";
import { verifyToken, verifyUser } from "../../middleware/auth";
import { orderCtl } from "./order.controller";

const r = Router();
const buyer = [verifyToken, verifyUser];
r.post("/orders", ...buyer, orderCtl.create);
r.get(["/orders/me", "/orders/my"], ...buyer, orderCtl.mine);
r.get("/orders/:id", verifyToken, orderCtl.get);
r.patch("/orders/:id/status", verifyToken, orderCtl.status);
export default r;
