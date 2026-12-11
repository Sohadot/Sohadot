// DIVE — Holdout validation of the indicative estimate.
//
// Measures, on completed sales the reviewer has approved for validation, how the indicative
// estimate (indicative.js, unchanged) performs on sales it has not seen:
//   - coverage: share of held-out prices inside the stated range;
//   - error: median absolute log10 error of the central value (0.30 = a factor of 2);
//   - abstention: share of held-out sales for which no eligible anchor exists;
//   - baseline: the same error for the plain segment median (no profile position). If the profile
//     position does not beat the median, the position mapping is not supported by the evidence;
//   - sensitivity: the largest change of a central value when one training sale is removed.
// Anchors are built from training sales only (segment quantiles; no coefficient is fitted), so a
// held-out sale never informs its own estimate. Records without an explicit validation right are
// refused, synthetic records are accepted only in test mode, and below a minimum number of
// held-out estimates the error is reported as not measurable, never as zero.

import { indicativeEstimate, PURPOSES, COMPLETED_BASES, comparableDistance, COMPARABLE_K } from './indicative.js';
export { comparableDistance };

export const VALIDATION_METHOD = 'segment-anchor-holdout/1';
export const MIN_ANCHOR_SALES = 10; // sales needed to publish quantiles for a segment
export const MIN_HOLDOUT = 10; // held-out estimates needed before an error is reported

const Q = [['p10', 0.1], ['p25', 0.25], ['p50', 0.5], ['p75', 0.75], ['p90', 0.9]];
const STRUCTURE_GROUP = {
  dictionary_word: 'word', rare_word: 'word', multilingual_word: 'word',
  compound: 'phrase', geographic_compound: 'phrase', partial_compound: 'phrase', geographic: 'phrase',
  invented_pronounceable: 'coined', personal_name: 'coined', recognised_mark: 'coined',
  acronym: 'code', letter_string: 'code', numeric: 'code', alphanumeric: 'code', unpronounceable_string: 'code',
};

// Linear-interpolated empirical quantile of sorted values.
export function quantile(sorted, p) {
  if (!sorted.length) return null;
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h), hi = Math.ceil(h);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (h - lo);
}

// Why a record cannot be used for this mode, or null.
export function recordProblem(r, { mode }) {
  if (!r || typeof r !== 'object') return 'not a record';
  if (!(typeof r.price_usd === 'number' && r.price_usd > 0)) return 'no positive USD price';
  if (!/^\d{4}/.test(String(r.event_date || ''))) return 'no sale year';
  if (!['retail', 'wholesale', 'mixed'].includes(r.market_side)) return 'market side missing';
  if (!COMPLETED_BASES.has(r.price_basis)) return 'not a completed sale';
  if (r.evidence_strength !== undefined && !EVIDENCE_STRENGTHS.includes(r.evidence_strength)) return 'unknown evidence strength';
  if (mode === 'test') return r.synthetic === true ? null : 'only synthetic records are used in test mode';
  if (r.synthetic) return 'synthetic records are never evidence';
  if (r.rights?.private_validation !== true) return 'no validation right recorded by the evidence reviewer';
  return null;
}

// Segment anchors from training records: one per extension + structure group, per extension,
// per extension class + group and per extension class, each with at least MIN_ANCHOR_SALES sales.
export function buildAnchors(train, { mode, side, basis }) {
  const groups = new Map();
  const add = (key, segment, r) => {
    if (!groups.has(key)) groups.set(key, { segment, prices: [], years: [] });
    const g = groups.get(key); g.prices.push(r.price_usd); g.years.push(Number(String(r.event_date).slice(0, 4)));
  };
  for (const r of train) {
    if (r.market_side !== side || !basisMatches(r.price_basis, basis)) continue;
    const grp = STRUCTURE_GROUP[r.name_type];
    const types = Object.keys(STRUCTURE_GROUP).filter(t => STRUCTURE_GROUP[t] === grp);
    add(`e:${r.extension}|g:${grp}`, { extension: r.extension, name_types: types }, r);
    add(`e:${r.extension}`, { extension: r.extension }, r);
    add(`c:${r.extension_class}|g:${grp}`, { extension_class: r.extension_class, name_types: types }, r);
    add(`c:${r.extension_class}`, { extension_class: r.extension_class }, r);
  }
  const anchors = [];
  for (const [key, g] of groups) {
    if (g.prices.length < MIN_ANCHOR_SALES) continue;
    const s = g.prices.slice().sort((a, b) => a - b);
    const quantiles = Object.fromEntries(Q.map(([k, p]) => [k, quantile(s, p)]));
    anchors.push({ id: `holdout-anchor:${key}`, source: 'training split', synthetic: mode === 'test', source_url: null,
      rights: { private_validation: true, production_calibration: false, public_display: false },
      price_basis: basis, market_side: side, segment: g.segment, n: s.length,
      period: `${Math.min(...g.years)}–${Math.max(...g.years)}`, sample: { provenance: 'holdout training split' }, quantiles });
  }
  return anchors;
}

