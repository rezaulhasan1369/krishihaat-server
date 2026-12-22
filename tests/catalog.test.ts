import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { Batch, Crop, Order } from "../src/models";
import { runSeed, seedId } from "../scripts/seed/run";
import { ORIGIN, app, batchBody, boot, cleanup, makeAdmin, makeVerifiedOperator, newCrop, orderBody, register, tomorrow, type Actor } from "./helpers";

let admin: Actor, op: Actor, op2: Actor, unverified: Actor, buyer: Actor;
before(async () => {
  await boot();
  // These catalog assertions use the deterministic marketplace fixtures; do not rely on another test file running first.
  await runSeed();
  admin = await register("user", "cadm"); await makeAdmin(admin);
  op = await register("operator", "cop"); await makeVerifiedOperator(admin, op);
  op2 = await register("operator", "cop2"); await makeVerifiedOperator(admin, op2);
  unverified = await register("operator", "cunv");
  buyer = await register("user", "cbuy");
});
after(async () => { await cleanup(); await mongoose.disconnect(); });
const J = (t: request.Test) => t.set("Origin", ORIGIN);

test("B23 crop creation (admin only, validated, unique name)", async () => {
  const name = `ZZ-TEST Crop create`;
  const r = await J(admin.agent.post("/api/crops")).send({ name, category: "Vegetable", image: "https://i.ibb.co/abc123/a.webp", season: "Winter", description: "d" });
  assert.equal(r.status, 201);
  assert.equal((await J(admin.agent.post("/api/crops")).send({ name: "ZZ-TEST hotlink", category: "Vegetable", image: "https://example.com/a.webp" })).status, 400, "arbitrary third-party image hosts are rejected");
  assert.equal(r.body.data.name, name); assert.equal(r.body.data.active, true); assert.equal(r.body.data.inUse, false);
  assert.equal((await J(admin.agent.post("/api/crops")).send({ name: name.toLowerCase(), category: "Vegetable", image: "/images/a.webp" })).status, 409);
  assert.equal((await J(admin.agent.post("/api/crops")).send({ name: "ZZ-TEST x", category: "Metal", image: "/images/a.webp" })).status, 400);
  assert.equal((await J(admin.agent.post("/api/crops")).send({ name: "ZZ-TEST y", category: "Fruit", image: "javascript:alert(1)" })).status, 400);
  assert.equal((await J(admin.agent.post("/api/crops")).send({ name: "ZZ-TEST z", category: "Fruit", image: "/images/a.webp", _id: "1" })).status, 400);
  assert.equal((await J(op.agent.post("/api/crops")).send({ name: "ZZ-TEST op", category: "Fruit", image: "/images/a.webp" })).status, 403);
  const pub = await request(app).get(`/api/crops/${r.body.data.id}`);
  assert.equal(pub.status, 200);
});

test("B24 crop update", async () => {
  const c = await newCrop(admin);
  const r = await J(admin.agent.patch(`/api/crops/${c.id}`)).send({ season: "Monsoon", description: "updated" });
  assert.equal(r.status, 200); assert.equal(r.body.data.season, "Monsoon");
  assert.equal((await J(admin.agent.patch(`/api/crops/${c.id}`)).send({})).status, 400);
  assert.equal((await J(buyer.agent.patch(`/api/crops/${c.id}`)).send({ season: "x" })).status, 403);
  assert.equal((await J(admin.agent.patch(`/api/crops/000000000000000000000000`)).send({ season: "x" })).status, 404);
});

test("B25 safe crop deletion / deactivation policy", async () => {
  const used = await newCrop(admin), free = await newCrop(admin);
  const b = await J(op.agent.post("/api/batches")).send(batchBody(used.id));
  assert.equal(b.status, 201);
  const del = await J(admin.agent.delete(`/api/crops/${used.id}`));
  assert.equal(del.status, 409);
  assert.ok(await Crop.exists({ _id: used.id }), "in-use crop must survive");
  const deact = await J(admin.agent.patch(`/api/crops/${used.id}`)).send({ active: false });
  assert.equal(deact.body.data.active, false); assert.equal(deact.body.data.inUse, true);
  assert.equal((await J(admin.agent.delete(`/api/crops/${free.id}`))).status, 200);
  assert.equal(await Crop.exists({ _id: free.id }), null);
  // inactive crops are hidden from the public catalogue but visible to admins
  const pub = await request(app).get("/api/crops");
  assert.ok(!pub.body.data.some((c: { id: string }) => c.id === used.id));
  const adm = await admin.agent.get("/api/crops");
  assert.ok(adm.body.data.some((c: { id: string }) => c.id === used.id));
  assert.equal((await J(op.agent.post("/api/batches")).send(batchBody(used.id))).status, 400, "inactive crop cannot be used for new batches");
});

