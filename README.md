# KrishiHaat Server

REST API for **KrishiHaat**, a Farm-to-Home Harvest Pre-Order Platform for Bangladesh (Programming Hero Assignment 10). Farmer groups ("operators") publish harvest batches; buyers pre-order and pay through the **SSLCommerz Sandbox**; admins verify operators and reconcile payments.

- **Live API:** https://krishihaat-a10-server.vercel.app (`GET /api/health`, `GET /api/health/db`)
- **Live site (frontend):** https://krishihaat-a10.vercel.app
- **Frontend repository:** krishihaat-client (same project, separate repo)

> **Sandbox only.** Payments use the SSLCommerz *Sandbox* with test money. **Live payments are not supported** (`SSLCOMMERZ_IS_LIVE` must stay `false`). Money figures in the dashboards are sandbox test totals or seeded demo records, never real revenue.

## Stack
Node.js 24, Express 5, TypeScript, Mongoose 9 (MongoDB Atlas), Better Auth (email/password + Google OAuth, signed JWT bound to a live session), zod 4, deployed on Vercel.

### npm packages and what they are for
| Package | Purpose |
|---|---|
| `express` (5) | HTTP API |
| `mongoose` | MongoDB models, indexes and transactions (the five application collections) |
| `better-auth` | email/password and Google sign-in, sessions, signed JWT bound to a live session (bearer + jwt plugins) |
| `zod` | strict request validation (unknown keys rejected) |
| `helmet`, `cors`, `express-rate-limit` | security headers, origin allow-list, rate limits |
| `dotenv` | environment loading (names only in the repo) |
| dev: `typescript`, `tsx`, `eslint`, `typescript-eslint`, `supertest` | type checking, running TS, linting and the HTTP test-suite (against an isolated MongoDB replica set) |

There is no PDF, HTTP-client or Gemini SDK dependency: the invoice writer and the Gemini / SSLCommerz / ImgBB calls are small first-party modules. (`jose` was removed in R10 because nothing used it.)

## Features by role
| Role | What the API supports |
|---|---|
| Visitor | Public batch search/filter/sort/pagination, batch details, crop list, health endpoints |
| Buyer (`user`) | Register/login, **AI Harvest Assistant** (`verifyToken` + `verifyUser`; grounded on public marketplace data), create idempotent pre-orders (whole-kg quantities, server-side pricing), cancel own orders, start a sandbox payment, see own payment results and history, **download a PDF invoice** for paid orders |
| Operator | Create/edit/cancel/delete own harvest batches (once verified; admins cannot change batches), see orders for own batches, upload images (proxied to ImgBB), revenue and batch statistics, **AI-drafted batch descriptions** (editable, never auto-published) |
| Admin | Verify operators, manage users/roles/status, crop catalogue, read-only view of all batches, all transactions, risk-held payments, refund reconciliation, MongoDB-aggregated analytics |

Server-side only: ownership checks, role checks, price/stock calculation, payment verification. The client is never trusted for amounts, status or role.

### Workflows
- **Buyer:** browse open batches → order N whole kg (server prices it) → pay on the SSLCommerz hosted page → the server validates the payment, confirms the order and reduces the batch's available kg in one atomic step → track orders and payment history, download the invoice. Failed or cancelled payments leave the order payable; nothing is charged.
- **Operator:** register → an admin verifies the account → create a harvest batch (price per kg, total kg, harvest date, image) → see incoming orders → move the batch to dispatched, then delivered (confirmed orders follow). Cancelling an open batch cancels its confirmed orders as `refund_pending`.
- **Admin:** verify operators → manage users, roles and status → maintain the crop catalogue → watch every batch and transaction (read-only on batches) → release or refund risk-held payments → reconcile refunds → read the aggregated analytics.

## Rating & Review (Optional Feature 1)
Stored as a bounded `review` sub-document on the order (`rating` integer 1–5, `comment` ≤ 500 chars, timestamps) — no sixth collection. A buyer can review only **their own** order that is `delivered` **and** `paid` (404 for a foreign order, 409 `INVALID_STATE` otherwise); one review per order, enforced atomically (409 on a duplicate). `POST|PUT|DELETE /api/orders/:id/review` (buyer); the public `GET /api/batches/:id/reviews` returns the summary (average, count, 1–5 distribution) and a paginated list showing only the reviewer's first name and initial. Batch DTOs carry `farmRating { average, count } | null` (one aggregation per page). Comments are stored and returned as plain text; the client never renders them as HTML.

