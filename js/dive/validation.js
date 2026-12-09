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

export function priceMetrics(rows, { minSample = 30 } = {}) {
  // rows: [{ actual, low, high, abstained, segment, confidence, extension }]
  const answered = rows.filter(r => !r.abstained && r.low && r.high);
  const errs = answered.map(r => Math.log10(Math.sqrt(r.low * r.high)) - Math.log10(r.actual)).sort((a, b) => a - b);
  const abs = errs.map(Math.abs).sort((a, b) => a - b);
  return {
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
