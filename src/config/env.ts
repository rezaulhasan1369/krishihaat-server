import "dotenv/config";

const required = (name: string): string => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
};
const optional = (name: string): string | undefined => process.env[name]?.trim() || undefined;
const list = (name: string): string[] =>
  (process.env[name] ?? "").trim().split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
const trimSlash = (v: string | undefined) => (v ? v.replace(/\/+$/, "") : v);
const loopbackOverride = (name: string): string | undefined => {
  const v = optional(name);
  return v && process.env.NODE_ENV !== "production" && /^http:\/\/(127\.0\.0\.1|localhost)(:[0-9]+)?$/.test(v) ? v : undefined;
};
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
  /**
   * Collection holding this environment's JWT signing keys. The private key is encrypted with BETTER_AUTH_SECRET, so two environments
   * with different secrets must never share a collection (a key written by one cannot be decrypted by the other).
   * Defaults: VERCEL_ENV=production -> jwks_production, preview -> jwks_preview, anything outside Vercel -> jwks_local.
   */
  get jwksCollection(): string {
    const explicit = optional("AUTH_JWKS_COLLECTION");
    if (explicit) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,59}$/.test(explicit)) throw new Error("AUTH_JWKS_COLLECTION must be letters, digits and underscores");
      return explicit;
    }
    // Local production builds still use local credentials, not the Vercel production secret.
    const tag = process.env.VERCEL_ENV ?? "local";
    return `jwks_${tag.replace(/[^A-Za-z0-9]/g, "_")}`;
  },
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
  /** Public base URL of THIS API as the payment gateway and browsers reach it (callbacks/IPN). Must be publicly reachable. */
  get apiPublicUrl(): string | undefined { return trimSlash(optional("API_PUBLIC_URL")); },
  /** Frontend origin the browser is sent back to after a payment (must be one of CLIENT_URL). */
  get paymentReturnUrl(): string {
    const want = trimSlash(optional("PAYMENT_RETURN_URL"));
    if (want && list("CLIENT_URL").includes(want)) return want;
    return list("CLIENT_URL").find((o) => o.startsWith("https://")) ?? list("CLIENT_URL")[0] ?? "http://localhost:3000";
  },
  sslcommerz: {
    get storeId() { return optional("SSLCOMMERZ_STORE_ID"); },
    get storePassword() { return optional("SSLCOMMERZ_STORE_PASSWORD"); },
    /** Live mode is deliberately NOT supported in this assignment: any value other than "false"/unset disables the integration. */
    get isLive() { return (optional("SSLCOMMERZ_IS_LIVE") ?? "false").toLowerCase() !== "false"; },
    get enabled() { return !!(optional("SSLCOMMERZ_STORE_ID") && optional("SSLCOMMERZ_STORE_PASSWORD")) && !this.isLive; },
    /** Test seam: only honoured for a loopback http URL outside production (the local mock gateway used by tests). */
    get baseOverride() { return loopbackOverride("SSLCOMMERZ_API_BASE"); },
  },
  gemini: {
    get apiKey() { return optional("GEMINI_API_KEY"); },
    get model() { return optional("GEMINI_MODEL") ?? "gemini-3.5-flash-lite"; },
    get baseOverride() { return loopbackOverride("GEMINI_API_BASE"); },
  },
  imgbb: {
    get apiKey() { return optional("IMGBB_API_KEY"); },
    get baseOverride() { return loopbackOverride("IMGBB_API_BASE"); },
  },
  /** Rate limits (requests per window). Overridable so tests can exercise 429. */
  rateLimit: {
    enabled: process.env.RATE_LIMIT_ENABLED !== "false",
    windowMs: int("RATE_LIMIT_WINDOW_MS", 60_000),
    authMax: int("RATE_LIMIT_AUTH_MAX", 20),
    apiMax: int("RATE_LIMIT_API_MAX", 300),
    writeMax: int("RATE_LIMIT_WRITE_MAX", 60),
    /** AI description generations allowed per operator per window (each call spends Gemini free-tier quota). */
    aiMax: int("RATE_LIMIT_AI_MAX", 8),
  },
  version: "0.4.0",
};
