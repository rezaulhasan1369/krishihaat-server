import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { format, scanHistory, scanText, scanTree } from "../scripts/credential-audit";
import { ORIGIN, PASSWORD, TEST_DOMAIN, app, boot, cleanup, makeAdmin, mkApp, register, rnd } from "./helpers";

before(boot);
after(async () => { await cleanup(); await mongoose.disconnect(); });

test("B49a CORS: explicit allow-list only, never a wildcard, credentials never to foreign origins", async () => {
  const evil = await request(app).get("/api/batches").set("Origin", "https://evil.example");
  assert.equal(evil.headers["access-control-allow-origin"], undefined);
  const ok = await request(app).get("/api/batches").set("Origin", ORIGIN);
  assert.equal(ok.headers["access-control-allow-origin"], ORIGIN);
  assert.equal(ok.headers["access-control-allow-credentials"], "true");
  for (const o of [ORIGIN, "https://evil.example", "null"]) {
    const pre = await request(app).options("/api/orders").set("Origin", o).set("Access-Control-Request-Method", "POST");
    assert.notEqual(pre.headers["access-control-allow-origin"], "*");
  }
  assert.equal((await request(app).options("/api/orders").set("Origin", "https://evil.example").set("Access-Control-Request-Method", "POST")).headers["access-control-allow-origin"], undefined);
});

test("B49b CSRF: cookie-authenticated state change from a foreign origin is blocked", async () => {
  const a = await register("user", "csrf");
  const r = await a.agent.patch("/api/users/me").set("Origin", "https://evil.example").send({ name: "Hacked Name" });
  assert.equal(r.status, 403);
  assert.equal((await a.agent.get("/api/users/me")).body.data.name, "ZZ Test csrf");
  const ok = await a.agent.patch("/api/users/me").set("Origin", ORIGIN).send({ name: "ZZ Renamed" });
  assert.equal(ok.status, 200);
  const sign = await request(app).post("/api/auth/sign-in/email").set("Origin", "https://evil.example").send({ email: a.email, password: PASSWORD });
  assert.ok(sign.status >= 400, "Better Auth must reject untrusted origins");
});

test("B49b2 CSRF: an Authorization header cannot be used to skip the origin check for a cookie session", async () => {
  const a = await register("user", "csrf2");
  for (const auth of ["Bearer junk", "Bearer eyJhbGciOi.eyJzdWIiOiJ4In0.sig", "Basic Zm9vOmJhcg=="]) {
    const r = await a.agent.patch("/api/users/me").set("Origin", "https://evil.example").set("Authorization", auth).send({ name: "Hacked Name" });
    assert.equal(r.status, 403, `foreign origin + cookie + ${auth.split(" ")[0]} must be blocked`);
  }
  assert.equal((await a.agent.patch("/api/users/me").set("Origin", "null").send({ name: "Hacked Name" })).status, 403, "Origin: null is not allow-listed");
  assert.equal((await a.agent.patch("/api/users/me").set("Sec-Fetch-Site", "cross-site").send({ name: "Hacked Name" })).status, 403, "cross-site fetch metadata without Origin");
  assert.equal((await a.agent.get("/api/users/me")).body.data.name, "ZZ Test csrf2", "nothing was changed");
  // legitimate callers are unaffected: allow-listed origin, same-site fetch metadata, and bearer-only clients (no cookie) from anywhere
  assert.equal((await a.agent.patch("/api/users/me").set("Origin", ORIGIN).set("Sec-Fetch-Site", "same-origin").send({ name: "ZZ Ok2" })).status, 200);
  const tok = (await a.agent.get("/api/auth/token").set("Origin", ORIGIN)).body?.token as string | undefined;
  if (tok) assert.equal((await request(app).patch("/api/users/me").set("Origin", "https://evil.example").set("Authorization", `Bearer ${tok}`).send({ name: "ZZ Bearer" })).status, 200, "cookie-less bearer client is not a CSRF vector");
});

test("B49c rate limiting returns 429 in the standard envelope", async () => {
  const tight = mkApp({ windowMs: 60_000, authMax: 3, apiMax: 5, writeMax: 2 });
  const codes: number[] = [];
  for (let i = 0; i < 5; i++) codes.push((await request(tight).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: `x${i}${TEST_DOMAIN}`, password: PASSWORD })).status);
  assert.ok(codes.slice(0, 3).every((c) => c === 401), JSON.stringify(codes));
  assert.deepEqual(codes.slice(3), [429, 429]);
  const r = await request(tight).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({});
  assert.equal(r.status, 429);
  const t2 = mkApp({ windowMs: 60_000, authMax: 50, apiMax: 4, writeMax: 50 });
  const api: number[] = [];
  for (let i = 0; i < 6; i++) api.push((await request(t2).get("/api/health")).status);
  assert.equal(api.filter((c) => c === 429).length, 2, JSON.stringify(api));
  const lim = await request(t2).get("/api/health");
  assert.equal(lim.body.error.code, "RATE_LIMITED");
});

