import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { AppError } from "../utils/errors";
import { sendError } from "../utils/response";

export const notFound: RequestHandler = (req, res) => {
  sendError(res, 404, "NOT_FOUND", `Route not found: ${req.method} ${req.path}`);
};

/** Centralised error handler. Never leaks stack traces, raw database errors or internal details. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) return sendError(res, err.status, err.code, err.message, err.details);
  if (err instanceof ZodError) {
    return sendError(res, 400, "VALIDATION_ERROR", "Some fields are invalid.", err.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  }
  const name = err?.name as string | undefined;
  if (name === "CastError" || name === "ValidationError") return sendError(res, 400, "VALIDATION_ERROR", "The request contains invalid values.");
  if (err?.code === 11000) return sendError(res, 409, "CONFLICT", "A record with these details already exists.");
  if (err?.type === "entity.parse.failed") return sendError(res, 400, "VALIDATION_ERROR", "Request body is not valid JSON.");
  if (err?.type === "entity.too.large") return sendError(res, 400, "VALIDATION_ERROR", "Request body is too large.");
  if (name === "MongooseServerSelectionError" || name === "MongoServerSelectionError" || name === "MongoNetworkError") {
    return sendError(res, 503, "DEPENDENCY_UNAVAILABLE", "The database is temporarily unavailable.");
  }
  console.error("Unhandled error:", name ?? "unknown"); // name only: never log bodies, URIs or stacks
  return sendError(res, 500, "INTERNAL_ERROR", "Internal server error");
};
