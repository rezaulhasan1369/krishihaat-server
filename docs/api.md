# API contract

Base URL (production alias, unchanged until acceptance): `https://krishihaat-a10-server.vercel.app` - local `http://localhost:5000`.

Success: `{ "success": true, "data": … }` (201 on creation). Error: `{ "success": false, "error": { "code", "message", "details"? } }`.
Codes: `VALIDATION_ERROR` 400, `UNAUTHENTICATED` 401, `FORBIDDEN`/`ACCOUNT_SUSPENDED`/`OPERATOR_NOT_VERIFIED` 403, `NOT_FOUND` 404, `CONFLICT`/`INVALID_STATE` 409, `RATE_LIMITED` 429, `INTERNAL_ERROR` 500, `DEPENDENCY_UNAVAILABLE` 503.
The CP-01 health endpoints keep their original envelopes (`message` field, `{success:false,message}` on 503).

Authentication (Challenge 2): every protected business endpoint requires `Authorization: Bearer <JWT>` — a signed, session-bound JWT from `GET /api/auth/token` (15 min, audience `krishihaat-api`). Middleware: `verifyToken` → 401 `UNAUTHENTICATED` when the token is missing, malformed, forged, expired or its session is gone; then `verifyUser` (buyer), `verifyOperator` (operator **and** admin-verified; 403 `OPERATOR_NOT_VERIFIED` otherwise) or `verifyAdmin` → 403 `FORBIDDEN` for the wrong role. The Better Auth session cookie (`__Secure-better-auth.session_token`, `HttpOnly; Secure; SameSite=None` in production) is used only on `/api/auth/*` to establish a session, mint/renew the JWT and sign out; a cookie — or a Better Auth *session token* sent as a bearer — never authenticates a business route. Public (no token): `GET /api/batches`, `/api/batches/latest`, `/api/batches/:id`, `/api/crops`, `/api/crops/:id`, `/api/health*` and the payment-gateway callbacks (verified server-to-server). `POST /api/assistant/chat` is public (it only sees public marketplace data; a bearer is optional). The role, verification and status are always re-read from MongoDB.

## Better Auth (`/api/auth/*`)
`POST /sign-up/email` (name, email, password, optional `accountType: "user"|"operator"`, `farmName` (required for operators), phone, address, district) · `POST /sign-in/email` · `POST /sign-out` · `GET /get-session` · `GET /token` (JWT) · `GET /jwks` · `POST /sign-in/social` `{provider:"google"}` · `GET /callback/google`. `role`, `verified`, `status` can never be set by a client.

## Resource endpoints
| Method | Path | Access | Notes |
|---|---|---|---|
| GET | /api/health, /api/health/db | public | unchanged CP-01 contract |
| GET | /api/users/me | any signed-in | profile (no secrets) |
| PATCH | /api/users/me | any signed-in | name, phone, address, district, image, farmName (operators) – strict |
| GET | /api/admin/users | admin | `q, role, verified, page, perPage` |
| PATCH | /api/admin/users/:id/verify | admin | `{verified}` operators only |
| PATCH | /api/admin/users/:id/status | admin | `{status: active|suspended}`; invalidates sessions |
| PATCH | /api/admin/users/:id/role | admin | `{role}`; not self; blocked if the user owns batches/orders |
| GET | /api/crops, /api/crops/:id | public | non-admins see active crops only |
| POST/PATCH/DELETE | /api/crops[/:id] | admin | DELETE → 409 when any batch uses the crop (deactivate instead) |
| GET | /api/batches | public | `q, category, district, sort(price-asc|price-desc|date-asc|date-desc), page, perPage(≤50, default 9)` → `{items,total,page,pageCount,perPage}` |
| GET | /api/batches/latest | public | `limit` ≤ 24, orderable lots, newest first |
| GET | /api/batches/:id | public | includes derived `displayStatus` and `availableKg` |
| GET | /api/operator/batches | operator | own batches |
| GET | /api/admin/batches | admin | `q, status, page, perPage` |
| POST | /api/batches | verified operator only | future harvest date, crop active, whole-kg `totalKg`/`minOrderKg`, min <= total. Admins get 403 |
| PATCH | /api/batches/:id | owning verified operator | open batches only; total >= sold. Admins get 403 |
| PATCH | /api/batches/:id/status | owning verified operator | open to dispatched or cancelled, dispatched to delivered; cascades to orders atomically. Admins get 403 |
| DELETE | /api/batches/:id | owning verified operator | open, nothing sold, no orders. Admins get 403 |
| GET | /api/batches/:id/orders | owner operator / admin (read-only) | buyer contact + orders |
| POST | /api/orders | buyer (`user`) | `quantityKg` must be a whole number of kg; server computes the amount; creates pending/unpaid |
| GET | /api/orders/me | buyer | `status, page, perPage`; rows include `batch` |
| GET | /api/orders/:id | buyer owner / batch operator / admin | others get 404 |
| PATCH | /api/orders/:id/status | see rules | buyer: pending→cancelled; operator/admin: confirmed→dispatched→delivered |
| GET | /api/orders/:id/invoice | buyer owner | `application/pdf` attachment built from stored order + payment records; 409 `INVALID_STATE` unless paid, refund-pending or refunded; other buyers get 404 |
| POST | /api/payments/initiate | buyer | `{orderId}`; creates an INITIATED attempt and a hosted gateway session (SSLCommerz sandbox); the amount comes from the order |
| GET | /api/payments/verify/:transactionId | buyer owner | server-side verified outcome for the success/fail/cancel pages |
| POST/GET | /api/payments/sslcommerz/{success,fail,cancel}; POST .../ipn | gateway | never trusted: every outcome is re-validated with the gateway validation API |
| GET | /api/payments/me | buyer | settled outcomes only |
| GET | /api/admin/payments | admin | `status, q, page` + `validRevenue` |
| POST | /api/admin/payments/reconcile-pending; /:id/reconcile-refund; /:id/risk-decision | admin | recover INITIATED attempts, confirm refunds, release or refund held payments |
| GET | /api/payments/:id | buyer owner / operator owner / admin | others get 404 |
| POST | /api/assistant/chat | buyer (`verifyToken` + `verifyUser`; 401 anonymous, 403 operator/admin) | Harvest Assistant (Gemini), grounded on live database facts |
| POST | /api/ai/batch-description | verified operator only | `{cropId, district, harvestDate or season, quality, keywords?}` returns `{description, model}`; a draft only, nothing is stored; 8 requests/min per caller; 503 `AI_UNAVAILABLE` when Gemini is not configured |
| POST | /api/uploads/image | signed-in | image proxied to ImgBB (the key stays on the server) |
| GET | /api/dashboard/user | buyer | stats + recent orders/payments |
| GET | /api/dashboard/operator | operator | stats + recent batches/orders |
| GET | /api/dashboard/admin | admin | stats + recent batches |
| GET | /api/dashboard/admin/analytics | admin | `months` ≤ 24 → `revenueByCategory`, `ordersOverTime` |

