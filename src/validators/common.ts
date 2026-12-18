import { z } from "zod";
import { env } from "../config/env";
import { CROP_CATEGORIES, DISTRICTS, MAX_PER_PAGE } from "../constants";
import { AppError } from "../utils/errors";

/** Parse + validate; unknown keys are rejected by .strict() schemas (mass-assignment protection). */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw new AppError("VALIDATION_ERROR", "Some fields are invalid.", r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  return r.data;
}

// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, "").trim();
export const text = (min: number, max: number) => z.string().transform(clean).pipe(z.string().min(min).max(max));
export const optText = (max: number) => z.string().transform(clean).pipe(z.string().max(max));
export const district = z.enum(DISTRICTS as unknown as [string, ...string[]]);
export const category = z.enum(CROP_CATEGORIES);
export const phone = z.string().transform(clean).pipe(z.string().regex(/^(\+?88)?01[3-9][\d-]{8,10}$/, "Enter a valid Bangladeshi mobile number."));
/**
 * Images are either bundled (/images/...) or hosted by our controlled upload provider (https on ibb.co).
 * Arbitrary third-party URLs are rejected (hotlinking/tracking pixels; the frontend only renders these hosts).
 * A loopback http URL is accepted ONLY while the local mock image host seam (IMGBB_API_BASE) is active outside production.
 */
const mockImageHost = (v: string) => !!env.imgbb.baseOverride && /^http:\/\/127\.0\.0\.1:\d+\/[\w./-]+$/.test(v);
export const imageRef = z.string().transform(clean).pipe(z.string().max(500).refine((v) => /^https:\/\/([a-z0-9-]+\.)*ibb\.co\/[\w./~%-]+$/i.test(v) || /^\/images\/[\w./-]+$/.test(v) || mockImageHost(v), "Image must be an uploaded image (ibb.co) or an /images path."));
/** Whole kilograms only (orders and batch quantities): fractional kilograms are rejected. */
export const wholeKg = z.number().finite().int("Quantity must be a whole number of kilograms.").positive().max(1_000_000);
export const money = (min: number, max = 10_000_000) => z.number().finite().min(min).max(max);
export const num = (s: z.ZodNumber) => z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : v), s);
export const pageQuery = {
  page: num(z.number().int().min(1).max(100000)).default(1),
  perPage: num(z.number().int().min(1).max(MAX_PER_PAGE)).optional(),
};
