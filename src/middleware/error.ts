import type { ErrorRequestHandler, RequestHandler } from "express";
import { sendFailure } from "../utils/response";

export const notFound: RequestHandler = (req, res) => {
  sendFailure(res, 404, `Route not found: ${req.method} ${req.path}`);
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  const status = typeof err?.status === "number" && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error("Unhandled error:", err instanceof Error ? err.name : "unknown");
  const message = status >= 500 ? "Internal server error" : String(err.message ?? "Request error");
  sendFailure(res, status, message);
};
