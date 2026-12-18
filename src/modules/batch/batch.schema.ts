import { z } from "zod";
import { BATCH_STATUSES, CROP_CATEGORIES } from "../../constants";
import { district, imageRef, money, num, optText, pageQuery, text, wholeKg } from "../../validators/common";

export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00+06:00`)), "Invalid date.");

export const batchListQuery = z.object({
  q: z.string().max(80).optional(),
  category: z.enum(CROP_CATEGORIES).optional(),
  district: z.string().max(40).optional(),
  sort: z.enum(["price-asc", "price-desc", "date-asc", "date-desc"]).default("date-asc"),
  ...pageQuery,
}).strict();

export const latestQuery = z.object({ limit: num(z.number().int().min(1).max(24)).default(6) }).strict();

export const adminBatchQuery = z.object({
  q: z.string().max(80).optional(),
  status: z.enum(BATCH_STATUSES).optional(),
  ...pageQuery,
}).strict();

const batchShape = {
  title: text(3, 120),
  cropId: z.string(),
  description: optText(1500),
  harvestDate: dateStr,
  district,
  image: imageRef,
  totalKg: wholeKg,
  pricePerKg: money(0.01),
  minOrderKg: wholeKg,
  deliveryCharge: money(0, 100000),
};
// Create applies defaults; update is built from the default-free shape so an omitted field is never silently reset.
export const batchCreate = z.object({ ...batchShape, description: optText(1500).default("") }).strict();
export const batchUpdate = z.object(batchShape).partial().strict().refine((o) => Object.keys(o).length > 0, "Provide at least one field to update.");
export const batchStatusBody = z.object({ status: z.enum(["dispatched", "delivered", "cancelled"]) }).strict();
