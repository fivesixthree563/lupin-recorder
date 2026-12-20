import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../functions/send-report.mjs";

const TOKEN = "synthetic-test-token-1234567890-abcdef";
const env = { GATEWAY_LUPIN_TOKEN: TOKEN, GATEWAY_LUPIN_TO: "test@example.invalid", RESEND_API_KEY: "re_dummy", GATEWAY_LUPIN_LIVE:"true" };
const fake = (calls) => async (url, options) => {
  calls.push({ url, ...options, payload: JSON.parse(options.body) });
  return new Response(JSON.stringify({ id: "fake-accepted" }), {status: 200});
};
const testBody = { schema:"fivesixthree-report-v1", submission_id:"test_id_1234567890123456",kind:"test" };
const report = { ...testBody,kind:"report",title:"A07 | running data",summary:"Synthetic only",attachments:[
  { filename:"lupin.csv",content:Buffer.from("Plot,Count\r\n1,1\r\n").toString("base64") },
  { filename:"lupin.json",content:Buffer.from("{}").toString("base64") }
] };
function request(body = testBody, overrides = {}) {
  return new Request("https://gateway.netlify.app/.netlify/functions/send-report", {
    method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+TOKEN,
      "X-Gateway-Client":"lupin",Origin:"https://fivesixthree563.github.io",...overrides},body:JSON.stringify(body)
  });
}
test("rejects missing or invalid token without contacting provider",async()=>{
  const calls=[]; const h=createHandler({env,transport:fake(calls)});
  assert.equal((await h(request(testBody,{Authorization:"Bearer incorrect"}))).status,401);
  assert.equal(calls.length,0);
});
test("rejects an unrelated browser origin",async()=>{
  const calls=[]; const h=createHandler({env,transport:fake(calls)});
  assert.equal((await h(request(testBody,{Origin:"https://not-allowed.invalid"}))).status,403);
  assert.equal(calls.length,0);
});
test("preflight permits authorized origin but doesn't send mail",async()=>{
  const calls=[]; const h=createHandler({env,transport:fake(calls)});
  const r=await h(new Request("https://gateway.netlify.app/.netlify/functions/send-report",{method:"OPTIONS",headers:{Origin:"https://fivesixthree563.github.io"}}));
  assert.equal(r.status,204); assert.equal(r.headers.get("Access-Control-Allow-Origin"),"https://fivesixthree563.github.io");
  assert.equal(calls.length,0);
});
test("dummy email attaches generated synthetic CSV and JSON, no payload from user",async()=>{
  const calls=[]; const h=createHandler({env,transport:fake(calls)});
  const r=await h(request()); assert.equal(r.status,200); assert.equal((await r.json()).status,"accepted");
  const msg=calls[0].payload;
  assert.equal(msg.from,"Fivesixthree Reports <reports@mail.fivesixthree.uk>");
  assert.deepEqual(msg.to,["test@example.invalid"]);
  assert.equal(msg.attachments.length,2);
  assert.match(Buffer.from(msg.attachments[0].content,"base64").toString(),/Synthetic test only/);
  assert.equal(calls[0].headers["Idempotency-Key"],"fivesixthree/lupin/"+testBody.submission_id);
  assert.equal((await h(request({...testBody,attachments:report.attachments}))).status,400);
});
test("live reports require an explicit opt-in",async()=>{
  const calls=[]; const h=createHandler({env:{...env,GATEWAY_LUPIN_LIVE:"false"},transport:fake(calls)});
  assert.equal((await h(request(report))).status,400); assert.equal(calls.length,0);
});
test("sends validated files only to configured recipient",async()=>{
  const calls=[]; const h=createHandler({env,transport:fake(calls)});
  assert.equal((await h(request(report))).status,200);
  assert.equal(calls[0].payload.attachments[0].filename,"lupin.csv");
  assert.equal((await h(request({...report,to:"attacker@example.invalid"}))).status,400);
  assert.equal((await h(request({...report,attachments:[{filename:"../bad.csv",content:"YXNk"}]}))).status,400);
  assert.equal((await h(request({...report,attachments:[{filename:"good.csv",content:"!"}]}))).status,400);
  assert.equal(calls.length,1);
});
test("does not leak provider response on failure",async()=>{
  const h=createHandler({env,transport:async()=>new Response("secret provider detail",{status:429})});
  const r=await h(request()); assert.equal(r.status,503);
  const b=await r.json(); assert.equal(b.retryable,true);
  assert.doesNotMatch(JSON.stringify(b),/secret provider detail/);
});
test("requires recipient and key configuration",async()=>{
  const h=createHandler({env:{GATEWAY_LUPIN_TOKEN:TOKEN},transport:fake([])});
  assert.equal((await h(request())).status,503);
});