## Language and AI
Both AI endpoints accept an optional `lang` (`"en"` or `"bn"`); Bangla replies keep the same no-invented-claims rules. `POST /api/assistant/chat` has the alias `/api/ai/chat`.

## Code layout (feature modules)
`src/modules/<feature>/` holds each feature's model, service, controller, routes and zod schema: `auth`, `user`, `crop`, `batch`, `order`, `payment`, `analytics`, `ai` (Harvest Assistant + description generator), `upload`, `invoice`, `review`. Shared plumbing lives in `src/shared`, `src/middleware`, `src/config`; `src/routes/index.ts` only composes the module routers.

## Authentication and roles
Better Auth handles email/password registration and login (Google OAuth is optional). **Every protected business route requires a valid bearer JWT** (`Authorization: Bearer <token>`, issued by `GET /api/auth/token`, 15 minutes, session-bound) through four middleware in `src/middleware/auth.ts`: `verifyToken` (401), then `verifyUser` / `verifyOperator` (verified operators only) / `verifyAdmin` (403). The Better Auth session cookie only establishes, renews (`/api/auth/token`) and ends a session; it is **never** accepted as a credential on a business route, and a malformed, forged, expired or revoked token is rejected even when a valid cookie accompanies it. The token carries the session id, so **logging out or suspending an account revokes it immediately**. Public marketplace endpoints (`/api/batches*`, `/api/crops*`, `/api/health*`) need no token; the Harvest Assistant is buyer-only and the AI description generator is verified-operator-only. Roles are `user` (buyer), `operator` (must be verified by an admin before creating batches) and `admin`. Admins manage users, crops and payments but **cannot create, edit, delete or change the status of batches**; ownership is checked on every batch, order, payment and invoice access.

## PDF invoice (Optional Feature 3)
`GET /api/orders/:id/invoice` returns a PDF built **only from stored order and payment records** (the request carries nothing but the id). Only the buyer who owns an order can download it; unknown or foreign ids are 404, and orders that are unpaid, failed or cancelled without payment get 409. Paid orders print as PAID; refund-pending and refunded orders are labelled. Sandbox and demo-data documents carry a watermark. Content: logo, invoice number, order date, buyer, farmer group, batch/crop, quantity, price per kg, subtotal, delivery, total, BDT, transaction id, payment status and mode, footer. The PDF is generated by a small built-in writer (no extra dependency, standard fonts; non-Latin text prints as "?").

## AI harvest description generator (Optional Feature 2)
`POST /api/ai/batch-description` (verified operators only; 8 requests/min) turns the operator's crop, district, harvest date/season, quality details and keywords into an **editable draft** through the same Gemini integration as the Harvest Assistant. The prompt forbids invented claims (organic, certified, farm or geographic facts), drafts that still contain them are rejected, nothing is stored and nothing is published automatically. Without `GEMINI_API_KEY` the endpoint answers `503 AI_UNAVAILABLE` and the form keeps working by hand.

## Payments (SSLCommerz Sandbox)
1. Buyer orders a batch (no stock is consumed by a pending order).
2. `POST /api/payments/initiate` creates an `INITIATED` attempt and a gateway session.
3. The gateway redirects the browser to `/api/payments/sslcommerz/{success,fail,cancel}` and calls the IPN. **Nothing in a redirect or IPN body is trusted**: the server re-validates with the gateway's Validation API and checks transaction id, amount and currency.
4. Verified capture + atomic stock allocation inside a transaction. Duplicate captures, mismatches and late callbacks never corrupt a confirmed order.
5. **Recoverable:** if the gateway cannot be reached the attempt stays `INITIATED` (never "failed"), the IPN answers `503` so the gateway retries, and `POST /api/admin/payments/reconcile-pending` (or the buyer opening the result page) re-checks it.
6. **Risk-flagged** captures (`risk_level=1`) are recorded but **held**: no stock, no order change until an admin releases or refunds.
7. **Refund integrity:** `pending` = refund required; `recorded` = an admin typed a reference (*not* gateway evidence); `refunded` = only after the gateway's own refund query confirms it. The app never initiates refunds or moves money.

