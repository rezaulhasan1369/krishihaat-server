import "dotenv/config";

const required = (name: string): string => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
};

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: Number(process.env.PORT ?? 5000),
  dbName: (process.env.MONGODB_DB_NAME ?? "krishihaat_a10").trim(),
  clientOrigins: (process.env.CLIENT_URL ?? "").trim()
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean),
  /** Read lazily so a missing URI degrades /api/health/db instead of crashing the API. */
  get mongoUri(): string {
    return required("MONGODB_URI");
  },
  version: "0.1.0",
};

