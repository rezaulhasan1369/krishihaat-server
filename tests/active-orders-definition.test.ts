import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIVE_ORDER_STATUSES } from "../src/modules/analytics/analytics.service";

// Pure test (no database): the buyer dashboard's "Active Orders" must follow the original specification.
test("FR05-01 Active Orders = confirmed + dispatched only; pending, delivered, cancelled and failed are excluded", () => {
  assert.deepEqual([...ACTIVE_ORDER_STATUSES].sort(), ["confirmed", "dispatched"]);
  for (const s of ["pending", "delivered", "cancelled", "failed"]) assert.ok(!(ACTIVE_ORDER_STATUSES as readonly string[]).includes(s), s);
});
