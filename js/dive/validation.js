// DIVE — Scientific validation framework.
//
// Pure functions used by scripts/dive/validate.mjs and the tests. Retrieval
// relevance and price accuracy are evaluated separately. Nothing here is a
// claim of accuracy: results are reported with their sample sizes, and a
// sample below the stated minimum is reported as insufficient.

import { quantile } from './market.js';

export const GRADE = { A: 3, B: 2, C: 1, D: 0, E: 0 };

export function temporalSplit(records, cutoff) {
  const train = [], test = [];
  for (const r of records) ((r.sale_date || '') < cutoff ? train : test).push(r);
  return { train, test };
}

export function leakageControl(train, test) {
  // A test sale of a name (or of the same label on another extension) that
  // also appears in training would leak its own price into its estimate.
  const seen = new Set(train.flatMap(r => [r.domain, r.domain.split('.')[0]]));
  const kept = [], removed = [];
  for (const r of test) (seen.has(r.domain) || seen.has(r.domain.split('.')[0]) ? removed : kept).push(r);
  return { test: kept, removed };
}

export function retrievalMetrics(judgements) {
  // judgements: [{ query, candidate, label, predicted, rank }]
  const classes = ['A', 'B', 'C', 'D', 'E'];
  const confusion = Object.fromEntries(classes.map(l => [l, Object.fromEntries(classes.map(p => [p, 0]))]));
  for (const j of judgements) confusion[j.label][j.predicted]++;
  const shown = judgements.filter(j => ['A', 'B', 'C'].includes(j.predicted));
  const irrelevant = judgements.filter(j => ['D', 'E'].includes(j.label));
  const relevant = judgements.filter(j => ['A', 'B', 'C'].includes(j.label));
  const calib = judgements.filter(j => ['A', 'B'].includes(j.predicted));
  const byQuery = new Map();
  for (const j of judgements) { if (!byQuery.has(j.query)) byQuery.set(j.query, []); byQuery.get(j.query).push(j); }
  const ndcgs = [];
  for (const list of byQuery.values()) {
    const ranked = list.filter(j => j.rank != null).sort((a, b) => a.rank - b.rank);
    const ideal = [...list].sort((a, b) => GRADE[b.label] - GRADE[a.label]);
    const dcg = arr => arr.slice(0, 5).reduce((s, j, i) => s + (2 ** GRADE[j.label] - 1) / Math.log2(i + 2), 0);
    const idcg = dcg(ideal);
    if (idcg > 0) ndcgs.push(dcg(ranked) / idcg);
  }
  return {
    n: judgements.length, queries: byQuery.size, confusion,
    precisionShown: shown.length ? shown.filter(j => ['A', 'B', 'C'].includes(j.label)).length / shown.length : null,
    recallRelevant: relevant.length ? relevant.filter(j => ['A', 'B', 'C'].includes(j.predicted)).length / relevant.length : null,
    irrelevantRejection: irrelevant.length ? irrelevant.filter(j => ['D', 'E'].includes(j.predicted)).length / irrelevant.length : null,
    calibrationPoolPrecision: calib.length ? calib.filter(j => ['A', 'B'].includes(j.label)).length / calib.length : null,
    exactClassAgreement: judgements.length ? judgements.filter(j => j.label === j.predicted).length / judgements.length : null,
    meanNdcgAt5: ndcgs.length ? ndcgs.reduce((a, b) => a + b, 0) / ndcgs.length : null,
  };
}

// ---- Statistical interpretation ------------------------------------------------
// Point metrics alone cannot show whether a threshold is met: with small samples the
// uncertainty is wider than the criterion. Every metric used to test a threshold
// hypothesis therefore carries a 95% interval, and a hypothesis is judged on the
// interval, not on the point value.

