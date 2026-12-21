/** Removes ONLY the individually named temporary identities used while debugging (and their sessions/accounts). */
import { connectDatabase } from "../src/config/database";
import { env } from "../src/config/env";
(async () => {
  const m = await connectDatabase();
  const db = m.connection.db!;
  const emails = process.argv.slice(2).map((e) => e.toLowerCase());
  for (const email of emails) {
    const u = await db.collection("users").findOne({ email });
    if (!u) { console.log("none", email); continue; }
    const ids = [u._id, String(u._id)];
    const s = await db.collection("session").deleteMany({ userId: { $in: ids as never[] } });
    const a = await db.collection("account").deleteMany({ userId: { $in: ids as never[] } });
    await db.collection("users").deleteOne({ _id: u._id });
    console.log(email, "removed; sessions", s.deletedCount, "accounts", a.deletedCount);
  }
  console.log("db", env.dbName, "users now", await db.collection("users").countDocuments());
  process.exit(0);
})();