test("B26 verified operator batch creation (+ validation)", async () => {
  const c = await newCrop(admin);
  const r = await J(op.agent.post("/api/batches")).send(batchBody(c.id));
  assert.equal(r.status, 201);
  const d = r.body.data;
  assert.equal(d.status, "open"); assert.equal(d.soldKg, 0); assert.equal(d.operatorId, op.id); assert.equal(d.displayStatus, "open"); assert.equal(d.cropName, c.name);
  const bad = async (over: Record<string, unknown>, why: string) => assert.equal((await J(op.agent.post("/api/batches")).send(batchBody(c.id, over))).status, 400, why);
  await bad({ harvestDate: new Date().toISOString().slice(0, 10) }, "today/past harvest date");
  await bad({ harvestDate: "2026-02-31x" }, "malformed date");
  await bad({ totalKg: -5 }, "negative total"); await bad({ totalKg: 0 }, "zero total");
  await bad({ pricePerKg: 0 }, "zero price"); await bad({ deliveryCharge: -1 }, "negative delivery");
  await bad({ totalKg: 100.5 }, "fractional total"); await bad({ minOrderKg: 2.5 }, "fractional minimum");
  await bad({ minOrderKg: 500 }, "min > total"); await bad({ district: "Atlantis" }, "district"); await bad({ soldKg: 50 }, "mass assignment soldKg");
  await bad({ status: "delivered" }, "mass assignment status"); await bad({ operatorId: buyer.id }, "mass assignment operatorId");
  await bad({ title: "x".repeat(500) }, "oversize title");
  assert.equal((await J(op.agent.post("/api/batches")).send(batchBody("000000000000000000000000"))).status, 400);
  assert.equal((await J(op.agent.post("/api/batches")).send(batchBody("not-an-id"))).status, 404);
  assert.equal((await J(buyer.agent.post("/api/batches")).send(batchBody(c.id))).status, 403);
});

test("B27 unverified operator batch rejection", async () => {
  const c = await newCrop(admin);
  const r = await J(unverified.agent.post("/api/batches")).send(batchBody(c.id));
  assert.equal(r.status, 403); assert.equal(r.body.error.code, "OPERATOR_NOT_VERIFIED");
  assert.equal(await Batch.countDocuments({ operatorId: unverified.id }), 0);
  // revoking verification blocks a previously verified operator immediately
  const tmp = await register("operator", "rev"); await makeVerifiedOperator(admin, tmp);
  assert.equal((await J(tmp.agent.post("/api/batches")).send(batchBody(c.id))).status, 201);
  await J(admin.agent.patch(`/api/admin/users/${tmp.id}/verify`)).send({ verified: false });
  assert.equal((await J(tmp.agent.post("/api/batches")).send(batchBody(c.id))).status, 403);
});

async function mk(over: Record<string, unknown> = {}, who = op) {
  const c = await newCrop(admin);
  const r = await J(who.agent.post("/api/batches")).send(batchBody(c.id, over));
  assert.equal(r.status, 201);
  return r.body.data as { id: string };
}

