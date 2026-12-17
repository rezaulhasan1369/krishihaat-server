# KrishiHaat Server

Express + TypeScript REST API for **KrishiHaat**, a Farm-to-Home Harvest Pre-Order Platform (Programming Hero Assignment 10).

**Checkpoint A10-CP-01 - infrastructure only.** No business features are implemented.

## Stack
Node.js, Express 5, TypeScript, Mongoose (MongoDB Atlas), deployed on Vercel (native Express detection).

## Architecture
```
src/
  app.ts          Express app, default export (Vercel entry point)
  local.ts        Local-only listener (never used on Vercel)
  config/         env.ts, database.ts (cached serverless connection)
  middleware/     404 + centralized error handler
  routes/         route registry + health routes
  modules/        auth, user, crop, batch, order, payment, ai, analytics (placeholders)
  types/ utils/
```
Each feature module will eventually own routes, controller, service, model and validation.

## Local development
```
npm install
cp .env.example .env     # fill MONGODB_URI
npm run dev              # http://localhost:5000
npm run typecheck && npm run lint && npm run build
```

## Environment variables
| Name | Purpose |
|---|---|
| NODE_ENV | development / production |
| PORT | Local port (default 5000) |
| MONGODB_URI | Atlas connection string (secret) |
| MONGODB_DB_NAME | `krishihaat_a10` |
| CLIENT_URL | Comma-separated allowed browser origins |

Reserved for later: BetterAuth, Google OAuth, JWT, SSLCommerz sandbox, Gemini, ImgBB (not required now).

## Endpoints
| Route | Result |
|---|---|
| GET / | API name and version |
| GET /api/health | 200 when the API is up |
| GET /api/health/db | 200 after a real MongoDB ping, otherwise 503 (no internals exposed) |

All responses: `{ success, message, data? }`. Unknown routes return JSON 404.

## MongoDB connection strategy
One cached Mongoose connection promise per runtime instance; reused across requests, cleared on failure so the next request retries; 5 s server-selection timeout; URI never logged. A database outage yields 503 on the DB health route only and does not crash the API. See [docs/database.md](docs/database.md) for the intended five-collection design.

## CORS
Explicit allow-list from `CLIENT_URL`; credentials enabled; no wildcard. Unapproved browser origins receive no CORS headers.

## Deployment (Vercel)
Vercel detects `src/app.ts` and its default-exported Express app; no `vercel.json` is needed. Set `MONGODB_URI`, `MONGODB_DB_NAME`, `CLIENT_URL`, `NODE_ENV=production` in the Vercel project, deploy from `main`.

## URLs
- Production API: https://krishihaat-a10-server.vercel.app

