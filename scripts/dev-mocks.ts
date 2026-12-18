/**
 * LOCAL-ONLY mock services for browser testing when no real SSLCommerz / Gemini / ImgBB credentials exist.
 * Everything produced through these mocks is labelled "mock" in the evidence; it proves OUR integration code, not the real services.
 * Usage: npx tsx scripts/dev-mocks.ts   (gateway :5101, gemini :5102, imgbb :5103; loopback only)
 */
import http from "node:http";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFUlEQVR4nGNgGAWjYBSMglEwCkbBqAAAABAAAWk3a9sAAAAASUVORK5CYII=", "base64");
const vals = new Map<string, Record<string, string>>();
const trans = new Map<string, Record<string, string>[]>();
const sessions = new Map<string, Record<string, string>>();
const body = (req: http.IncomingMessage) => new Promise<string>((r) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => r(s)); });
const json = (res: http.ServerResponse, o: unknown, code = 200) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
let n = 0;

http.createServer(async (req, res) => {
  const u = new URL(req.url!, "http://x");
  if (u.pathname === "/gwprocess/v4/api.php") {
    const f = Object.fromEntries(new URLSearchParams(await body(req)));
    sessions.set(f.tran_id, f);
    return json(res, { status: "SUCCESS", GatewayPageURL: `http://127.0.0.1:5101/pay/${f.tran_id}`, sessionkey: `MOCK${++n}` });
  }
  if (u.pathname.endsWith("validationserverAPI.php")) return json(res, vals.get(u.searchParams.get("val_id") ?? "") ?? { status: "INVALID_TRANSACTION" });
  if (u.pathname.endsWith("merchantTransIDvalidationAPI.php") && u.searchParams.get("refund_ref_id")) {
    // MOCK refund-status query: a reference shaped MOCKREF-<tran_id> is reported as refunded for that transaction; anything else is unknown.
    const ref = u.searchParams.get("refund_ref_id")!; const m = /^MOCKREF-(.+)$/.exec(ref);
    return json(res, m ? { APIConnect: "DONE", status: "refunded", tran_id: m[1], bank_tran_id: "MOCKBANKREF", refunded_on: new Date().toISOString() } : { APIConnect: "INVALID_REQUEST" });
  }
  if (u.pathname.endsWith("merchantTransIDvalidationAPI.php")) { const el = trans.get(u.searchParams.get("tran_id") ?? "") ?? []; return json(res, { no_of_trans_found: el.length, element: el }); }
  if (u.pathname.startsWith("/pay/")) {
    const tran = u.pathname.slice(5); const s = sessions.get(tran);
    if (!s) return json(res, { error: "unknown session" }, 404);
    if (u.searchParams.get("do") === "pay") {
      const val = `MOCKVAL${Date.now()}${++n}`;
      vals.set(val, { status: "VALID", tran_id: tran, currency_amount: s.total_amount, currency_type: "BDT", bank_tran_id: `MOCKBANK${n}`, card_issuer: "Mock Bank" });
      trans.set(tran, [{ status: "VALID", val_id: val }]);
      return html(res, tran, s.success_url, { tran_id: tran, val_id: val, status: "VALID", amount: s.total_amount });
    }
    if (u.searchParams.get("do") === "risk") {
      const val = `MOCKVAL${Date.now()}${++n}`;
      vals.set(val, { status: "VALID", tran_id: tran, currency_amount: s.total_amount, currency_type: "BDT", bank_tran_id: `MOCKBANK${n}`, card_issuer: "Mock Bank", risk_level: "1", risk_title: "Mock risk flag" });
      trans.set(tran, [{ status: "VALID", val_id: val }]);
      return html(res, tran, s.success_url, { tran_id: tran, val_id: val, status: "VALID", amount: s.total_amount });
    }
    if (u.searchParams.get("do") === "fail") { trans.set(tran, [{ status: "FAILED" }]); return html(res, tran, s.fail_url, { tran_id: tran, status: "FAILED" }); }
    if (u.searchParams.get("do") === "cancel") { trans.set(tran, [{ status: "CANCELLED" }]); return html(res, tran, s.cancel_url, { tran_id: tran, status: "CANCELLED" }); }
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(`<!doctype html><title>MOCK SSLCommerz</title><body style="font-family:sans-serif;max-width:480px;margin:40px auto"><h1>MOCK payment gateway</h1><p><b>Not SSLCommerz.</b> Local test double. Amount BDT ${esc(s.total_amount)} for ${esc(s.product_name)}.</p><p><a id="mock-pay" href="?do=pay">Pay (mock success)</a></p><p><a id="mock-risk" href="?do=risk">Pay (mock success, flagged risky)</a></p><p><a id="mock-fail" href="?do=fail">Fail</a></p><p><a id="mock-cancel" href="?do=cancel">Cancel</a></p></body>`);
  }
  json(res, {}, 404);
}).listen(5101, "127.0.0.1");
function html(res: http.ServerResponse, _t: string, action: string, f: Record<string, string>) {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(`<!doctype html><body onload="document.forms[0].submit()"><form method="POST" action="${esc(action)}">${Object.entries(f).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("")}<noscript><button>Continue</button></noscript></form></body>`);
}

http.createServer(async (req, res) => {
  const b = JSON.parse((await body(req)) || "{}") as { contents?: { parts: { text: string }[] }[] };
  const last = b.contents?.at(-1)?.parts[0]?.text ?? "";
  if (last.includes("<operator_facts>")) {
    // Description generator test double: echoes ONLY the supplied facts (never invents claims) and is labelled as a mock.
    const fact = (k: string) => new RegExp("^" + k + ": (.*)" + String.fromCharCode(36), "m").exec(last)?.[1] ?? "";
    const kw = fact("keywords");
    const text = "[MOCK AI DRAFT] " + fact("crop") + " from " + fact("district") + ", with " + fact("harvest timing") + ". The operator describes the produce as: " + fact("quality details") + "." + (kw ? " Notes: " + kw + "." : "") + " Please review and edit before use.";
    return json(res, { candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }] });
  }
  const titles = [...last.matchAll(/"title":"([^"]+)"/g)].map((m) => m[1]).slice(0, 2);
  json(res, { candidates: [{ content: { parts: [{ text: titles.length ? `MOCK AI: you may like ${titles.join(" and ")}. Please confirm price and availability on the batch page.` : "MOCK AI: I could not find a matching open harvest right now." }] }, finishReason: "STOP" }] });
}).listen(5102, "127.0.0.1");

http.createServer(async (req, res) => {
  const u = new URL(req.url!, "http://x");
  if (u.pathname.startsWith("/i/")) { res.writeHead(200, { "Content-Type": "image/png", "Access-Control-Allow-Origin": "*" }); return res.end(PNG); }
  await body(req);
  json(res, { success: true, status: 200, data: { display_url: `http://127.0.0.1:5103/i/mock-${++n}.png`, width: 8, height: 8 } });
}).listen(5103, "127.0.0.1");
console.log("mock gateway :5101, mock gemini :5102, mock imgbb :5103");
