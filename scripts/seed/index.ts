import { env } from "../../src/config/env";
import { reconcile } from "../migrate-r1";
import { runSeed, verifyIntegrity } from "./run";

(async () => {
  if (process.env.SEED_CONFIRM !== env.dbName) {
    console.error(`Refusing to seed: set SEED_CONFIRM=${env.dbName} to confirm the target database.`);
    process.exit(2);
  }
  const report = await runSeed();
  await reconcile(true); // fill the assignment-named twins and snapshot fields (additive, idempotent)
  console.log("Seed complete. Demo records now in database:", JSON.stringify({ users: report.users, crops: report.crops, batches: report.batches, orders: report.orders, payments: report.payments }));
  console.log("Newly created this run:", JSON.stringify(report.created));
  if (report.credentialsFile) console.log("Demo credentials were generated into a git-ignored local file (not printed).");
  const problems = await verifyIntegrity();
  console.log(problems.length ? `INTEGRITY PROBLEMS:\n${problems.join("\n")}` : "Integrity check: OK");
  process.exit(problems.length ? 1 : 0);
})().catch((e) => { console.error("Seed failed:", e?.name, e?.code, String(e?.message).slice(0,200)); process.exit(1); });
