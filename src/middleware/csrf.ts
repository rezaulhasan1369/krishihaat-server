import type { RequestHandler } from "express";
import { env } from "../config/env";
import { forbidden } from "../utils/errors";

/**
 * CSRF control for the cookie session (production cookies may be SameSite=None, so SameSite alone is not relied on).
 *
 * A state-changing request that carries the session COOKIE must come from an allow-listed origin. Supplying an Authorization header
 * does NOT exempt it: that header is unverified at this point, so an attacker-controlled page could add a junk one. The only requests
 * waived are those with no cookie at all (pure bearer-token API clients and server-to-server callers), because without ambient
 * credentials there is nothing for a forged cross-site request to ride on.
 *
 * Browsers always send Origin on cross-site POST/PATCH/DELETE. If Origin is missing but the browser declares Sec-Fetch-Site: cross-site
 * (or an Origin of "null"), the request is refused as well.
 */
export const originGuard: RequestHandler = (req, _res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  // Login/sign-up create ambient credentials, so enforce their origin even before a session cookie exists.
  if (!req.headers.cookie && !req.originalUrl.startsWith("/api/auth/")) return next();
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (!env.clientOrigins.includes(origin)) return next(forbidden("Cross-origin request blocked."));
  } else if (req.headers["sec-fetch-site"] === "cross-site") {
    return next(forbidden("Cross-origin request blocked."));
  }
  next();
};
