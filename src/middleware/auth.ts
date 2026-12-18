import type { NextFunction, Request, RequestHandler, Response } from "express";
import mongoose from "mongoose";
import { getAuth } from "../modules/auth/auth";
import type { Role } from "../constants";
import { User, type UserDoc } from "../models";
import { AppError, forbidden } from "../utils/errors";
import { isId } from "../utils/helpers";

export interface AuthUser { id: string; role: Role; verified: boolean; status: string; name: string; email: string; doc: UserDoc }
declare module "express-serve-static-core" {
  interface Request { user?: AuthUser }
}

/** Express headers -> Fetch Headers (own implementation: better-auth/node is ESM-only). */
function toHeaders(h: Request["headers"]): Headers {
  const out = new Headers();
  for (const [k, v] of Object.entries(h)) {
    if (Array.isArray(v)) v.forEach((x) => out.append(k, x));
    else if (typeof v === "string") out.set(k, v);
  }
  return out;
}
const wrap = (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler => (req, res, next) => { fn(req, res, next).catch(next); };
const looksLikeJwt = (t: string) => /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(t);

async function resolveUserId(req: Request): Promise<string | null> {
  const auth = await getAuth();
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  if (bearer && looksLikeJwt(bearer)) {
    // Signed JWT (issued by GET /api/auth/token): verify signature, issuer, audience and expiry.
    const payload = await auth.api.verifyJWT({ body: { token: bearer } }).then((r) => r?.payload ?? null).catch(() => null);
    const sub = payload && typeof payload.sub === "string" ? payload.sub : null;
    const sid = payload && typeof payload.sid === "string" ? payload.sid : null;
    if (!sub || !isId(sub) || !sid) return null; // tokens without a session binding are not accepted
    // R04: the JWT is only as alive as its session. Logout, suspension (sessions deleted) and expiry revoke it immediately.
    const live = await mongoose.connection.db!.collection("session").findOne({ _id: (isId(sid) ? new mongoose.Types.ObjectId(sid) : sid) as never, expiresAt: { $gt: new Date() } }, { projection: { userId: 1 } });
    if (!live || String(live.userId) !== sub) return null;
    return sub;
  }
  const session = await auth.api.getSession({ headers: toHeaders(req.headers) }).catch(() => null);
  return session?.user?.id ?? null;
}

async function load(req: Request): Promise<AuthUser | null> {
  const id = await resolveUserId(req);
  if (!id) return null;
  // The authoritative role/verification/status is ALWAYS read from the database, never from a token claim.
  const doc = await User.findById(id).lean<UserDoc>();
  if (!doc) return null;
  return { id: String(doc._id), role: doc.role as Role, verified: !!doc.verified, status: doc.status, name: doc.name, email: doc.email, doc };
}

/** Attaches req.user when a valid session/JWT exists; otherwise continues anonymously. */
export const optionalAuth: RequestHandler = wrap(async (req, _res, next) => {
  const u = await load(req);
  if (u && u.status === "active") req.user = u;
  next();
});

/** Requires a valid session or JWT and an active account. */
export const authenticate: RequestHandler = wrap(async (req, _res, next) => {
  const u = await load(req);
  if (!u) throw new AppError("UNAUTHENTICATED", "Please log in to continue.");
  if (u.status !== "active") throw new AppError("ACCOUNT_SUSPENDED", "This account is suspended.");
  req.user = u;
  next();
});

export const requireRole = (...roles: Role[]): RequestHandler => (req, _res, next) => {
  if (!req.user) return next(new AppError("UNAUTHENTICATED", "Please log in to continue."));
  if (!roles.includes(req.user.role)) return next(forbidden(`This action requires the ${roles.join(" or ")} role.`));
  next();
};

/** Only admin-verified operators may publish or modify batches. Administrators are deliberately NOT allowed to mutate batches (no impersonation of operators). */
export const requireVerifiedOperator: RequestHandler = (req, _res, next) => {
  const u = req.user;
  if (!u) return next(new AppError("UNAUTHENTICATED", "Please log in to continue."));
  if (u.role !== "operator") return next(forbidden("Only verified operators can manage harvest batches. Administrators have read-only access."));
  if (!u.verified) return next(new AppError("OPERATOR_NOT_VERIFIED", "Your operator account is awaiting admin verification."));
  next();
};
