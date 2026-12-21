import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import request from "supertest";
import { env } from "../src/config/env";
import { createLimiters } from "../src/middleware/rateLimit";

test("CONT-01 signing-key namespaces separate local builds, Vercel production and previews", () => {
  const saved = { collection: process.env.AUTH_JWKS_COLLECTION, vercel: process.env.VERCEL_ENV, node: process.env.NODE_ENV };
  try {
    delete process.env.AUTH_JWKS_COLLECTION;
    delete process.env.VERCEL_ENV;
    process.env.NODE_ENV = "production";
    assert.equal(env.jwksCollection, "jwks_local");
    process.env.VERCEL_ENV = "production";
    assert.equal(env.jwksCollection, "jwks_production");
    process.env.VERCEL_ENV = "preview";
    assert.equal(env.jwksCollection, "jwks_preview");
    process.env.AUTH_JWKS_COLLECTION = "jwks_preview_branch_a";
    assert.equal(env.jwksCollection, "jwks_preview_branch_a");
    process.env.AUTH_JWKS_COLLECTION = "invalid.collection";
    assert.throws(() => env.jwksCollection, /AUTH_JWKS_COLLECTION/);
  } finally {
    for (const [key, value] of Object.entries({ AUTH_JWKS_COLLECTION: saved.collection, VERCEL_ENV: saved.vercel, NODE_ENV: saved.node })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("CONT-02 anonymous model quota cannot be reset by changing cookies or Authorization", async () => {
  const app = express();
  app.post("/assistant", createLimiters({ windowMs: 60_000, aiMax: 2, authMax: 100, apiMax: 100, writeMax: 100 }).assistant, (_req, res) => res.sendStatus(200));
  assert.equal((await request(app).post("/assistant")).status, 200);
  assert.equal((await request(app).post("/assistant").set("Cookie", "random=one")).status, 200);
  const blocked = await request(app).post("/assistant").set("Cookie", "random=two").set("Authorization", "Bearer different");
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, "RATE_LIMITED");
});
