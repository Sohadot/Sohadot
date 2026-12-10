import test from "node:test";
import assert from "node:assert/strict";
import worker,{resetKeyCache} from "../worker.mjs";
import {createHash} from "node:crypto";
import {issue} from "../issue-invitations.mjs";

const host="https://aec-evaluation.sohadot.com",origin="https://sohadot.com";
const id="27b2ea5b-4e7f-4f15-9cda-08cdfcf52ad9";
function report(){
 return {
  format:"sohadot-aec-engineering-evaluation",protocol:"AEC-UAT-ENG-001",format_version:"1.0.0",
  generated_at_utc:"2026-11-12T09:00:00Z",
  context:{specialization:"electrical_engineering",experience_range:"6_10",prior_tool_exposure:"no"},
  tasks:{
   electrical_redundancy_rc03:{completion:"completed",observation:"A commissioning record needs criteria.\nMore evidence is needed."},
   formal_acceptance_rc12:{completion:"partial",distinction_observed:"partial"},
   regulatory_access_rc15:{completion:"completed",appropriate_boundary_observed:"yes"}
  },
  evaluation:{
   ratings_1_to_5:{terminology:4,boundaries:5,document_requests:4,ease_of_use:3,export_utility:4,professional_value:4},
   potentially_misleading_wording:"yes",issue_detail:"The test record alone cannot establish acceptance.",
   professional_intent:"with_improvements",suggested_improvement:"Show who may hold signed acceptance."
  },
  boundaries:{respondent_self_reported:true,tool_activity_observed_by_survey:false,
   engineering_or_scientific_review_certified:false,evidence_state_established:null,
   records_examined_by_sohadot:false,transmission:"Storage requires separate voluntary consent."}
 };
}
const invite="synthetic-invite-code-0001";
const hash=c=>createHash("sha256").update(c).digest("hex");
function payload(overrides={}){return {submission_id:id,consent:true,consent_version:"2026-12-10",invitation:invite,turnstile_token:"valid-turnstile-token",report:report(),...overrides};}
function post(b=payload(),from=origin){
 return new Request(host+"/v1/evaluations",{method:"POST",headers:{"Content-Type":"application/json",Origin:from},body:JSON.stringify(b)});
}
class MemoryDB{
 // Synthetic stand-in for D1: evaluations and invitations, with batch() run as one unit.
 constructor(invites=[[invite,"2099-01-01T00:00:00.000Z"]]){
  this.rows=new Map();this.invites=new Map(invites.map(([c,exp])=>[hash(c),{expires_at:exp,used_at:null,used_by:null}]));this.statements=[];
 }
 async batch(stmts){const snapshot=[new Map(this.rows),new Map([...this.invites].map(([k,v])=>[k,{...v}]))];
  try{const out=[];for(const s of stmts)out.push(await s.run());return out;}catch(e){[this.rows,this.invites]=snapshot;throw e;}}
 prepare(sql){
  const db=this;
  function binder(args){
   return {
    async run(){
     if(sql.startsWith("UPDATE aec_invitations")){
      const [now,by,code,now2,rid]=args,inv=db.invites.get(code);
      if(!inv||inv.used_at!==null||!(inv.expires_at>now2)||db.rows.has(rid))return {meta:{changes:0}};
      inv.used_at=now;inv.used_by=by;return {meta:{changes:1}};
     }
     if(sql.includes("INSERT OR IGNORE")){
      const [rid,cv,payload,code,by,at]=args,inv=db.invites.get(code);
      if(!inv||inv.used_by!==by||inv.used_at!==at||db.rows.has(rid))return {meta:{changes:0}};
      db.rows.set(rid,{id:rid,consent_version:cv,payload,created_at:"2026-11-12T09:00:00.000Z"});
      return {meta:{changes:1}};
     }
     if(sql.includes("DELETE FROM aec_engineering_evaluations")){db.rows.clear();return {meta:{changes:1}};}
     if(sql.includes("DELETE FROM aec_invitations")){
      for(const [k,v] of db.invites)if(v.expires_at<"2026-01-01")db.invites.delete(k);return {meta:{changes:1}};
     }
     throw Error("Unexpected SQL run: "+sql);
    },
    async first(){
     if(sql.includes("json_extract")){
      const vals=Array.from(db.rows.values()).map(row=>JSON.parse(row.payload));
      return {total:vals.length,
       power_completed:vals.filter(r=>r.tasks.electrical_redundancy_rc03.completion==="completed").length,
       acceptance_completed:vals.filter(r=>r.tasks.formal_acceptance_rc12.completion==="completed").length,
       access_completed:vals.filter(r=>r.tasks.regulatory_access_rc15.completion==="completed").length,
       issues_reported:vals.filter(r=>r.evaluation.potentially_misleading_wording==="yes").length,
       professional_yes:vals.filter(r=>r.evaluation.professional_intent==="yes").length,
       professional_conditional:vals.filter(r=>r.evaluation.professional_intent==="with_improvements").length};
     }
     if(sql.includes("SELECT used_by FROM aec_invitations")){const inv=db.invites.get(args[0]);return inv?{used_by:inv.used_by}:null;}
     if(sql.includes("SELECT payload,consent_version"))return db.rows.get(args[0])||null;
     if(sql.includes("count(*)"))return {total:db.rows.size};
     throw Error("Unexpected SQL first: "+sql);
    },
    async all(){
     if(sql.includes("SELECT id,created_at,payload"))return {results:Array.from(db.rows.values()).slice(args[1],args[1]+args[0])};
     throw Error("Unexpected SQL all: "+sql);
    }
   };
  }
  return {bind(...args){db.statements.push(sql);return binder(args);},
   ...binder([])};
 }
}
function env(db=new MemoryDB()){return {DB:db,FRONTEND_ORIGIN:origin,TURNSTILE_SITE_KEY:"0x4AAAAABCDEF000000000000000",TURNSTILE_SECRET:"private-test-secret",
 ACCESS_TEAM_DOMAIN:"test.cloudflareaccess.com",ACCESS_AUD:"aec-access-aud-test",ADMIN_READS:"access",COLLECTION_ENABLED:"true"};}
