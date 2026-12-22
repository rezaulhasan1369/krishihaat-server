import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { env } from "../src/config/env";
import { User } from "../src/models";
import { PASSWORD, ORIGIN, app, boot, cleanup, makeAdmin, makeVerifiedOperator, register, rnd, TEST_DOMAIN } from "./helpers";

before(boot);
after(async () => { await cleanup(); await mongoose.disconnect(); });

test("B09 buyer registration", async () => {
  const a = await register("user", "buyer");
  const me = await a.agent.get("/api/users/me");
  assert.equal(me.status, 200);
  assert.equal(me.body.data.role, "user");
  assert.equal(me.body.data.verified, undefined);
  assert.equal(me.body.data.status, "active");
  // password hash / tokens never appear in the profile
  assert.ok(!/password|hash|token|secret/i.test(JSON.stringify(me.body)));
});

test("B10 operator registration starts unverified", async () => {
  const a = await register("operator", "op");
  const me = await a.agent.get("/api/users/me");
  assert.equal(me.body.data.role, "operator");
  assert.equal(me.body.data.verified, false);
  assert.equal(me.body.data.farmName, "ZZ Test Farm");
  const noFarm = await request(app).post("/api/auth/sign-up/email").set("Origin", ORIGIN).send({ name: "ZZ NoFarm", email: `nf-${rnd()}${TEST_DOMAIN}`, password: PASSWORD, accountType: "operator" });
  assert.equal(noFarm.status, 400);
});

test("B11 duplicate registration rejection (case-insensitive e-mail)", async () => {
  const a = await register("user", "dup");
  const again = await request(app).post("/api/auth/sign-up/email").set("Origin", ORIGIN).send({ name: "ZZ Dup", email: a.email.toUpperCase(), password: PASSWORD });
  assert.ok(again.status >= 400 && again.status < 500, `status ${again.status}`);
  assert.equal(await User.countDocuments({ email: a.email }), 1);
  for (const [pw, label] of [["short", "short"], ["alllowercase1", "no upper"], ["ALLUPPERCASE1", "no lower"]] as const) {
    const r = await request(app).post("/api/auth/sign-up/email").set("Origin", ORIGIN).send({ name: "ZZ Weak", email: `w-${rnd()}${TEST_DOMAIN}`, password: pw });
    assert.equal(r.status, 400, `weak password accepted: ${label}`);
  }
});

test("B12 valid login", async () => {
  const a = await register("user", "login");
  const agent = request.agent(app);
  const r = await agent.post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: a.email.toUpperCase(), password: PASSWORD });
  assert.equal(r.status, 200);
  // Challenge 2: the session cookie establishes the session; business routes need the bearer JWT it can mint.
  assert.equal((await agent.get("/api/users/me")).status, 401, "a session cookie alone is not accepted on a business route");
  const jwt = (await agent.get("/api/auth/token")).body.token as string;
  assert.equal((await agent.get("/api/users/me").set("Authorization", `Bearer ${jwt}`)).status, 200);
});

test("B13 invalid login rejection", async () => {
  const a = await register("user", "badlogin");
  const bad = await request(app).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: a.email, password: "WrongPass1" });
  assert.equal(bad.status, 401);
  const unknown = await request(app).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: `nobody-${rnd()}${TEST_DOMAIN}`, password: PASSWORD });
  assert.equal(unknown.status, 401);
  assert.deepEqual(unknown.body.message, bad.body.message, "must not reveal whether the account exists");
});

test("B14 session retrieval, tampering and expiry behaviour", async () => {
  const a = await register("user", "sess");
  const s = await a.agent.get("/api/auth/get-session");
  assert.equal(s.status, 200);
  assert.equal(s.body.user.email, a.email);
  assert.ok(new Date(s.body.session.expiresAt).getTime() - Date.now() > 6 * 86_400_000, "7-day session expected");
  // a forged cookie is not a session
  const forged = await request(app).get("/api/users/me").set("Cookie", "better-auth.session_token=forged.value");
  assert.equal(forged.status, 401);
  // an expired session is rejected (expire it directly in the database)
  const db = mongoose.connection.db!;
  await db.collection("session").updateMany({ token: a.token }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await a.agent.get("/api/users/me")).status, 401);
});

