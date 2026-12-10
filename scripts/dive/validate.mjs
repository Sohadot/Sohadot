#!/usr/bin/env node
// DIVE validation run. Reports, never gates publication on its own:
//   1. Comparable retrieval against the labelled relevance set.
//   2. Financial estimation on the production evidence package (temporal
//      split, leakage control). Reports "insufficient sample" honestly.
//   3. A SYNTHETIC code-path run (clearly labelled) proving the estimator,
//      interval and metric code work end to end. Not evidence of accuracy.
//   4. Ownership neutrality: paired probes and a scan of curated lists.
//   5. Optional private runs on a private package, kept apart:
//      --private-integration: integration-path verification only (contract, permissions,
//        normalisation, blockers). No prices, no estimates, no performance metrics.
//      --private-package: financial holdout, only for a real (non-synthetic) package
//        exported with --purpose holdout. See privateHoldout() below.
// Usage: node scripts/dive/validate.mjs [--json path]
//        node scripts/dive/validate.mjs --private-integration <pkg.json> --private-out <report.json>
//        node scripts/dive/validate.mjs --private-package <pkg.json> --private-out <report.json>
//        (both paths outside the repository; the public report is not touched)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateAwareFetchJson, privateAvailable, privateBase, resolveData } from '../private_evidence.mjs';
import { createEngine } from '../../js/dive/engine.js';
import { profileDomain, relevance, findComparables } from '../../js/dive/comparables.js';
import { ownHistoryPairs, temporalSplit, leakageControl, retrievalMetrics, priceMetrics, breakdown, residualQuantiles, evaluateHypotheses, cohenKappa, judgeHypothesis, wilson } from '../../js/dive/validation.js';
import { normalizePackage, validatePackage } from '../../js/dive/evidence.js';
import { insideRepo, realPath, writeOwnerOnly } from './export_package.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NOW = new Date('2026-12-09T00:00:00Z');
// The comparable package is not published in the repository: it is read from the private
// evidence directory when one is configured (scripts/private_evidence.mjs).
const fetchJson = privateAwareFetchJson(fs);
const PACKAGE = 'data/dive/evidence/approved-comps.v1.json';
const havePrivate = privateAvailable(PACKAGE, 'tests/fixtures/dive/relevance-labels.v0.json');
const flag = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const isLink = p => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
function privatePaths(pkgPath, outPath) {
  if (!pkgPath || !outPath) throw new Error('a private package and --private-out are both required');
  if (insideRepo(pkgPath) || insideRepo(outPath)) throw new Error('private packages and private reports must stay outside the repository');
  if (isLink(outPath)) throw new Error('the report path is a symbolic link; refusing to write through it');
}
function writePrivate(outPath, obj) {
  writeOwnerOnly(outPath, JSON.stringify(obj, null, 1) + '\n');
}
function readPrivatePackage(pkgPath) {
  const pkg = JSON.parse(fs.readFileSync(realPath(pkgPath), 'utf8'));
  if (pkg.visibility !== 'private') throw new Error('not a private package');
  const errors = validatePackage(pkg, { mode: 'test' });
  if (errors.length) throw new Error(`private package failed the contract: ${errors.length} error(s)`);
  return pkg;
}