async function withFetch(callback,options={}){
 const original=globalThis.fetch;
 resetKeyCache();
 options.calls={certs:0};
 globalThis.fetch=async(input)=>{
  const url=String(input);
  if(url.includes("siteverify"))return Response.json({success:options.turnstileSuccess??true,
   hostname:options.hostname??"sohadot.com",action:options.action??"aec_engineering_eval"});
  if(url.includes("/cdn-cgi/access/certs")){options.calls.certs++;return Response.json({keys:typeof options.keys==="function"?options.keys():options.keys||[]});}
  throw Error("Unapproved external fetch: "+url);
 };
 try{return await callback();}finally{globalThis.fetch=original;}
}

test("public status fails closed when D1 or Turnstile absent",async()=>{
 const e=env();delete e.DB;
 const r=await worker.fetch(new Request(host+"/v1/status",{headers:{Origin:origin}}),e);
 assert.equal(r.status,503);const v=await r.json();assert.equal(v.ready,false);
 assert.equal(JSON.stringify(v).includes("private-test-secret"),false);
});
test("public collection stays unavailable if operator Access settings are absent",async()=>{
 const e=env();delete e.ACCESS_AUD;
 let r=await worker.fetch(new Request(host+"/v1/status",{headers:{Origin:origin}}),e);
 assert.equal(r.status,503);
 r=await worker.fetch(post(),e);
 assert.equal(r.status,503);
 assert.equal(e.DB.rows.size,0);
});
test("status advertises only public site key and rejects other origins in CORS",async()=>{
 const e=env();
 const r=await worker.fetch(new Request(host+"/v1/status",{headers:{Origin:origin}}),e);
 assert.equal(r.status,200);assert.equal((await r.json()).ready,true);
 assert.equal(r.headers.get("Access-Control-Allow-Origin"),origin);
 const o=await worker.fetch(new Request(host+"/v1/status",{headers:{Origin:"https://attacker.invalid"}}),e);
 assert.equal(o.headers.get("Access-Control-Allow-Origin"),null);
});
test("no unauthorized origin, malformed consent, or missing challenge can write",async()=>{
 const e=env();
 assert.equal((await worker.fetch(post(payload(),"https://evil.invalid"),e)).status,403);
 assert.equal((await worker.fetch(post(payload({consent:false})),e)).status,400);
 assert.equal((await worker.fetch(post(payload({consent_version:"wrong"})),e)).status,400);
 assert.equal((await worker.fetch(post(payload({turnstile_token:"abc"})),e)).status,403);
 assert.equal(e.DB.rows.size,0);
});
test("CORS preflight allows trusted front end only",async()=>{
 const e=env();
 let r=await worker.fetch(new Request(host+"/v1/evaluations",{method:"OPTIONS",headers:{Origin:origin}}),e);
 assert.equal(r.status,204);assert.equal(r.headers.get("Access-Control-Allow-Origin"),origin);
 r=await worker.fetch(new Request(host+"/v1/evaluations",{method:"OPTIONS",headers:{Origin:"https://evil.invalid"}}),e);
 assert.equal(r.status,403);
});
test("reject unknown fields, invalid ratings and unsupported evidence claims",async()=>{
 const e=env();
 const extra=report();extra.context.injected="pwn";
 const badrating=report();badrating.evaluation.ratings_1_to_5.terminology=19;
 const fake=report();fake.boundaries.evidence_state_established="operational";
 for(const r of [extra,badrating,fake]){
  const res=await worker.fetch(post(payload({report:r})),e);
  assert.equal(res.status,400);
 }
 assert.equal(e.DB.rows.size,0);
});
test("Turnstile server response must match hostname and action",async()=>{
 const e=env();
 for(const opts of [{hostname:"evil.invalid"},{action:"unrelated"},{turnstileSuccess:false}]){
  await withFetch(async()=>assert.equal((await worker.fetch(post(),e)).status,403),opts);
 }
 assert.equal(e.DB.rows.size,0);
});
test("complete authorized consent saves exactly one bounded normalized review",async()=>{
 const e=env();
 await withFetch(async()=>{
  const r=await worker.fetch(post(),e);
  assert.equal(r.status,201);
  assert.deepEqual(await r.json(),{saved:true,receipt:id});
  assert.equal(e.DB.rows.size,1);
  const saved=JSON.parse(e.DB.rows.get(id).payload);
  assert.equal(saved.tasks.electrical_redundancy_rc03.observation.includes("\n"),true);
  assert.equal(saved.boundaries.evidence_state_established,null);
  assert.equal(saved.context.specialization,"electrical_engineering");
  assert.equal(saved.generated_at_utc,undefined);
  assert.equal(JSON.stringify(saved).includes("valid-turnstile-token"),false);
  assert.equal(JSON.stringify(e.DB.rows.get(id)).includes("private-test-secret"),false);
 });
});
test("repeated idempotent submission is not duplicated",async()=>{
 const e=env();
 await withFetch(async()=>{
  assert.equal((await worker.fetch(post(),e)).status,201);
  const second=await worker.fetch(post(),e);
  assert.equal(second.status,200);
  assert.equal((await second.json()).already_received,true);
  assert.equal(e.DB.rows.size,1);
 });
});
test("private dashboard and its APIs never allow anonymous reads",async()=>{
 const e=env();
 for(const path of ["/admin","/admin/api/overview","/admin/api/reviews"]){
  const r=await worker.fetch(new Request(host+path),e);
  assert.equal(r.status,401);assert.equal(r.headers.get("Access-Control-Allow-Origin"),null);
 }
 assert.equal((await worker.fetch(new Request(host+"/admin",{method:"POST"}),e)).status,405);
});
function enc(x){return Buffer.from(JSON.stringify(x)).toString("base64url");}
async function accessFixture(opts={}){
 const key=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
 const kid=opts.kid??"test-rsa-key";const jwk=await crypto.subtle.exportKey("jwk",key.publicKey);jwk.kid=kid;
 const now=Math.floor(Date.now()/1000);
 const head=enc({alg:"RS256",kid,typ:"JWT"});
 const data=enc({iss:"https://test.cloudflareaccess.com",aud:opts.aud??["aec-access-aud-test"],nbf:now-30,exp:now+300});
 const raw=head+"."+data;
 const sig=Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key.privateKey,new TextEncoder().encode(raw))).toString("base64url");
 return {jwt:raw+"."+sig,keys:[jwk]};
}
test("cryptographically verified Cloudflare Access token unlocks private summary and review list",async()=>{
 const e=env(),{jwt,keys}=await accessFixture();
 await withFetch(async()=>{await worker.fetch(post(),e);},{keys});
 await withFetch(async()=>{
  const headers={"Cf-Access-Jwt-Assertion":jwt};
  let r=await worker.fetch(new Request(host+"/admin",{headers}),e);
  assert.equal(r.status,200);
  const html=await r.text();
  assert.match(html,/private results/);
  assert.match(html,/<script nonce="[a-z0-9]+">/);
  assert.doesNotMatch(html,/private-test-secret/);
  r=await worker.fetch(new Request(host+"/admin/api/overview",{headers}),e);
  assert.equal(r.status,200);
  const stats=await r.json();assert.equal(stats.total,1);assert.equal(stats.issues_reported,1);
  r=await worker.fetch(new Request(host+"/admin/api/reviews?limit=20&offset=0",{headers}),e);
  const v=await r.json();
  assert.equal(v.total,1);assert.equal(v.items[0].report.tasks.electrical_redundancy_rc03.completion,"completed");
  r=await worker.fetch(new Request(host+"/admin/api/reviews?limit=200",{headers}),e);
  assert.equal(r.status,400);
 },{keys});
});
test("signed Access JWT for wrong audience is rejected",async()=>{
 const e=env(),{jwt,keys}=await accessFixture({aud:["different-application"]});
 await withFetch(async()=>{
  assert.equal((await worker.fetch(new Request(host+"/admin",{headers:{"Cf-Access-Jwt-Assertion":jwt}}),e)).status,401);
 },{keys});
});
test("spoofed invalid JWT signature is rejected",async()=>{
 const e=env(),{jwt,keys}=await accessFixture();
 const tampered=jwt.slice(0,-6)+"ABCDEF";
 await withFetch(async()=>{
  assert.equal((await worker.fetch(new Request(host+"/admin",{headers:{"Cf-Access-Jwt-Assertion":tampered}}),e)).status,401);
 },{keys});
});
test("scheduled maintenance purges records older than 90 days",async()=>{
 const e=env();e.DB.rows.set(id,{id,created_at:"2020-01-01T00:00:00.000Z",payload:"{}"});
 let scheduled;
 await worker.scheduled({},e,{waitUntil(p){scheduled=p;}});
 await scheduled;
 assert.equal(e.DB.rows.size,0);
});

