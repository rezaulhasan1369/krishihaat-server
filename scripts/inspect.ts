import { connectDatabase } from "../src/config/database";
(async () => {
  const m = await connectDatabase(); const db = m.connection.db!;
  const names = (await db.listCollections().toArray()).map((c) => c.name).sort();
  for (const n of names) console.log(n, await db.collection(n).countDocuments());
  const u = await db.collection("users").findOne({ email: "admin@krishihaat.example" });
  console.log("admin", u?.role, u?.verified, u?.isDemo, "credential accounts", await db.collection("account").countDocuments({ providerId: "credential" }));
  process.exit(0);
})();
