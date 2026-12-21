import type { Request, RequestHandler } from "express";
import { AppError } from "../utils/errors";
import { sendCreated, sendOk } from "../utils/response";

/** Wraps an async handler returning {status?, data} into the standard success envelope; rejections reach the central error handler. */
export const h = (fn: (req: Request) => Promise<{ status?: number; data: unknown }>): RequestHandler => (req, res, next) => {
  fn(req).then((r) => (r.status === 201 ? sendCreated(res, r.data) : sendOk(res, r.data)), next);
};
export const ok = (data: unknown) => ({ data });
export const created = (data: unknown) => ({ status: 201, data });
/** The authenticated user attached by the auth middleware. */
export const me = (req: Request) => {
  if (!req.user) throw new AppError("UNAUTHENTICATED", "Please log in to continue.");
  return req.user;
};
export const id = (req: Request) => String(req.params.id);
