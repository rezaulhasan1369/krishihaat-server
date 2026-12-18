import type { RequestHandler } from "express";
import { env } from "../config/env";
import { forbidden } from "../utils/errors";

/**
 * Cookie-authenticated browsers must send state-changing requests from an allow-listed origin.
 * (Production cookies are SameSite=None for the cross-site frontend, so this is the CSRF control.)
 * Requests authenticated by Authorization header, and non-browser clients without an Origin, are unaffected.
 */
export const originGuard: RequestHandler = (req, _res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin && req.headers.cookie && !req.headers.authorization && !env.clientOrigins.includes(origin)) {
    return next(forbidden("Cross-origin request blocked."));
  }
  next();
};