test("B15 logout invalidates the session", async () => {
  const a = await register("user", "logout");
  assert.equal((await a.agent.get("/api/users/me")).status, 200);
  const out = await a.agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
  assert.equal(out.status, 200);
  assert.equal((await a.agent.get("/api/users/me")).status, 401);
  // the server-side session is gone: replaying the old token as a bearer credential fails too
  assert.equal((await request(app).get("/api/users/me").set("Authorization", `Bearer ${a.token}`)).status, 401);
});

test("B16 Google authentication", { skip: env.google.enabled ? false : "BLOCKED: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not configured (owner action required)" }, async () => {
  const r = await request(app).post("/api/auth/sign-in/social").set("Origin", ORIGIN).send({ provider: "google", callbackURL: `${ORIGIN}/dashboard` });
  assert.equal(r.status, 200);
  assert.match(r.body.url, /^https:\/\/accounts\.google\.com\//);
  assert.ok(r.body.url.includes(encodeURIComponent(`${env.authUrl}/api/auth/callback/google`)));
});

test("B16b Google provider is cleanly absent when unconfigured (no half-working endpoint)", { skip: env.google.enabled }, async () => {
  const r = await request(app).post("/api/auth/sign-in/social").set("Origin", ORIGIN).send({ provider: "google" });
  assert.ok(r.status >= 400 && r.status < 500, `status ${r.status}`);
});

test("B17 JWT issue, verification, tampering and wrong-audience rejection", async () => {
  const a = await register("user", "jwt");
  const t = await a.agent.get("/api/auth/token");
  assert.equal(t.status, 200);
  const jwt: string = t.body.token;
  assert.match(jwt, /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/);
  const ok = await request(app).get("/api/users/me").set("Authorization", `Bearer ${jwt}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.email, a.email);
  const [h, p, s] = jwt.split(".");
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  assert.equal(payload.aud, "krishihaat-api");
  assert.equal(payload.sub, a.id);
  const forgedPayload = Buffer.from(JSON.stringify({ ...payload, role: "admin", sub: a.id })).toString("base64url");
  assert.equal((await request(app).get("/api/users/me").set("Authorization", `Bearer ${h}.${forgedPayload}.${s}`)).status, 401);
  assert.equal((await request(app).get("/api/users/me").set("Authorization", `Bearer ${h}.${p}.${s.slice(0, -3)}AAA`)).status, 401);
  // a claim in the token never grants a role: the database decides
  assert.equal((await request(app).get("/api/dashboard/admin").set("Authorization", `Bearer ${jwt}`)).status, 403);
});

test("B18 unauthenticated request rejection", async () => {
  for (const [m, u] of [["get", "/api/users/me"], ["post", "/api/orders"], ["post", "/api/crops"], ["post", "/api/batches"], ["get", "/api/orders/me"], ["get", "/api/payments/me"], ["get", "/api/dashboard/admin"], ["get", "/api/admin/users"], ["patch", "/api/admin/users/000000000000000000000000/verify"]] as const) {
    const r = await (request(app) as never as Record<string, (u: string) => request.Test>)[m](u).set("Origin", ORIGIN);
    assert.equal(r.status, 401, `${m} ${u}`);
    assert.equal(r.body.error.code, "UNAUTHENTICATED");
  }
});

test("B19 unauthorized role rejection", async () => {
  const buyer = await register("user", "rb"), op = await register("operator", "ro");
  const cases: [string, string, typeof buyer][] = [["post", "/api/crops", buyer], ["get", "/api/admin/users", buyer], ["get", "/api/dashboard/admin", op], ["get", "/api/dashboard/operator", buyer], ["post", "/api/orders", op], ["get", "/api/admin/payments", op], ["get", "/api/orders/me", op]];
  for (const [m, u, who] of cases) {
    const r = await (who.agent as never as Record<string, (u: string) => request.Test>)[m](u).set("Origin", ORIGIN).send({});
    assert.equal(r.status, 403, `${m} ${u}`);
    assert.equal(r.body.error.code, "FORBIDDEN");
  }
});

test("B20 prevention of self-assigned admin / privilege escalation", async () => {
  // 1) sign-up with role=admin is ignored; 2) update-user cannot set role/verified/status; 3) profile PATCH is strict
  const r = await request(app).post("/api/auth/sign-up/email").set("Origin", ORIGIN).send({ name: "ZZ Sneaky", email: `sn-${rnd()}${TEST_DOMAIN}`, password: PASSWORD, role: "admin", verified: true });
  assert.ok(r.status >= 400 || r.body.user?.role === "user", `role=${r.body.user?.role}`);
  const reg = request.agent(app);
  const email = `sn2-${rnd()}${TEST_DOMAIN}`;
  const s = await reg.post("/api/auth/sign-up/email").set("Origin", ORIGIN).send({ name: "ZZ Sneaky2", email, password: PASSWORD, accountType: "admin" });
  // R10 (SCA-01 G-03): any accountType other than operator is saved as a plain user; admin can never be requested
  assert.equal(s.status, 200, "accountType=admin is not an error: it is saved as user");
  assert.equal(s.body.user?.role, "user"); assert.equal((await User.findOne({ email: email.toLowerCase() }).lean())!.role, "user");
  const junk = await request(app).post("/api/auth/sign-up/email").set("Origin", ORIGIN).send({ name: "ZZ Junk", email: `jk-${rnd()}${TEST_DOMAIN}`, password: PASSWORD, accountType: 42, role: "operator", verified: true, isVerified: true });
  assert.equal(junk.status, 200); const jr = (await User.findOne({ email: junk.body.user.email }).lean())!; assert.equal(jr.role, "user"); assert.equal(!!jr.verified, false);
  const a = await register("user", "esc");
  for (const body of [{ role: "admin" }, { verified: true }, { status: "active" }, { isDemo: true }]) {
    const u = await a.agent.post("/api/auth/update-user").set("Origin", ORIGIN).send(body);
    assert.equal(u.status, 400, JSON.stringify(body));
  }
  const p = await a.agent.patch("/api/users/me").set("Origin", ORIGIN).send({ role: "admin" });
  assert.equal(p.status, 400);
  const op = await register("operator", "escop");
  const v = await op.agent.patch("/api/users/me").set("Origin", ORIGIN).send({ verified: true });
  assert.equal(v.status, 400);
  assert.equal((await User.findById(a.id).lean())!.role, "user");
  assert.equal((await User.findById(op.id).lean())!.verified, false);
});

test("B21 operator verification by an administrator", async () => {
  const admin = await register("user", "adm"); await makeAdmin(admin);
  const op = await register("operator", "vop");
  const r = await admin.agent.patch(`/api/admin/users/${op.id}/verify`).set("Origin", ORIGIN).send({ verified: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.verified, true);
  assert.equal((await User.findById(op.id).lean())!.verified, true);
  const buyer = await register("user", "vb");
  const notOp = await admin.agent.patch(`/api/admin/users/${buyer.id}/verify`).set("Origin", ORIGIN).send({ verified: true });
  assert.equal(notOp.status, 409);
  const un = await admin.agent.patch(`/api/admin/users/${op.id}/verify`).set("Origin", ORIGIN).send({ verified: false });
  assert.equal(un.body.data.verified, false);
  assert.equal((await admin.agent.patch(`/api/admin/users/not-an-id/verify`).set("Origin", ORIGIN).send({ verified: true })).status, 404);
});

test("B22 prevention of unauthorized operator verification", async () => {
  const op = await register("operator", "self"), other = await register("operator", "other"), buyer = await register("user", "vbuy");
  for (const who of [op, other, buyer]) {
    const r = await who.agent.patch(`/api/admin/users/${op.id}/verify`).set("Origin", ORIGIN).send({ verified: true });
    assert.equal(r.status, 403);
  }
  assert.equal((await request(app).patch(`/api/admin/users/${op.id}/verify`).set("Origin", ORIGIN).send({ verified: true })).status, 401);
  assert.equal((await User.findById(op.id).lean())!.verified, false);
});

test("B20b admin account-management guards (suspend invalidates sessions; no self-service)", async () => {
  const admin = await register("user", "adm2"); await makeAdmin(admin);
  const victim = await register("user", "victim");
  assert.equal((await victim.agent.get("/api/users/me")).status, 200);
  const s = await admin.agent.patch(`/api/admin/users/${victim.id}/status`).set("Origin", ORIGIN).send({ status: "suspended" });
  assert.equal(s.status, 200);
  assert.equal((await victim.agent.get("/api/users/me")).status, 401);
  const login = await request(app).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: victim.email, password: PASSWORD });
  assert.ok(login.status >= 400, "suspended account must not log in");
  assert.equal((await admin.agent.patch(`/api/admin/users/${admin.id}/status`).set("Origin", ORIGIN).send({ status: "suspended" })).status, 403);
  assert.equal((await admin.agent.patch(`/api/admin/users/${admin.id}/role`).set("Origin", ORIGIN).send({ role: "user" })).status, 403);
  void makeVerifiedOperator;
});
