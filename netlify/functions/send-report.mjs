import { createHash, timingSafeEqual } from "node:crypto";

const RESEND_URL = "https://api.resend.com/emails";
const FROM = "Fivesixthree Reports <reports@mail.fivesixthree.uk>";
const BODY_MAX = 2_000_000;
const FILE_MAX = 1_200_000;
const TOTAL_MAX = 1_400_000;
const ORIGINS = "https://fivesixthree563.github.io";
const TYPES = { csv: "text/csv", json: "application/json", txt: "text/plain", pdf: "application/pdf" };

const digest = (s) => createHash("sha256").update(s, "utf8").digest();
const sameSecret = (received, expected) => Boolean(
  expected && expected.length >= 32 && received.length <= 512 &&
  timingSafeEqual(digest(received), digest(expected))
);
const emailOk = (s) => typeof s === "string" && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(s);
const textOk = (s, max, singleLine = false) => typeof s === "string" &&
  s.length > 0 && s.length <= max && !s.includes("\u0000") && (!singleLine || !/[\r\n]/.test(s));
const b64 = (text) => Buffer.from(text, "utf8").toString("base64");
const validId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{16,100}$/.test(id);

function attachments(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 4) throw Error("Attach between one and four files.");
  const seen = new Set();
  let total = 0;
  return files.map((file) => {
    if (!file || typeof file !== "object" ||
        !textOk(file.filename, 100, true) || !/^[A-Za-z0-9][A-Za-z0-9_.-]*\.(csv|json|txt|pdf)$/.test(file.filename))
      throw Error("Unsupported attachment filename.");
    if (seen.has(file.filename)) throw Error("Duplicate attachment filename.");
    seen.add(file.filename);
    const content = file.content;
    if (typeof content !== "string" || !content || content.length > Math.ceil(FILE_MAX / 3) * 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(content) || content.length % 4 !== 0)
      throw Error("Invalid or oversized attachment.");
    const raw = Buffer.from(content, "base64");
    if (!raw.length || raw.length > FILE_MAX || raw.toString("base64") !== content)
      throw Error("Invalid or oversized attachment.");
    total += raw.length;
    if (total > TOTAL_MAX) throw Error("Attachments exceed the combined size limit.");
    return { filename: file.filename, content, content_type: TYPES[file.filename.split(".").at(-1)] };
  });
}

function reportPayload(body, label, liveEnabled) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      body.schema !== "fivesixthree-report-v1" || !validId(body.submission_id))
    throw Error("Invalid report schema or submission ID.");
  if (body.kind === "test") {
    // Always use server-generated fictitious data, never any client attachments.
    if (Object.keys(body).some(k => !["schema","submission_id","kind"].includes(k)))
      throw Error("Test requests must not contain report data.");
    return {
      subject: label + " | Email gateway test",
      text: "This is a test of your Fivesixthree email gateway.\nBoth attached files contain fictitious data only.\nNo trial observations have been submitted.",
      attachments: [
        { filename: "gateway_test.csv", content: b64("Plot,Live count,Notes\r\n1,12,Synthetic test only\r\n2,14,Synthetic test only\r\n"), content_type: "text/csv" },
        { filename: "gateway_test.json", content: b64(JSON.stringify({ test: true, observations: [{ plot: 1, live: 12 }, { plot: 2, live: 14 }] }, null, 2)), content_type: "application/json" }
      ]
    };
  }
  if (body.kind !== "report") throw Error("Unsupported report type.");
  if (!liveEnabled) throw Error("Live report delivery is not enabled for this project.");
  if (Object.keys(body).some(k => !["schema","submission_id","kind","title","summary","attachments"].includes(k)))
    throw Error("Unexpected report fields.");
  if (!textOk(body.title, 120, true) || !textOk(body.summary, 2000))
    throw Error("Invalid report title or summary.");
  return {
    subject: label + " | " + body.title,
    text: body.summary,
    attachments: attachments(body.attachments)
  };
}

export function createHandler({ env = process.env, transport = globalThis.fetch } = {}) {
  return async function handler(req) {
    const origin = req.headers.get("origin");
    const allowed = new Set((env.GATEWAY_ALLOWED_ORIGINS || ORIGINS).split(",").map(v => v.trim()).filter(Boolean));
    allowed.add(new URL(req.url).origin);
    const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Vary": "Origin" };
    if (origin && allowed.has(origin)) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
      headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type, X-Gateway-Client";
      headers["Access-Control-Max-Age"] = "600";
    }
    const reply = (status, payload) => new Response(JSON.stringify(payload), { status, headers });
    if (origin && !allowed.has(origin)) return reply(403, { ok: false, error: "Origin not allowed." });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "POST") return reply(405, { ok: false, error: "POST required." });

    const client = req.headers.get("x-gateway-client") || "";
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(client)) return reply(401, { ok: false, error: "Invalid project credential." });
    const prefix = "GATEWAY_" + client.toUpperCase().replaceAll("-", "_");
    const authorization = req.headers.get("authorization") || "";
    const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!sameSecret(supplied, env[prefix + "_TOKEN"])) return reply(401, { ok: false, error: "Invalid project credential." });

    const recipient = env[prefix + "_TO"];
    const label = env[prefix + "_LABEL"] || (client === "lupin" ? "H27 Lupin" : client);
    if (!emailOk(recipient) || !textOk(label, 80, true) || !env.RESEND_API_KEY)
      return reply(503, { ok: false, error: "Email gateway configuration is incomplete." });
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type") || ""))
      return reply(415, { ok: false, error: "JSON request required." });
    if (Number(req.headers.get("content-length") || 0) > BODY_MAX)
      return reply(413, { ok: false, error: "Request too large." });

    let body, report;
    try {
      const raw = await req.text();
      if (Buffer.byteLength(raw, "utf8") > BODY_MAX)
        return reply(413, { ok: false, error: "Request too large." });
      body = JSON.parse(raw);
      report = reportPayload(body, label, env[prefix + "_LIVE"] === "true");
    } catch (e) {
      // Never log request data, attachments, tokens, or email addresses.
      const error = e instanceof SyntaxError ? "Invalid JSON." : String(e.message || "Invalid report.");
      return reply(400, { ok: false, error });
    }
    const message = { from: FROM, to: [recipient], ...report };
    try {
      const result = await transport(RESEND_URL, {
        method: "POST",
        headers: {
          "Authorization": "Bearer " + env.RESEND_API_KEY,
          "Content-Type": "application/json",
          "Idempotency-Key": "fivesixthree/" + client + "/" + body.submission_id
        },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(15_000),
      });
      if (!result.ok) {
        // Do not disclose the provider's response body.
        const retryable = result.status === 409 || result.status === 429 || result.status >= 500;
        return reply(retryable ? 503 : 502, { ok: false, error: "Email provider rejected the request.", retryable });
      }
      const receipt = await result.json();
      if (typeof receipt.id !== "string" || !receipt.id)
        return reply(502, { ok: false, error: "Email acceptance could not be confirmed.", retryable: true });
      return reply(200, { ok: true, status: "accepted", message_id: receipt.id, submission_id: body.submission_id });
    } catch {
      return reply(503, { ok: false, error: "Email service temporarily unavailable.", retryable: true });
    }
  };
}
export default createHandler();