// Integration-path verification: proves that an approved private package travels through the
// contract, the permission checks and normalisation as expected. It reads no price into any
// estimate, computes no performance metric and writes only counts of outcomes.
async function privateIntegration(pkgPath, outPath) {
  privatePaths(pkgPath, outPath);
  const pkg = readPrivatePackage(pkgPath);
  if (!['private_integration_check', 'private_validation'].includes(pkg.purpose)) throw new Error(`package purpose ${pkg.purpose} is not a private validation purpose`);
  const priv = normalizePackage(pkg, { context: 'private' });
  const pub = normalizePackage(pkg, { context: 'public' });
  const blockers = {};
  for (const r of priv.records) for (const b of r.blockers || []) {
    const k = String(b).replace(/[A-Z]{2,}[A-Z0-9-]*-\d+[A-Z0-9-]*/g, '<id>');
    blockers[k] = (blockers[k] || 0) + 1;
  }
  const checks = {
    contract_valid: true,
    record_count_matches: pkg.record_count === pkg.records.length,
    every_record_has_private_validation_permission: pkg.records.every(r => r.permissions?.private_validation === true),
    nothing_usable_in_public_context: pub.records.every(r => !r.usable_for_validation && !r.usable_for_calibration && !r.usable_for_display),
    no_links_outside_package: pkg.records.every(r => ['resale_of', 'correction_of'].every(f => !r[f] || pkg.records.some(x => x.tx_id === r[f]))),
  };
  const out = {
    kind: 'private integration-path verification', generated_for: NOW.toISOString().slice(0, 10),
    package: { package_id: pkg.package_id, export_version: pkg.export_version, purpose: pkg.purpose, synthetic: !!pkg.synthetic, content_sha256: pkg.content_sha256 },
    records: pkg.records.length,
    usable_for_validation: priv.records.filter(r => r.usable_for_validation).length,
    not_usable_reasons: blockers,
    checks,
    passed: Object.values(checks).every(Boolean),
    note: 'Integration-path verification only: no prices were evaluated and no performance was measured. Not evidence of valuation accuracy.',
  };
  writePrivate(outPath, out);
  console.log(`private integration check: ${out.passed ? 'passed' : 'FAILED'}; report written outside the repository.`);
  if (!out.passed) process.exitCode = 1;
}

// Private holdout: records of a private package cleared for private validation are scored
// against the PUBLIC engine and its approved evidence. Only aggregate metrics are written,
// and only outside the repository. Nothing enters the public engine, calibration or display.
async function privateHoldout(pkgPath, outPath) {
  privatePaths(pkgPath, outPath);
  const pkg = readPrivatePackage(pkgPath);
  if (pkg.synthetic) throw new Error('synthetic packages are not real holdout evidence');
  if (pkg.purpose !== 'private_validation') throw new Error(`a financial holdout needs a package exported with --purpose holdout (this one is ${pkg.purpose})`);
  const norm = normalizePackage(pkg, { context: 'private' });
  const holdout = norm.records.filter(r => r.usable_for_validation && r.price_usd);
  const eng = await createEngine(fetchJson, { includeUnpublished: havePrivate });
  const lk = leakageControl(eng.evidence.records, holdout);
  const rows = [];
  let classA = 0, classB = 0;
  for (const r of lk.test) {
    const q = await profileDomain(r.domain, eng.data, eng.lexicon);
    const c = await findComparables(q, eng.evidence, eng.data, eng.lexicon, { now: NOW });
    classA += c.direct.length ? 1 : 0; classB += c.strong.length ? 1 : 0;
    const pool = c.calibrationInputs;
    if (pool.length < 3) { rows.push({ actual: r.price_usd, abstained: true }); continue; }
    const logs = pool.map(p => Math.log10(p.price_usd)).sort((a, b) => a - b);
    rows.push({ actual: r.price_usd, centerLog10: logs[Math.floor(logs.length / 2)] });
  }
  const fit = rows.filter(r => !r.abstained);
  const rq = residualQuantiles(fit.slice(0, Math.floor(fit.length / 2)), 0.8);
  const ev = fit.slice(Math.floor(fit.length / 2)).map(r => ({ ...r, low: 10 ** (r.centerLog10 + rq.q_low), high: 10 ** (r.centerLog10 + rq.q_high) }));
  const out = {
    kind: 'private holdout validation', generated_for: NOW.toISOString().slice(0, 10), engine: eng.version,
    package: { package_id: pkg.package_id, export_version: pkg.export_version, content_sha256: pkg.content_sha256 },
    holdout_records: holdout.length, after_leakage_control: lk.test.length, leakage_removed: lk.removed.length,
    queries_with_direct_comparables: classA, queries_with_strong_comparables: classB,
    metrics: priceMetrics([...ev, ...rows.filter(r => r.abstained)], { minSample: 30 }),
    note: 'Aggregate metrics only. Calibration stays inactive: a holdout result is evidence for review, not an activation decision.',
  };
  writePrivate(outPath, out);
  console.log(`private holdout: ${lk.test.length} record(s) scored; report written outside the repository.`);
}
if (process.argv.includes('--private-integration')) {
  await privateIntegration(flag('private-integration'), flag('private-out'));
  process.exit(process.exitCode || 0);
}
if (process.argv.includes('--private-package')) {
  await privateHoldout(flag('private-package'), flag('private-out'));
  process.exit(0);
}