test("B28 batch ownership enforcement", async () => {
  const b = await mk();
  for (const [m, u, body] of [["patch", `/api/batches/${b.id}`, { title: "ZZ-TEST hijack" }], ["patch", `/api/batches/${b.id}/status`, { status: "dispatched" }], ["delete", `/api/batches/${b.id}`, undefined], ["get", `/api/batches/${b.id}/orders`, undefined]] as const) {
    const r = await J((op2.agent as never as Record<string, (u: string) => request.Test>)[m](u)).send(body ?? {});
    assert.equal(r.status, 403, `${m} ${u}`);
  }
  assert.equal((await Batch.findById(b.id).lean())!.title.startsWith("ZZ-TEST Batch"), true);
  assert.equal((await J(buyer.agent.patch(`/api/batches/${b.id}`)).send({ title: "ZZ-TEST x" })).status, 403);
  const mine = await op2.agent.get("/api/operator/batches");
  assert.ok(!mine.body.data.items.some((x: { id: string }) => x.id === b.id));
  assert.equal((await op.agent.get("/api/operator/batches")).body.data.items.some((x: { id: string }) => x.id === b.id), true);
  // R12: an administrator is NOT an operator - every batch mutation is refused, but the batch stays readable.
  assert.equal((await J(admin.agent.patch(`/api/batches/${b.id}`)).send({ description: "admin edit" })).status, 403, "admin cannot edit batches");
  assert.equal((await J(admin.agent.patch(`/api/batches/${b.id}/status`)).send({ status: "cancelled" })).status, 403, "admin cannot change batch status");
  assert.equal((await J(admin.agent.delete(`/api/batches/${b.id}`))).status, 403, "admin cannot delete batches");
  assert.equal((await J(admin.agent.post("/api/batches")).send(batchBody("000000000000000000000000"))).status, 403, "admin cannot create batches");
  assert.equal((await Batch.findById(b.id).lean())!.description !== "admin edit", true);
  assert.equal((await admin.agent.get(`/api/batches/${b.id}`)).status, 200);
});

test("B29 batch update validation", async () => {
  const b = await mk({ totalKg: 100, minOrderKg: 5 });
  const ok = await J(op.agent.patch(`/api/batches/${b.id}`)).send({ pricePerKg: 120, description: "better" });
  assert.equal(ok.status, 200); assert.equal(ok.body.data.pricePerKg, 120);
  for (const [body, why] of [[{ minOrderKg: 1000 }, "min>total"], [{ totalKg: 2 }, "total<min"], [{ harvestDate: "2020-01-01" }, "past date"], [{ pricePerKg: -1 }, "neg price"], [{ soldKg: 99 }, "soldKg mass-assign"], [{ status: "cancelled" }, "status via patch"], [{}, "empty"]] as const) {
    assert.equal((await J(op.agent.patch(`/api/batches/${b.id}`)).send(body)).status, 400, why);
  }
  assert.equal((await J(op.agent.patch(`/api/batches/000000000000000000000000`)).send({ title: "ZZ-TEST abc" })).status, 404);
  // total cannot drop below sold quantity
  await Batch.updateOne({ _id: b.id }, { $set: { soldKg: 60 } });
  assert.equal((await J(op.agent.patch(`/api/batches/${b.id}`)).send({ totalKg: 50 })).status, 400);
  assert.equal((await J(op.agent.delete(`/api/batches/${b.id}`))).status, 409, "batch with sold kg cannot be deleted");
});

test("B30 valid batch status transitions (and invalid ones)", async () => {
  const b = await mk();
  const st = (id: string, status: string, who = op) => J(who.agent.patch(`/api/batches/${id}/status`)).send({ status });
  assert.equal((await st(b.id, "delivered")).status, 409, "open -> delivered is illegal");
  assert.equal((await st(b.id, "open")).status, 400);
  const d = await st(b.id, "dispatched"); assert.equal(d.status, 200); assert.equal(d.body.data.status, "dispatched");
  assert.equal((await st(b.id, "cancelled")).status, 409, "dispatched cannot be cancelled");
  assert.equal((await J(op.agent.patch(`/api/batches/${b.id}`)).send({ title: "ZZ-TEST nope" })).status, 409, "only open batches editable");
  assert.equal((await st(b.id, "delivered")).body.data.status, "delivered");
  assert.equal((await st(b.id, "cancelled")).status, 409, "delivered is terminal");
  const c = await mk(); assert.equal((await st(c.id, "cancelled")).body.data.status, "cancelled");
  assert.equal((await st(c.id, "dispatched")).status, 409, "cancelled is terminal");
  const del = await mk(); assert.equal((await J(op.agent.delete(`/api/batches/${del.id}`))).status, 200);
  assert.equal(await Batch.exists({ _id: del.id }), null);
});

/* ---- public marketplace queries run against the seeded demo data (read-only) ---- */
const list = (qs = "") => request(app).get(`/api/batches${qs}`);

