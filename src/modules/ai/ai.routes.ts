import { Router } from "express";
import { verifyToken, verifyUser, verifyOperator } from "../../middleware/auth";
import { assistantCtl } from "./ai.controller";

const r = Router();
// Buyer-only: the Harvest Assistant answers signed-in buyers (verified bearer JWT, role "user").
r.post("/assistant/chat", verifyToken, verifyUser, assistantCtl.chat);
// Operators only (admins are deliberately excluded). Mounted under /api/ai so the dedicated AI rate limiter applies.
r.post("/ai/batch-description", verifyToken, verifyOperator, assistantCtl.describeBatch);
export default r;
