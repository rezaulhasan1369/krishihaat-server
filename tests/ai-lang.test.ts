import assert from "node:assert/strict";
import { test } from "node:test";
import { inventedClaims } from "../src/modules/ai/describer.service";
import { assistantChat, describeBatch } from "../src/modules/ai/ai.schema";

/** R10: both Gemini features accept lang "en" | "bn" and the invented-claim guard also covers Bangla claim words. */
test("AI-LANG-01 lang is optional, limited to en|bn, on both AI request schemas", () => {
  assert.equal(assistantChat.safeParse({ message: "আম আছে?", lang: "bn" }).success, true);
  assert.equal(assistantChat.safeParse({ message: "mango?" }).success, true);
  assert.equal(assistantChat.safeParse({ message: "mango?", lang: "fr" }).success, false);
  const base = { cropId: "a".repeat(24), district: "Rajshahi", season: "June", quality: "Sweet and firm fruit" };
  assert.equal(describeBatch.safeParse({ ...base, lang: "bn" }).success, true);
  assert.equal(describeBatch.safeParse({ ...base, lang: "xx" }).success, false);
});
test("AI-LANG-02 a Bangla draft with claims the operator never supplied is flagged; supplied claims are allowed", () => {
  assert.deepEqual(inventedClaims("রাজশাহীর মিষ্টি আম।", "sweet firm"), []);
  assert.ok(inventedClaims("এটি একটি জৈব ও সার্টিফাইড আম।", "sweet firm").length >= 2);
  assert.deepEqual(inventedClaims("এটি জৈব আম।", "জৈব পদ্ধতিতে চাষ"), []);
  assert.ok(inventedClaims("100% organic mango", "sweet").length >= 1, "English claims still flagged");
});