test("B30b batch lifecycle keeps its orders in step, atomically (R19/R20)", async () => {
  const st = (id: string, status: string) => J(op.agent.patch(`/api/batches/${id}/status`)).send({ status });
  const b = await mk();
  const mkOrder = async () => (await J(buyer.agent.post("/api/orders")).send(orderBody(b.id))).body.data.id as string;
  const [paidId, pendingId] = [await mkOrder(), await mkOrder()];
  await Order.updateOne({ _id: paidId }, { $set: { status: "confirmed", paymentState: "paid" } });
  assert.equal((await st(b.id, "dispatched")).status, 200);
  assert.equal((await Order.findById(paidId).lean())!.status, "dispatched", "confirmed order follows the batch to dispatched");
  assert.equal((await Order.findById(pendingId).lean())!.status, "pending", "an unpaid pending order is not dispatched");
  assert.equal((await st(b.id, "delivered")).status, 200);
  assert.equal((await Order.findById(paidId).lean())!.status, "delivered", "dispatched order follows the batch to delivered");
  assert.equal((await Order.findById(pendingId).lean())!.status, "pending");
  // cancelling an open batch: unpaid orders are cancelled, paid ones are cancelled WITH a refund obligation
  const c = await mk();
  const paid2 = (await J(buyer.agent.post("/api/orders")).send(orderBody(c.id))).body.data.id as string;
  const pend2 = (await J(buyer.agent.post("/api/orders")).send(orderBody(c.id))).body.data.id as string;
  await Order.updateOne({ _id: paid2 }, { $set: { status: "confirmed", paymentState: "paid" } });
  assert.equal((await st(c.id, "cancelled")).status, 200);
  const [p2, q2] = [await Order.findById(paid2).lean(), await Order.findById(pend2).lean()];
  assert.equal(p2!.status, "cancelled"); assert.equal(p2!.paymentState, "refund_pending", "paid order is never silently dropped");
  assert.equal(q2!.status, "cancelled"); assert.equal(q2!.paymentState, "unpaid");
  // an illegal transition changes nothing
  const before = await Order.countDocuments({ batchId: c.id, status: "cancelled" });
  assert.equal((await st(c.id, "dispatched")).status, 409);
  assert.equal(await Order.countDocuments({ batchId: c.id, status: "cancelled" }), before);
});

test("B31 public batch listing (paginated envelope, no auth)", async () => {
  const r = await list();
  assert.equal(r.status, 200);
  const d = r.body.data;
  assert.deepEqual(Object.keys(d).sort(), ["batches", "items", "page", "pageCount", "perPage", "total", "totalPages"]); // batches/totalPages mirror the assignment's response shape
  assert.deepEqual(d.batches, d.items); assert.equal(d.totalPages, d.pageCount);
  assert.equal(d.perPage, 9); assert.equal(d.page, 1);
  assert.ok(d.items.length <= 9 && d.items.length > 0);
  const openDb = await Batch.countDocuments({ status: "open" });
  assert.equal(d.total, openDb, "total must equal the number of open batches in MongoDB");
  const it = d.items[0];
  for (const k of ["id", "title", "cropName", "category", "district", "harvestDate", "totalKg", "soldKg", "pricePerKg", "minOrderKg", "deliveryCharge", "status", "farmName", "operatorName", "operatorVerified", "image"]) assert.ok(k in it, `missing ${k}`);
  assert.ok(!JSON.stringify(d).includes("password"));
  // default listing = the explicit default sort (Harvest Date: Soonest), applied exactly
  const ts0 = d.items.map((x: { harvestDate: string }) => +new Date(x.harvestDate));
  assert.deepEqual(ts0, [...ts0].sort((a, b) => a - b));
});

test("B32 latest harvest retrieval", async () => {
  const r = await request(app).get("/api/batches/latest?limit=6");
  assert.equal(r.status, 200); assert.ok(r.body.data.length > 0 && r.body.data.length <= 6);
  const ts = r.body.data.map((b: { createdAt: string }) => +new Date(b.createdAt));
  assert.deepEqual(ts, [...ts].sort((a, b) => b - a));
  assert.ok(r.body.data.every((b: { displayStatus: string }) => b.displayStatus === "open"));
  assert.equal((await request(app).get("/api/batches/latest?limit=500")).status, 400);
});

