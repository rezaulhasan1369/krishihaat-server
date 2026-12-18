import cors from "cors";
import express from "express";
import helmet from "helmet";
import { getAuth } from "./auth/auth";
import { env } from "./config/env";
import { originGuard } from "./middleware/csrf";
import { withDatabase } from "./middleware/db";
import { errorHandler, notFound } from "./middleware/error";
import { createLimiters } from "./middleware/rateLimit";
import routes from "./routes";
import { sendSuccess } from "./utils/response";

let handlerPromise: Promise<(req: express.Request, res: express.Response) => unknown> | null = null;
/** Lazily builds the Better Auth Node handler (ESM-only package, loaded via dynamic import). */
function nodeHandler() {
  handlerPromise ??= (async () => {
    const [{ toNodeHandler }, auth] = await Promise.all([import("better-auth/node"), getAuth()]);
    return toNodeHandler(auth) as (req: express.Request, res: express.Response) => unknown;
  })().catch((e) => { handlerPromise = null; throw e; });
  return handlerPromise;
}

export function createApp(limits: { windowMs: number; authMax: number; apiMax: number; writeMax: number } = env.rateLimit) {
  const app = express();
  const limiters = createLimiters(limits);
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // Vercel terminates TLS one hop in front of the function
  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(
    cors({
      origin(origin, cb) {
        // No Origin header (curl, server-to-server) is allowed; browsers must match the explicit allow-list (never a wildcard).
        if (!origin || env.clientOrigins.includes(origin)) return cb(null, true);
        return cb(null, false);
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      exposedHeaders: ["set-auth-token"],
      maxAge: 600,
    }),
  );

  app.get("/", (_req, res) => sendSuccess(res, { name: "KrishiHaat API", version: env.version }, "KrishiHaat API"));

  // Better Auth owns /api/auth/*. It must be mounted BEFORE express.json() (it reads the raw body itself).
  app.all("/api/auth/*splat", limiters.auth, originGuard, withDatabase, (req, res, next) => {
    nodeHandler().then((h) => h(req, res), next);
  });

  app.use(express.json({ limit: "100kb" }));
  app.use("/api", limiters.api, limiters.write, originGuard, (req, res, next) => (req.path.startsWith("/health") ? next() : withDatabase(req, res, next)), routes);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

const app = createApp();
export default app;
