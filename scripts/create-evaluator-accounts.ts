/**
 * Creates the three dedicated evaluator accounts (Admin, verified Operator, Buyer) for the submission.
 *
 *  - NON-DESTRUCTIVE: an account whose email already exists is never modified (password, role and data are left alone);
 *    the script only reports it. It never deletes anything and never touches seeded demo data.
 *  - DRY-RUN by default: prints what it would do. Writing requires BOTH `--apply` and EVALUATOR_CONFIRM=<database name>.
 *  - SECRET-SAFE: passwords are read from the environment at run time and are never printed, logged or stored in the repository.
 *    Choose them yourself and hand them to evaluators through the submission form.
 *
 * Environment (names only):
 *   MONGODB_URI, MONGODB_DB_NAME, BETTER_AUTH_SECRET     (the target deployment's database)
 *   EVALUATOR_ADMIN_EMAIL / _OPERATOR_EMAIL / _BUYER_EMAIL           (optional; defaults below)
 *   EVALUATOR_ADMIN_PASSWORD / _OPERATOR_PASSWORD / _BUYER_PASSWORD  (required with --apply, min 10 chars, mixed character classes)
 *   EVALUATOR_CONFIRM                                     (must equal MONGODB_DB_NAME with --apply)
 *
 * Usage:  npx tsx scripts/create-evaluator-accounts.ts            (dry-run)
 *         npx tsx scripts/create-evaluator-accounts.ts --apply    (create the missing accounts)
 *         npx tsx scripts/create-evaluator-accounts.ts --check    (read-only: list which of the three exist and are correct)
 */
import { Types } from "mongoose";
import { connectDatabase, ensureIndexes } from "../src/config/database";
import { env } from "../src/config/env";
import { getAuth } from "../src/modules/auth/auth";
import { User } from "../src/models";

type Role = "admin" | "operator" | "user";
interface Spec { label: string; role: Role; email: string; passwordVar: string; name: string; phone: string; district: string; address: string; farmName?: string }

const emailOf = (v: string, d: string) => (process.env[v]?.trim() || d).toLowerCase();
const specs: Spec[] = [
  { label: "Admin", role: "admin", email: emailOf("EVALUATOR_ADMIN_EMAIL", "evaluator.admin@krishihaat.example"), passwordVar: "EVALUATOR_ADMIN_PASSWORD", name: "Evaluator Admin", phone: "01700-000901", district: "Dhaka", address: "Evaluation account" },
  { label: "Operator", role: "operator", email: emailOf("EVALUATOR_OPERATOR_EMAIL", "evaluator.operator@krishihaat.example"), passwordVar: "EVALUATOR_OPERATOR_PASSWORD", name: "Evaluator Operator", phone: "01700-000902", district: "Rajshahi", address: "Evaluation account", farmName: "Evaluator Farmers Group" },
  { label: "Buyer", role: "user", email: emailOf("EVALUATOR_BUYER_EMAIL", "evaluator.buyer@krishihaat.example"), passwordVar: "EVALUATOR_BUYER_PASSWORD", name: "Evaluator Buyer", phone: "01700-000903", district: "Dhaka", address: "House 1, Road 1, Dhanmondi, Dhaka" },
];

const strong = (p: string) => p.length >= 10 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p);

async function main() {
  const apply = process.argv.includes("--apply"), check = process.argv.includes("--check");
  if (apply && process.env.EVALUATOR_CONFIRM !== env.dbName) {
    console.error(`Refusing to write: set EVALUATOR_CONFIRM=${env.dbName} to confirm the target database.`);
    process.exit(2);
  }
  if (apply) {
    const bad = specs.filter((s) => !strong(process.env[s.passwordVar] ?? ""));
    if (bad.length) { console.error(`Missing or weak password for: ${bad.map((s) => s.passwordVar).join(", ")} (min 10 chars with upper, lower and a digit).`); process.exit(2); }
    if (new Set(specs.map((s) => process.env[s.passwordVar])).size !== specs.length) { console.error("Use a different password for each evaluator account."); process.exit(2); }
  }
  await connectDatabase();
  await ensureIndexes();
  const auth = apply ? await getAuth() : null;
  const ctx = auth ? await auth.$context : null;
  console.log(`Database: ${env.dbName}   mode: ${apply ? "APPLY" : check ? "CHECK (read-only)" : "DRY-RUN (no writes)"}`);
  let problems = 0;
  for (const s of specs) {
    const existing = await User.findOne({ email: s.email }).lean();
    if (existing) {
      const okRole = existing.role === s.role, okVerified = s.role !== "operator" || existing.verified === true, okActive = existing.status === "active";
      const state = okRole && okVerified && okActive ? "exists, role/verification/status correct" : `exists but needs attention (role ${existing.role}${s.role === "operator" ? `, verified ${String(existing.verified)}` : ""}, status ${existing.status})`;
      if (!(okRole && okVerified && okActive)) problems++;
      console.log(`- ${s.label.padEnd(8)} ${s.email}: ${state}. Left unchanged.`);
      continue;
    }
    if (!apply) { console.log(`- ${s.label.padEnd(8)} ${s.email}: MISSING${check ? "" : " -> would be created"}`); if (check) problems++; continue; }
    const made = await ctx!.internalAdapter.createUser({ name: s.name, email: s.email, emailVerified: true } as never, undefined as never);
    await ctx!.internalAdapter.linkAccount({ userId: made.id, providerId: "credential", accountId: made.id, password: await ctx!.password.hash(process.env[s.passwordVar] as string) });
    await User.updateOne({ _id: new Types.ObjectId(String(made.id)) }, { $set: { role: s.role, verified: s.role === "operator", status: "active", isDemo: true, phone: s.phone, district: s.district, address: s.address, ...(s.farmName ? { farmName: s.farmName } : {}) } });
    console.log(`- ${s.label.padEnd(8)} ${s.email}: CREATED (password taken from ${s.passwordVar}, not printed)`);
  }
  console.log(problems ? `${problems} account(s) need attention.` : "Done.");
  process.exit(problems && check ? 1 : 0);
}
main().catch((e) => { console.error("Failed:", e instanceof Error ? e.message : e); process.exit(1); });
