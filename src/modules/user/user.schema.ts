import { z } from "zod";
import { ROLES } from "../../constants";
import { district, imageRef, optText, pageQuery, phone, text } from "../../validators/common";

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
