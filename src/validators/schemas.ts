import { z } from "zod";
import { BATCH_STATUSES, CROP_CATEGORIES, GATEWAY_STATUSES, ORDER_STATUSES, ROLES } from "../constants";
import { category, district, imageRef, money, num, optText, pageQuery, phone, qty, text } from "./common";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.").refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00+06:00`)), "Invalid date.");
const sortOf = <const T extends readonly [string, ...string[]]>(v: T) => z.enum(v);

export const batchListQuery = z.object({
  q: z.string().max(80).optional(),
  category: z.enum(CROP_CATEGORIES).optional(),
  district: z.string().max(40).optional(),
  sort: sortOf(["price-asc", "price-desc", "date-asc", "date-desc"]).default("date-asc"),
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
  totalKg: qty,
  pricePerKg: money(0.01),
  minOrderKg: qty,
  deliveryCharge: money(0, 100000),
};
// Create applies defaults; update is built from the default-free shape so an omitted field is never silently reset.
export const batchCreate = z.object({ ...batchShape, description: optText(1500).default("") }).strict();
export const batchUpdate = z.object(batchShape).partial().strict().refine((o) => Object.keys(o).length > 0, "Provide at least one field to update.");
export const batchStatusBody = z.object({ status: z.enum(["dispatched", "delivered", "cancelled"]) }).strict();

const cropShape = { name: text(2, 80), category, image: imageRef, season: optText(60), description: optText(600), active: z.boolean() };
export const cropCreate = z.object({ ...cropShape, season: optText(60).default(""), description: optText(600).default(""), active: z.boolean().default(true) }).strict();
export const cropUpdate = z.object(cropShape).partial().strict().refine((o) => Object.keys(o).length > 0, "Provide at least one field to update.");
export const cropListQuery = z.object({
  category: z.enum(CROP_CATEGORIES).optional(),
  active: z.enum(["true", "false"]).optional(),
  q: z.string().max(80).optional(),
}).strict();

export const profileUpdate = z.object({
  name: text(2, 80).optional(),
  phone: phone.optional(),
  address: optText(250).optional(),
  district: district.optional(),
  image: imageRef.optional(),
  farmName: text(2, 100).optional(),
}).strict().refine((o) => Object.keys(o).length > 0, "Provide at least one field to update.");

export const adminUserQuery = z.object({
  q: z.string().max(80).optional(),
  role: z.enum(ROLES).optional(),
  verified: z.enum(["true", "false"]).optional(),
  ...pageQuery,
}).strict();
export const verifyBody = z.object({ verified: z.boolean() }).strict();
export const userStatusBody = z.object({ status: z.enum(["active", "suspended"]) }).strict();
export const userRoleBody = z.object({ role: z.enum(ROLES) }).strict();

export const orderCreate = z.object({
  batchId: z.string(),
  quantityKg: qty,
  deliveryAddress: text(5, 250),
  deliveryDistrict: district,
  contactName: text(2, 80),
  contactPhone: phone,
  requestKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
}).strict(); // NOTE: no price / amount / status fields exist - the server computes them.
export const orderListQuery = z.object({ status: z.enum(ORDER_STATUSES).optional(), ...pageQuery }).strict();
export const orderStatusBody = z.object({ status: z.enum(["cancelled", "dispatched", "delivered"]) }).strict();

export const paymentListQuery = z.object({
  status: z.enum(GATEWAY_STATUSES.filter((s) => s !== "INITIATED") as unknown as [string, ...string[]]).optional(),
  q: z.string().max(80).optional(),
  ...pageQuery,
}).strict();

export const analyticsQuery = z.object({ months: num(z.number().int().min(1).max(24)).default(6) }).strict();

export const refundReconcile = z.object({ mode: z.enum(["record", "verify"]), refundRef: z.string().trim().regex(/^[A-Za-z0-9._-]{4,80}$/, "Enter the gateway refund reference (4-80 letters, digits, . _ -).").optional(), note: z.string().trim().max(300).optional() }).strict();
export const riskDecision = z.object({ decision: z.enum(["release", "refund"]) }).strict();
export const paymentInitiate = z.object({ orderId: z.string().regex(/^[a-f0-9]{24}$/i, "Invalid order id.") }).strict();
export const assistantChat = z.object({
  message: z.string().trim().min(1, "Please type a question.").max(500),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(1400) })).max(12).optional(),
}).strict();
export const uploadQuery = z.object({ kind: z.enum(["batch", "crop", "profile"]) });