There is intentionally **no** endpoint that confirms a payment or simulates a gateway callback from the browser: only the verified gateway response can change a payment (`applyGatewayResult` in `src/modules/payment/payment.service.ts`).

## Examples (sanitised)
```http
POST /api/orders           (buyer session)
{ "batchId":"686f…", "quantityKg":10, "deliveryAddress":"House 12, Road 5", "deliveryDistrict":"Dhaka", "contactName":"…", "contactPhone":"01700-000101" }
→ 201 { "success":true, "data":{ "id":"…","status":"pending","paymentState":"unpaid","quantityKg":10,"unitPrice":145,"deliveryCharge":120,"amount":1570 } }

POST /api/orders  { …, "amount": 1 }
→ 400 { "success":false, "error":{ "code":"VALIDATION_ERROR", "message":"Some fields are invalid.", "details":[{"path":"","message":"Unrecognized key: \"amount\""}] } }

GET /api/batches?q=mango&category=Fruit&sort=price-asc&page=1&perPage=9
→ 200 { "success":true, "data":{ "items":[…], "total":4, "page":1, "pageCount":1, "perPage":9 } }
```

## Field reference (assignment names)
Each collection stores the field names the assignment requires. Where the project's historical (and already-deployed) name differs, both are stored and kept in step by `src/shared/mirror.ts`; the legacy name stays authoritative for existing code.

| Collection | Assignment fields |
|---|---|
| `users` | name, email, image, role, phone, district, address, farmName, **isVerified** (= `verified`), createdAt |
| `crops` | name, category, image, season, description, **isActive** (= `active`), createdAt |
| `batches` | cropId, **cropName**, **category**, title, description, image, district, harvestDate, totalKg, **availableKg** (= totalKg − soldKg, moved atomically with `soldKg`), pricePerKg, minOrderKg, deliveryCharge, status, **operatorName**, **operatorEmail**, **farmName**, createdAt |
| `orders` | batchId, batchTitle, **cropName**, **image**, **harvestDate**, **operatorEmail**, **farmName**, **buyerName**, **buyerEmail**, **buyerPhone**, deliveryAddress, deliveryDistrict, quantityKg, **pricePerKg** (= unitPrice), deliveryCharge, **totalAmount** (= amount), status, **paymentStatus** (= paymentState), **tranId**, createdAt |
| `payments` | orderId, batchId, **tranId** (= transactionId), **valId**, amount, currency, **status** (= gatewayStatus), **cardType** (= method), **buyerEmail**, **operatorEmail**, **cropName**, createdAt |

Bold = added by the R1 reconciliation. Batch/order/payment snapshot fields are copied when the record is created and are never rewritten when a crop or profile is edited later; invoices read them. Existing payment security fields (`allocation`, `source`, `refundStatus`, `refundEvidence`, `riskLevel`, …) are unchanged. Historical documents are backfilled by `scripts/migrate-r1.ts` (additive, idempotent, dry-run by default; nothing is invented when a parent record no longer exists).
