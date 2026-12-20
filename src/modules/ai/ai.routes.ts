import { Router } from "express";
import { verifyToken, optionalToken, verifyOperator } from "../../middleware/auth";
import { assistantCtl } from "./ai.controller";

const r = Router();
// Public: the Harvest Assistant only ever sees public marketplace data. A bearer token is optional.
r.post("/assistant/chat", optionalToken, assistantCtl.chat);
// Operators only (admins are deliberately excluded). Mounted under /api/ai so the dedicated AI rate limiter applies.
r.post("/ai/batch-description", verifyToken, verifyOperator, assistantCtl.describeBatch);
export default r;
