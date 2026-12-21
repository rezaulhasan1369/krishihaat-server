import { z } from "zod";
import { GATEWAY_STATUSES } from "../../constants";
import { pageQuery } from "../../validators/common";

export const paymentListQuery = z.object({
  status: z.enum(GATEWAY_STATUSES.filter((s) => s !== "INITIATED") as unknown as [string, ...string[]]).optional(),
  q: z.string().max(80).optional(),
  ...pageQuery,
}).strict();
export const refundReconcile = z.object({ mode: z.enum(["record", "verify"]), refundRef: z.string().trim().regex(/^[A-Za-z0-9._-]{4,80}$/, "Enter the gateway refund reference (4-80 letters, digits, . _ -).").optional(), note: z.string().trim().max(300).optional() }).strict();
export const riskDecision = z.object({ decision: z.enum(["release", "refund"]) }).strict();
export const paymentInitiate = z.object({ orderId: z.string().regex(/^[a-f0-9]{24}$/i, "Invalid order id.") }).strict();
