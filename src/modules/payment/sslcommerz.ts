import crypto from "node:crypto";
import nodeHttp from "node:http";
import nodeHttps from "node:https";
import { env } from "../../config/env";
import { CURRENCY } from "../../constants";
import { AppError } from "../../utils/errors";

/**
 * SSLCommerz SANDBOX client (Easy Checkout, hosted payment page).
 *  - Session:    POST {base}/gwprocess/v4/api.php                         (form-urlencoded)  -> GatewayPageURL
 *  - Validation: GET  {base}/validator/api/validationserverAPI.php        ?val_id&store_id&store_passwd&format=json
 *  - Query:      GET  {base}/validator/api/merchantTransIDvalidationAPI.php ?tran_id&store_id&store_passwd&format=json
 * Live mode is not supported: the base URL is always the sandbox host (or a loopback mock in tests) and
 * SSLCOMMERZ_IS_LIVE=true disables the integration entirely.
 */
const SANDBOX = "https://sandbox.sslcommerz.com";
const base = () => env.sslcommerz.baseOverride ?? SANDBOX;
const TIMEOUT_MS = 12_000; // fail fast: the sandbox has been observed to time out from some hosting regions (see docs/security.md; cause unconfirmed)

export const gatewayConfigured = () => env.sslcommerz.enabled;

function creds() {
  if (env.sslcommerz.isLive) throw new AppError("PAYMENT_GATEWAY_UNAVAILABLE", "Live payment mode is not enabled for this deployment.");
  if (!env.sslcommerz.enabled) throw new AppError("PAYMENT_GATEWAY_UNAVAILABLE", "The payment gateway is not configured on this server.");
  return { store_id: env.sslcommerz.storeId!, store_passwd: env.sslcommerz.storePassword! };
}

interface HttpInit { method?: string; headers?: Record<string, string>; body?: URLSearchParams }

/**
 * JSON over HTTP(S) with node:http(s) rather than fetch: the sandbox host is IPv4-only and can be slow to accept connections from
 * serverless regions, and fetch (undici) gives up connecting after a fixed 10 s. Errors are logged without the URL (it can carry the store password).
 */
