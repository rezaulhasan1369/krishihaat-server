import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { Batch } from "../src/models";
import { ORIGIN, app, batchBody, boot, cleanup, makeAdmin, makeVerifiedOperator, newCrop, orderBody, register, type Actor } from "./helpers";

/**
 * Challenge 2 — verifyToken / verifyUser / verifyOperator / verifyAdmin.
 * Business routes accept ONLY a valid, session-bound bearer JWT. The Better Auth session cookie is used to establish,
 * renew (GET /api/auth/token) and end a session, and is never a credential for a business route.
 */
let admin: Actor, op: Actor, opUnverified: Actor, buyer: Actor, cropId: string, batchId: string, orderId: string;
before(async () => {
  await boot();
  admin = await register("user", "jadm"); await makeAdmin(admin);
  op = await register("operator", "jop"); await makeVerifiedOperator(admin, op);
  opUnverified = await register("operator", "jopu");
  buyer = await register("user", "jbuy");
  cropId = (await newCrop(admin)).id;
  const b = await op.agent.post("/api/batches").set("Origin", ORIGIN).send(batchBody(cropId));
  assert.equal(b.status, 201, JSON.stringify(b.body).slice(0, 150));
  batchId = b.body.data.id;
  const o = await buyer.agent.post("/api/orders").set("Origin", ORIGIN).send(orderBody(batchId));
  assert.equal(o.status, 201, JSON.stringify(o.body).slice(0, 150));
  orderId = o.body.data.id;
});
after(async () => { await cleanup(); await mongoose.disconnect(); });

const ZERO = "000000000000000000000000";
type Role = "user" | "operator" | "admin" | "any";
/** Every protected business endpoint, with the role it requires. (Route, not behaviour: bodies are empty on purpose; auth runs first.) */
const PROTECTED: [method: "get" | "post" | "patch" | "delete", url: string, role: Role][] = [
  ["get", "/api/users/me", "any"], ["patch", "/api/users/me", "any"],
  ["post", "/api/orders", "user"], ["get", "/api/orders/me", "user"], ["get", `/api/orders/${ZERO}`, "any"], ["patch", `/api/orders/${ZERO}/status`, "any"], ["get", `/api/orders/${ZERO}/invoice`, "user"],
  ["post", "/api/payments/initiate", "user"], ["get", "/api/payments/me", "user"], ["get", "/api/payments/verify/KH-AAAAAAAA", "any"], ["get", `/api/payments/${ZERO}`, "any"],
  ["get", "/api/operator/batches", "operator"], ["post", "/api/batches", "operator"], ["patch", `/api/batches/${ZERO}`, "operator"], ["patch", `/api/batches/${ZERO}/status`, "operator"], ["delete", `/api/batches/${ZERO}`, "operator"], ["get", `/api/batches/${ZERO}/orders`, "any"],
  ["get", "/api/admin/batches", "admin"], ["get", "/api/admin/users", "admin"], ["patch", `/api/admin/users/${ZERO}/verify`, "admin"], ["get", "/api/admin/payments", "admin"], ["post", "/api/admin/payments/reconcile-pending", "admin"],
  ["post", "/api/crops", "admin"], ["patch", `/api/crops/${ZERO}`, "admin"], ["delete", `/api/crops/${ZERO}`, "admin"],
  ["get", "/api/dashboard/user", "user"], ["get", "/api/dashboard/operator", "operator"], ["get", "/api/dashboard/admin", "admin"], ["get", "/api/dashboard/admin/analytics", "admin"],
  ["post", "/api/ai/batch-description", "operator"], ["post", "/api/uploads/image", "any"],
];
const call = (method: string, url: string) => (request(app) as unknown as Record<string, (u: string) => request.Test>)[method](url).set("Origin", ORIGIN);
const cookieOf = (a: Actor) => a.cookieAgent.jar.getCookies({ domain: "127.0.0.1", path: "/api/x", secure: false, script: false } as never).map((c) => c.toValueString()).join("; ");
const unauth = (r: request.Response, label: string) => { assert.equal(r.status, 401, `${label} -> ${r.status}`); assert.equal(r.body?.error?.code, "UNAUTHENTICATED", label); };

test("C2-01 no credentials -> 401 on every protected business endpoint", async () => {
  for (const [m, u] of PROTECTED) unauth(await call(m, u).send({}), `${m} ${u}`);
});

test("C2-02 a valid session COOKIE alone never authenticates a business route (no cookie fallback)", async () => {
  const cookie = cookieOf(buyer);
  assert.match(cookie, /session_token/, "the test must really present a live session cookie");
  // sanity: the same cookie IS accepted where it belongs - session renewal and logout live on /api/auth/*
  assert.equal((await request(app).get("/api/auth/get-session").set("Cookie", cookie)).body?.user?.email, buyer.email);
  for (const [m, u] of PROTECTED) unauth(await call(m, u).set("Cookie", cookie).send({}), `cookie-only ${m} ${u}`);
});