const report = { engine: null, generated_for: NOW.toISOString().slice(0, 10), retrieval: null, financial_production: null, financial_synthetic: null, neutrality: null };

// 1. Retrieval
const engine = await createEngine(fetchJson, { includeUnpublished: havePrivate });
report.engine = engine.version;
const hyp = JSON.parse(fs.readFileSync(path.join(ROOT, 'research/dive/threshold-hypotheses.v1.json'), 'utf8'));
let secondReview = { status: 'PENDING: no independent second-reviewer label file yet' };
// Per-pair labels and disagreements name the domains in the private package: they are
// written to the private directory only; the published report keeps aggregate metrics.
const retrievalDetail = {};
if (!havePrivate) {
  report.retrieval = { status: 'NOT RUN: the comparable package is private sales evidence (SOHADOT_PRIVATE_EVIDENCE_DIR not set); run privately' };
} else {
const labels = JSON.parse(fs.readFileSync(resolveData('tests/fixtures/dive/relevance-labels.v0.json'), 'utf8'));
const judgements = [];
for (const [query, labelled] of Object.entries(labels.queries)) {
  const q = await profileDomain(query, engine.data, engine.lexicon);
  const comps = await findComparables(q, engine.evidence, engine.data, engine.lexicon, { now: NOW });
  // The queried name's own sales are listed first as its sales history.
  const ranked = [...comps.ownHistory, ...comps.direct, ...comps.strong, ...comps.context];
  for (const rec of engine.evidence.records) {
    const cand = await profileDomain(rec.domain, engine.data, engine.lexicon);
    const rel = relevance(q, cand, rec, { now: NOW });
    const idx = ranked.findIndex(r => r.tx_id === rec.tx_id);
    // predicted: what the engine shows (eligibility applied). semantic: the relevance class before
    // eligibility, which is what a reviewer labels; the two are reported separately.
    judgements.push({ query, candidate: rec.domain, label: labelled[rec.domain] || 'E', predicted: rel.cls, semantic: rel.semanticClass, rank: idx >= 0 ? idx : null, excludedFor: rel.exclusions });
  }
}
// Second, independent reviewer: an optional file with labels for the same pairs, written
// without access to the first reviewer's labels. Agreement is reported with Cohen's kappa
// and every material disagreement (a pair one reviewer would show and the other would not)
// is listed for resolution; neither reviewer's labels are overwritten.
const secondPath = resolveData('tests/fixtures/dive/relevance-labels.v0.second-reviewer.json');
if (fs.existsSync(secondPath)) {
  const second = JSON.parse(fs.readFileSync(secondPath, 'utf8'));
  const pairs = [], gatePairs = [], material = [];
  const gate = l => (['A', 'B', 'C'].includes(l) ? 'context_or_better' : 'not_shown');
  for (const j of judgements) {
    const b = second.queries?.[j.query]?.[j.candidate] || 'E';
    pairs.push([j.label, b]);
    gatePairs.push([gate(j.label), gate(b)]);
    if (['A', 'B', 'C'].includes(j.label) !== ['A', 'B', 'C'].includes(b)) material.push({ query: j.query, candidate: j.candidate, reviewer_a: j.label, reviewer_b: b });
  }
  const k = cohenKappa(pairs);
  const h = hyp.relevance_hypotheses[0];
  // Full A–E agreement is sensitive to how unlabelled pairs default (E versus D); the display gate
  // (A–C versus D–E) is the decision that matters for what users see. Both are reported.
  retrievalDetail.material_disagreements = material;
  secondReview = { status: 'COMPARED', reviewer_b: second.reviewer || 'unnamed', ...k, display_gate: cohenKappa(gatePairs), material_disagreements: material.length,
    [h.id]: judgeHypothesis({ interval: k?.kappaCI ?? null, n: k?.n || 0, minSample: h.min_sample, min: h.min }) };
}
const semanticAgreement = judgements.filter(j => j.semantic === j.label).length / judgements.length;
const gateOf = l => ['A', 'B', 'C'].includes(l);
const semanticGateAgreement = judgements.filter(j => gateOf(j.semantic) === gateOf(j.label)).length / judgements.length;
report.retrieval = { labels: 'v0, single reviewer', second_review: secondReview, semantic_label_agreement: { exact_class: semanticAgreement, display_gate: semanticGateAgreement, note: 'Engine relevance before eligibility (scope, rights, evidence status) compared with reviewer labels.' }, ...retrievalMetrics(judgements), disagreements: judgements.filter(j => j.label !== j.predicted).length, disagreement_detail: 'private (names the domains in the private package)' };
retrievalDetail.disagreements = judgements.filter(j => j.label !== j.predicted).map(j => ({ query: j.query, candidate: j.candidate, label: j.label, predicted: j.predicted, note: j.excludedFor.join('; ') || null }));
const detailPath = path.join(privateBase(), 'research/dive/retrieval-detail.private.json');
fs.mkdirSync(path.dirname(detailPath), { recursive: true });
writeOwnerOnly(detailPath, JSON.stringify(retrievalDetail, null, 1) + '\n');
}

