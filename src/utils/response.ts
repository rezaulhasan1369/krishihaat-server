import type { Response } from "express";
import type { ErrorCode } from "./errors";

/** Success envelope. `message` is kept for the CP-01 health contract; new routes use sendOk/sendCreated. */
export function sendSuccess<T>(res: Response, data: T, message = "OK", status = 200) {
  return res.status(status).json({ success: true, message, data });
}
/** Legacy failure envelope - ONLY for the CP-01 health endpoints whose contract must not change. */
export function sendFailure(res: Response, status: number, message: string) {
  return res.status(status).json({ success: false, message });
}
export const sendOk = <T>(res: Response, data: T) => res.status(200).json({ success: true, data });
export const sendCreated = <T>(res: Response, data: T) => res.status(201).json({ success: true, data });
export function sendError(res: Response, status: number, code: ErrorCode, message: string, details?: unknown) {
  return res.status(status).json({ success: false, error: { code, message, ...(details ? { details } : {}) } });
}
