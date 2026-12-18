import { Router } from "express";
import { authenticate, optionalAuth, requireVerifiedOperator } from "../../middleware/auth";
import { assistantCtl } from "./ai.controller";

const r = Router();
r.post("/assistant/chat", optionalAuth, assistantCtl.chat);
// Operators only (admins are deliberately excluded). Mounted under /api/ai so the dedicated AI rate limiter applies.
r.post("/ai/batch-description", authenticate, requireVerifiedOperator, assistantCtl.describeBatch);
export default r;