test("B49d injection and malformed input are rejected safely; no stack traces or internals leak", async () => {
  const inj = await request(app).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: { $ne: "" }, password: { $ne: "" } });
  assert.ok(inj.status >= 400 && inj.status < 500);
  const bad = await request(app).post("/api/orders").set("Origin", ORIGIN).set("Content-Type", "application/json").send("{ not json");
  assert.equal(bad.status, 400);
  const a = await register("user", "inj");
  const big = await a.agent.patch("/api/users/me").set("Origin", ORIGIN).send({ name: "x".repeat(300_000) });
  assert.equal(big.status, 400);
  for (const r of [bad, big, await request(app).get("/api/nope"), await request(app).get("/api/batches/%00"), await request(app).get("/api/batches?q=%FF")]) {
    const s = JSON.stringify(r.body);
    assert.ok(!/stack|node_modules|MongoServerError|mongodb\+srv|at .*\.ts|CastError/i.test(s), s.slice(0, 120));
    if (r.status >= 400) { assert.equal(r.body.success, false); assert.ok(r.body.error?.code, "standard error envelope"); }
  }
  const n = await a.agent.post("/api/orders").set("Origin", ORIGIN).send({ batchId: { $ne: null }, quantityKg: 1 });
  assert.ok(n.status === 400 || n.status === 403);
});

test("B49e sensitive data never appears in API responses", async () => {
  const admin = await register("user", "leak"); await makeAdmin(admin);
  const bodies = [
    (await admin.agent.get("/api/admin/users?perPage=50")).body, (await admin.agent.get("/api/users/me")).body,
    (await admin.agent.get("/api/admin/payments")).body, (await request(app).get("/api/batches")).body, (await admin.agent.get("/api/admin/batches")).body,
  ];
  const text = JSON.stringify(bodies);
  assert.ok(!/"password"|scrypt|"token"|sessionToken|secret|"hash"|BETTER_AUTH|mongodb\+srv/i.test(text));
  const users = await mongoose.connection.db!.collection("users").find({}).limit(50).toArray();
  assert.ok(users.every((u) => !("password" in u)), "no password material in the users collection");
  void rnd;
});

test("B49f security headers and hardening", async () => {
  const r = await request(app).get("/api/health");
  assert.equal(r.headers["x-powered-by"], undefined);
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.ok(r.headers["strict-transport-security"]);
});

test("B49g credential audit of tracked files, .env.example and every line ever added in git history (line-level exceptions only)", () => {
  const root = process.cwd();
  const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
  assert.ok(!tracked.some((f) => /(^|\/)\.env($|\.local)|\.seed-credentials|\.vercel\//.test(f)), "secret-bearing files must not be tracked");
  const hits: string[] = [];
  for (const f of tracked) {
    if (/package-lock\.json$/.test(f) || /\.(png|jpe?g|webp|ico)$/i.test(f)) continue;
    for (const x of scanText(f, fs.readFileSync(`${root}/${f}`, "utf8"))) hits.push(format(x));
  }
  assert.deepEqual(hits, [], "no credential-like content in tracked files");
  const ex = fs.readFileSync(`${root}/.env.example`, "utf8");
  for (const line of ex.split("\n")) { const m = /^([A-Z_]+)=(.*)$/.exec(line); if (m && /SECRET|URI|PASSWORD|KEY/.test(m[1])) assert.equal(m[2], "", `${m[1]} must be a placeholder`); }
  assert.deepEqual(scanHistory(root).map(format), [], "no credential-like strings anywhere in git history, apart from the documented line-level exceptions");
});

test("B49g2 credential audit exceptions are line-level: a real-looking secret in an excepted file is still caught", () => {
  const dir = fs.mkdtempSync(`${os.tmpdir()}/cred-audit-`);
  try {
    fs.mkdirSync(`${dir}/tests`);
    // the excepted line alone passes; the same file with an extra credential-looking line does not
    const fakeUri = ["mongodb+srv:", "//user:", "pw12345@cluster.example.net/db"].join("");
    fs.writeFileSync(`${dir}/tests/payment-integrity.test.ts`, `const note = "${fakeUri}";\n`);
    const found = scanTree(`${dir}/tests`);
    assert.deepEqual(found.map((f) => f.rule), ["mongodb-uri-with-credentials"]);
    assert.ok(!format(found[0]).includes("pw12345"), "findings never echo the matched value");
    fs.writeFileSync(`${dir}/.env`, "X=1\n");
    assert.ok(scanTree(dir).some((f) => f.rule === "secret-bearing-file"), "a stray .env is itself a finding");
    fs.writeFileSync(`${dir}/notes.md`, [["GEMINI_API_KEY", "=", "abcdefghijklmnop"].join(""), ["IMGBB_API_KEY", "="].join(""), ["BETTER_AUTH_SECRET", "=<generate-me>"].join(""), ""].join("\n"));
    assert.deepEqual(scanTree(`${dir}/notes.md`).map((f) => f.rule), ["secret-assignment"], "placeholders pass, a real-looking value does not");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
