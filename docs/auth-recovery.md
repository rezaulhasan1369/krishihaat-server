# Signing-key environment isolation

Better Auth encrypts JWT private keys with `BETTER_AUTH_SECRET`. A key generated with another secret cannot be used by the current environment. Do not disable private-key encryption or change secrets to work around that error.

The JWT plugin maps its signing-key model to `AUTH_JWKS_COLLECTION`. Without an override, Vercel production uses `jwks_production`, Vercel preview uses `jwks_preview`, and local runs (including a local production build) use `jwks_local`. Existing legacy `jwks` records are preserved. First use of an empty environment collection lets Better Auth generate an encrypted signing key through its normal implementation.

Every process sharing a signing-key collection must have the same stable secret. Separate developers or preview branches with different secrets must use separate databases or distinct `AUTH_JWKS_COLLECTION` overrides. A separate preview database is preferred: isolating keys alone does not isolate users, sessions or business data. Never copy production credentials into a local or preview environment.

## Production recovery gate

Before deploying this change, record the current deployment and count/date metadata of signing keys; obtain owner approval for the production signing-key transition. Do not archive, delete or rename existing keys without explicit approval. Keep the production secret unchanged. Preserve the legacy collection for rollback and investigation.

After regression testing and approval, deploy the reviewed server source to the existing Vercel project. Verify email/password sign-in, cookie session, JWT issuance, an authenticated business request, logout revocation, and owner-operated Google OAuth. Check runtime logs for new errors. A READY deployment alone is insufficient evidence of authentication recovery.

If recovery fails, restore the previous deployment and investigate configuration. Do not delete business records, clear sessions indiscriminately, or disable encryption.

## Harvest Assistant (buyer-only)

The assistant reads public marketplace listings only. It requires `verifyToken` + `verifyUser` (Challenge 2): anonymous callers get 401 and operators/admins 403; the AI Assistant page itself stays reachable from the navbar and shows a login prompt to visitors. The operator description generator retains verified-operator authorization. The assistant has a dedicated per-IP AI limit, independent of cookie and Authorization header values. Harvest dates in the model context are formatted in Asia/Dhaka. Limits are per runtime instance on serverless deployments, so they are a best-effort brake, not a global spend cap.