function http(url: string, init: HttpInit = {}): Promise<unknown> {
  const u = new URL(url);
  const lib = u.protocol === "http:" ? nodeHttp : nodeHttps;
  const body = init.body?.toString();
  const t0 = Date.now();
  const fail = (m: string, tag: string) => { console.error(`[sslcommerz] ${u.pathname} ${tag}`); return new AppError("PAYMENT_GATEWAY_ERROR", m); };
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method: init.method ?? "GET", headers: { ...(init.headers ?? {}), ...(body ? { "Content-Length": Buffer.byteLength(body) } : {}) }, timeout: TIMEOUT_MS, family: 4 }, (res) => {
      const chunks: Buffer[] = []; let size = 0;
      res.on("data", (c: Buffer) => { size += c.length; if (size > 262_144) { req.destroy(); return; } chunks.push(c); });
      res.on("end", () => {
        if (Date.now() - t0 > 3000) console.warn(`[sslcommerz] slow response ${Date.now() - t0}ms from ${u.pathname}`);
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) return reject(fail("The payment gateway returned an error.", `HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(fail("The payment gateway returned an error.", "non-JSON body")); }
      });
      res.on("error", () => reject(fail("The payment gateway could not be reached. Please try again shortly.", "response stream error")));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e: NodeJS.ErrnoException) => reject(fail("The payment gateway could not be reached. Please try again shortly.", `failed: ${e.code ?? e.name} after ${Date.now() - t0}ms`)));
    if (body) req.write(body);
    req.end();
  });
}

export interface SessionInput {
  transactionId: string; amount: number;
  customer: { name: string; email: string; phone: string; address: string; city: string };
  productName: string; callbackBase: string;
}

/** Creates a hosted-checkout session. amount/currency come from OUR database; the browser never supplies them. */
export async function createSession(i: SessionInput): Promise<{ gatewayUrl: string; sessionKey?: string }> {
  const c = creds();
  const f = new URLSearchParams({
    ...c, total_amount: i.amount.toFixed(2), currency: CURRENCY, tran_id: i.transactionId,
    success_url: `${i.callbackBase}/api/payments/sslcommerz/success`, fail_url: `${i.callbackBase}/api/payments/sslcommerz/fail`,
    cancel_url: `${i.callbackBase}/api/payments/sslcommerz/cancel`, ipn_url: `${i.callbackBase}/api/payments/sslcommerz/ipn`,
    shipping_method: "NO", product_name: i.productName.slice(0, 100), product_category: "Agriculture", product_profile: "general",
    cus_name: i.customer.name.slice(0, 50), cus_email: i.customer.email, cus_add1: i.customer.address.slice(0, 50), cus_city: i.customer.city,
    cus_country: "Bangladesh", cus_phone: i.customer.phone,
  });
  const r = (await http(`${base()}/gwprocess/v4/api.php`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: f })) as Record<string, string>;
  if (r.status !== "SUCCESS" || !r.GatewayPageURL) throw new AppError("PAYMENT_GATEWAY_ERROR", "The payment gateway did not open a payment session.");
  const u = new URL(r.GatewayPageURL);
  if (u.protocol !== "https:" && !env.sslcommerz.baseOverride) throw new AppError("PAYMENT_GATEWAY_ERROR", "The payment gateway returned an unsafe payment URL.");
  return { gatewayUrl: u.toString(), sessionKey: r.sessionkey };
}

export interface ValidatedPayment { status: string; transactionId: string; amount: number; currency: string; bankTranId?: string; valId: string; method?: string; riskLevel?: string }

/** Server-to-server validation by val_id. The ONLY thing that can turn a callback into a captured payment. */
export async function validatePayment(valId: string): Promise<ValidatedPayment> {
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(valId)) throw new AppError("VALIDATION_ERROR", "Invalid validation id.");
  const c = creds();
  const q = new URLSearchParams({ val_id: valId, ...c, format: "json" });
  const r = (await http(`${base()}/validator/api/validationserverAPI.php?${q}`)) as Record<string, string>;
  return {
    status: String(r.status ?? ""), transactionId: String(r.tran_id ?? ""), amount: Number(r.currency_amount ?? r.amount ?? NaN),
    currency: String(r.currency_type ?? r.currency ?? ""), bankTranId: r.bank_tran_id, valId, method: r.card_issuer ?? r.card_type, riskLevel: r.risk_level,
  };
}

export interface GatewayTxnState { status: string; valId?: string }
/** Asks the gateway what it knows about OUR transaction id (works for failed/cancelled callbacks that carry no val_id). */
export async function queryTransaction(transactionId: string): Promise<GatewayTxnState | null> {
  const c = creds();
  const q = new URLSearchParams({ tran_id: transactionId, ...c, format: "json" });
  const r = (await http(`${base()}/validator/api/merchantTransIDvalidationAPI.php?${q}`)) as { no_of_trans_found?: number | string; element?: Record<string, string>[]; status?: string };
  const els = Array.isArray(r.element) ? r.element : [];
  if (!els.length) return r.status ? { status: String(r.status) } : null;
  const good = els.find((e) => ["VALID", "VALIDATED"].includes(String(e.status)));
  if (good) return { status: "VALID", valId: good.val_id };
  return { status: String(els[0].status ?? "") };
}

export interface GatewayRefundState { status: string; transactionId?: string; bankTranId?: string; refundedOn?: Date }
/**
 * Asks the gateway about a refund by its refund_ref_id (documented "Refund Query" call on merchantTransIDvalidationAPI).
 * Read-only: this app never initiates a refund. Returns null when the gateway has no such reference.
 */
export async function queryRefund(refundRefId: string): Promise<GatewayRefundState | null> {
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(refundRefId)) throw new AppError("VALIDATION_ERROR", "Invalid refund reference.");
  const c = creds();
  const q = new URLSearchParams({ refund_ref_id: refundRefId, ...c, format: "json" });
  const r = (await http(`${base()}/validator/api/merchantTransIDvalidationAPI.php?${q}`)) as Record<string, string>;
  if (String(r.APIConnect ?? "").toUpperCase() !== "DONE" || !r.status) return null;
  const on = r.refunded_on ? new Date(String(r.refunded_on).replace(" ", "T") + "+06:00") : undefined;
  return { status: String(r.status).toLowerCase(), transactionId: r.tran_id, bankTranId: r.bank_tran_id, refundedOn: on && !Number.isNaN(+on) ? on : undefined };
}

/** Checks the optional IPN signature (verify_sign over verify_key fields + md5(store_passwd)). Defence in depth only; validation is authoritative. */
export function ipnSignatureValid(body: Record<string, string>): boolean {
  const { verify_sign, verify_key } = body;
  if (!verify_sign || !verify_key) return false;
  const pw = env.sslcommerz.storePassword;
  if (!pw) return false;
  const keys = verify_key.split(",").filter((k) => /^[a-z_0-9]+$/i.test(k)).sort();
  const data = [...keys.map((k) => `${k}=${body[k] ?? ""}`), `store_passwd=${crypto.createHash("md5").update(pw).digest("hex")}`].join("&");
  const mine = Buffer.from(crypto.createHash("md5").update(data).digest("hex"));
  const theirs = Buffer.from(String(verify_sign));
  return mine.length === theirs.length && crypto.timingSafeEqual(mine, theirs);
}
