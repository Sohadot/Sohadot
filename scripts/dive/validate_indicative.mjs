#!/usr/bin/env node
// Holdout validation of the indicative estimate on completed sales approved for validation.
//
// Reads <private>/research/valuation-evidence/indicative-validation/approved.v1.json, a list of
// records that the evidence reviewer has approved (rights.private_validation === true), each with
// domain, price_usd, event_date, market_side, price_basis (gross, net or reported), and optionally
// evidence_strength (corroborated or self_reported) and source_id (the disclosure). The engine adds extension, extension
// class, name type and profile level, exactly as it would for a visitor. The full report with
// per-record rows is written to the private directory; only aggregate figures are printed.
// Without approved records it reports NOT RUN and exits 0.
import fs from 'node:fs';
import path from 'node:path';
import { privateBase } from '../private_evidence.mjs';
import { createEngine } from '../../js/dive/engine.js';
import { nodeFetchJson } from '../../js/dive/data.js';
import { validateIndicative, compareMethods, coverageDiagnostic } from '../../js/dive/indicative-validation.js';
import { REPO_ROOT } from '../private_evidence.mjs';
import { writeOwnerOnly } from './export_package.mjs';

const REL = 'research/valuation-evidence/indicative-validation/approved.v1.json';
const base = privateBase();
const file = base ? path.join(base, REL) : null;
if (!file || !fs.existsSync(file)) {
  console.log(`NOT RUN: no completed sales approved for validation (${REL} in SOHADOT_PRIVATE_EVIDENCE_DIR).`);
  process.exit(0);
}
const records = JSON.parse(fs.readFileSync(file, 'utf8'));
const engine = await createEngine(nodeFetchJson(REPO_ROOT, fs, path));
const enriched = [];
for (const r of records) {
  const a = await engine.analyze(r.domain, { now: new Date(`${String(r.event_date).slice(0, 4)}-12-31T00:00:00Z`) });
  if (!a.ok) { enriched.push({ ...r, extension: null }); continue; }
  enriched.push({ ...r, extension: a.identity.suffix, extension_class: a.semantic.extensionFit.extensionClass,
    name_type: a.lexical.structuralStatus || a.lexical.status, profile_level: a.valuation.dimensions.find(d => d.id === 'intrinsic').detail.level });
}
// One run per market side and price basis: the reported basis uses every completed sale; gross and
// net runs use only sales of that basis, and run only when such sales exist.
const out = {};
for (const side of [...new Set(enriched.map(r => r.market_side))]) {
  const bases = ['completed_sale_reported', ...['completed_sale_gross', 'completed_sale_net'].filter(b => enriched.some(r => r.market_side === side && r.price_basis === b))];
  for (const basis of bases) {
    const key = `${side} / ${basis}`;
    out[key] = { leaveOneGroupOut: validateIndicative(enriched, { side, basis, split: { kind: 'leave_one_out' } }) };
    out[key].methodComparison = compareMethods(enriched, { side, basis });
    out[key].coverageDiagnostic = coverageDiagnostic(enriched, { side, basis });
    const years = enriched.filter(r => r.market_side === side).map(r => Number(String(r.event_date).slice(0, 4))).sort((a, b) => a - b);
    if (years.length >= 4) {
      const cutoffYear = years[Math.floor(years.length * 0.7)];
      out[key].time = validateIndicative(enriched, { side, basis, split: { kind: 'time', cutoffYear } });
    }
  }
}
const target = path.join(base, 'research/valuation-evidence/indicative-validation/report.private.json');
fs.mkdirSync(path.dirname(target), { recursive: true });
writeOwnerOnly(target, JSON.stringify({ generatedAt: new Date().toISOString(), out }, null, 1) + '\n');
for (const [side, v] of Object.entries(out)) {
  if (v.methodComparison) console.log(`${side} / method comparison (grouped, fixed methods): ${JSON.stringify(v.methodComparison)}`);
  for (const [kind, rep] of Object.entries(v)) {
    if (kind === 'methodComparison') continue;
    if (kind === 'coverageDiagnostic') { console.log(`${side} / paired coverage diagnostic: ${JSON.stringify(rep)}`); continue; }
    console.log(`${side} / ${kind}: usable ${rep.records.usable}, refused ${rep.records.refused}; ${JSON.stringify(rep.summary)}; sensitivity ${JSON.stringify(rep.sensitivity)}`);
    console.log(`  by segment: ${JSON.stringify(rep.bySegment)}`);
    console.log(`  by evidence strength: ${JSON.stringify(rep.byEvidenceStrength)}`);
  }
}
console.log(`Per-record detail written privately to ${path.relative(base, target)} (not printed).`);
