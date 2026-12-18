import { Router } from "express";
import { optionalAuth } from "../../middleware/auth";
import { assistantCtl } from "./ai.controller";

const r = Router();
r.post("/assistant/chat", optionalAuth, assistantCtl.chat);
export default r;