// P(X >= wins) for X ~ Binomial(n, 0.5): the chance of at least this many wins if the profile
// position were no better than the median.
export function signTestOneSided(wins, n) {
  if (!n) return 1;
  let p = 0, c = 1;
  for (let k = 0; k <= n; k++) { if (k >= wins) p += c; c = c * (n - k) / (k + 1); }
  return Math.min(1, p / 2 ** n);
}

const yearOf = r => Number(String(r.event_date).slice(0, 4));

// Holdout groups: records joined by the same name (case-insensitive) or the same source
// disclosure (source_id) fall in one group, so no group sits on both sides of a split.
export function holdoutGroups(records) {
  const parent = records.map((_, i) => i);
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const seen = new Map();
  records.forEach((r, i) => {
    for (const key of [`d:${String(r.domain).toLowerCase()}`, r.source_id ? `s:${r.source_id}` : null]) {
      if (!key) continue;
      if (seen.has(key)) parent[find(i)] = find(seen.get(key)); else seen.set(key, i);
    }
  });
  return new Map(records.map((r, i) => [r, find(i)]));
}

const err = (est, actual) => Math.abs(Math.log10(est / actual));
const median = xs => quantile(xs.slice().sort((a, b) => a - b), 0.5);
const inputOf = r => ({ identity: { suffix: r.extension }, lexicalStatus: r.name_type, extensionClass: r.extension_class, profileLevel: r.profile_level, dimensions: [] });

// Estimate every test record from anchors built on train; returns per-record rows (private).
function score(train, test, opts) {
  const anchors = buildAnchors(train, opts);
  return test.map(r => {
    const est = indicativeEstimate(inputOf(r), anchors, { side: opts.side, purpose: opts.purpose, basis: opts.basis });
    if (est.state !== 'indicative') return { record: r, domain: r.domain, abstained: true, segment: null, strength: r.evidence_strength || 'unstated' };
    const seg = anchors.find(a => a.id === est.anchor.id);
    return { record: r, domain: r.domain, abstained: false, actual: r.price_usd, central: est.central, low: est.low, high: est.high,
      inRange: r.price_usd >= est.low && r.price_usd <= est.high, error: err(est.central, r.price_usd),
      baselineError: err(seg.quantiles.p50, r.price_usd), segment: est.anchor.segment, anchorKey: est.anchor.id.replace('holdout-anchor:', ''), fallbackLevel: est.anchor.fallbackLevel, strength: r.evidence_strength || 'unstated' };
  });
}

// A gross or net run uses only that basis; a reported-basis run uses every completed sale.
export const basisMatches = (recordBasis, basis) => basis === 'completed_sale_reported' ? COMPLETED_BASES.has(recordBasis) : recordBasis === basis;

// Evidence strength of a sale record: corroborated by a source independent of the parties;
// documentary disclosure by a party (for example a regulatory filing); or self-reported by a
// party without a document (for example a post).
export const EVIDENCE_STRENGTHS = ['corroborated', 'documentary_disclosure', 'self_reported'];