// 2. Financial estimation on production evidence
const prodCal = engine.evidence.records.filter(r => r.usable_for_calibration);
report.financial_production = {
  calibration_eligible_records: prodCal.length,
  activation: engine.activation,
  result: prodCal.length < 2 ? 'NOT RUN: insufficient sample (no calibration-eligible transactions in the approved package)' : 'see metrics',
  hypotheses: evaluateHypotheses({ answered: 0 }, hyp.hypotheses),
};

// 3. Synthetic code-path run (leave-one-out style on a temporal split)
const synth = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/dive/synthetic-package.json'), 'utf8'));
const synthErrors = validatePackage(synth, { mode: 'test' });
const norm = normalizePackage(synth);
const { train, test } = temporalSplit(norm.records, '2023-01');
const leak = leakageControl(train, test);
const synthEngine = await createEngine(fetchJson, { evidenceOverride: { ...synth, records: train.map(({ flags, blockers, usable_for_calibration, usable_for_display, usable_for_description, usable_for_sale_history, usable_for_validation, ingestible, not_a_sale, primary_category, price_usd, fx_method, sld, extension, date_precision, year, ...r }) => r) }, evidenceMode: 'test' });
const rows = [];
for (const r of leak.test) {
  const q = await profileDomain(r.domain, synthEngine.data, synthEngine.lexicon);
  const c = await findComparables(q, synthEngine.evidence, synthEngine.data, synthEngine.lexicon, { now: NOW });
  const pool = c.calibrationInputs;
  if (pool.length < 3) { rows.push({ actual: r.price_usd, abstained: true }); continue; }
  const logs = pool.map(p => Math.log10(p.price_usd)).sort((a, b) => a - b);
  rows.push({ actual: r.price_usd, centerLog10: logs[Math.floor(logs.length / 2)], segment: r.domain.match(/^[a-z]+?(hub|base|works|point|line|zone)/)?.[1], year: r.year });
}
const fitted = rows.filter(r => !r.abstained);
const resid = residualQuantiles(fitted.slice(0, Math.floor(fitted.length / 2)), 0.8);
const evalRows = fitted.slice(Math.floor(fitted.length / 2)).map(r => ({ ...r, low: 10 ** (r.centerLog10 + resid.q_low), high: 10 ** (r.centerLog10 + resid.q_high) }));
report.financial_synthetic = {
  WARNING: 'SYNTHETIC DATA — demonstrates that the estimator, interval and metric code run end to end. It says nothing about real market accuracy.',
  package_errors: synthErrors, train: train.length, test: test.length, leakage_removed: leak.removed.length,
  residuals_from_first_half: resid,
  metrics_second_half: priceMetrics([...evalRows, ...rows.filter(r => r.abstained)], { minSample: 30 }),
  by_segment: breakdown(evalRows, r => r.segment, list => priceMetrics(list, { minSample: 10 })),
  // Period-level performance: one group per sale year, no fixed dividing year.
  by_sale_year: breakdown(evalRows, r => r.year, list => priceMetrics(list, { minSample: 10 })),
};
report.financial_synthetic.hypotheses_code_path_only = evaluateHypotheses(report.financial_synthetic.metrics_second_half, hyp.hypotheses);