test("server-side kill switch stops collection whatever the page says",async()=>{
 for(const value of [undefined,"false","TRUE","1",""]){
  const e={...env(),COLLECTION_ENABLED:value};
  await withFetch(async()=>{
   const st=await worker.fetch(new Request(host+"/v1/status",{headers:{Origin:origin}}),e);
   assert.equal(st.status,503);assert.equal((await st.json()).ready,false);
   const r=await worker.fetch(post(),e);
   assert.equal(r.status,503);
   assert.equal(e.DB.rows.size,0);
  },{turnstileSuccess:true});
 }
});
test("an oversized body is refused while streaming, without trusting Content-Length",async()=>{
 const e=env();let pulled=0;
 const chunk=new TextEncoder().encode("x".repeat(4096));
 const body=new ReadableStream({pull(c){pulled++;if(pulled>100)c.close();else c.enqueue(chunk);}});
 const req=new Request(host+"/v1/evaluations",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body,duplex:"half"});
 await withFetch(async()=>{assert.equal((await worker.fetch(req,e)).status,400);});
 assert.ok(pulled<10,`stopped reading early (${pulled} chunks)`);
 assert.equal(e.DB.rows.size,0);
});
test("a reused receipt with different answers is refused, identical answers are confirmed",async()=>{
 const e=env();
 await withFetch(async()=>{
  assert.equal((await worker.fetch(post(),e)).status,201);
  const same=await worker.fetch(post(),e);
  assert.equal(same.status,200);assert.equal((await same.json()).already_received,true);
  const changed=payload();changed.report.evaluation.professional_intent="no";
  const r=await worker.fetch(post(changed),e);
  assert.equal(r.status,409);assert.equal((await r.json()).saved,undefined);
  assert.equal(JSON.parse(e.DB.rows.get(id).payload).evaluation.professional_intent,"with_improvements");
 });
});
test("free text is minimised before storage; technical figures and dates are kept",async()=>{
 const e=env(),b=payload();
 b.report.tasks.electrical_redundancy_rc03.observation="Ask jane.doe@example.org or call +1 (415) 555-0134, see https://example.org/x. 2N+1 at 400 kVA, tested 2026-11-12.";
 await withFetch(async()=>{assert.equal((await worker.fetch(post(b),e)).status,201);});
 const text=JSON.parse(e.DB.rows.get(id).payload).tasks.electrical_redundancy_rc03.observation;
 assert.doesNotMatch(text,/jane\.doe|example\.org|555/);
 assert.match(text,/2N\+1 at 400 kVA, tested 2026-11-12/);
});
test("Access signing keys are cached and refetched once for an unknown key id",async()=>{
 const e=env(),a=await accessFixture({kid:"key-a"}),b=await accessFixture({kid:"key-b"});
 let current=a.keys;
 const opts={keys:()=>current};
 await withFetch(async()=>{
  for(let i=0;i<3;i++)assert.equal((await worker.fetch(new Request(host+"/admin/api/overview",{headers:{"Cf-Access-Jwt-Assertion":a.jwt}}),e)).status,200);
  assert.equal(opts.calls.certs,1,"keys fetched once for repeated requests");
  // Rotation: a new key id appears. The cache is refreshed once it is older than the minimum interval.
  current=b.keys;
  const realNow=Date.now;Date.now=()=>realNow()+60*1000;
  try{
   assert.equal((await worker.fetch(new Request(host+"/admin/api/overview",{headers:{"Cf-Access-Jwt-Assertion":b.jwt}}),e)).status,200);
   assert.equal(opts.calls.certs,2);
   // The retired key is no longer accepted after the refresh.
   assert.equal((await worker.fetch(new Request(host+"/admin/api/overview",{headers:{"Cf-Access-Jwt-Assertion":a.jwt}}),e)).status,401);
  }finally{Date.now=realNow;}
 },opts);
});

