import { Router } from "express";
import { verifyToken, verifyUser } from "../../middleware/auth";
import { reviewCtl } from "./review.controller";

const r = Router();
const buyer = [verifyToken, verifyUser];
// Buyers only (verifyToken -> 401, verifyUser -> 403); ownership and delivered+paid eligibility are enforced in the service.
r.post("/orders/:id/review", ...buyer, reviewCtl.create);
r.put("/orders/:id/review", ...buyer, reviewCtl.update);
r.delete("/orders/:id/review", ...buyer, reviewCtl.remove);
// Public
r.get("/batches/:id/reviews", reviewCtl.list);
export default r;
