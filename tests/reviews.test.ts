import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { Order } from "../src/models";
import { applyGatewayResult, createPaymentRecord } from "../src/modules/payment/payment.service";
import { ORIGIN, app, batchBody, boot, cleanup, makeAdmin, makeVerifiedOperator, newCrop, orderBody, register, type Actor } from "./helpers";

/** R10 optional feature "Rating & Review" + SCA-01 G-09 / G-10 / G-18 server regressions. */
let admin: Actor, op: Actor, op2: Actor, buyer: Actor, buyer2: Actor, cropId: string;
before(async () => {
  await boot();
  admin = await register("user", "radm"); await makeAdmin(admin);
  op = await register("operator", "rop"); await makeVerifiedOperator(admin, op);
  op2 = await register("operator", "rop2"); await makeVerifiedOperator(admin, op2);
  buyer = await register("user", "rbuy"); buyer2 = await register("user", "rbuy2");
  cropId = (await newCrop(admin)).id;
});
after(async () => { await cleanup(); await mongoose.disconnect(); });
const J = (t: request.Test) => t.set("Origin", ORIGIN);

async function paidOrder(who: Actor, owner: Actor = op, qty = 10) {
  const b = (await J(owner.agent.post("/api/batches")).send(batchBody(cropId, { totalKg: 100 }))).body.data as { id: string };
  const o = (await J(who.agent.post("/api/orders")).send(orderBody(b.id, { quantityKg: qty }))).body.data as { id: string; amount: number };
  const p = await createPaymentRecord(who.id, o.id, "bKash");
  assert.equal((await applyGatewayResult({ transactionId: p.transactionId, status: "VALID", amount: o.amount })).outcome, "confirmed");
  return { b, o };
}
const status = (owner: Actor, id: string, to: string) => J(owner.agent.patch(`/api/batches/${id}/status`)).send({ status: to });
async function deliveredOrder(who: Actor, owner: Actor = op) {
  const r = await paidOrder(who, owner);
  assert.equal((await status(owner, r.b.id, "dispatched")).status, 200); assert.equal((await status(owner, r.b.id, "delivered")).status, 200);
  return r;
}
const post = (who: Actor, id: string, body: unknown) => J(who.agent.post(`/api/orders/${id}/review`)).send(body as object);

test("RV01 only a delivered, paid order owned by the buyer can be reviewed", async () => {
  const early = await paidOrder(buyer);                                   // confirmed, not delivered yet
  const r0 = await post(buyer, early.o.id, { rating: 5, comment: "too early" });
  assert.equal(r0.status, 409); assert.equal(r0.body.error.code, "INVALID_STATE");
  assert.equal((await J(buyer.agent.get(`/api/orders/${early.o.id}`))).body.data.canReview, false);
  const done = await deliveredOrder(buyer);
  assert.equal((await J(buyer.agent.get(`/api/orders/${done.o.id}`))).body.data.canReview, true);
  const ok = await post(buyer, done.o.id, { rating: 4, comment: "Fresh and well packed." });
  assert.equal(ok.status, 201); assert.equal(ok.body.data.rating, 4);
  const mine = (await J(buyer.agent.get(`/api/orders/${done.o.id}`))).body.data;
  assert.equal(mine.canReview, false); assert.equal(mine.review.comment, "Fresh and well packed.");
  // pending/unpaid and cancelled orders are not reviewable either
  const unpaid = (await J(buyer.agent.post("/api/orders")).send(orderBody(done.b.id, { quantityKg: 5 }))).body.data;
  assert.ok(!unpaid || (await post(buyer, unpaid.id, { rating: 5 })).status === 409);
});