// Temporal validation at several cutoffs: no single cutoff year decides the result. Each run
// trains only on sales before its cutoff and tests on later sales, with the same leakage control.
async function cutoffRun(cutoff) {
  const { train: tr, test: te } = temporalSplit(norm.records, cutoff);
  const lk = leakageControl(tr, te);
  if (!tr.length || !lk.test.length) return { cutoff, train: tr.length, test: lk.test.length, result: 'NOT RUN: empty train or test set' };
  const eng = await createEngine(fetchJson, { evidenceOverride: { ...synth, records: tr.map(({ flags, blockers, usable_for_calibration, usable_for_display, usable_for_description, usable_for_sale_history, usable_for_validation, ingestible, not_a_sale, primary_category, price_usd, fx_method, sld, extension, date_precision, year, ...r }) => r) }, evidenceMode: 'test' });
  const rws = [];
  for (const r of lk.test) {
    const q = await profileDomain(r.domain, eng.data, eng.lexicon);
    const c = await findComparables(q, eng.evidence, eng.data, eng.lexicon, { now: NOW });
    const pool = c.calibrationInputs;
    if (pool.length < 3) { rws.push({ actual: r.price_usd, abstained: true }); continue; }
    const logs = pool.map(p => Math.log10(p.price_usd)).sort((a, b) => a - b);
    rws.push({ actual: r.price_usd, centerLog10: logs[Math.floor(logs.length / 2)] });
  }
  const fit = rws.filter(r => !r.abstained);
  const rq = residualQuantiles(fit.slice(0, Math.floor(fit.length / 2)), 0.8);
  const ev = fit.slice(Math.floor(fit.length / 2)).map(r => ({ ...r, low: 10 ** (r.centerLog10 + rq.q_low), high: 10 ** (r.centerLog10 + rq.q_high) }));
  return { cutoff, train: tr.length, test: lk.test.length, leakage_removed: lk.removed.length, metrics: priceMetrics([...ev, ...rws.filter(r => r.abstained)], { minSample: 30 }) };
}
// Own-domain sales history (private experiment, inactive): divergence between linked,
// commensurable earlier and later sales of the same domain. Never an estimator, floor or ceiling.
{
  const prodPairs = ownHistoryPairs(engine.evidence.records);
  const synthPairs = ownHistoryPairs(norm.records);
  report.own_history_experiment = {
    production: prodPairs.n ? prodPairs : { n: 0, result: 'NOT RUN: no linked, calibration-eligible repeat sales in the approved package' },
    synthetic: synthPairs.n ? { ...synthPairs, WARNING: 'SYNTHETIC DATA' } : { n: 0, result: 'NOT RUN: the synthetic fixture has no linked repeat sales' },
  };
}
report.financial_synthetic.multiple_cutoffs = [];
for (const cutoff of ['2019-01', '2022-01', '2024-01']) report.financial_synthetic.multiple_cutoffs.push(await cutoffRun(cutoff));

