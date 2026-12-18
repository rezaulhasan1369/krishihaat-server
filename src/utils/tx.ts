import mongoose, { type ClientSession } from "mongoose";

/**
 * Runs fn in a MongoDB transaction (automatic retry of transient write conflicts) and returns its value.
 * Used to close check-then-act races between creation and deletion: the creating transaction "touches" the parent
 * document (see touch helpers) so a concurrent delete of that parent conflicts instead of leaving an orphan.
 */
export async function inTx<T>(fn: (s: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let out!: T;
    await session.withTransaction(async () => { out = await fn(session); });
    return out;
  } finally {
    await session.endSession();
  }
}