test("C2-03 malformed / forged / foreign bearer values are rejected even when a valid session cookie accompanies them", async () => {
  const cookie = cookieOf(buyer);
  const [h, p, s] = buyer.jwt.split(".");
  const forgedRole = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url").toString()), role: "admin" })).toString("base64url");
  const bad: [string, string][] = [
    ["empty bearer", "Bearer "], ["garbage", "Bearer garbage"], ["wrong scheme (Basic)", "Basic Zm9vOmJhcg=="], ["scheme only", "Bearer"],
    ["two segments", `Bearer ${h}.${p}`], ["empty signature (alg none style)", `Bearer ${h}.${p}.`], ["tampered signature", `Bearer ${h}.${p}.${s.slice(0, -3)}AAA`],
    ["forged role claim", `Bearer ${h}.${forgedRole}.${s}`], ["session token (not a JWT)", `Bearer ${buyer.token}`], ["bearer plus junk", `Bearer ${buyer.jwt} extra`],
    ["JWT-shaped nonsense", "Bearer eyJhbGciOi.eyJzdWIiOiJ4In0.c2ln"],
  ];
  for (const [label, header] of bad) for (const [m, u] of [["get", "/api/users/me"], ["get", "/api/orders/me"], ["post", "/api/orders"], ["post", "/api/ai/batch-description"], ["get", "/api/dashboard/user"]] as const) {
    unauth(await call(m, u).set("Cookie", cookie).set("Authorization", header).send({}), `${label}: ${m} ${u}`);
  }
  // control: the genuine JWT with the same cookie works
  assert.equal((await call("get", "/api/users/me").set("Cookie", cookie).set("Authorization", `Bearer ${buyer.jwt}`)).status, 200);
});

test("C2-04 wrong role -> 403 (and the right role passes authentication)", async () => {
  const actors: Record<Exclude<Role, "any">, Actor> = { user: buyer, operator: op, admin };
  for (const [m, u, role] of PROTECTED) {
    if (role === "any") continue;
    for (const [name, who] of Object.entries(actors)) {
      if (name === role) continue;
      const r = await (who.agent as unknown as Record<string, (u: string) => request.Test>)[m](u).set("Origin", ORIGIN).send({});
      assert.equal(r.status, 403, `${name} on ${m} ${u} (needs ${role}) -> ${r.status}`);
      assert.equal(r.body.error.code, "FORBIDDEN", `${m} ${u}`);
    }
  }
  // a batch order list is readable only by its owning operator (admins and buyers are refused)
  assert.equal((await buyer.agent.get(`/api/batches/${batchId}/orders`).set("Origin", ORIGIN)).status, 403);
  assert.equal((await admin.agent.get(`/api/batches/${batchId}/orders`).set("Origin", ORIGIN)).status, 403, "R10 G-10: the batch order list is operator-owner only; admins use the transactions view");
  // an administrator is not an operator (no impersonation), and a buyer is not an operator
  assert.equal((await admin.agent.post("/api/batches").set("Origin", ORIGIN).send(batchBody(cropId))).status, 403);
  // the right role gets past authentication (the request itself may then fail validation, but never 401/403)
  for (const [who, m, u] of [[buyer, "post", "/api/orders"], [op, "post", "/api/batches"], [admin, "post", "/api/crops"]] as const) {
    const r = await (who.agent as unknown as Record<string, (u: string) => request.Test>)[m](u).set("Origin", ORIGIN).send({});
    assert.notEqual(r.status, 401, `${m} ${u}`); assert.notEqual(r.status, 403, `${m} ${u}`);
  }
});

test("C2-05 operator verification is enforced (unverified operator: 403 OPERATOR_NOT_VERIFIED on mutations and the AI generator)", async () => {
  const attempts: [string, string, unknown][] = [["post", "/api/batches", batchBody(cropId)], ["patch", `/api/batches/${batchId}`, { description: "x" }], ["patch", `/api/batches/${batchId}/status`, { status: "harvest_closed" }], ["delete", `/api/batches/${batchId}`, undefined], ["post", "/api/ai/batch-description", { cropId }]];
  for (const [m, u, body] of attempts) {
    const r = await (opUnverified.agent as unknown as Record<string, (u: string) => request.Test>)[m](u).set("Origin", ORIGIN).send(body as object);
    assert.equal(r.status, 403, `${m} ${u} -> ${r.status}`);
    assert.equal(r.body.error.code, "OPERATOR_NOT_VERIFIED", `${m} ${u}`);
  }
  assert.equal((await Batch.findById(batchId).lean())?.status, "open", "the foreign batch was not touched");
  // revoking verification takes effect on the very next request with the SAME token (role/verification come from the database)
  const op2 = await register("operator", "jop2"); await makeVerifiedOperator(admin, op2);
  assert.notEqual((await op2.agent.post("/api/ai/batch-description").set("Origin", ORIGIN).send({})).status, 403);
  assert.equal((await admin.agent.patch(`/api/admin/users/${op2.id}/verify`).set("Origin", ORIGIN).send({ verified: false })).status, 200);
  assert.equal((await op2.agent.post("/api/ai/batch-description").set("Origin", ORIGIN).send({})).status, 403);
});