### Payment verification status (what is and is not proven)
| Scope | Result |
|---|---|
| **Genuine SSLCommerz sandbox, local backend** (dedicated KrishiHaat sandbox store, isolated database, run from Bangladesh) | **14 of 14 checks passed:** real hosted checkout opens; success with the official test card confirms the order and reduces stock; server-side validation uses the gateway's `val_id`, amount and currency; 3 replays of the genuine callback change nothing; forged or tampered callbacks never confirm; another buyer cannot touch the order; a paid order cannot be paid twice; cancelled and failed payments leave the order payable with stock unchanged; a risk-flagged success is held for an admin; two buyers paying for the last kg at the same moment confirm exactly one; amounts below 10 BDT or above 500000 BDT are rejected; dashboards match the data. |
| **Automated tests** (gateway double, isolated database) | Orders, validation, callbacks, oversell protection, authorization and security suites pass (`npm test`). |
| **Production site** (2026-12-22, one controlled test) | A real sandbox checkout was completed through the deployed site: the operator listed a labelled test lot, the buyer ordered 2 kg, `POST /api/payments/initiate` returned a hosted `sandbox.sslcommerz.com` checkout (server-computed amount 250 BDT), the official test card was used, the genuine success callback reached the Vercel API, the server validated it with the gateway, and the order became `confirmed`/`paid` with a `VALID` payment (`source: sandbox`, `synthetic: false`), stock reduced exactly once and the invoice PDF was served. A gateway cancel, a bank-simulator failure and a forged success callback were also exercised: orders stayed unpaid and stock unchanged. **These are sandbox test transactions; no real money is involved.** |
| **IPN** | Replayed to the local server with the genuine callback body (idempotent). A gateway-delivered IPN has **not** been observed on the production site (the payment record stores no IPN trace and runtime logs were unavailable), so it is not claimed. |

The payment code is the genuine SSLCommerz integration (init, redirect, validation API, IPN). There is no simulated or "fake success" path; `SSLCOMMERZ_IS_LIVE` stays `false`.

## Sandbox payment (for evaluators)
Test card on the SSLCommerz hosted page: Visa `4111 1111 1111 1111`, expiry `12/30`, CVV `111`, any cardholder name. The sandbox bank simulator ("OTP Page") needs no OTP typed — press **Success** (**Failed** / **Success with risk** simulate those outcomes). **No real money is charged**; `SSLCOMMERZ_IS_LIVE` stays `false`.

## Challenges and R10 corrections
- **Challenge 1 (server-side search, filter, sort):** `GET /api/batches?search=&category=&district=&sort=` builds the MongoDB query in the batch service (search over batch title and crop name; sorts `price-asc`, `price-desc`, harvest date soonest); the client keeps the values in the URL.
- **Challenge 2 (token verification and role middlewares):** `verifyToken`, `verifyUser`, `verifyOperator`, `verifyAdmin`; 401 without or with an invalid token, 403 for the wrong role or an unverified operator; data is always filtered by the identity in the token.
- **Challenge 3 (server-side pagination):** 9 per page by default; `page`/`limit` are read from the query and the response carries the total, so pagination stays correct as search, filters and sort change.
- **Challenge 4 (no overselling):** stock is allocated by one conditional atomic update inside a transaction (`soldKg + qty <= totalKg`, so `availableKg` can never go below 0); if the kilos are gone the order is cancelled with `refund_pending` and the VALID payment record is kept for the refund.
- **Payment outcomes (R10):** a gateway-verified FAILED or CANCELLED payment sets a pending order to `failed` (payment stays `unpaid`, stock untouched) and the order can be paid again; a forged callback or a failure after confirmation never changes a paid order.
- **Roles (R10):** an unknown `accountType` at sign-up is treated as `user`; admins can never be created through sign-up, and client-supplied privilege or verification fields are ignored. `GET /api/batches/:id/orders` is for the owning operator only.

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
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Harvest Assistant and AI description generator (free tier) |
| `IMGBB_API_KEY` | image uploads (server-side only) |
| `RATE_LIMIT_*` (incl. `RATE_LIMIT_AI_MAX`), `SEED_*` | optional tuning |
| `EVALUATOR_*` | only for `scripts/create-evaluator-accounts.ts` (account emails, passwords, `EVALUATOR_CONFIRM`) |