// Wilson score interval for a proportion k/n.
export function wilson(k, n, z = 1.959964) {
  if (!n) return null;
  const p = k / n, d = 1 + z * z / n;
  const centre = (p + z * z / (2 * n)) / d;
  const half = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

// Deterministic generator so the bootstrap is reproducible run to run.
function lcg(seed) { let s = seed >>> 0 || 1; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; }

// Percentile bootstrap interval for any statistic of a sample.
export function bootstrap(items, stat, { reps = 2000, seed = 20261209, level = 0.95 } = {}) {
  if (items.length < 2) return null;
  const rnd = lcg(seed), out = [];
  for (let i = 0; i < reps; i++) {
    const v = stat(Array.from({ length: items.length }, () => items[Math.floor(rnd() * items.length)]));
    if (Number.isFinite(v)) out.push(v);
  }
  if (!out.length) return null;
  out.sort((a, b) => a - b);
  return [quantile(out, (1 - level) / 2), quantile(out, 1 - (1 - level) / 2)];
}

// Percentile bootstrap interval for the median.
export function bootstrapMedian(values, opts) {
  return bootstrap(values, sample => quantile([...sample].sort((a, b) => a - b), 0.5), opts);
}

// Cohen's kappa for two reviewers' labels on the same items (relevance classes A–E).
export function cohenKappa(pairs) {
  const n = pairs.length;
  if (!n) return null;
  const cats = [...new Set(pairs.flat())];
  const po = pairs.filter(([a, b]) => a === b).length / n;
  const pe = cats.reduce((s, c) => s + (pairs.filter(([a]) => a === c).length / n) * (pairs.filter(([, b]) => b === c).length / n), 0);
  const kappa = pe === 1 ? 1 : (po - pe) / (1 - pe);
  const point = p => { const o = p.filter(([a, b]) => a === b).length / p.length; const e = cats.reduce((s, c) => s + (p.filter(([a]) => a === c).length / p.length) * (p.filter(([, b]) => b === c).length / p.length), 0); return e === 1 ? 1 : (o - e) / (1 - e); };
  return { n, observed: po, expected: pe, kappa, kappaCI: bootstrap(pairs, point, { reps: 1000 }), disagreements: pairs.filter(([a, b]) => a !== b).length };
}

// Judge one hypothesis against an interval: SUPPORTED only when the whole interval lies
// inside the hypothesised region, CONTRADICTED when the whole interval lies outside it,
// otherwise INCONCLUSIVE; NOT_TESTED below the minimum sample or without an interval.
export function judgeHypothesis({ interval, n, minSample, min = -Infinity, max = Infinity }) {
  if (!interval || n < minSample) return 'NOT_TESTED';
  const [lo, hi] = interval;
  if (lo >= min && hi <= max) return 'SUPPORTED';
  if (hi < min || lo > max) return 'CONTRADICTED';
  return 'INCONCLUSIVE';
}

export function evaluateHypotheses(metrics, hypotheses) {
  return hypotheses.map(h => {
    const m = metrics[h.metric];
    const interval = metrics[`${h.metric}CI`] ?? null;
    return { id: h.id, metric: h.metric, point: m ?? null, interval, n: metrics.answered ?? metrics.n ?? 0, region: [h.min ?? null, h.max ?? null],
      result: judgeHypothesis({ interval, n: metrics.answered ?? metrics.n ?? 0, minSample: h.min_sample ?? 0, min: h.min ?? -Infinity, max: h.max ?? Infinity }) };
  });
}

export function priceMetrics(rows, { minSample = 30 } = {}) {
  // rows: [{ actual, low, high, abstained, segment, confidence, extension }]
  const answered = rows.filter(r => !r.abstained && r.low && r.high);
  const errs = answered.map(r => Math.log10(Math.sqrt(r.low * r.high)) - Math.log10(r.actual)).sort((a, b) => a - b);
  const abs = errs.map(Math.abs).sort((a, b) => a - b);
  const covered = answered.filter(r => r.actual >= r.low && r.actual <= r.high).length;
  return {
    medianAbsLog10ErrorCI: bootstrapMedian(abs), medianSignedLog10ErrorCI: bootstrapMedian(errs),
    intervalCoverageCI: wilson(covered, answered.length), abstentionRateCI: wilson(rows.length - answered.length, rows.length),
    n: rows.length, answered: answered.length, abstentionRate: rows.length ? 1 - answered.length / rows.length : null,
    sufficient: answered.length >= minSample, minSample,
    medianAbsLog10Error: quantile(abs, 0.5), medianSignedLog10Error: quantile(errs, 0.5),
    overvaluedShare: errs.length ? errs.filter(e => e > Math.log10(2)).length / errs.length : null,
    undervaluedShare: errs.length ? errs.filter(e => e < -Math.log10(2)).length / errs.length : null,
    within2x: abs.length ? abs.filter(e => e <= Math.log10(2)).length / abs.length : null,
    intervalCoverage: answered.length ? answered.filter(r => r.actual >= r.low && r.actual <= r.high).length / answered.length : null,
  };
}

export function breakdown(rows, key, fn) {
  const groups = new Map();
  for (const r of rows) { const k = key(r) ?? 'unknown'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  return [...groups.entries()].map(([k, list]) => ({ segment: k, ...fn(list) }));
}

export function residualQuantiles(rows, coverage = 0.8) {
  // Residuals (actual vs median-comparable centre) measured on independent
  // evidence; their quantiles become the published interval width.
  const res = rows.map(r => Math.log10(r.actual) - r.centerLog10).sort((a, b) => a - b);
  const tail = (1 - coverage) / 2;
  return { n: res.length, coverage, q_low: quantile(res, tail), q_high: quantile(res, 1 - tail) };
}

// Private experiment: how far does a domain's earlier sale sit from its later sale? Pairs are
// built only from explicit, accepted resale links between two records that are both cleared for
// the purpose (calibration, or private validation in a private run), in the same currency,
// mechanism and amount basis. Leakage control: the later sale is the target and only the earlier
// one is used. The result describes divergence; it is not an estimator and activates nothing.
export function ownHistoryPairs(records, { purpose = 'calibration' } = {}) {
  const ok = r => (purpose === 'validation' ? r.usable_for_validation : r.usable_for_calibration);
  const byId = new Map(records.map(r => [r.tx_id, r]));
  const pairs = [];
  for (const b of records) {
    const a = b.resale_of ? byId.get(b.resale_of) : null;
    if (!a || !b.flags?.includes(`resale of ${a.tx_id}`) || !ok(a) || !ok(b)) continue;
    if (a.currency !== b.currency || (a.transaction_type || null) !== (b.transaction_type || null) || (a.amount_basis || null) !== (b.amount_basis || null)) continue;
    pairs.push({ earlier: a.tx_id, later: b.tx_id, log10Ratio: Math.log10(b.sale_price / a.sale_price) });
  }
  const abs = pairs.map(p => Math.abs(p.log10Ratio)).sort((x, y) => x - y);
  return { n: pairs.length, medianAbsLog10Ratio: abs.length ? quantile(abs, 0.5) : null, medianAbsLog10RatioCI: abs.length >= 2 ? bootstrapMedian(abs) : null, pairs };
}