test("RV02 access control: guest 401, operator 403, admin 403, another buyer cannot see the order (404)", async () => {
  const d = await deliveredOrder(buyer);
  assert.equal((await J(request(app).post(`/api/orders/${d.o.id}/review`)).send({ rating: 5 })).status, 401);
  assert.equal((await post(op, d.o.id, { rating: 5 })).status, 403);
  assert.equal((await post(admin, d.o.id, { rating: 5 })).status, 403);
  assert.equal((await post(buyer2, d.o.id, { rating: 1, comment: "not mine" })).status, 404);
  assert.equal(await Order.countDocuments({ _id: d.o.id, "review.rating": { $exists: true } }), 0, "no foreign write happened");
  assert.equal((await post(buyer, d.o.id, { rating: 5 })).status, 201);
  for (const m of ["put", "delete"] as const) {
    const t = J((buyer2.agent as unknown as Record<string, (u: string) => request.Test>)[m](`/api/orders/${d.o.id}/review`));
    assert.equal((await (m === "put" ? t.send({ rating: 1 }) : t)).status, 404, `buyer2 cannot ${m}`);
    assert.equal((await J((op.agent as unknown as Record<string, (u: string) => request.Test>)[m](`/api/orders/${d.o.id}/review`))).status, 403, `operator cannot ${m}`);
  }
  assert.equal((await Order.findById(d.o.id).lean())!.review!.rating, 5, "review untouched by the failed attempts");
});

