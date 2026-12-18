# Database architecture

Database `krishihaat_a10` on MongoDB Atlas (project KrishiHaat-A10, M0 cluster `krishihaat-a10`).

## Application collections (exactly five)
| Collection | Purpose | Mongoose model |
|---|---|---|
| `users` | Better Auth user collection **and** the application user collection (one source of truth for identity, role, verification, status) | `User` |
| `crops` | Crop catalogue | `Crop` |
| `batches` | Harvest batches and inventory | `Batch` |
| `orders` | Buyer pre-orders (price snapshots) | `Order` |
| `payments` | Payment records, gateway outcome, refund state | `Payment` |

## Better Auth internal collections (excluded from the five)
`account` (credential hash, OAuth links), `session`, `verification`, `jwks` (JWT signing keys, private key encrypted with `BETTER_AUTH_SECRET`). They hold no roles or profile data.

## Indexes
| Collection | Index | Purpose |
|---|---|---|
| users | `email` unique | duplicate-registration protection |
| users | `role, verified, createdAt` | admin filtering, pending-verification count |
| users | `status`, `createdAt` | account management, ordering |
| crops | `name` unique (case-insensitive collation) | no duplicate catalogue entries |
| crops | `category, active` | catalogue lookup |
| batches | `status, harvestDate` | marketplace availability and date sort |
| batches | `operatorId, createdAt` | operator-owned queries |
| batches | `cropId` | referential checks (crop in use) |
| batches | `district, status`; `status, pricePerKg` | filtering and price sort |
| orders | `buyerId, createdAt` | buyer order history |
| orders | `batchId, createdAt`; `operatorId, createdAt` | batch orders, operator dashboard |
| orders | `status, paymentState`; `createdAt` | admin filtering, orders-over-time |
| payments | `transactionId` unique | duplicate transaction protection |
| payments | `orderId` unique **partial** (`gatewayStatus = VALID`) | at most one successful payment per order |
| payments | `buyerId, createdAt`; `operatorId, createdAt` | histories |
| payments | `gatewayStatus, refundStatus, createdAt` | reconciliation and revenue |

Indexes are built once per runtime by `ensureIndexes()` (`src/config/database.ts`).

## Integrity rules enforced in code and by the database
Quantities are non-negative, `soldKg <= totalKg`, `minOrderKg <= totalKg`; money values are validated and rounded to 2 dp; orders snapshot `unitPrice`, `deliveryCharge` and `amount` on the server; crops used by any batch cannot be deleted; derived `sold_out` / `harvest_closed` are never stored.
