import mongoose from "mongoose";
import { env } from "./env";
import { Batch, Crop, Order, Payment, User } from "../models";

type Cache = { promise: Promise<typeof mongoose> | null };
const g = globalThis as unknown as { __mongoCache?: Cache };
const cache: Cache = (g.__mongoCache ??= { promise: null });

/** Serverless-safe: reuses one connection promise; clears it on failure so the next call retries. */
export function connectDatabase(): Promise<typeof mongoose> {
  if (mongoose.connection.readyState === 1) return Promise.resolve(mongoose);
  if (!cache.promise) {
    cache.promise = mongoose
      .connect(env.mongoUri, {
        dbName: env.dbName,
        bufferCommands: false,
        maxPoolSize: 5,
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
      })
      .catch((err) => {
        cache.promise = null;
        throw err;
      });
  }
  return cache.promise;
}

/** Genuine ping against the database. Never throws; returns a boolean. */
export async function pingDatabase(): Promise<boolean> {
  try {
    const m = await connectDatabase();
    const res = await m.connection.db!.admin().ping();
    return res.ok === 1;
  } catch {
    return false;
  }
}

/** Build declared indexes once per runtime instance (idempotent; cheap when they already exist). */
let indexPromise: Promise<void> | null = null;
export function ensureIndexes(): Promise<void> {
  if (!indexPromise) {
    indexPromise = (async () => {
      await Promise.all([User.init(), Crop.init(), Batch.init(), Order.init(), Payment.init()]);
    })().catch((err) => {
      indexPromise = null;
      throw err;
    });
  }
  return indexPromise;
}