test("RV03 validation: rating 1-5 whole numbers, comment length, unknown fields, one review per order", async () => {
  const d = await deliveredOrder(buyer);
  for (const bad of [{ rating: 0 }, { rating: 6 }, { rating: 3.5 }, { rating: "5" }, { rating: -1 }, {}, { rating: null }, { rating: 5, comment: "x".repeat(501) }, { rating: 5, comment: 7 }, { rating: 5, role: "admin" }, { rating: 5, buyerEmail: "x@y.z" }]) {
    assert.equal((await post(buyer, d.o.id, bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(await Order.countDocuments({ _id: d.o.id, "review.rating": { $exists: true } }), 0);
  assert.equal((await post(buyer, d.o.id, { rating: 5 })).status, 201);                        // comment optional
  const dup = await post(buyer, d.o.id, { rating: 1, comment: "again" });
  assert.equal(dup.status, 409); assert.equal(dup.body.error.code, "CONFLICT");
  assert.equal((await Order.findById(d.o.id).lean())!.review!.rating, 5);
  // two simultaneous first reviews: exactly one wins
  const d2 = await deliveredOrder(buyer);
  const rs = await Promise.all([1, 2, 3, 4].map((n) => post(buyer, d2.o.id, { rating: n })));
  assert.equal(rs.filter((r) => r.status === 201).length, 1); assert.equal(rs.filter((r) => r.status === 409).length, 3);
});

test("RV04 edit and delete own review; stored text is plain text (script tags are data, never markup)", async () => {
  const d = await deliveredOrder(buyer);
  const xss = `<script>alert(1)</script><img src=x onerror=alert(1)> \u0000 ok`;
  const c = await post(buyer, d.o.id, { rating: 3, comment: xss });
  assert.equal(c.status, 201); assert.ok(!c.body.data.comment.includes("\u0000"), "control characters stripped");
  assert.match(c.headers["content-type"], /application\/json/, "returned as JSON data, never HTML");
  const u = await J(buyer.agent.put(`/api/orders/${d.o.id}/review`)).send({ rating: 5, comment: "Edited" });
  assert.equal(u.status, 200); assert.equal(u.body.data.rating, 5); assert.equal(u.body.data.comment, "Edited");
  assert.ok(new Date(u.body.data.updatedAt) >= new Date(u.body.data.createdAt));
  assert.equal((await J(buyer.agent.put(`/api/orders/${d.o.id}/review`)).send({ rating: 9 })).status, 400);
  const del = await J(buyer.agent.delete(`/api/orders/${d.o.id}/review`)); assert.equal(del.status, 200);
  assert.equal((await J(buyer.agent.delete(`/api/orders/${d.o.id}/review`))).status, 404, "deleting twice is a clean 404");
  assert.equal((await J(buyer.agent.get(`/api/orders/${d.o.id}`))).body.data.canReview, true, "after deleting, the buyer may review again");
});

test("RV05 public review list and farm rating: correct average, no private data, empty state", async () => {
  const e = await deliveredOrder(buyer2, op2);
  const empty = await J(request(app).get(`/api/batches/${e.b.id}/reviews`));
  assert.equal(empty.status, 200); assert.equal(empty.body.data.summary.count, 0); assert.equal(empty.body.data.summary.average, 0); assert.deepEqual(empty.body.data.items, []);
  // two reviews on two different batches of the same farm: 5 and 2 -> farm average 3.5
  const a = await deliveredOrder(buyer, op2), b = await deliveredOrder(buyer2, op2);
  assert.equal((await post(buyer, a.o.id, { rating: 5, comment: "Great <b>mango</b>" })).status, 201);
  assert.equal((await post(buyer2, b.o.id, { rating: 2, comment: "Late." })).status, 201);
  const pub = await J(request(app).get(`/api/batches/${a.b.id}/reviews`));
  assert.equal(pub.body.data.summary.count, 1); assert.equal(pub.body.data.summary.average, 5);
  const raw = JSON.stringify(pub.body); assert.ok(!/@|buyerEmail|contactPhone|deliveryAddress|orderId|"id"/.test(raw), "no e-mail, phone, address or ids are published");
  assert.match(pub.body.data.items[0].reviewer, /^\S+( \S\.)?$/);
  // the farm's average rating appears on its OPEN batch cards (list + latest + detail)
  const open = (await J(op2.agent.post("/api/batches")).send(batchBody(cropId))).body.data as { id: string };
  const list = await J(request(app).get("/api/batches?limit=50"));
  const card = (list.body.data.items as Array<{ id: string; farmRating: { average: number; count: number } | null }>).find((x) => x.id === open.id);
  assert.deepEqual(card?.farmRating, { average: 3.5, count: 2 }, "farm average across all of the farm's reviewed orders");
  const latest = (await J(request(app).get("/api/batches/latest?limit=6"))).body.data as Array<{ id: string; farmRating: unknown }>;
  assert.deepEqual(latest.find((x) => x.id === open.id)?.farmRating, { average: 3.5, count: 2 });
  const one = await J(request(app).get(`/api/batches/${a.b.id}`)); assert.deepEqual(one.body.data.farmRating, { average: 3.5, count: 2 });
  assert.equal((await J(request(app).get("/api/batches/000000000000000000000000/reviews"))).status, 404);
  assert.equal((await J(request(app).get(`/api/batches/${a.b.id}/reviews?page=0`))).status, 400);
});

test("G-09/G-10/G-18 operator district on the batch DTO, operator-only batch orders, spec-named AI route", async () => {
  const b = (await J(op.agent.post("/api/batches")).send(batchBody(cropId))).body.data as { id: string };
  const pub = (await J(request(app).get(`/api/batches/${b.id}`))).body.data;
  assert.equal(typeof pub.operatorDistrict, "string"); assert.ok(pub.operatorDistrict.length > 0);
  assert.ok(!/phone|email|address/i.test(JSON.stringify(Object.keys(pub).filter((k) => k.startsWith("operator")))), "only name/district/verified are public");
  assert.equal((await J(op.agent.get(`/api/batches/${b.id}/orders`))).status, 200);
  assert.equal((await J(admin.agent.get(`/api/batches/${b.id}/orders`))).status, 403, "spec table: operator only");
  assert.equal((await J(buyer.agent.get(`/api/batches/${b.id}/orders`))).status, 403);
  assert.equal((await J(op2.agent.get(`/api/batches/${b.id}/orders`))).status, 403, "another operator's batch");
  assert.equal((await J(request(app).get(`/api/batches/${b.id}/orders`))).status, 401);
  assert.equal((await J(request(app).post("/api/ai/chat")).send({ message: "hi" })).status, 401, "/api/ai/chat exists and is verifyToken-protected");
  assert.equal((await J(op.agent.post("/api/ai/chat")).send({ message: "hi" })).status, 403, "operators cannot use the buyer assistant");
});
