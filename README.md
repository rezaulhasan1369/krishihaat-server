# KrishiHaat Server

REST API for **KrishiHaat**, a Farm-to-Home Harvest Pre-Order Platform for Bangladesh (Programming Hero Assignment 10). Farmer groups ("operators") publish harvest batches; buyers pre-order and pay through the **SSLCommerz Sandbox**; admins verify operators and reconcile payments.

- **Live API:** https://krishihaat-a10-server.vercel.app (`GET /api/health`, `GET /api/health/db`)
- **Live site (frontend):** https://krishihaat-a10.vercel.app
- **Frontend repository:** krishihaat-client (same project, separate repo)

> **Sandbox only.** Payments use the SSLCommerz *Sandbox* with test money. **Live payments are not supported** (`SSLCOMMERZ_IS_LIVE` must stay `false`). Money figures in the dashboards are sandbox test totals or seeded demo records, never real revenue.

## Stack
Node.js 24, Express 5, TypeScript, Mongoose 9 (MongoDB Atlas), Better Auth (email/password + Google OAuth, signed JWT bound to a live session), zod 4, deployed on Vercel.

## Features by role
| Role | What the API supports |
|---|---|
| Visitor | Public batch search/filter/sort/pagination, batch details, crop list, AI harvest assistant (grounded on the live database), health endpoints |
| Buyer (`user`) | Register/login, create idempotent pre-orders (server-side pricing), cancel own orders, start a sandbox payment, see own payment results and history |
| Operator | Create/edit/cancel/delete own harvest batches (once verified), see orders for own batches, upload images (proxied to ImgBB), revenue and batch statistics |
| Admin | Verify operators, manage users/roles/status, crop catalogue, all batches, all transactions, risk-held payments, refund reconciliation, MongoDB-aggregated analytics |

Server-side only: ownership checks, role checks, price/stock calculation, payment verification. The client is never trusted for amounts, status or role.

## Payments (SSLCommerz Sandbox)
1. Buyer orders a batch (no stock is consumed by a pending order).
2. `POST /api/payments/initiate` creates an `INITIATED` attempt and a gateway session.
3. The gateway redirects the browser to `/api/payments/sslcommerz/{success,fail,cancel}` and calls the IPN. **Nothing in a redirect or IPN body is trusted**: the server re-validates with the gateway's Validation API and checks transaction id, amount and currency.
4. Verified capture + atomic stock allocation inside a transaction. Duplicate captures, mismatches and late callbacks never corrupt a confirmed order.
5. **Recoverable:** if the gateway cannot be reached the attempt stays `INITIATED` (never "failed"), the IPN answers `503` so the gateway retries, and `POST /api/admin/payments/reconcile-pending` (or the buyer opening the result page) re-checks it.
6. **Risk-flagged** captures (`risk_level=1`) are recorded but **held**: no stock, no order change until an admin releases or refunds.
7. **Refund integrity:** `pending` = refund required; `recorded` = an admin typed a reference (*not* gateway evidence); `refunded` = only after the gateway's own refund query confirms it. The app never initiates refunds or moves money.

## Local development
```
npm ci
cp .env.example .env            # fill the NAMES listed below; never commit .env
npm run dev                     # http://localhost:5000
SEED_CONFIRM=krishihaat_a10 npm run seed   # idempotent demo data (isDemo, synthetic payments)
npm run typecheck && npm run lint && npm run build
npm test                        # real-MongoDB suites; creates and removes tagged throw-away records
```
`npm test` talks to the configured database and removes only its own tagged `@cp03-test.invalid` records. Run **one** test process at a time. A local mock gateway/AI/image host (`scripts/dev-mocks.ts`) exists for offline demos; mock results are always labelled "mock".

Credential audit: `npx tsx scripts/credential-audit.ts history` and `... tree <dir>` (findings never print values).

## Environment variables (names only)
| Name | Purpose |
|---|---|
| `NODE_ENV`, `PORT` | runtime mode / local port |
| `MONGODB_URI`, `MONGODB_DB_NAME` | Atlas connection (secret) / database name (`krishihaat_a10`) |
| `CLIENT_URL` | comma-separated allowed browser origins (no wildcard) |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | auth signing secret (secret) / the **frontend** origin (same-origin proxy) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth (optional; email/password works without) |
| `API_PUBLIC_URL`, `PAYMENT_RETURN_URL` | public API base used for gateway callbacks / where the browser lands afterwards |
| `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, `SSLCOMMERZ_IS_LIVE=false` | SSLCommerz **sandbox** |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Harvest Assistant (free tier) |
| `IMGBB_API_KEY` | image uploads (server-side only) |
| `RATE_LIMIT_*`, `SEED_*` | optional tuning |

Values are never stored in the repository. `.env*` (except `.env.example`) is git-ignored.

## API overview
Responses use `{ success, message, data? }`. See [docs/api.md](docs/api.md), [docs/database.md](docs/database.md), [docs/security.md](docs/security.md).

`/api/auth/*` (Better Auth) · `/api/users/me` · `/api/crops` · `/api/batches` · `/api/orders` · `/api/payments/*` · `/api/assistant/chat` · `/api/uploads` · `/api/dashboard/{user,operator,admin}` · `/api/admin/*` · `/api/health`, `/api/health/db`.

## Security summary
Cookie sessions are CSRF-guarded by an Origin allow-list (an `Authorization` header cannot bypass it); explicit CORS allow-list; strict zod validation with unknown keys rejected; NoSQL-injection-safe queries; rate limiting; secrets only in environment variables.

## Evaluator access
Demo accounts for each role are created by `npm run seed` into a git-ignored local file and are shared with evaluators through the **submission form**, never through this repository. Demo accounts are ordinary accounts; there is no authentication bypass. Email/password sign-in works without Google.

## Known limits
Serverless in-memory rate limiter is per instance; no email verification/password reset; sandbox payments only; Gemini/ImgBB free-tier quotas apply.
