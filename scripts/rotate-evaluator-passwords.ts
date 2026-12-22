/**
 * Rotates the passwords of the three dedicated evaluator accounts (Admin, verified Operator, Buyer).
 *
 *  - Touches ONLY the credential account and the sessions of the three accounts listed in the local evaluator credentials file.
 *    Roles, verification, status, profile data and every business record (orders, batches, payments) are left alone;
 *    the script fingerprints each user document before and after and aborts the report if it changed.
 *  - Generates a fresh cryptographically secure random password per account (crypto.randomInt, 20 characters, no look-alike
 *    characters) and writes them ONLY to the git-ignored credentials file. Nothing secret is ever printed or logged.
 *  - Revokes every existing session of the three accounts. (Observed on production: API JWTs minted before the rotation are rejected immediately as well.)
 *  - DRY-RUN by default. Writing requires BOTH `--apply` and EVALUATOR_CONFIRM=<database name>.
 *
 * Environment (names only): MONGODB_URI, MONGODB_DB_NAME, BETTER_AUTH_SECRET (the target deployment's database),
 *   EVALUATOR_CONFIRM (must equal MONGODB_DB_NAME with --apply), EVALUATOR_CREDENTIALS_FILE (optional; default ./.evaluator-credentials.local)
 * File format: one account per line: `<admin|operator|user> <email> <password>`; lines starting with # are kept as comments.
 *
 * Usage:  npx tsx scripts/rotate-evaluator-passwords.ts            (dry-run: report only)
 *         EVALUATOR_CONFIRM=<db> npx tsx scripts/rotate-evaluator-passwords.ts --apply
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomInt } from "node:crypto";
import { connectDatabase } from "../src/config/database";
import { env } from "../src/config/env";
import { getAuth } from "../src/modules/auth/auth";
import { User } from "../src/models";

const ROLES = ["admin", "operator", "user"] as const;
type Role = (typeof ROLES)[number];
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"; // no 0/O/1/l/I
const LEN = 20;

function generate(): string {
  for (;;) {
    let p = "";
    for (let i = 0; i < LEN; i++) p += ALPHABET[randomInt(ALPHABET.length)];
    if (/[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p)) return p;
  }
}
const fingerprint = (doc: unknown) => createHash("sha256").update(JSON.stringify(doc)).digest("hex");

async function main() {
  const apply = process.argv.includes("--apply");
  if (apply && process.env.EVALUATOR_CONFIRM !== env.dbName) {
    console.error(`Refusing to write: set EVALUATOR_CONFIRM=${env.dbName} to confirm the target database.`);
    process.exit(2);
  }
  const file = path.resolve(process.env.EVALUATOR_CREDENTIALS_FILE || ".evaluator-credentials.local");
  if (!fs.existsSync(file)) { console.error("Credentials file not found."); process.exit(2); }
  const raw = fs.readFileSync(file, "utf8").split(/\r?\n/);
  const rows = new Map<Role, string>(); // role -> email
  for (const l of raw) {
    if (!l.trim() || l.trim().startsWith("#")) continue;
    const [role, email] = l.trim().split(/\s+/);
    if ((ROLES as readonly string[]).includes(role) && email) rows.set(role as Role, email.toLowerCase());
  }
  if (ROLES.some((r) => !rows.has(r))) { console.error("The credentials file must contain one line for each of: admin, operator, user."); process.exit(2); }

  await connectDatabase();
  const auth = await getAuth();
  const ctx = await auth.$context;
  console.log(`Database: ${env.dbName}   mode: ${apply ? "APPLY" : "DRY-RUN (no writes)"}`);

  const plan: { role: Role; email: string; id: string; before: string }[] = [];
  for (const role of ROLES) {
    const email = rows.get(role)!;
    const u = await User.findOne({ email }).lean();
    if (!u) { console.error(`- ${role}: account not found. Aborting; nothing changed.`); process.exit(1); }
    const ok = u.role === role && u.status === "active" && (role !== "operator" || u.verified === true);
    if (!ok) { console.error(`- ${role}: role/status/verification is not as expected. Aborting; nothing changed.`); process.exit(1); }
    const id = String(u._id);
    const accts = await ctx.internalAdapter.findAccounts(id);
    const cred = accts.filter((a: { providerId: string }) => a.providerId === "credential").length;
    const sessions = await ctx.adapter.findMany({ model: "session", where: [{ field: "userId", value: id }] });
    console.log(`- ${role.padEnd(8)} found; credential accounts: ${cred}; active sessions: ${sessions.length}`);
    if (cred !== 1) { console.error(`  expected exactly one credential account. Aborting; nothing changed.`); process.exit(1); }
    plan.push({ role, email, id, before: fingerprint(u) });
  }
  if (!apply) { console.log("Dry-run only. Nothing changed."); process.exit(0); }

  // 1. generate and persist the new passwords to a side file first, so a failure part-way never loses them
  const next = new Map<Role, string>();
  for (const role of ROLES) next.set(role, generate());
  if (new Set(next.values()).size !== ROLES.length) throw new Error("generation collision");
  const header = raw.filter((l) => l.trim().startsWith("#")).filter((l) => !/^# rotated /.test(l.trim()));
  const body = ROLES.map((r) => `${r}    ${rows.get(r)}    ${next.get(r)}`);
  const out = [...header, `# rotated ${new Date().toISOString()} (passwords generated with crypto.randomInt; do not commit or share)`, ...body, ""].join("\n");
  const side = `${file}.next`;
  fs.writeFileSync(side, out, { encoding: "utf8", mode: 0o600 });

  // 2. rotate the credential password and revoke every session of the three accounts
  for (const p of plan) {
    await ctx.internalAdapter.updatePassword(p.id, await ctx.password.hash(next.get(p.role)!));
    await ctx.adapter.deleteMany({ model: "session", where: [{ field: "userId", value: p.id }] });
  }
  fs.renameSync(side, file);

  // 3. confirm: sessions gone, user documents unchanged
  let bad = 0;
  for (const p of plan) {
    const left = (await ctx.adapter.findMany({ model: "session", where: [{ field: "userId", value: p.id }] })).length;
    const after = fingerprint(await User.findOne({ email: p.email }).lean());
    const unchanged = after === p.before;
    if (left !== 0 || !unchanged) bad++;
    console.log(`- ${p.role.padEnd(8)} password rotated; sessions remaining: ${left}; user document unchanged: ${unchanged}`);
  }
  console.log(bad ? `${bad} account(s) failed the post-check.` : "Done. New passwords were written only to the local credentials file (not printed).");
  process.exit(bad ? 1 : 0);
}
main().catch((e) => { console.error("Failed:", e instanceof Error ? e.message : e); process.exit(1); });
