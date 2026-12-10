// The Worker's real SQL, run on SQLite (the engine D1 uses) through a minimal D1-shaped adapter.
// Synthetic data only. Skipped where the Node build has no node:sqlite.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import worker from "../worker.mjs";

let DatabaseSync = null;
try { ({ DatabaseSync } = await import("node:sqlite")); } catch { /* not available */ }

class SqliteD1 {
  constructor() {
    this.db = new DatabaseSync(":memory:");
    this.db.exec(fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  }
  prepare(sql) {
    const db = this.db;
    const make = args => ({
      async run() { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
      async first() { return db.prepare(sql).get(...args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
    });
    return { bind: (...args) => make(args), ...make([]) };
  }
  async batch(stmts) {
    this.db.exec("BEGIN");
    try { const out = []; for (const s of stmts) out.push(await s.run()); this.db.exec("COMMIT"); return out; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  addInvite(code, expires) { this.db.prepare("INSERT INTO aec_invitations (code_hash, expires_at) VALUES (?, ?)").run(createHash("sha256").update(code).digest("hex"), expires); }
  count(table) { return this.db.prepare(`SELECT count(*) n FROM ${table}`).get().n; }
}

const host = "https://aec-evaluation.sohadot.com", origin = "https://sohadot.com";
const report = () => ({
  format: "sohadot-aec-engineering-evaluation", protocol: "AEC-UAT-ENG-001", format_version: "1.0.0", generated_at_utc: "2026-11-12T09:00:00Z",
  context: { specialization: "electrical_engineering", experience_range: "6_10", prior_tool_exposure: "no" },
  tasks: { electrical_redundancy_rc03: { completion: "completed", observation: "" }, formal_acceptance_rc12: { completion: "partial", distinction_observed: "partial" }, regulatory_access_rc15: { completion: "completed", appropriate_boundary_observed: "yes" } },
  evaluation: { ratings_1_to_5: { terminology: 4, boundaries: 5, document_requests: 4, ease_of_use: 3, export_utility: 4, professional_value: 4 }, potentially_misleading_wording: "no", issue_detail: "", professional_intent: "yes", suggested_improvement: "" },
  boundaries: { respondent_self_reported: true, tool_activity_observed_by_survey: false, engineering_or_scientific_review_certified: false, evidence_state_established: null, records_examined_by_sohadot: false, transmission: "Storage requires separate voluntary consent." },
});
const post = (id, invitation, intent = "yes") => {
  const r = report(); r.evaluation.professional_intent = intent;
  return new Request(host + "/v1/evaluations", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ submission_id: id, consent: true, consent_version: "2026-12-10", invitation, turnstile_token: "valid-turnstile-token", report: r }) });
};
const env = db => ({ DB: db, FRONTEND_ORIGIN: origin, TURNSTILE_SITE_KEY: "0x4AAAAABCDEF000000000000000", TURNSTILE_SECRET: "private-test-secret",
  ACCESS_TEAM_DOMAIN: "test.cloudflareaccess.com", ACCESS_AUD: "aec-access-aud-test", ADMIN_READS: "access", COLLECTION_ENABLED: "true" });
async function withTurnstile(fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async url => { if (String(url).includes("siteverify")) return Response.json({ success: true, hostname: "sohadot.com", action: "aec_engineering_eval" }); throw Error("Unapproved fetch"); };
  try { return await fn(); } finally { globalThis.fetch = original; }
}
const A = "11111111-2222-4333-8444-555555555555", B = "66666666-7777-4888-8999-aaaaaaaaaaaa";

test("on SQLite: one invitation stores exactly one evaluation, replays and reuse are handled", { skip: !DatabaseSync && "node:sqlite unavailable" }, async () => {
  const db = new SqliteD1();
  db.addInvite("synthetic-invite-code-0001", "2099-01-01T00:00:00.000Z");
  db.addInvite("synthetic-invite-code-0002", "2099-01-01T00:00:00.000Z");
  db.addInvite("synthetic-invite-expired-01", "2020-01-01T00:00:00.000Z");
  const e = env(db);
  await withTurnstile(async () => {
    assert.equal((await worker.fetch(post(A, "synthetic-invite-code-0001"), e)).status, 201);
    assert.equal((await worker.fetch(post(A, "synthetic-invite-code-0001"), e)).status, 200, "identical replay confirmed");
    assert.equal((await worker.fetch(post(A, "synthetic-invite-code-0001", "no"), e)).status, 409, "changed answers refused");
    assert.equal((await worker.fetch(post(B, "synthetic-invite-code-0001"), e)).status, 403, "used invitation refused for a new receipt");
    assert.equal((await worker.fetch(post(B, "synthetic-invite-expired-01"), e)).status, 403, "expired invitation refused");
    assert.equal((await worker.fetch(post(B, "synthetic-invite-unknown-1"), e)).status, 403, "unknown invitation refused");
    const reuse = await worker.fetch(post(A, "synthetic-invite-code-0002"), e);
    assert.ok([403, 409].includes(reuse.status), "an existing receipt cannot spend a second invitation");
    assert.equal(db.db.prepare("SELECT used_by FROM aec_invitations WHERE expires_at > '2098'").all().filter(r => r.used_by).length, 1);
    assert.equal((await worker.fetch(post(B, "synthetic-invite-code-0002"), e)).status, 201, "the unused invitation still works");
  });
  assert.equal(db.count("aec_engineering_evaluations"), 2);
  const stored = JSON.stringify(db.db.prepare("SELECT * FROM aec_invitations").all());
  assert.equal(stored.includes("synthetic-invite-code"), false, "no usable code is stored");
});

test("on SQLite: scheduled maintenance removes old evaluations and long-expired invitations", { skip: !DatabaseSync && "node:sqlite unavailable" }, async () => {
  const db = new SqliteD1();
  db.addInvite("synthetic-invite-old-0001", "2020-01-01T00:00:00.000Z");
  db.addInvite("synthetic-invite-live-0001", "2099-01-01T00:00:00.000Z");
  db.db.prepare("INSERT INTO aec_engineering_evaluations (id, consent_version, payload, created_at) VALUES (?, '2026-12-10', '{}', '2020-01-01T00:00:00.000Z')").run(A);
  let job; await worker.scheduled({}, env(db), { waitUntil(p) { job = p; } }); await job;
  assert.equal(db.count("aec_engineering_evaluations"), 0);
  assert.equal(db.count("aec_invitations"), 1);
});
