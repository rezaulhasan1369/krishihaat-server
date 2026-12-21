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

/*
 * Challenge 2 — bearer-JWT authorization (the four named middleware):
 *
 *   verifyToken     valid, signed, session-bound bearer JWT + active account            -> 401 otherwise
 *   verifyUser      the authenticated account is a buyer ("user")                        -> 403 otherwise
 *   verifyOperator  the authenticated account is an operator that an admin has verified  -> 403 otherwise
 *   verifyAdmin     the authenticated account is an administrator                        -> 403 otherwise
 *
 * Better Auth session COOKIES are used to establish, renew (GET /api/auth/token) and end a session. They are NEVER a
 * credential for business routes: a request without a valid bearer JWT is rejected with 401 even when a valid session
 * cookie accompanies it, and a malformed/forged/expired/revoked JWT is rejected even when the cookie is valid.
 * A Better Auth *session token* presented as a bearer (a non-JWT value) is not accepted either.
 */

const wrap = (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler => (req, res, next) => { fn(req, res, next).catch(next); };
const looksLikeJwt = (t: string) => /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(t);

/** Returns the user id a valid, live, session-bound JWT belongs to, or null. Never reads cookies. */
async function userIdFromBearer(req: Request): Promise<string | null> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
  if (!bearer || !looksLikeJwt(bearer)) return null;
  const auth = await getAuth();
  // Signed JWT (issued by GET /api/auth/token): verify signature, issuer, audience and expiry.
  const payload = await auth.api.verifyJWT({ body: { token: bearer } }).then((r) => r?.payload ?? null).catch(() => null);
  const sub = payload && typeof payload.sub === "string" ? payload.sub : null;
  const sid = payload && typeof payload.sid === "string" ? payload.sid : null;
  if (!sub || !isId(sub) || !sid) return null; // tokens without a session binding are not accepted
  // The JWT is only as alive as its session. Logout, suspension (sessions deleted) and expiry revoke it immediately.
  const live = await mongoose.connection.db!.collection("session").findOne({ _id: (isId(sid) ? new mongoose.Types.ObjectId(sid) : sid) as never, expiresAt: { $gt: new Date() } }, { projection: { userId: 1 } });
  if (!live || String(live.userId) !== sub) return null;
  return sub;
}

async function load(req: Request): Promise<AuthUser | null> {
  const id = await userIdFromBearer(req);
  if (!id) return null;
  // The authoritative role/verification/status is ALWAYS read from the database, never from a token claim.
  const doc = await User.findById(id).lean<UserDoc>();
  if (!doc) return null;
  return { id: String(doc._id), role: doc.role as Role, verified: !!doc.verified && doc.isVerified !== false, status: doc.status, name: doc.name, email: doc.email, doc };
}

/** Public endpoints that behave differently for a signed-in caller (e.g. admins see inactive crops). A missing/invalid token simply means "anonymous". */
export const optionalToken: RequestHandler = wrap(async (req, _res, next) => {
  const u = await load(req);
  if (u && u.status === "active") req.user = u;
  next();
});

/** 401 unless a valid session-bound bearer JWT for an active account is presented. */
export const verifyToken: RequestHandler = wrap(async (req, _res, next) => {
  const u = await load(req);
  if (!u) throw new AppError("UNAUTHENTICATED", "Please log in to continue.");
  if (u.status !== "active") throw new AppError("ACCOUNT_SUSPENDED", "This account is suspended.");
  req.user = u;
  next();
});

/** Generic role gate; use after verifyToken. */
export const requireRole = (...roles: Role[]): RequestHandler => (req, _res, next) => {
  if (!req.user) return next(new AppError("UNAUTHENTICATED", "Please log in to continue."));
  if (!roles.includes(req.user.role)) return next(forbidden(`This action requires the ${roles.join(" or ")} role.`));
  next();
};

/** Buyer account (role "user"). */
export const verifyUser: RequestHandler = requireRole("user");
/** Administrator account. */
export const verifyAdmin: RequestHandler = requireRole("admin");
/** Operator account that an admin has verified. Administrators are deliberately NOT allowed to act as operators (no impersonation). */
export const verifyOperator: RequestHandler = (req, _res, next) => {
  const u = req.user;
  if (!u) return next(new AppError("UNAUTHENTICATED", "Please log in to continue."));
  if (u.role !== "operator") return next(forbidden("Only verified operators can manage harvest batches. Administrators have read-only access."));
  if (!u.verified) return next(new AppError("OPERATOR_NOT_VERIFIED", "Your operator account is awaiting admin verification."));
  next();
};
