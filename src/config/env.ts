import "dotenv/config";

const required = (name: string): string => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
};
const optional = (name: string): string | undefined => process.env[name]?.trim() || undefined;
const list = (name: string): string[] =>
  (process.env[name] ?? "").trim().split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
const int = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/**
 * Centralised, validated configuration. Secret-bearing values are read lazily so that a missing
 * secret degrades the affected feature (and /api/health/db) rather than crashing every request.
 * No value here is ever logged.
 */
export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  isProduction: process.env.NODE_ENV === "production",
  port: int("PORT", 5000),
  dbName: (process.env.MONGODB_DB_NAME ?? "krishihaat_a10").trim(),
  clientOrigins: list("CLIENT_URL"),
  get mongoUri(): string {
    return required("MONGODB_URI");
  },
  get authSecret(): string {
    const s = required("BETTER_AUTH_SECRET");
    if (s.length < 32) throw new Error("BETTER_AUTH_SECRET must be at least 32 characters");
    return s;
  },
  /** Public base URL of THIS API (used for OAuth callbacks and cookie scope). */
  get authUrl(): string {
    return (optional("BETTER_AUTH_URL") ?? `http://localhost:${int("PORT", 5000)}`).replace(/\/$/, "");
  },
  google: {
    get clientId() { return optional("GOOGLE_CLIENT_ID"); },
    get clientSecret() { return optional("GOOGLE_CLIENT_SECRET"); },
    get enabled() { return !!(optional("GOOGLE_CLIENT_ID") && optional("GOOGLE_CLIENT_SECRET")); },
  },
  /** Rate limits (requests per window). Overridable so tests can exercise 429. */
  rateLimit: {
    enabled: process.env.RATE_LIMIT_ENABLED !== "false",
    windowMs: int("RATE_LIMIT_WINDOW_MS", 60_000),
    authMax: int("RATE_LIMIT_AUTH_MAX", 20),
    apiMax: int("RATE_LIMIT_API_MAX", 300),
    writeMax: int("RATE_LIMIT_WRITE_MAX", 60),
  },
  version: "0.3.0",
};
