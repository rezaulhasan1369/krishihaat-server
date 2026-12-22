// better-auth is ESM-only. Vercel's CommonJS runtime refuses require() of ESM, so it is loaded with dynamic import().
import { connectDatabase } from "../../config/database";
import { env } from "../../config/env";
import { DISTRICTS } from "../../constants";

const PASSWORD_RULES = [
  [/.{6,128}/, "Password must be 6 to 128 characters."],
  [/[A-Z]/, "Password must contain an uppercase letter."],
  [/[a-z]/, "Password must contain a lowercase letter."],
] as const;

type AuthInstance = Awaited<ReturnType<typeof build>>;

async function build(db: import("mongodb").Db) {
  const [{ betterAuth }, { APIError, createAuthMiddleware }, { mongodbAdapter }, { bearer, jwt }] = await Promise.all([
    import("better-auth"), import("better-auth/api"), import("better-auth/adapters/mongodb"), import("better-auth/plugins"),
  ]);
  return betterAuth({
    appName: "KrishiHaat",
    baseURL: env.authUrl,
    basePath: "/api/auth",
    secret: env.authSecret,
    database: mongodbAdapter(db),
    trustedOrigins: env.clientOrigins,
    emailAndPassword: { enabled: true, minPasswordLength: 6, maxPasswordLength: 128, autoSignIn: true },
    ...(env.google.enabled
      ? { socialProviders: { google: { clientId: env.google.clientId!, clientSecret: env.google.clientSecret!, prompt: "select_account" as const } } }
      : {}),
    // The Better Auth user collection IS the application's `users` collection.
    user: {
      modelName: "users",
      additionalFields: {
        // input:false => a client can NEVER set these through any Better Auth endpoint (sign-up, update-user).
        role: { type: "string", required: false, defaultValue: "user", input: false },
        verified: { type: "boolean", required: false, defaultValue: false, input: false },
        isVerified: { type: "boolean", required: false, defaultValue: false, input: false }, // assignment-named twin of `verified`

        status: { type: "string", required: false, defaultValue: "active", input: false },
        isDemo: { type: "boolean", required: false, defaultValue: false, input: false },
        phone: { type: "string", required: false, input: true },
        address: { type: "string", required: false, input: true },
        district: { type: "string", required: false, input: true },
        farmName: { type: "string", required: false, input: true },
      },
    },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
    advanced: {
      // Frontend and API are different sites on vercel.app (a public suffix), so production cookies must be
      // SameSite=None; Secure. Local development keeps Lax. Bearer/JWT is also supported (see middleware/auth.ts).
      useSecureCookies: env.isProduction,
      defaultCookieAttributes: { sameSite: env.isProduction ? "none" : "lax", secure: env.isProduction, httpOnly: true },
    },
    rateLimit: { enabled: false }, // enforced centrally by express-rate-limit (middleware/rateLimit.ts)
    plugins: [
      bearer(),
      jwt({
        schema: { jwks: { modelName: env.jwksCollection } },
        jwt: {
          issuer: env.authUrl,
          audience: "krishihaat-api",
          expirationTime: "15m",
          getSubject: ({ user }) => user.id,
          // role is advisory only (always re-read from the database); sid ties the JWT to its session so logout/suspension revoke it immediately.
          definePayload: ({ user, session }) => ({ role: (user as { role?: string }).role ?? "user", sid: (session as { id?: string } | undefined)?.id }),
        },
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-up/email") return;
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        const fail = (message: string) => { throw new APIError("BAD_REQUEST", { message }); };
        for (const [re, msg] of PASSWORD_RULES) if (typeof body.password !== "string" || !re.test(body.password)) fail(msg);
        if (typeof body.name !== "string" || body.name.trim().length < 2 || body.name.length > 80) fail("Name must be 2 to 80 characters.");
        // Assignment: anything other than "user" or "operator" is saved as "user" (the role is derived in databaseHooks below; admin can never be requested).
        if (body.district !== undefined && !(DISTRICTS as readonly string[]).includes(String(body.district))) fail("Choose a valid district.");
        if (body.accountType === "operator" && !String(body.farmName ?? "").trim()) fail("Farm or group name is required for operators.");
        for (const k of ["phone", "address", "farmName"]) if (body[k] !== undefined && (typeof body[k] !== "string" || (body[k] as string).length > 250)) fail(`${k} is invalid.`);
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            // Role is derived server-side. Only "operator" may be requested; admin can never be self-assigned.
            const body = (ctx?.body ?? {}) as Record<string, unknown>;
            const isOperator = body.accountType === "operator";
            return { data: { ...user, email: String(user.email).toLowerCase().trim(), role: isOperator ? "operator" : "user", verified: false, isVerified: false, status: "active", isDemo: false } };
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const row = await db.collection("users").findOne({ _id: toId(session.userId) as never });
            if (row?.status === "suspended") throw new APIError("FORBIDDEN", { message: "This account is suspended." });
            return { data: session };
          },
        },
      },
    },
  });
}

import { ObjectId } from "mongodb";
const toId = (v: unknown) => { try { return typeof v === "string" && /^[a-f0-9]{24}$/i.test(v) ? new ObjectId(v) : v; } catch { return v; } };

const g = globalThis as unknown as { __khAuth?: Promise<AuthInstance> };

/** One Better Auth instance per runtime, sharing Mongoose's MongoClient (no second connection). */
export function getAuth(): Promise<AuthInstance> {
  if (!g.__khAuth) {
    g.__khAuth = (async () => {
      const m = await connectDatabase();
      return build(m.connection.getClient().db(env.dbName));
    })().catch((e) => { g.__khAuth = undefined; throw e; });
  }
  return g.__khAuth;
}
export type Auth = AuthInstance;
