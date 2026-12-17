# Database architecture (intended)

Database: MongoDB Atlas, database name `krishihaat_a10`. Exactly five application collections will exist:

| Collection | Purpose |
|---|---|
| users | BetterAuth user collection doubles as the application users collection (no duplicate) |
| crops | Crop catalogue |
| batches | Harvest batches |
| orders | Pre-orders |
| payments | Payments |

BetterAuth `session`, `account` and `verification` collections are excluded from the five-collection limit.

**Current status (A10-CP-01):** connectivity only. No models, no seed data, no collections are created.
