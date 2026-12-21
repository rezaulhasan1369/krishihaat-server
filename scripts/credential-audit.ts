/**
 * Credential audit (CP-05). Shared by tests/security.test.ts and usable from the command line:
 *   npx tsx scripts/credential-audit.ts tree <dir...>     scan files (bundles, env examples, review packages)
 *   npx tsx scripts/credential-audit.ts history           scan every ADDED line in this repository's git history
 *
 * Findings print "<file>:<line> <rule>" only - matched values are NEVER echoed.
 * Exceptions are line-level, documented and tied to a file (and, for history, a commit): a recognised test literal can never
 * exempt a whole file, so a real secret added later to the same file is still caught.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface Rule { name: string; re: RegExp }
export const RULES: Rule[] = [
  { name: "mongodb-uri-with-credentials", re: /mongodb(\+srv)?:\/\/[^\s"'`<>]*:[^\s"'`<>@]+@/i },
  { name: "jwt-like-token", re: /eyJhbGciOi[\w-]{20,}\.[\w-]{20,}/ },
  { name: "private-key-block", re: /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/ },
  { name: "google-oauth-client-secret", re: /GOCSPX-[\w-]{10,}/ },
  { name: "google-api-key", re: /AIza[0-9A-Za-z_-]{30,}/ },
  { name: "stripe-style-key", re: /sk_(live|test)_[0-9A-Za-z]{10,}/ },
  { name: "sslcommerz-store-password", re: /\b[A-Za-z0-9_]{5,}@ssl\b/ },
  { name: "vercel-token", re: /\bvc[pikr]_[A-Za-z0-9]{20,}/ },
  // NAME=value assignments (env files, shell snippets, docs). Placeholders are fine; a real-looking value is not.
  { name: "secret-assignment", re: /\b(IMGBB_API_KEY|GEMINI_API_KEY|SSLCOMMERZ_STORE_PASSWORD|BETTER_AUTH_SECRET|GOOGLE_CLIENT_SECRET|MONGODB_URI|JWT_SECRET)\s*[:=]\s*(?!["'`]?(\s|$|<|\$|your|change|xxx|example|placeholder|\.\.\.|process\.env))["'`]?[^\s"'`;,)]{8,}/i },
];

export interface Exception { file: RegExp; line: RegExp; commit?: string; reason: string }
/** Every exception is documented. Nothing here exempts a file as a whole. */
export const EXCEPTIONS: Exception[] = [
  { file: /^tests\/security\.test\.ts$/, line: /(const patterns = \[|const hist = execFileSync|"-G")/, reason: "the audit's own pattern definitions / git-search arguments (an earlier revision, kept in history)" },
  { file: /^scripts\/credential-audit\.ts$/, line: /^\s*(\{ file: |\{ name: |const g = )/, reason: "this module's own rule/exception tables and git-search argument" },
  { file: /^tests\/payment-integrity\.test\.ts$/, line: /Bearer eyJhbGciOiJFZERTQSJ9\.e30\.AAAA/, commit: "e1070c2", reason: "malformed dummy JWT ('{}' payload, signature AAAA) used to prove an unsigned token is rejected; carries no secret" },
  { file: /^tests\/(payment-recovery|integrations|payment-integrity)\.test\.ts$/, line: /SSLCOMMERZ_STORE_PASSWORD", (on \? )?"testbox@ssl"/, reason: "fake store password for the loopback mock gateway (test double, not an SSLCommerz credential)" },
  { file: /^scripts\/dev-mocks\.ts$/, line: /testbox@ssl/, reason: "fake store password for the loopback mock gateway" },
];

export interface Finding { file: string; line: number; rule: string; commit?: string }

const excepted = (file: string, text: string, commit?: string) => EXCEPTIONS.some((e) => e.file.test(file) && e.line.test(text) && (!e.commit || (commit ?? "").startsWith(e.commit)));
export const scanText = (file: string, text: string, commit?: string, startLine = 1): Finding[] => {
  const out: Finding[] = [];
  text.split("\n").forEach((l, i) => {
    for (const r of RULES) if (r.re.test(l) && !excepted(file, l, commit)) out.push({ file, line: startLine + i, rule: r.name, ...(commit ? { commit } : {}) });
  });
  return out;
};

const SKIP_DIR = new Set(["node_modules", ".git", ".next", ".vercel", "dist", "coverage", ".turbo"]);
const SKIP_FILE = /(^|[\\/])(package-lock\.json|.*\.(png|jpe?g|webp|gif|ico|woff2?|zip|pdf|map))$/i;
/** Scan every readable text file under the given roots (built bundles, env examples, review packages). */
export function scanTree(...roots: string[]): Finding[] {
  const out: Finding[] = [];
  const walk = (p: string, rel: string) => {
    const st = fs.statSync(p);
    if (st.isDirectory()) { if (!SKIP_DIR.has(path.basename(p))) for (const n of fs.readdirSync(p)) walk(path.join(p, n), `${rel}/${n}`); return; }
    if (SKIP_FILE.test(p) || st.size > 20 * 1024 * 1024) return;
    // Secret-bearing file names are findings by themselves.
    if (/(^|[\\/])(\.env(\.[\w-]+)?|\.seed-credentials[\w.-]*)$/.test(p) && !/\.env\.example$/.test(p)) out.push({ file: rel, line: 0, rule: "secret-bearing-file" });
    out.push(...scanText(rel.replace(/^\//, ""), fs.readFileSync(p, "utf8")));
  };
  for (const r of roots) walk(path.resolve(r), path.basename(r));
  return out;
}

/** Scan every line ever ADDED on any ref of the repository. */
export function scanHistory(cwd: string): Finding[] {
  const g = "mongodb[+]srv://[^ ]+:[^ ]+@|eyJhbGciOi|GOCSPX-|AIza[0-9A-Za-z_-]{30}|PRIVATE KEY|sk_(live|test)_|[A-Za-z0-9_]{5,}@ssl|vc[pikr]_[A-Za-z0-9]{20}|(IMGBB_API_KEY|GEMINI_API_KEY|SSLCOMMERZ_STORE_PASSWORD|BETTER_AUTH_SECRET|GOOGLE_CLIENT_SECRET|MONGODB_URI|JWT_SECRET) *[:=]";
  const log = execFileSync("git", ["log", "-p", "--all", "-G", g, "--format=commit:%H", "--", "."], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const out: Finding[] = [];
  let commit = "", file = "";
  for (const l of log.split("\n")) {
    if (l.startsWith("commit:")) { commit = l.slice(7); continue; }
    if (l.startsWith("+++ ")) { file = l.slice(4).replace(/^b\//, ""); continue; }
    if (l.startsWith("+") && !l.startsWith("+++")) out.push(...scanText(file, l.slice(1), commit).map((f) => ({ ...f, line: 0 })));
  }
  return out;
}

export const format = (f: Finding) => `${f.file}${f.line ? `:${f.line}` : ""} ${f.rule}${f.commit ? ` (commit ${f.commit.slice(0, 7)})` : ""}`;

if (process.argv[1] && /credential-audit\.ts$/.test(process.argv[1])) {
  const [cmd, ...rest] = process.argv.slice(2);
  const found = cmd === "history" ? scanHistory(process.cwd()) : cmd === "tree" && rest.length ? scanTree(...rest) : null;
  if (!found) { console.error("usage: credential-audit.ts tree <dir...> | history"); process.exit(2); }
  for (const f of found) console.log(format(f));
  console.log(found.length ? `${found.length} finding(s)` : "no findings");
  process.exit(found.length ? 1 : 0);
}
