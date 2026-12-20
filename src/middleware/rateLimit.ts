import { rateLimit, type Options } from "express-rate-limit";
import { env } from "../config/env";
import { sendError } from "../utils/response";

/**
 * In-memory limiter. On serverless each instance keeps its own counters, so this is a best-effort brake
 * against abuse, not a global quota (documented in docs/security.md).
 */
const make = (max: number, windowMs: number, over?: Partial<Options>) =>
  rateLimit({
    windowMs,
    limit: max,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: () => !env.rateLimit.enabled,
    handler: (_req, res) => sendError(res, 429, "RATE_LIMITED", "Too many requests. Please slow down and try again shortly."),
    ...over,
  });

const isSessionProbe = (req: { method: string; originalUrl: string }) => req.method === "GET" && /^\/api\/auth\/(get-session|token|jwks)(\?|$)/.test(req.originalUrl);

export const createLimiters = (o: { windowMs: number; authMax: number; apiMax: number; writeMax: number; aiMax?: number } = env.rateLimit) => ({
  // Anonymous assistant requests spend model quota too. Do not trust caller-supplied cookies or bearer strings as quota identities.
  assistant: make(o.aiMax ?? env.rateLimit.aiMax, o.windowMs),
  /** Keyed by the authenticated session cookie/token when present (falls back to the client address), so one operator cannot drain the AI quota. */
  ai: make(o.aiMax ?? env.rateLimit.aiMax, o.windowMs, { keyGenerator: (req) => `ai:${req.headers.authorization ?? req.headers.cookie ?? req.ip ?? "anon"}`.slice(0, 200), validate: { keyGeneratorIpFallback: false } }),
  /** Credential endpoints (sign-in, sign-up, …): strict. Read-only session probes are exempt here and use `session` instead. */
  auth: make(o.authMax, o.windowMs, { skip: (req) => !env.rateLimit.enabled || isSessionProbe(req) }),
  /** get-session / token / jwks are called on every page load by every signed-in browser; they get the general API budget. */
  session: make(o.apiMax, o.windowMs, { skip: (req) => !env.rateLimit.enabled || !isSessionProbe(req) }),
  api: make(o.apiMax, o.windowMs),
  write: make(o.writeMax, o.windowMs, { skip: (req) => !env.rateLimit.enabled || req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" }),
});
