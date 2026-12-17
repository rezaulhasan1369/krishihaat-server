import cors from "cors";
import express from "express";
import { env } from "./config/env";
import { errorHandler, notFound } from "./middleware/error";
import routes from "./routes";
import { sendSuccess } from "./utils/response";

const app = express();

app.disable("x-powered-by");
app.use(
  cors({
    origin(origin, cb) {
      // No Origin header (curl, server-to-server) is allowed; browsers must match the allow-list.
      if (!origin || env.clientOrigins.includes(origin)) return cb(null, true);
      return cb(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    maxAge: 600,
  }),
);
app.use(express.json({ limit: "1mb" }));

app.get("/", (_req, res) => sendSuccess(res, { name: "KrishiHaat API", version: env.version }, "KrishiHaat API"));
app.use("/api", routes);

app.use(notFound);
app.use(errorHandler);

export default app;
