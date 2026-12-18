export type ErrorCode =
  | "VALIDATION_ERROR" | "UNAUTHENTICATED" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT"
  | "RATE_LIMITED" | "INTERNAL_ERROR" | "DEPENDENCY_UNAVAILABLE" | "ACCOUNT_SUSPENDED"
  | "OPERATOR_NOT_VERIFIED" | "INVALID_STATE" | "PAYMENT_GATEWAY_UNAVAILABLE" | "PAYMENT_GATEWAY_ERROR" | "AI_UNAVAILABLE" | "AI_QUOTA" | "UPLOAD_UNAVAILABLE";

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400, UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409,
  RATE_LIMITED: 429, INTERNAL_ERROR: 500, DEPENDENCY_UNAVAILABLE: 503, ACCOUNT_SUSPENDED: 403,
  OPERATOR_NOT_VERIFIED: 403, INVALID_STATE: 409, PAYMENT_GATEWAY_UNAVAILABLE: 503, PAYMENT_GATEWAY_ERROR: 502, AI_UNAVAILABLE: 503, AI_QUOTA: 503, UPLOAD_UNAVAILABLE: 503,
};

export class AppError extends Error {
  readonly status: number;
  constructor(readonly code: ErrorCode, message: string, readonly details?: unknown) {
    super(message);
    this.status = STATUS[code];
  }
}
export const notFound = (what = "Resource") => new AppError("NOT_FOUND", `${what} not found`);
export const forbidden = (msg = "You do not have permission to do that") => new AppError("FORBIDDEN", msg);
export const conflict = (msg: string) => new AppError("CONFLICT", msg);
export const invalidState = (msg: string) => new AppError("INVALID_STATE", msg);