test("C2-06 buyer AI endpoint is verifyToken + verifyUser (401 / 403); operator AI stays verified-operator-only", async () => {
  const msg = { message: "Do you have tomato harvests?" };
  const expected = [["anonymous", await call("post", "/api/assistant/chat").send(msg), 401], ["cookie-only", await call("post", "/api/assistant/chat").set("Cookie", cookieOf(buyer)).send(msg), 401], ["operator", await op.agent.post("/api/assistant/chat").set("Origin", ORIGIN).send(msg), 403], ["admin", await admin.agent.post("/api/assistant/chat").set("Origin", ORIGIN).send(msg), 403], ["buyer", await buyer.agent.post("/api/assistant/chat").set("Origin", ORIGIN).send(msg), 200]] as const;
  for (const [label, r, status] of expected) assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body).slice(0, 150)}`);
  // an authorised buyer is still bounded by validation
  assert.equal((await buyer.agent.post("/api/assistant/chat").set("Origin", ORIGIN).send({ message: "x".repeat(501) })).status, 400);
  assert.equal((await buyer.agent.post("/api/assistant/chat").set("Origin", ORIGIN).send({})).status, 400);
  unauth(await call("post", "/api/ai/batch-description").send({ cropId }), "anonymous generator");
  assert.equal((await buyer.agent.post("/api/ai/batch-description").set("Origin", ORIGIN).send({ cropId })).status, 403, "buyer cannot use the operator generator");
  assert.equal((await admin.agent.post("/api/ai/batch-description").set("Origin", ORIGIN).send({ cropId })).status, 403, "admin cannot use the operator generator");
});

test("C2-07 public marketplace endpoints stay public (and a bad token does not break them)", async () => {
  for (const url of ["/api/batches", "/api/batches/latest", `/api/batches/${batchId}`, "/api/crops", `/api/crops/${cropId}`, "/api/health", "/api/health/db"]) {
    assert.equal((await request(app).get(url)).status, 200, `anonymous ${url}`);
    assert.equal((await request(app).get(url).set("Authorization", "Bearer garbage")).status, 200, `bad token ${url}`);
  }
  // the optional token only changes WHAT is shown: administrators see inactive crops, anonymous callers do not
  const hidden = await admin.agent.post("/api/crops").set("Origin", ORIGIN).send({ name: `ZZ-TEST Hidden ${Date.now()}`, category: "Fruit", image: "/images/crop-mango.webp", season: "May", description: "t", active: false });
  assert.equal(hidden.status, 201);
  const anon = (await request(app).get("/api/crops")).body.data as { id: string }[];
  const adm = (await admin.agent.get("/api/crops")).body.data as { id: string }[];
  assert.ok(!anon.some((c) => c.id === hidden.body.data.id), "anonymous never sees inactive crops");
  assert.ok(adm.some((c) => c.id === hidden.body.data.id), "an admin bearer sees them");
  assert.ok(!(await request(app).get("/api/crops").set("Cookie", cookieOf(admin))).body.data.some((c: { id: string }) => c.id === hidden.body.data.id), "an admin session cookie alone does not");
});

test("C2-08 the JWT is session-bound and revocable; the cookie renews and ends the session", async () => {
  const u = await register("user", "jrev");
  assert.equal((await u.agent.get("/api/users/me")).status, 200);
  // renewal: the cookie session mints a fresh token without any bearer
  const fresh = (await request(app).get("/api/auth/token").set("Cookie", cookieOf(u))).body.token as string;
  assert.match(fresh, /^eyJ/);
  assert.equal((await call("get", "/api/users/me").set("Authorization", `Bearer ${fresh}`)).status, 200);
  // logout is performed with the cookie; both the old and the freshly renewed JWT die with the session
  assert.equal((await u.cookieAgent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({})).status, 200);
  unauth(await call("get", "/api/users/me").set("Authorization", `Bearer ${u.jwt}`), "old jwt after logout");
  unauth(await call("get", "/api/users/me").set("Authorization", `Bearer ${fresh}`), "renewed jwt after logout");
  assert.equal((await request(app).get("/api/auth/token").set("Cookie", cookieOf(u))).status, 401, "no session -> no token");
  // suspension revokes immediately
  const v = await register("user", "jsus");
  assert.equal((await admin.agent.patch(`/api/admin/users/${v.id}/status`).set("Origin", ORIGIN).send({ status: "suspended" })).status, 200);
  unauth(await call("get", "/api/users/me").set("Authorization", `Bearer ${v.jwt}`), "jwt of a suspended account");
});

test("C2-09 ownership still applies on top of the token (a valid JWT is not blanket access)", async () => {
  const other = await register("user", "jown");
  assert.equal((await other.agent.get(`/api/orders/${orderId}`)).status, 404, "another buyer cannot read the order");
  assert.equal((await other.agent.get(`/api/orders/${orderId}/invoice`)).status, 404, "nor its invoice");
  assert.equal((await buyer.agent.get(`/api/orders/${orderId}`)).status, 200);
});