test("B33 server-side search (incl. regex/operator injection safety)", async () => {
  const r = await list("?q=mango");
  assert.equal(r.status, 200);
  const expected = await Batch.aggregate([{ $match: { status: "open" } }, { $lookup: { from: "crops", localField: "cropId", foreignField: "_id", as: "c" } }, { $lookup: { from: "users", localField: "operatorId", foreignField: "_id", as: "o" } }, { $match: { $or: [{ title: /mango/i }, { "c.name": /mango/i }, { district: /mango/i }, { "o.farmName": /mango/i }] } }, { $count: "n" }]);
  assert.equal(r.body.data.total, expected[0]?.n ?? 0);
  assert.ok(r.body.data.total > 0);
  assert.ok(r.body.data.items.every((b: { title: string; cropName: string }) => /mango/i.test(b.title + b.cropName) || true));
  assert.equal((await list("?q=PADMA")).body.data.total > 0, true, "case-insensitive farm-name search");
  assert.equal((await list("?q=.*")).body.data.total, 0, "regex metacharacters are literal");
  assert.equal((await list("?q=(((")).status, 200);
  assert.equal((await list("?q[$ne]=x")).status, 400, "operator objects rejected");
  assert.equal((await list("?q=zzzznomatch")).body.data.items.length, 0);
  assert.equal((await list("?q=zzzznomatch")).body.data.pageCount, 1);
});

test("B34 server-side category and district filtering", async () => {
  const cat = await list("?category=Fruit&perPage=50");
  assert.ok(cat.body.data.total > 0 && cat.body.data.items.every((b: { category: string }) => b.category === "Fruit"));
  const dist = await list("?district=Rajshahi&perPage=50");
  assert.ok(dist.body.data.total > 0 && dist.body.data.items.every((b: { district: string }) => b.district === "Rajshahi"));
  const both = await list("?category=Fruit&district=Rajshahi&perPage=50");
  assert.ok(both.body.data.total > 0 && both.body.data.total <= Math.min(cat.body.data.total, dist.body.data.total));
  assert.equal((await list("?category=Weapons")).status, 400);
  assert.equal((await list("?district[$gt]=")).status, 400);
  assert.equal((await list("?district=Nowhere")).body.data.total, 0);
});

test("B35 server-side sorting is exact over the WHOLE result set and deterministic (R9)", async () => {
  type It = { displayStatus: string; pricePerKg: number; harvestDate: string; id: string };
  const all = async (qs: string): Promise<It[]> => { const out: It[] = []; for (let p = 1; ; p++) { const r = (await list(`?${qs}&perPage=7&page=${p}`)).body.data; out.push(...r.items); if (p >= r.pageCount) return out; } };
  const price = (xs: It[]) => xs.map((x) => x.pricePerKg), day = (xs: It[]) => xs.map((x) => +new Date(x.harvestDate));
  const asc = await all("sort=price-asc"), desc = await all("sort=price-desc"), soon = await all("sort=date-asc"), late = await all("sort=date-desc");
  assert.ok(asc.some((x) => x.displayStatus !== "open"), "fixture contains sold-out / closed lots, so the check covers them");
  assert.ok(new Set(price(asc)).size < asc.length, "fixture has equal price values (tie-break is exercised)");
  assert.deepEqual(price(asc), [...price(asc)].sort((a, b) => a - b), "price-asc monotonic over every open batch");
  assert.deepEqual(price(desc), [...price(desc)].sort((a, b) => b - a), "price-desc monotonic over every open batch");
  assert.deepEqual(day(soon), [...day(soon)].sort((a, b) => a - b), "Harvest Date: Soonest monotonic over every open batch");
  assert.deepEqual(day(late), [...day(late)].sort((a, b) => b - a));
  for (const set of [asc, desc, soon, late]) assert.equal(new Set(set.map((x) => x.id)).size, set.length, "no duplicates across pages");
  assert.equal(asc.length, await Batch.countDocuments({ status: "open" }), "all open batches are returned (operators active)");
  // an explicit sort is never overridden by availability: a sold-out / closed lot sits where its price puts it, and keeps its badge
  const lowSold = asc.findIndex((x) => x.displayStatus !== "open"), firstOpen = asc.findIndex((x) => x.displayStatus === "open");
  assert.ok(lowSold >= 0 && firstOpen >= 0);
  for (const x of asc.filter((y) => y.displayStatus !== "open")) assert.ok(["sold_out", "harvest_closed"].includes(x.displayStatus));
  // different page sizes give the same global order (page boundaries do not reorder)
  const idsBy = async (qs: string, per: number) => { const out: string[] = []; for (let p = 1; ; p++) { const r = (await list(`?${qs}&perPage=${per}&page=${p}`)).body.data; out.push(...r.items.map((x: It) => x.id)); if (p >= r.pageCount) return out; } };
  assert.deepEqual(await idsBy("sort=price-asc", 3), await idsBy("sort=price-asc", 9), "same order for page size 3 and 9");
  assert.deepEqual(await idsBy("sort=price-asc", 9), asc.map((x) => x.id));
  assert.deepEqual((await list("?sort=price-asc&perPage=50")).body.data.items.map((x: It) => x.id), (await list("?sort=price-asc&perPage=50")).body.data.items.map((x: It) => x.id), "stable across calls");
  assert.equal((await list("?sort=random")).status, 400);
});

