import { Router } from "express";
import { verifyToken, verifyUser, verifyOperator } from "../../middleware/auth";
import { assistantCtl } from "./ai.controller";

const r = Router();
// Buyers only (Challenge 2): verifyToken -> 401 without a valid session token, verifyUser -> 403 for operators and admins.
// The assistant still only ever sees public marketplace data.
r.post(["/assistant/chat", "/ai/chat"], verifyToken, verifyUser, assistantCtl.chat);
// Operators only (admins are deliberately excluded). Mounted under /api/ai so the dedicated AI rate limiter applies.
r.post("/ai/batch-description", verifyToken, verifyOperator, assistantCtl.describeBatch);
export default r;
