/**
 * Rotates the passwords of the three evaluator accounts (Admin, verified Operator, Buyer).
 *
 *  - Touches ONLY the credential password hash and the sessions of those three existing accounts. Roles, data and every other user are untouched.
 *  - DRY-RUN by default. Writing needs `--apply` AND EVALUATOR_CONFIRM=<database name>.
 *  - SECRET-SAFE: new passwords are generated with crypto.randomInt, written ONLY to the git-ignored `.evaluator-credentials.local`
 *    (replacing the old content), and are never printed or logged. Old sessions of the three accounts are revoked.
 *
 * Usage:  npx tsx scripts/rotate-evaluator-passwords.ts           (dry-run)
 *         EVALUATOR_CONFIRM=<db> npx tsx scripts/rotate-evaluator-passwords.ts --apply
 */
import { randomInt } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { connectDatabase } from "../src/config/database";
import { env } from "../src/config/env";
import { getAuth } from "../src/modules/auth/auth";
import { User } from "../src/models";

const ACCOUNTS = [
  { role: "admin", email: "evaluator.admin@krishihaat.example" },
  { role: "operator", email: "evaluator.operator@krishihaat.example" },
  { role: "user", email: "evaluator.buyer@krishihaat.example" },
] as const;
const FILE = path.resolve(__dirname, "../.evaluator-credentials.local");
const HEADER = "# Evaluator accounts for the KrishiHaat submission (local file, git-ignored). Hand these to evaluators through the submission form only.";

const L = "abcdefghijkmnopqrstuvwxyz", U = "ABCDEFGHJKLMNPQRSTUVWXYZ", D = "23456789";
const pick = (s: string) => s[randomInt(s.length)];
function generate(): string {
  const all = L + U + D;
  const chars = [pick(L), pick(U), pick(D), ...Array.from({ length: 13 }, () => pick(all))];
  for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join("");
}

async function main() {
  const apply = process.argv.includes("--apply");
  if (apply && process.env.EVALUATOR_CONFIRM !== env.dbName) { console.error(`Refusing to write: set EVALUATOR_CONFIRM=${env.dbName}.`); process.exit(2); }
  await connectDatabase();
  const users = [];
  for (const a of ACCOUNTS) {
    const u = await User.findOne({ email: a.email }).lean();
    if (!u || u.role !== a.role) { console.error(`Account ${a.email} is missing or has an unexpected role; nothing was changed.`); process.exit(1); }
    users.push({ ...a, id: String(u._id) });
  }
  if (!apply) { console.log(`DRY-RUN on ${env.dbName}: would rotate ${users.length} passwords and revoke their sessions.`); process.exit(0); }
  const ctx = await (await getAuth()).$context;
  const fresh = users.map((u) => ({ ...u, password: generate() }));
  for (const u of fresh) {
    await ctx.internalAdapter.updatePassword(u.id, await ctx.password.hash(u.password));
    const tokens = (await ctx.internalAdapter.listSessions(u.id)).map((s: { token: string }) => s.token);
    if (tokens.length) await ctx.internalAdapter.deleteSessions(tokens);
  }
  fs.writeFileSync(FILE, [HEADER, ...fresh.map((u) => `${u.role.padEnd(8)} ${u.email}    ${u.password}`)].join("\n") + "\n", { encoding: "utf8", mode: 0o600 });
  console.log(`Rotated ${fresh.length} evaluator passwords and revoked their sessions. New values were written only to .evaluator-credentials.local (not printed).`);
  process.exit(0);
}
main().catch((e) => { console.error("Failed:", e instanceof Error ? e.message : e); process.exit(1); });
