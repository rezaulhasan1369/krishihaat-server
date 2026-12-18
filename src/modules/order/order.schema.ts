import { z } from "zod";
import { ORDER_STATUSES } from "../../constants";
import { district, pageQuery, phone, text, wholeKg } from "../../validators/common";

export const orderCreate = z.object({
  batchId: z.string(),
  quantityKg: wholeKg,
  deliveryAddress: text(5, 250),
  deliveryDistrict: district,
  contactName: text(2, 80),
  contactPhone: phone,
  requestKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
}).strict(); // NOTE: no price / amount / status fields exist - the server computes them.
export const orderListQuery = z.object({ status: z.enum(ORDER_STATUSES).optional(), ...pageQuery }).strict();
export const orderStatusBody = z.object({ status: z.enum(["cancelled", "dispatched", "delivered"]) }).strict();
