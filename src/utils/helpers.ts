import { Types } from "mongoose";
import { AppError, notFound } from "./errors";

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const isId = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{24}$/i.test(v);

/** Never lets a malformed identifier reach MongoDB: invalid -> 404 (not a CastError / 500). */
export function oid(v: unknown, what = "Resource"): Types.ObjectId {
  if (!isId(v)) throw notFound(what);
  return new Types.ObjectId(v);
}

const dhakaFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" });
/** YYYY-MM-DD in Asia/Dhaka (UTC+6, no DST). */
export const dhakaDayKey = (d: Date | string | number = new Date()) => dhakaFmt.format(new Date(d));
export const startOfDhakaDay = (key = dhakaDayKey()) => new Date(`${key}T00:00:00+06:00`);

export function pageOf(page: number, perPage: number, total: number) {
  const pageCount = Math.max(1, Math.ceil(total / perPage));
  return { page: Math.min(Math.max(1, page), pageCount), pageCount, perPage, total };
}
export const must = <T>(v: T | null | undefined, what: string): T => {
  if (v == null) throw notFound(what);
  return v;
};
export { AppError };