// 4. Ownership neutrality: each SOHADOT-owned probe is paired with the first
// non-owned word from the extended list that has the same length, lexical
// status and pronounceability; identical rules must give identical output.
const ownedProbes = ['allenarly.com', 'gweduc.com'];
const sig = r => ({ status: r.lexical.status, rarity: r.lexical.rarity, register: r.lexical.register?.register || null, pron: r.lexical.pronounceability?.level, intrinsic: r.valuation.dimensions[0].detail.level, comps: r.comparables.state, retail: r.valuation.dimensions[2].state, liquidity: r.liquidity.level });
const extendedWords = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/extended_words.json'), 'utf8')).words;
const paired = [];
for (const a of ownedProbes) {
  const ra = await engine.analyze(a, { now: NOW });
  const label = a.split('.')[0];
  let control = null, rb = null;
  for (const w of extendedWords) {
    if (w.length !== label.length || w === label) continue;
    const r = await engine.analyze(`${w}.com`, { now: NOW });
    if (r.lexical.status === ra.lexical.status && r.lexical.pronounceability?.level === ra.lexical.pronounceability?.level && (r.lexical.register?.register || null) === (ra.lexical.register?.register || null)) { control = `${w}.com`; rb = r; break; }
  }
  paired.push({ pair: [a, control], a: sig(ra), b: rb ? sig(rb) : null, identicalTreatment: !!rb && JSON.stringify(sig(ra)) === JSON.stringify(sig(rb)) });
}
const curated = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/dive/lexicon.json'), 'utf8'));
const portfolioHtml = fs.readFileSync(path.join(ROOT, 'portfolio.html'), 'utf8');
const owned = new Set([...portfolioHtml.matchAll(/"([A-Za-z0-9-]+)\.(com|net|org|io|ai|co)"/g)].map(m => m[1].toLowerCase()));
const curatedTerms = [
  ...curated.industries.flatMap(i => i.keywords), ...Object.keys(curated.acronyms.terms), ...curated.famous_marks.marks,
  ...curated.regulated_terms.terms, ...curated.trend_terms.terms, ...curated.geography.countries, ...curated.geography.us_states, ...curated.geography.cities,
];
const english = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/english_words.json'), 'utf8')).words);
const overlap = curatedTerms.filter(t => owned.has(t) && !english.has(t));
const codeReadsPortfolio = fs.readdirSync(path.join(ROOT, 'js/dive')).filter(f => /portfolio\.html|asset-meanings|conceptual-inventory/.test(fs.readFileSync(path.join(ROOT, 'js/dive', f), 'utf8')));
report.neutrality = { paired_probes: paired, owned_labels_scanned: owned.size, curated_terms_matching_owned_non_dictionary_labels: overlap, modules_reading_portfolio_data: codeReadsPortfolio, passed: paired.every(p => p.identicalTreatment) && !overlap.length && !codeReadsPortfolio.length };

const out = JSON.stringify(report, null, 1);
const i = process.argv.indexOf('--json');
if (i > 0) fs.writeFileSync(process.argv[i + 1], out + '\n');
const r = report.retrieval;
console.log(`DIVE ${report.engine} validation`);
if (r.status) console.log(`  retrieval: ${r.status}`); else console.log(`  retrieval (labels v0, ${r.queries} queries, ${r.n} pairs): precision of shown ${fmt(r.precisionShown)}, irrelevant rejection ${fmt(r.irrelevantRejection)}, recall ${fmt(r.recallRelevant)}, exact class ${fmt(r.exactClassAgreement)}, nDCG@5 ${fmt(r.meanNdcgAt5)}`);
console.log(`  financial (production): ${report.financial_production.result}`);
const s = report.financial_synthetic.metrics_second_half;
console.log(`  financial (SYNTHETIC code path): answered ${s.answered}/${s.n}, coverage ${fmt(s.intervalCoverage)}, median |log10 err| ${fmt(s.medianAbsLog10Error)}`);
console.log(`  threshold hypotheses (production): ${report.financial_production.hypotheses.map(h => `${h.id} ${h.result}`).join(', ')}`);
console.log(`  threshold hypotheses (SYNTHETIC code path only): ${report.financial_synthetic.hypotheses_code_path_only.map(h => `${h.id} ${h.result}`).join(', ')}`);
console.log(`  second relevance review: ${secondReview.status}${secondReview.kappa != null ? `, kappa ${fmt(secondReview.kappa)}, ${secondReview.material_disagreements.length} material disagreement(s)` : ''}`);
console.log(`  ownership neutrality: ${report.neutrality.passed ? 'PASS' : 'FAIL'}`);
function fmt(x) { return x == null ? 'n/a' : (Math.round(x * 1000) / 1000).toString(); }
// Gates: ownership neutrality, and no irrelevant comparable may be shown.
if (!report.neutrality.passed) process.exitCode = 1;
if (!r.status && r.precisionShown !== null && r.precisionShown < 1) { console.log('  FAIL: an irrelevant comparable was shown'); process.exitCode = 1; }
if (!r.status && r.irrelevantRejection !== null && r.irrelevantRejection < 1) { console.log('  FAIL: an irrelevant comparable was not rejected'); process.exitCode = 1; }
