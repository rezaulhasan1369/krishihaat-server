import { Router } from "express";
import { pingDatabase } from "../config/database";
import { env } from "../config/env";
import { sendFailure, sendSuccess } from "../utils/response";

const router = Router();

router.get("/", (_req, res) =>
  sendSuccess(res, { status: "ok", version: env.version, uptimeSeconds: Math.round(process.uptime()) }, "API operational"),
);

router.get("/db", async (_req, res) => {
  const ok = await pingDatabase();
  if (ok) return sendSuccess(res, { database: "connected" }, "Database reachable");
  return sendFailure(res, 503, "Database unavailable");
});

export default router;
