import assert from "node:assert/strict";
import { test } from "node:test";
import { dhakaDate } from "../src/modules/ai/assistant.service";

test("AI-DATE-01 assistant context dates are calendar days in Asia/Dhaka, not the server's UTC day", () => {
  // 20:00Z on 21 Dec is already 02:00 on 22 Dec in Dhaka (UTC+6)
  assert.equal(dhakaDate("2026-12-21T20:00:00.000Z"), "22 Dec 2026");
  assert.equal(dhakaDate(new Date("2026-12-21T05:59:59.000Z")), "21 Dec 2026");
  // a batch stored at Dhaka midnight (18:00Z the day before) is that Dhaka day
  assert.equal(dhakaDate("2026-12-20T18:00:00.000Z"), "21 Dec 2026");
});
