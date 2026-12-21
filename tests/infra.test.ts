import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import request from "supertest";
import { connectDatabase } from "../src/config/database";
import { Batch, Order, Payment } from "../src/models";
import { runSeed, seedId, verifyIntegrity } from "../scripts/seed/run";
import { app, boot, cleanup } from "./helpers";

before(boot);
after(async () => { await cleanup(); await mongoose.disconnect(); });

test("B01 local server startup", async () => {
  const port = 5055;
  const child = spawn(process.execPath, ["--import", "tsx", "src/local.ts"], { env: { ...process.env, PORT: String(port) }, stdio: "ignore" });
  try {
    let ok = false;
    for (let i = 0; i < 40 && !ok; i++) {
      await new Promise((r) => setTimeout(r, 500));
      ok = await fetch(`http://localhost:${port}/api/health`).then((r) => r.ok, () => false);
    }
    assert.ok(ok, "server did not answer on /api/health");
  } finally { child.kill(); }
});

test("B02 existing health endpoint keeps its CP-01 contract", async () => {
  const r = await request(app).get("/api/health");
  assert.equal(r.status, 200);
  assert.equal(r.body.success, true);
  assert.equal(r.body.message, "API operational");
  assert.equal(r.body.data.status, "ok");
  assert.equal(typeof r.body.data.version, "string");
  assert.equal(typeof r.body.data.uptimeSeconds, "number");
});

test("B03 genuine MongoDB connectivity", async () => {
  const r = await request(app).get("/api/health/db");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { success: true, message: "Database reachable", data: { database: "connected" } });
  const m = await connectDatabase();
  assert.equal((await m.connection.db!.admin().ping()).ok, 1);
});

test("B04 MongoDB connection reuse", async () => {
  const a = await connectDatabase(), b = await connectDatabase();
  assert.equal(a, b);
  assert.equal(mongoose.connections.length, 1);
  // serverStatus is not permitted for the app user, so count pool events emitted by the driver instead.
  let created = 0;
  const client = a.connection.getClient();
  const onCreate = () => { created++; };
  client.on("connectionCreated", onCreate);
  const burst = () => Promise.all(Array.from({ length: 40 }, () => request(app).get("/api/batches?perPage=1")));
  await burst();
  const firstBurst = created;
  await burst();
  client.off("connectionCreated", onCreate);
  assert.ok(firstBurst <= 5, `first burst opened ${firstBurst} connections (max pool 5)`);
  assert.ok(created - firstBurst <= 1, "second burst should reuse pooled connections");
});

test("B05 database model validation", async () => {
  const base = { title: "ZZ-TEST invalid", cropId: new mongoose.Types.ObjectId(), operatorId: new mongoose.Types.ObjectId(), harvestDate: new Date(), district: "Dhaka", image: "/images/x.webp", totalKg: 10, soldKg: 0, pricePerKg: 10, minOrderKg: 1, deliveryCharge: 0 };
  for (const bad of [{ soldKg: 11 }, { soldKg: -1 }, { totalKg: 0 }, { pricePerKg: -5 }, { deliveryCharge: -1 }, { minOrderKg: 20 }, { status: "sold_out" }]) {
    await assert.rejects(new Batch({ ...base, ...bad }).validate(), Error, JSON.stringify(bad));
  }
  await assert.rejects(new Order({ quantityKg: -1 }).validate());
  await assert.rejects(new Payment({ transactionId: "x", gatewayStatus: "PAID" }).validate());
  await new Batch(base).validate();
});

test("B06 deterministic seed execution", async () => {
  const rep = await runSeed();
  assert.ok(rep.users >= 12, "12 seeded demo users plus any evaluator accounts"); assert.equal(rep.crops, 12); assert.equal(rep.batches, 21);
  assert.ok(rep.orders >= 12 && rep.payments >= 12);
  const b = await Batch.findById(seedId("b-001")).lean();
  assert.ok(b, "deterministic id b-001 must exist");
  assert.equal(b.title, "Rajshahi Himsagar – Orchard Pick");
  assert.equal(seedId("b-001").toHexString(), seedId("b-001").toHexString());
});

test("B07 repeat seed without duplication", async () => {
  const counts = async () => [await Batch.countDocuments({ isDemo: true }), await Order.countDocuments({ isDemo: true }), await Payment.countDocuments({ isDemo: true })];
  const before = await counts();
  const rep = await runSeed();
  assert.deepEqual(await counts(), before);
  assert.deepEqual(Object.values(rep.created), [0, 0, 0, 0, 0]);
});

test("B08 referential integrity, inventory and financial classification", async () => {
  const problems = await verifyIntegrity();
  assert.deepEqual(problems, []);
  assert.equal(await Payment.countDocuments({ isDemo: true, synthetic: { $ne: true } }), 0);
});
