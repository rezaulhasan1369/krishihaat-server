import crypto from "node:crypto";
import request from "supertest";
import { createApp } from "../src/app";
import { connectDatabase, ensureIndexes } from "../src/config/database";
import { Batch, Crop, Order, Payment, User } from "../src/models";

export const ORIGIN = "http://localhost:3000";
export const TEST_DOMAIN = "@cp03-test.invalid";
export const PASSWORD = "Passw0rd!x";
const HIGH = { windowMs: 60_000, authMax: 100_000, apiMax: 100_000, writeMax: 100_000, aiMax: 100_000 };
export const app = createApp(HIGH);
export const mkApp = createApp;

export const rnd = () => crypto.randomBytes(4).toString("hex");
export const tomorrow = (days = 2) => new Date(Date.now() + days * 86_400_000 + 6 * 3600_000).toISOString().slice(0, 10);

export async function boot() { await connectDatabase(); await ensureIndexes(); }

export type Agent = ReturnType<typeof request.agent>;
export interface Actor { id: string; email: string; agent: Agent; /** raw cookie-session agent (no bearer attached) */ cookieAgent: Agent; token: string; jwt: string }

/**
 * Business routes accept ONLY a bearer JWT (Challenge 2). This wraps a cookie-session agent so every request to a
 * non-/api/auth path automatically carries the actor's JWT, exactly like the browser client does.
 */
function withBearer(agent: Agent, jwt: () => string): Agent {
  const methods = new Set(["get", "post", "put", "patch", "delete", "head"]);
  return new Proxy(agent, {
    get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (typeof prop === "string" && methods.has(prop) && typeof v === "function") {
        return (url: string, ...rest: unknown[]) => {
          const t = (v as (...a: unknown[]) => request.Test).call(target, url, ...rest);
          if (!String(url).startsWith("/api/auth")) t.set("Authorization", `Bearer ${jwt()}`);
          return t;
        };
      }
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  }) as Agent;
}

/** Registers a throwaway identity through the real Better Auth endpoint (cookie session kept by the agent). */
export async function register(kind: "user" | "operator", tag = "t"): Promise<Actor> {
  const email = `${tag}-${rnd()}${TEST_DOMAIN}`;
  const agent = request.agent(app);
  const body: Record<string, unknown> = { name: `ZZ Test ${tag}`, email, password: PASSWORD, district: "Dhaka", phone: "01711-000000", address: "Test address 1" };
  if (kind === "operator") { body.accountType = "operator"; body.farmName = "ZZ Test Farm"; }
  const r = await agent.post("/api/auth/sign-up/email").set("Origin", ORIGIN).send(body);
  if (r.status !== 200) throw new Error(`register failed ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
  const t = await agent.get("/api/auth/token");
  if (t.status !== 200 || !t.body?.token) throw new Error(`token failed ${t.status}`);
  const actor = { id: r.body.user.id as string, email, cookieAgent: agent, token: r.body.token as string, jwt: t.body.token as string } as Actor;
  actor.agent = withBearer(agent, () => actor.jwt);
  return actor;
}
/** Controlled bootstrap used ONLY by tests: elevate a throwaway account directly in the database (there is no API for this). */
export async function makeAdmin(a: Actor) { await User.updateOne({ _id: a.id }, { $set: { role: "admin" } }); }
export async function makeVerifiedOperator(admin: Actor, op: Actor) {
  const r = await admin.agent.patch(`/api/admin/users/${op.id}/verify`).set("Origin", ORIGIN).send({ verified: true });
  if (r.status !== 200) throw new Error("verify failed " + r.status);
}
export const asJson = (t: request.Test) => t.set("Origin", ORIGIN).set("Content-Type", "application/json");

export async function newCrop(admin: Actor, active = true) {
  const r = await admin.agent.post("/api/crops").set("Origin", ORIGIN).send({ name: `ZZ-TEST Crop ${rnd()}`, category: "Fruit", image: "/images/crop-mango.webp", season: "May", description: "test", active });
  if (r.status !== 201) throw new Error("crop failed " + r.status + JSON.stringify(r.body));
  return r.body.data as { id: string; name: string };
}
export function batchBody(cropId: string, over: Record<string, unknown> = {}) {
  return { title: `ZZ-TEST Batch ${rnd()}`, cropId, description: "test batch", harvestDate: tomorrow(3), district: "Rajshahi", image: "/images/crop-mango.webp", totalKg: 100, pricePerKg: 100, minOrderKg: 5, deliveryCharge: 50, ...over };
}
export function orderBody(batchId: string, over: Record<string, unknown> = {}) {
  return { batchId, quantityKg: 10, deliveryAddress: "House 1, Road 2, Test Area", deliveryDistrict: "Dhaka", contactName: "ZZ Buyer", contactPhone: "01711-123456", ...over };
}

/** Removes ONLY records created by tests (test e-mail domain / ZZ-TEST names). Demo seed data is never touched. */
export async function cleanup() {
  const db = (await connectDatabase()).connection.db!;
  const users = await User.find({ email: { $regex: `${TEST_DOMAIN.replace(".", String.raw`\.`)}$` } }, { _id: 1 }).lean();
  const ids = users.map((u) => u._id);
  const strIds = ids.map(String);
  const batches = await Batch.find({ $or: [{ operatorId: { $in: ids } }, { title: /^ZZ-TEST/ }] }, { _id: 1 }).lean();
  const bIds = batches.map((b) => b._id);
  await Payment.deleteMany({ $or: [{ buyerId: { $in: ids } }, { batchId: { $in: bIds } }] });
  await Order.deleteMany({ $or: [{ buyerId: { $in: ids } }, { batchId: { $in: bIds } }] });
  await Batch.deleteMany({ _id: { $in: bIds } });
  await Crop.deleteMany({ name: /^ZZ-TEST/ });
  await db.collection("session").deleteMany({ userId: { $in: [...ids, ...strIds] as never[] } });
  await db.collection("account").deleteMany({ userId: { $in: [...ids, ...strIds] as never[] } });
  await User.deleteMany({ _id: { $in: ids } });
}
export const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
