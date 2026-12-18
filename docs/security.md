# Security notes

* **Secrets**: only environment variables (`src/config/env.ts`); lazily read, never logged. `.env*`, `.seed-credentials.local`, `.vercel/` are git-ignored; automated test B49g scans tracked files and git history for credential patterns.
* **Authentication**: Better Auth (scrypt password hashing, 7-day sessions, signed cookies). Production cookies are `__Secure-`, `HttpOnly`, `Secure`, `SameSite=None` because the frontend and API are different sites on `vercel.app`. Because of that, `middleware/csrf.ts` rejects cookie-authenticated state-changing requests whose `Origin` is not allow-listed, and Better Auth enforces `trustedOrigins`.
* **Authorisation**: every protected route uses `authenticate` + `requireRole`/`requireVerifiedOperator`; ownership is checked inside services (batch owner, order buyer/operator, payment parties). Foreign order/payment ids return 404 (no existence leak); foreign batches return 403.
* **Privilege escalation**: `role`, `verified`, `status`, `isDemo` are `input:false` in Better Auth, strict zod schemas reject unknown keys on every mutation, `accountType=admin` is rejected, and only admin endpoints change role/verification/status.
* **Injection**: zod validates every body/query; objects where strings are expected are rejected; search text is regex-escaped; ids are validated before reaching MongoDB; sort/page/perPage are whitelisted/capped.
* **Money & stock**: prices are server-calculated snapshots; stock is committed only by `applyGatewayResult` using a guarded atomic update inside a transaction; unique indexes block duplicate transactions and double success per order.
* **CORS**: explicit allow-list from `CLIENT_URL`; never `*`; credentials only for allow-listed origins.
* **Rate limiting**: `express-rate-limit` (auth, API, writes). Counters are per serverless instance – a best-effort brake, not a global quota.
* **Errors**: central handler; no stacks, database errors or document dumps in responses.
* **Known limits**: in-memory rate limiter on serverless; no e-mail verification / password reset flow yet; no admin UI for demo credentials; Google OAuth awaits owner credentials.
