import { Router } from "express";
import health from "./health.routes";

const router = Router();
router.use("/health", health);
// Future feature modules (auth, user, crop, batch, order, payment, ai, analytics) mount here.

export default router;
