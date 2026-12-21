import { getAuth } from "../auth/auth";
import { connectDatabase } from "../../config/database";
import { Batch, Order, User, type UserDoc } from "../../models";
import { conflict, forbidden, invalidState, notFound } from "../../utils/errors";
import { escapeRegex, oid, pageOf } from "../../utils/helpers";
import { toUserDto } from "../../shared/dto";

export async function updateProfile(userId: string, role: string, patch: Record<string, unknown>) {
  if (patch.farmName !== undefined && role !== "operator") throw forbidden("Only operators have a farm or group name.");
  const u = await User.findByIdAndUpdate(oid(userId), { $set: { ...patch, updatedAt: new Date() } }, { returnDocument: "after", runValidators: true }).lean();
  if (!u) throw notFound("User");
  return toUserDto(u);
}

export async function listUsers(f: { q?: string; role?: string; verified?: "true" | "false"; page: number; perPage?: number }) {
  const perPage = f.perPage ?? 20;
  const match: Record<string, unknown> = {};
  if (f.role) match.role = f.role;
  if (f.verified) { match.role = "operator"; match.verified = f.verified === "true"; }
  if (f.q?.trim()) { const re = { $regex: escapeRegex(f.q.trim()), $options: "i" }; match.$or = [{ name: re }, { email: re }, { farmName: re }]; }
  const total = await User.countDocuments(match);
  const meta = pageOf(f.page, perPage, total);
  const rows = await User.find(match).sort({ createdAt: -1, _id: 1 }).skip((meta.page - 1) * perPage).limit(perPage).lean();
  return { items: rows.map(toUserDto), ...meta };
}

async function target(id: string): Promise<UserDoc> {
  const u = await User.findById(oid(id, "User")).lean<UserDoc>();
  if (!u) throw notFound("User");
  return u;
}

export async function setVerified(id: string, verified: boolean) {
  const u = await target(id);
  if (u.role !== "operator") throw invalidState("Only operator accounts can be verified.");
  const r = await User.findByIdAndUpdate(u._id, { $set: { verified, updatedAt: new Date() } }, { returnDocument: "after" }).lean();
  return toUserDto(r);
}

export async function setStatus(actorId: string, id: string, status: "active" | "suspended") {
  const u = await target(id);
  if (String(u._id) === actorId) throw forbidden("You cannot change your own account status.");
  if (u.role === "admin") throw forbidden("Administrator accounts cannot be suspended here.");
  const r = await User.findByIdAndUpdate(u._id, { $set: { status, updatedAt: new Date() } }, { returnDocument: "after" }).lean();
  if (status === "suspended") {
    // Invalidate every active session immediately.
    const m = await connectDatabase();
    await getAuth();
    await m.connection.db!.collection("session").deleteMany({ $or: [{ userId: String(u._id) }, { userId: u._id }] });
  }
  return toUserDto(r);
}

export async function setRole(actorId: string, id: string, role: "user" | "operator" | "admin") {
  const u = await target(id);
  if (String(u._id) === actorId) throw forbidden("You cannot change your own role.");
  if (u.role === role) return toUserDto(u);
  const [hasBatches, hasOrders] = await Promise.all([Batch.exists({ operatorId: u._id }), Order.exists({ buyerId: u._id })]);
  if (u.role === "operator" && hasBatches) throw conflict("This operator owns harvest batches; the role cannot be changed.");
  if (u.role === "user" && hasOrders && role !== "user") throw conflict("This buyer has orders; the role cannot be changed.");
  const r = await User.findByIdAndUpdate(u._id, { $set: { role, verified: false, updatedAt: new Date() } }, { returnDocument: "after" }).lean();
  return toUserDto(r);
}
