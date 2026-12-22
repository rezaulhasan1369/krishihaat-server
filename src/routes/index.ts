import { Router } from "express";
import ai from "../modules/ai/ai.routes";
import analytics from "../modules/analytics/analytics.routes";
import batch from "../modules/batch/batch.routes";
import crop from "../modules/crop/crop.routes";
import invoice from "../modules/invoice/invoice.routes";
import order from "../modules/order/order.routes";
import payment from "../modules/payment/payment.routes";
import review from "../modules/review/review.routes";
import upload from "../modules/upload/upload.routes";
import user from "../modules/user/user.routes";
import health from "./health.routes";

/** Composes the feature modules. Route order matters only inside a module (e.g. /batches/latest before /batches/:id). */
const router = Router();
router.use("/health", health);
router.use(user);
router.use(crop);
router.use(batch);
router.use(order);
router.use(review);
router.use(invoice);
router.use(payment);
router.use(analytics);
router.use(ai);
router.use(upload);
export default router;