// Summary per group (segment used, or evidence strength), so unmeasured groups are named.
function summariseBy(rows, keyOf) {
  const by = new Map();
  for (const x of rows) { const k = keyOf(x); if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
  return [...by].map(([key, rs]) => {
    const done = rs.filter(x => !x.abstained);
    const e = done.map(x => x.error).sort((a, b) => a - b);
    return { key, heldOut: rs.length, estimated: done.length,
      ...(done.length >= MIN_HOLDOUT
        ? { measurable: true, medianAbsLog10Error: +quantile(e, 0.5).toFixed(3), coverage: +(done.filter(x => x.inRange).length / done.length).toFixed(3) }
        : { measurable: false, reason: 'fewer than the minimum held-out estimates; not measured, not zero' }) };
  }).sort((a, b) => b.heldOut - a.heldOut);
}

function summarise(rows) {
  const done = rows.filter(x => !x.abstained);
  const out = { heldOut: rows.length, estimated: done.length, abstentionRate: rows.length ? +(1 - done.length / rows.length).toFixed(3) : null };
  if (done.length < MIN_HOLDOUT) {
    return { ...out, measurable: false, reason: `${done.length} held-out estimate(s); at least ${MIN_HOLDOUT} are needed before an error is reported. The error is not measured, not zero.` };
  }
  const e = done.map(x => x.error), b = done.map(x => x.baselineError);
  const mean = xs => xs.reduce((s, x) => s + x, 0) / xs.length;
  // Paired comparison with the segment median: wins and losses by record (ties dropped), an exact
  // one-sided sign test, and a required improvement of at least 10% in mean absolute log error.
  const wins = done.filter(x => x.error < x.baselineError).length;
  const losses = done.filter(x => x.error > x.baselineError).length;
  const p = signTestOneSided(wins, wins + losses);
  const supported = p < 0.05 && mean(e) <= 0.9 * mean(b);
  return { ...out, measurable: true,
    coverage: +(done.filter(x => x.inRange).length / done.length).toFixed(3),
    medianAbsLog10Error: +median(e).toFixed(3), meanAbsLog10Error: +mean(e).toFixed(3),
    withinFactor2: +(e.filter(x => x <= Math.log10(2)).length / e.length).toFixed(3),
    baselineMedianAbsLog10Error: +median(b).toFixed(3), baselineMeanAbsLog10Error: +mean(b).toFixed(3),
    pairedWins: wins, pairedLosses: losses, signTestP: +p.toFixed(4),
    profileBeatsMedian: supported,
    profileVerdict: supported
      ? 'The profile position improves on the plain segment median on held-out sales.'
      : 'The profile position does not demonstrably improve on the plain segment median; the mapping is not supported by this evidence.' };
}

// records: [{ domain, price_usd, event_date, market_side, price_basis, rights, synthetic,
//             extension, extension_class, name_type, profile_level }]
// split: { kind: 'time', cutoffYear } (train strictly before the cutoff year) or { kind: 'leave_one_out' }.
export function validateIndicative(records, { mode = 'private_validation', side = 'retail', basis = 'completed_sale_gross', split = { kind: 'leave_one_out' } } = {}) {
  if (!['test', 'private_validation'].includes(mode)) throw new Error(`mode must be test or private_validation, not ${mode}`);
  const purpose = mode === 'test' ? 'test' : 'private_validation';
  if (!PURPOSES.includes(purpose)) throw new Error('unknown purpose');
  const refused = [];
  let usable = [];
  for (const r of records || []) { const p = recordProblem(r, { mode }); if (p) refused.push({ domain: r?.domain ?? null, problem: p }); else usable.push(r); }
  // Only sales of this run's market side and price basis are held out or used for anchors.
  const outside = usable.filter(r => r.market_side !== side || !basisMatches(r.price_basis, basis)).length;
  usable = usable.filter(r => r.market_side === side && basisMatches(r.price_basis, basis));
  const opts = { mode, side, basis, purpose };
  const groupOf = holdoutGroups(usable);
  const runSplit = recs => {
    const g = holdoutGroups(recs);
    if (split.kind === 'time') {
      // A group with any sale in or after the cutoff year is held out whole.
      const late = new Set(recs.filter(r => yearOf(r) >= split.cutoffYear).map(r => g.get(r)));
      return score(recs.filter(r => !late.has(g.get(r))), recs.filter(r => late.has(g.get(r))), opts);
    }
    if (split.kind === 'leave_one_out') {
      // Leave one group out: every sale of the same name or the same disclosure leaves together.
      const ids = [...new Set(recs.map(r => g.get(r)))];
      return ids.flatMap(id => score(recs.filter(r => g.get(r) !== id), recs.filter(r => g.get(r) === id), opts));
    }
    throw new Error(`unknown split ${split.kind}`);
  };
  const rows = runSplit(usable);
  // Sensitivity: largest change of any central value when one sale is removed from the data.
  let maxShift = null;
  if (usable.length >= 2 && usable.length <= 400) {
    const base = new Map(rows.filter(x => !x.abstained).map(x => [x.record, x.central]));
    for (let k = 0; k < usable.length; k++) {
      for (const x of runSplit(usable.filter((_, j) => j !== k))) {
        if (x.abstained || !base.has(x.record)) continue;
        const s = err(x.central, base.get(x.record));
        if (maxShift === null || s > maxShift) maxShift = s;
      }
    }
  }
  const groups = new Set(usable.map(r => groupOf.get(r))).size;
  return {
    method: VALIDATION_METHOD, mode, side, basis, split, minAnchorSales: MIN_ANCHOR_SALES, minHoldout: MIN_HOLDOUT,
    records: { supplied: (records || []).length, usable: usable.length, refused: refused.length, outsideThisRun: outside, holdoutGroups: groups },
    refusedReasons: Object.entries(refused.reduce((m, x) => ((m[x.problem] = (m[x.problem] || 0) + 1), m), {})).map(([problem, count]) => ({ problem, count })),
    summary: summarise(rows),
    bySegment: summariseBy(rows, x => (x.abstained ? 'no anchor (abstained)' : x.anchorKey)),
    byEvidenceStrength: summariseBy(rows, x => x.strength),
    sensitivity: { maxCentralShiftLog10WhenOneSaleRemoved: maxShift === null ? null : +maxShift.toFixed(3) },
    rows: rows.map(({ record, ...x }) => x), // per-record detail: private, never published
    notes: [
      'Anchors are segment quantiles of training sales; no coefficient is fitted.',
      'A held-out sale never informs its own estimate; repeated sales of a name and sales from the same disclosure are held out together.',
      mode === 'test' ? 'Test mode: synthetic records; the result says nothing about market accuracy.' : 'Private validation: per-record rows stay private; only the summary may be reported.',
    ],
  };
}

// Method comparison on the same grouped leave-one-group-out holdout. Every method is fixed in
// advance (no parameter is tuned on the holdout), so the comparison measures methods; it does not
// select one. A choice made from this comparison would need its own untouched test.
//   global_median: median of all training sales.
//   segment_median: p50 of the segment anchor the estimator selects.
//   segment_profile_position: the estimator's central value (profile position in the anchor).
//   nearest_comparables_k5: median of the 5 training sales closest in structure, label length,
//     extension and profile level (distance fixed in indicative.js; at least 5 training sales).
//   progressive_fallback: the estimator (individual sales are display-only and never form a figure), then
//     segment anchors from the most specific to the broadest; its range coverage is also reported.
export const COMPARE_METHODS = ['global_median', 'segment_median', 'segment_profile_position', 'nearest_comparables_k5', 'progressive_fallback'];
export function compareMethods(records, { mode = 'private_validation', side = 'retail', basis = 'completed_sale_gross' } = {}) {
  const purpose = mode === 'test' ? 'test' : 'private_validation';
  const usable = (records || []).filter(r => !recordProblem(r, { mode }) && r.market_side === side && basisMatches(r.price_basis, basis));
  const g = holdoutGroups(usable);
  const ids = [...new Set(usable.map(r => g.get(r)))];
  const opts = { mode, side, basis, purpose };
  const errs = Object.fromEntries(COMPARE_METHODS.map(m => [m, []])); // per record: error or null
  const prog = { inRange: 0, estimated: 0, steps: {} };
  for (const id of ids) {
    const train = usable.filter(r => g.get(r) !== id), test = usable.filter(r => g.get(r) === id);
    const anchors = buildAnchors(train, opts);
    const all = train.map(r => r.price_usd);
    for (const r of test) {
      const est = indicativeEstimate(inputOf(r), anchors, { side, purpose, basis });
      const seg = est.state === 'indicative' ? anchors.find(a => a.id === est.anchor.id) : null;
      const near = train.length >= COMPARABLE_K ? median(train.slice().sort((a, b) => comparableDistance(r, a) - comparableDistance(r, b)).slice(0, COMPARABLE_K).map(x => x.price_usd)) : null;
      const pf = indicativeEstimate({ ...inputOf(r), domain: r.domain, comparables: train }, anchors, { side, purpose, basis });
      if (pf.state === 'indicative') {
        prog.estimated++; if (r.price_usd >= pf.low && r.price_usd <= pf.high) prog.inRange++;
        prog.steps[pf.evidenceLevel.label] = (prog.steps[pf.evidenceLevel.label] || 0) + 1;
      } else prog.steps['no basis (abstained)'] = (prog.steps['no basis (abstained)'] || 0) + 1;
      const v = { global_median: all.length ? median(all) : null, segment_median: seg ? seg.quantiles.p50 : null,
        segment_profile_position: seg ? est.central : null, nearest_comparables_k5: near,
        progressive_fallback: pf.state === 'indicative' ? pf.central : null };
      for (const m of COMPARE_METHODS) errs[m].push(v[m] ? err(v[m], r.price_usd) : null);
    }
  }
  const mean = xs => xs.reduce((s, x) => s + x, 0) / xs.length;
  const methods = COMPARE_METHODS.map(m => {
    const e = errs[m].filter(x => x !== null).sort((a, b) => a - b);
    if (e.length < MIN_HOLDOUT) return { method: m, estimated: e.length, measurable: false, reason: 'fewer than the minimum held-out estimates; not measured, not zero' };
    // Paired against the global median on records both estimate.
    const pairs = errs[m].map((x, i) => [x, errs.global_median[i]]).filter(([x, y]) => x !== null && y !== null);
    const wins = pairs.filter(([x, y]) => x < y).length, losses = pairs.filter(([x, y]) => x > y).length;
    return { method: m, estimated: e.length, measurable: true, medianAbsLog10Error: +quantile(e, 0.5).toFixed(3), meanAbsLog10Error: +mean(e).toFixed(3),
      withinFactor2: +(e.filter(x => x <= Math.log10(2)).length / e.length).toFixed(3),
      ...(m === 'global_median' ? {} : { versusGlobalMedian: { wins, losses, signTestP: +signTestOneSided(wins, wins + losses).toFixed(4) } }) };
  });
  const progressive = { estimated: prog.estimated, heldOut: usable.length, coverageShare: usable.length ? +(prog.estimated / usable.length).toFixed(3) : null,
    rangeCoverage: prog.estimated >= MIN_HOLDOUT ? +(prog.inRange / prog.estimated).toFixed(3) : 'not measured, not zero', byEvidenceStep: prog.steps };
  return { method: 'grouped-method-comparison/1', side, basis, records: usable.length, holdoutGroups: ids.length, methods, progressive,
    note: 'Methods fixed in advance; a comparison, not a selection. Small samples: differences below about 0.1 log10 or with sign-test p >= 0.05 are not evidence of a better method.' };
}

// Paired coverage diagnostic. On the same grouped holdout (a test record and its group never feed
// any level), three ways of finding a monetary basis are compared:
//   comparables_only: retired; individual sales are display-only and never form a figure, so it
//     reports no estimates;
//   progressive: the estimator (segments from specific to broad, then a model basis);
//   extension_median: the extension-wide segment (median and p10–p90), when it has enough sales.
// Controlled scenarios simulate missing evidence, separately from natural scarcity:
//   natural; no_close_comparables (training sales of the same structure group are withheld);
//   no_linguistic_data (the test name's structure and profile are treated as unknown).
export const DIAGNOSTIC_SCENARIOS = ['natural', 'no_close_comparables', 'no_linguistic_data'];
export function coverageDiagnostic(records, { mode = 'private_validation', side = 'retail', basis = 'completed_sale_gross' } = {}) {
  const purpose = mode === 'test' ? 'test' : 'private_validation';
  const usable = (records || []).filter(r => !recordProblem(r, { mode }) && r.market_side === side && basisMatches(r.price_basis, basis));
  const g = holdoutGroups(usable);
  const ids = [...new Set(usable.map(r => g.get(r)))];
  const opts = { mode, side, basis, purpose };
  const scenarios = {};
  for (const sc of DIAGNOSTIC_SCENARIOS) {
    const res = { comparables_only: [], progressive: [], extension_median: [] };
    for (const id of ids) {
      for (const r0 of usable.filter(r => g.get(r) === id)) {
        const r = sc === 'no_linguistic_data' ? { ...r0, name_type: null, profile_level: null } : r0;
        let train = usable.filter(x => g.get(x) !== id);
        if (sc === 'no_close_comparables') train = train.filter(x => STRUCTURE_GROUP[x.name_type] !== STRUCTURE_GROUP[r0.name_type]);
        const anchors = buildAnchors(train, opts);
        const input = { ...inputOf(r), domain: r.domain };
        const cmp = indicativeEstimate({ ...input, comparables: train }, [], { side, purpose, basis });
        const prog = indicativeEstimate({ ...input, comparables: train }, anchors, { side, purpose, basis });
        const ext = anchors.find(a => a.segment.extension === r.extension && !a.segment.name_types);
        const row = (lo, mid, hi) => (mid ? { est: true, error: err(mid, r.price_usd), inRange: r.price_usd >= lo && r.price_usd <= hi, width: Math.log10(hi / lo) } : { est: false });
        res.comparables_only.push(cmp.state === 'indicative' ? row(cmp.low, cmp.central, cmp.high) : row());
        res.progressive.push(prog.state === 'indicative' ? { ...row(prog.low, prog.central, prog.high), step: prog.evidenceLevel.label } : row());
        res.extension_median.push(ext ? row(ext.quantiles.p10, ext.quantiles.p50, ext.quantiles.p90) : row());
      }
    }
    const n = usable.length;
    // Individual sales no longer form a figure (comparables_only is kept to show that it yields
    // none), so cases are paired across the estimator and the extension-wide reference only.
    const shared = res.progressive.map((_, i) => i).filter(i => res.progressive[i].est && res.extension_median[i].est);
    const added = res.progressive.map((_, i) => i).filter(i => res.progressive[i].est && !res.comparables_only[i].est);
    const stats = (rows, idx) => {
      const xs = idx.map(i => rows[i]);
      if (xs.length < MIN_HOLDOUT) return { cases: xs.length, measurable: false, reason: 'fewer than the minimum held-out estimates; not measured, not zero' };
      const e = xs.map(x => x.error).sort((a, b) => a - b), w = xs.map(x => x.width).sort((a, b) => a - b);
      return { cases: xs.length, measurable: true, medianAbsLog10Error: +quantile(e, 0.5).toFixed(3), rangeCoverage: +(xs.filter(x => x.inRange).length / xs.length).toFixed(3), medianRangeWidthLog10: +quantile(w, 0.5).toFixed(3) };
    };
    const steps = {};
    for (const x of res.progressive) { const k = x.est ? x.step : 'no basis'; steps[k] = (steps[k] || 0) + 1; }
    scenarios[sc] = {
      withNumericBasis: Object.fromEntries(Object.entries(res).map(([m, rows]) => [m, `${rows.filter(x => x.est).length}/${n}`])),
      sharedCases: Object.fromEntries(Object.entries(res).map(([m, rows]) => [m, stats(rows, shared)])),
      addedByFallback: stats(res.progressive, added),
      progressiveSteps: steps,
    };
  }
  return { method: 'paired-coverage-diagnostic/1', side, basis, records: usable.length, holdoutGroups: ids.length, scenarios,
    note: 'Controlled scenarios withhold evidence on purpose and are reported separately from natural scarcity. A test record and its group never feed any level.' };
}