test("storing requires a valid single-use invitation; the reply does not say which check failed",async()=>{
 await withFetch(async()=>{
  for(const bad of [undefined,"","short","has spaces in it xxxxxxxxxxx","x".repeat(65)]){
   const e=env(),b=payload();if(bad===undefined)delete b.invitation;else b.invitation=bad;
   const r=await worker.fetch(post(b),e);
   assert.ok([400,403].includes(r.status),String(bad));assert.equal(e.DB.rows.size,0);
  }
  // Well-formed but unknown, and expired: the same refusal, nothing stored.
  for(const db of [new MemoryDB([]),new MemoryDB([[invite,"2020-01-01T00:00:00.000Z"]])]){
   const e=env(db),r=await worker.fetch(post(),e);
   assert.equal(r.status,403);assert.match((await r.json()).error,/not valid, has expired or was already used/);
   assert.equal(e.DB.rows.size,0);
  }
 });
});
test("an invitation stores one evaluation: replay of the same submission is confirmed, a second one is refused",async()=>{
 const e=env();
 await withFetch(async()=>{
  assert.equal((await worker.fetch(post(),e)).status,201);
  assert.equal(e.DB.invites.get(hash(invite)).used_by,id);
  const replay=await worker.fetch(post(),e);
  assert.equal(replay.status,200);assert.equal((await replay.json()).already_received,true);
  // The same invitation with a new receipt: refused, the first evaluation untouched.
  const other=payload({submission_id:"0f1e2d3c-4b5a-4968-8776-655443322110"});
  const r=await worker.fetch(post(other),e);
  assert.equal(r.status,403);assert.equal(e.DB.rows.size,1);
  // The same invitation and receipt with changed answers: refused as a conflict.
  const changed=payload();changed.report.evaluation.professional_intent="no";
  assert.equal((await worker.fetch(post(changed),e)).status,409);
  assert.equal(JSON.parse(e.DB.rows.get(id).payload).evaluation.professional_intent,"with_improvements");
 });
});
test("a receipt already stored under another invitation is not reported as saved and spends no invitation",async()=>{
 const second="synthetic-invite-code-0002";
 const e=env(new MemoryDB([[invite,"2099-01-01T00:00:00.000Z"],[second,"2099-01-01T00:00:00.000Z"]]));
 await withFetch(async()=>{
  assert.equal((await worker.fetch(post(),e)).status,201);
  const r=await worker.fetch(post(payload({invitation:second})),e);
  assert.ok([403,409].includes(r.status));
  assert.equal(e.DB.invites.get(hash(second)).used_by,null,"the second invitation is still unused");
 });
});
test("the database never holds a usable invitation code, and admin views never show invitations",async()=>{
 const e=env();
 await withFetch(async()=>{
  await worker.fetch(post(),e);
  const everything=JSON.stringify([...e.DB.rows.values()])+JSON.stringify([...e.DB.invites.keys()]);
  assert.equal(everything.includes(invite),false);
  assert.ok(e.DB.statements.filter(q=>/aec_invitations/.test(q)).every(q=>!/^SELECT \*/.test(q)));
 });
 assert.equal(/aec_invitations/.test(String(worker.fetch).split('path.startsWith("/admin")')[1]?.split('path==="/v1/status"')[0]||""),false,"admin routes do not read invitations");
});
test("issued invitations are 128-bit codes and only their hashes reach the SQL file",()=>{
 const {codes,links,sql,expires}=issue(3,30,new Date("2026-12-10T00:00:00Z"));
 assert.equal(codes.length,3);assert.equal(new Set(codes).size,3);
 for(const c of codes){assert.match(c,/^[A-Za-z0-9_-]{22}$/);assert.equal(sql.includes(c),false);assert.ok(sql.includes(hash(c)));}
 assert.ok(links.every(l=>/^https:\/\/sohadot\.com\/validation\/aec-engineering\/#invite=/.test(l)));
 assert.equal(expires,"2027-01-09T00:00:00.000Z");
 assert.throws(()=>issue(0,30));assert.throws(()=>issue(5,365));
});

test("admin reads mode must be chosen explicitly; console mode serves no web dashboard",async()=>{
 await withFetch(async()=>{
  for(const mode of [undefined,"","none","ACCESS"]){
   const e={...env(),ADMIN_READS:mode};
   const st=await worker.fetch(new Request(host+"/v1/status",{headers:{Origin:origin}}),e);
   assert.equal((await st.json()).ready,false,String(mode));
   assert.equal((await worker.fetch(post(),e)).status,503);assert.equal(e.DB.rows.size,0);
  }
  // "access" without Access settings is not ready either.
  const noAccess={...env(),ACCESS_TEAM_DOMAIN:undefined};
  assert.equal((await (await worker.fetch(new Request(host+"/v1/status",{headers:{Origin:origin}}),noAccess)).json()).ready,false);
  // "d1-console": ready without Access, and every admin path is absent.
  const c={...env(),ADMIN_READS:"d1-console",ACCESS_TEAM_DOMAIN:undefined,ACCESS_AUD:undefined};
  assert.equal((await (await worker.fetch(new Request(host+"/v1/status",{headers:{Origin:origin}}),c)).json()).ready,true);
  for(const p of ["/admin","/admin/","/admin/api/overview","/admin/api/reviews?limit=5"])
   assert.equal((await worker.fetch(new Request(host+p,{headers:{"Cf-Access-Jwt-Assertion":"x"}}),c)).status,404,p);
  assert.equal((await worker.fetch(post(),c)).status,201);
 });
});
