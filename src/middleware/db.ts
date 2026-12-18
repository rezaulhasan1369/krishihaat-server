import type { RequestHandler } from "express";
import { connectDatabase, ensureIndexes } from "../config/database";

/** Opens (or reuses) the single shared connection and builds indexes once per instance. */
export const withDatabase: RequestHandler = (_req, _res, next) => {
  connectDatabase().then(() => ensureIndexes()).then(() => next(), next);
};
