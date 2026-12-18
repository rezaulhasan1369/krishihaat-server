import type { RequestHandler } from "express";
import { env } from "../../config/env";
import { created, h, id, me, ok } from "../../shared/http";
import { parse } from "../../validators/common";
import * as gateway from "./gateway.service";
import * as S from "./payment.schema";
import * as payments from "./payment.service";

export const paymentCtl = {
  mine: h(async (req) => ok(await payments.listMyPayments(me(req).id, parse(S.paymentListQuery, req.query)))),
  admin: h(async (req) => ok(await payments.listAllPayments(parse(S.paymentListQuery, req.query)))),
  reconcileRefund: h(async (req) => ok(await payments.reconcileRefund(me(req).id, String(req.params.id), parse(S.refundReconcile, req.body)))),
  decideHeld: h(async (req) => ok(await payments.decideHeldPayment(me(req).id, String(req.params.id), parse(S.riskDecision, req.body).decision))),
  reconcilePending: h(async () => ok(await gateway.reconcilePending())),
  get: h(async (req) => ok(await payments.getPayment(me(req), id(req)))),
  initiate: h(async (req) => created(await gateway.initiatePayment(me(req), parse(S.paymentInitiate, req.body).orderId))),
  verify: h(async (req) => ok(await gateway.verifiedResult(me(req), String(req.params.transactionId)))),
};

/** SSLCommerz browser redirects + IPN. The payload is never trusted: it only names a transaction to verify server-to-server. */
const field = (v: unknown) => (typeof v === "string" ? v.slice(0, 120) : "");
const callback = (kind: "success" | "fail" | "cancel"): RequestHandler => (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const tran = field(body.tran_id) || field(req.query.tran);
  const done = () => res.redirect(303, `${env.paymentReturnUrl}/payment/${kind}${gateway.TRAN_ID.test(tran) ? `?tran=${encodeURIComponent(tran)}` : ""}`);
  if (!gateway.TRAN_ID.test(tran)) return done();
  gateway.reconcileTransaction(tran, kind === "success" ? field(body.val_id) || undefined : undefined).then(done, done); // the result page re-verifies; a failure here never blocks the redirect
};
export const gatewayCtl = {
  success: callback("success"),
  fail: callback("fail"),
  cancel: callback("cancel"),
  ipn: ((req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const tran = field(body.tran_id);
    if (!gateway.TRAN_ID.test(tran)) return void res.status(200).json({ received: true });
    // Acknowledge (200) ONLY when our record was reconciled or the notification proves nothing. If the gateway/database was unreachable or the
    // attempt is still pending, answer 503 so the gateway retries; the pending-reconciliation sweep is the second safety net.
    gateway.reconcileTransaction(tran, field(body.val_id) || undefined).then(
      (r) => (r.status === "unreachable" || r.status === "pending" ? res.status(503).json({ received: false, retry: true }) : res.status(200).json({ received: true })),
      () => res.status(503).json({ received: false, retry: true }));
  }) as RequestHandler,
};