Values are never stored in the repository. `.env*` (except `.env.example`) is git-ignored.

## API overview
Responses use `{ success, message, data? }`. See [docs/api.md](docs/api.md), [docs/database.md](docs/database.md), [docs/security.md](docs/security.md).

`/api/auth/*` (Better Auth) · `/api/users/me` · `/api/crops` · `/api/batches` · `/api/orders` (incl. `/:id/invoice`) · `/api/payments/*` · `/api/assistant/chat` · `/api/ai/batch-description` · `/api/uploads` · `/api/dashboard/{user,operator,admin}` · `/api/admin/*` · `/api/health`, `/api/health/db`.

## Security summary
Cookie sessions are CSRF-guarded by an Origin allow-list (an `Authorization` header cannot bypass it); explicit CORS allow-list; strict zod validation with unknown keys rejected; NoSQL-injection-safe queries; rate limiting; secrets only in environment variables.

## Evaluator access
The rubric asks for evaluator logins. **No password is stored in this repository.** The submission record (outside source control) lists the Admin, Verified Operator and Buyer credentials, which are created for the evaluation only:

```
EVALUATOR_CONFIRM=<db name> EVALUATOR_ADMIN_PASSWORD=... EVALUATOR_OPERATOR_PASSWORD=... EVALUATOR_BUYER_PASSWORD=...   npx tsx scripts/create-evaluator-accounts.ts --apply     # omit --apply for a dry-run, use --check to list what exists
```
The script is idempotent and non-destructive (existing accounts are never changed), reads passwords from the environment and never prints them. Accounts are ordinary accounts: there is no authentication bypass, and email/password sign-in works without Google.

`scripts/rotate-evaluator-passwords.ts` replaces the three passwords with fresh random ones, revokes the accounts' sessions and writes the new values only to the git-ignored `.evaluator-credentials.local` (dry-run by default; `--apply` needs `EVALUATOR_CONFIRM=<db name>`; nothing secret is printed). It changes nothing else about the accounts.

> **Evaluator accounts (created on the live site):** `evaluator.admin@krishihaat.example` (Admin), `evaluator.operator@krishihaat.example` (verified Operator), `evaluator.buyer@krishihaat.example` (Buyer). **Passwords: provided in the submission form.** The assignment asks for the admin credentials in the README; they are deliberately kept out of a repository that may be public, and are current as of the last rotation (2026-12-22).

## Known limits
Serverless in-memory rate limiter is per instance; no email verification/password reset; sandbox payments only; Gemini/ImgBB free-tier quotas apply.

**Known limitation: SSLCommerz sandbox reachability from Vercel is not guaranteed.** In tests up to 2026-12-22 ~04:11 UTC the TCP connection from Vercel to `sandbox.sslcommerz.com` (103.26.139.87:443) was never answered (the API then answered `502 PAYMENT_GATEWAY_ERROR` after 12 s, kept the order saved and payable, and never marked anything paid), while other SSLCommerz hosts answered. Later the same day the connection succeeded from the same Vercel region and a full production sandbox payment completed (see the table above). **Why** the connection failed earlier and later succeeded is **not established**; no geographic restriction or provider-side change is claimed. If the gateway cannot be reached the application behaves as described under *Payments* (recoverable attempt, order stays payable). Evidence: `R6-ROOT-CAUSE-ANALYSIS.md` and `R8-PAYMENT-FINAL-DISPOSITION.md` in the review package.

**Signing keys.** JWT private keys are encrypted with `BETTER_AUTH_SECRET`; each environment uses its own key collection (`jwks_production`, `jwks_preview`, `jwks_local`; override `AUTH_JWKS_COLLECTION`) so environments with different secrets can share a database. Prefer a separate local database or replica set for `npm test`.

## Database field reconciliation (R1)
`npx tsx scripts/migrate-r1.ts` (dry run) → `MIGRATE_CONFIRM=<db name> npx tsx scripts/migrate-r1.ts --apply`. It only adds missing assignment-named fields and snapshots to existing documents, never renames or deletes a legacy field, is safe to run repeatedly, and `--revert` removes only the fields it added. `scripts/db-integrity.ts` (read-only) checks the result (D21–D25). The seed script runs the same reconciliation. See `docs/api.md` → *Field reference*.