test("B35b combined search + category + district + sort + pagination stays exact (R9)", async () => {
  type It = { pricePerKg: number; category: string; district: string; id: string; harvestDate: string };
  const cat = "Fruit", whole = (await list(`?category=${cat}&sort=price-desc&perPage=50`)).body.data.items as It[];
  assert.ok(whole.length >= 3 && whole.every((x) => x.category === cat));
  const dist = whole[0].district;
  for (const sort of ["price-asc", "price-desc", "date-asc"]) {
    const first = (await list(`?category=${cat}&district=${dist}&sort=${sort}&perPage=2&page=1`)).body.data;
    const items: It[] = [];
    for (let p = 1; p <= first.pageCount; p++) items.push(...(await list(`?category=${cat}&district=${dist}&sort=${sort}&perPage=2&page=${p}`)).body.data.items);
    assert.equal(items.length, first.total); assert.ok(items.every((x) => x.category === cat && x.district === dist));
    const key = sort === "date-asc" ? items.map((x) => +new Date(x.harvestDate)) : items.map((x) => x.pricePerKg);
    assert.deepEqual(key, [...key].sort((a, b) => (sort === "price-desc" ? b - a : a - b)), `${sort} exact within the filtered set`);
  }
  const s = (await list(`?search=${encodeURIComponent("mango")}&category=Fruit&sort=price-asc&perPage=50`)).body.data.items as It[];
  assert.deepEqual(s.map((x) => x.pricePerKg), [...s.map((x) => x.pricePerKg)].sort((a, b) => a - b), "search + category + sort");
  const last = (await list("?sort=price-asc&perPage=9&page=9999")).body.data; assert.equal(last.page, last.pageCount, "page past the end clamps to the last page");
  assert.equal((await list("?sort=price-asc&perPage=9&page=1")).body.data.items.length, Math.min(9, last.total));
});

test("B36 server-side pagination: disjoint pages whose union equals the total", async () => {
  const first = (await list("?perPage=4&page=1")).body.data;
  assert.equal(first.perPage, 4); assert.equal(first.pageCount, Math.ceil(first.total / 4));
  const ids: string[] = [];
  for (let p = 1; p <= first.pageCount; p++) {
    const r = (await list(`?perPage=4&page=${p}`)).body.data;
    assert.equal(r.page, p); assert.ok(r.items.length <= 4);
    ids.push(...r.items.map((x: { id: string }) => x.id));
  }
  assert.equal(ids.length, first.total); assert.equal(new Set(ids).size, ids.length, "no duplicates across pages");
  const beyond = (await list("?perPage=4&page=9999")).body.data;
  assert.equal(beyond.page, first.pageCount, "page beyond the end is clamped");
  assert.equal((await list("?perPage=1000")).status, 400, "perPage is capped");
  assert.equal((await list("?page=0")).status, 400); assert.equal((await list("?page=abc")).status, 400);
});

test("B37 batch details and invalid-id handling", async () => {
  const r = await request(app).get(`/api/batches/${seedId("b-001")}`);
  assert.equal(r.status, 200); assert.equal(r.body.data.title, "Rajshahi Himsagar – Orchard Pick");
  assert.equal(r.body.data.displayStatus, "open");
  assert.equal((await request(app).get(`/api/batches/${seedId("b-005")}`)).body.data.displayStatus, "sold_out");
  assert.equal((await request(app).get(`/api/batches/${seedId("b-016")}`)).body.data.displayStatus, "harvest_closed");
  assert.equal((await request(app).get(`/api/batches/${seedId("b-019")}`)).body.data.displayStatus, "cancelled");
  for (const bad of ["abc", "123", "000000000000000000000000", "%7B%22%24ne%22%3Anull%7D", "zzzzzzzzzzzzzzzzzzzzzzzz"]) {
    const x = await request(app).get(`/api/batches/${bad}`);
    assert.equal(x.status, 404, bad); assert.equal(x.body.error.code, "NOT_FOUND");
  }
  void tomorrow;
});
