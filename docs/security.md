# Security notes

* **Secrets**: only environment variables (`src/config/env.ts`); lazily read, never logged. `.env*`, `.seed-credentials.local`, `.vercel/` are git-ignored; automated test B49g scans tracked files and git history for credential patterns.
* **Authentication**: Better Auth (scrypt password hashing, 7-day sessions, signed cookies). Production cookies are `__Secure-`, `HttpOnly`, `Secure`, `SameSite=None` because the frontend and API are different sites on `vercel.app`. Because of that, `middleware/csrf.ts` rejects cookie-authenticated state-changing requests whose `Origin` is not allow-listed, and Better Auth enforces `trustedOrigins`.
* **Authorisation**: every protected route uses `verifyToken` (bearer JWT only, no cookie fallback) + `verifyUser`/`verifyOperator`/`verifyAdmin`; ownership is checked inside services (batch owner, order buyer/operator, payment parties). Foreign order/payment ids return 404 (no existence leak); foreign batches return 403.
* **Privilege escalation**: `role`, `verified`, `status`, `isDemo` are `input:false` in Better Auth, strict zod schemas reject unknown keys on every mutation, `accountType=admin` is rejected, and only admin endpoints change role/verification/status.
* **Injection**: zod validates every body/query; objects where strings are expected are rejected; search text is regex-escaped; ids are validated before reaching MongoDB; sort/page/perPage are whitelisted/capped.
* **Money & stock**: prices are server-calculated snapshots; stock is committed only by `applyGatewayResult` using a guarded atomic update inside a transaction; unique indexes block duplicate transactions and double success per order.
* **CORS**: explicit allow-list from `CLIENT_URL`; never `*`; credentials only for allow-listed origins.
* **Rate limiting**: `express-rate-limit` (auth, API, writes). Counters are per serverless instance – a best-effort brake, not a global quota.
* **Errors**: central handler; no stacks, database errors or document dumps in responses.
* **Invoices**: `GET /api/orders/:id/invoice` is buyer-only and ownership-checked (others get 404, never 403, so ids are not confirmable); every figure is re-derived from stored order/payment records and an internally inconsistent record yields an error instead of a PDF; responses are `attachment`, `private, no-store`, `nosniff`; no gateway credential or raw gateway payload is ever printed.
* **AI description generator**: verified operators only (admins and buyers get 403), dedicated rate limit (`RATE_LIMIT_AI_MAX`, default 8/min), strict input limits, operator facts delimited as data in the prompt, output screened for invented claims, never stored or auto-published; the Gemini key stays on the server.
* **Admin vs batches**: admins have read-only access to batches (and a batch's order list); only the owning verified operator can create, edit, delete or change a batch status.
* **Known limits**: in-memory rate limiter on serverless; no e-mail verification / password reset flow yet; no admin UI for demo credentials; Google OAuth awaits owner credentials.

## Payment gateway reachability (SSLCommerz sandbox)

`sandbox.sslcommerz.com:443` has been **observed** to time out from every vantage point outside Bangladesh that was tried (a 12-country TCP probe) and from serverless functions in `iad1`, `sin1`, `hnd1` and `bom1`, while it answers normally from a laptop in Bangladesh. This pattern is consistent with source-network filtering, but **a provider geo-restriction is not confirmed**: no statement from SSLCommerz has been received, and a firewall, routing or peering fault cannot be excluded. Until the provider confirms a supported route, a Vercel-hosted API cannot open a sandbox session. The API fails fast (12 s) with `PAYMENT_GATEWAY_ERROR`, the order stays saved and payable, and nothing is marked paid. The gateway client uses `node:https` over IPv4 and logs only the error code (never the URL, which can carry the store password).

## Signing-key isolation (Better Auth JWKS)

JWT private keys are encrypted with `BETTER_AUTH_SECRET`. Each environment therefore uses its own key collection (`jwks_production`, `jwks_preview`, `jwks_local`; override with `AUTH_JWKS_COLLECTION`), so environments with different secrets can share one database without ever reading each other's keys. Local development should additionally use its own `MONGODB_DB_NAME`.
