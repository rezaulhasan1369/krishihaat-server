import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { ORIGIN, app, batchBody, boot, cleanup, makeAdmin, makeVerifiedOperator, newCrop, register, type Actor } from "./helpers";

/**
 * The assignment text names these API shapes (Challenges 1-3 and the middleware table). The original names are accepted next to ours,
 * with identical behaviour and identical authorization.
 */
let admin: Actor, op: Actor, buyer: Actor, title: string;
before(async () => {
  await boot();
  admin = await register("user", "sca"); await makeAdmin(admin);
  op = await register("operator", "sco"); await makeVerifiedOperator(admin, op);
  buyer = await register("user", "scb");
  const crop = await newCrop(admin);
  title = `ZZ-TEST Spec Contract ${Date.now().toString(36)}`;
  assert.equal((await op.agent.post("/api/batches").set("Origin", ORIGIN).send(batchBody(crop.id, { title }))).status, 201);
});
after(async () => { await cleanup(); await mongoose.disconnect(); });

test("SPEC-01 GET /api/batches accepts search and limit; the page body carries batches, total, page and totalPages", async () => {
  const a = await request(app).get("/api/batches").query({ search: "Spec Contract", limit: 1 });
  assert.equal(a.status, 200, JSON.stringify(a.body).slice(0, 200));
  const d = a.body.data;
  assert.ok(Array.isArray(d.batches) && d.batches.length === 1 && d.batches[0].title.startsWith("ZZ-TEST Spec Contract"));
  assert.equal(d.perPage, 1);
  assert.ok(d.total >= 1 && d.page === 1 && d.totalPages === d.pageCount && d.totalPages >= 1);
  const b = await request(app).get("/api/batches").query({ q: "Spec Contract", perPage: 1 });
  assert.deepEqual(b.body.data.items.map((x: { id: string }) => x.id), d.batches.map((x: { id: string }) => x.id), "q/perPage and search/limit behave the same");
  assert.equal((await request(app).get("/api/batches").query({ limit: 0 })).status, 400);
  assert.equal((await request(app).get("/api/batches").query({ limit: 500 })).status, 400);
  assert.equal((await request(app).get("/api/batches").query({ search: "x".repeat(81) })).status, 400);
  assert.equal((await request(app).get("/api/batches").query({ unknown: 1 })).status, 400, "unknown parameters are still rejected");
});

test("SPEC-02 the default page size is nine and the filters combine with search", async () => {
  const d = (await request(app).get("/api/batches")).body.data;
  assert.equal(d.perPage, 9); assert.ok(d.batches.length <= 9);
  const f = await request(app).get("/api/batches").query({ search: "Spec Contract", category: "Fruit", district: "Rajshahi", sort: "price-asc" });
  assert.equal(f.status, 200); assert.ok(f.body.data.total >= 1);
});

test("SPEC-03 the assignment's API names work with the same role rules: orders/my, payments/my, operator/stats, admin/stats", async () => {
  const get = (a: Actor, u: string) => a.agent.get(u).set("Origin", ORIGIN);
  assert.equal((await get(buyer, "/api/orders/my")).status, 200);
  assert.equal((await get(buyer, "/api/payments/my")).status, 200);
  assert.equal((await get(op, "/api/operator/stats")).status, 200);
  assert.equal((await get(admin, "/api/admin/stats")).status, 200);
  // wrong role -> 403, no token -> 401 (same middleware as the original names)
  assert.equal((await get(op, "/api/orders/my")).status, 403);
  assert.equal((await get(buyer, "/api/operator/stats")).status, 403);
  assert.equal((await get(buyer, "/api/admin/stats")).status, 403);
  assert.equal((await get(op, "/api/admin/stats")).status, 403);
  for (const u of ["/api/orders/my", "/api/payments/my", "/api/operator/stats", "/api/admin/stats"]) assert.equal((await request(app).get(u).set("Origin", ORIGIN)).status, 401, u);
});
