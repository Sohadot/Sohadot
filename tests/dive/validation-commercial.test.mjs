import test from 'node:test';
import assert from 'node:assert/strict';
import { temporalSplit, leakageControl, retrievalMetrics, priceMetrics, breakdown, residualQuantiles } from '../../js/dive/validation.js';
import { engine, NOW } from './helpers.mjs';

test('temporal split and leakage control keep resales and other-extension sales out of the test set', () => {
  const recs = [
    { domain: 'alpha.com', sale_date: '2015-01-01' }, { domain: 'beta.com', sale_date: '2019-06-01' },
    { domain: 'alpha.net', sale_date: '2021-02-01' }, { domain: 'beta.com', sale_date: '2022-03-01' }, { domain: 'gamma.io', sale_date: '2023-01-01' },
  ];
  const { train, test: held } = temporalSplit(recs, '2020-01-01');
  assert.deepEqual(train.map(r => r.domain), ['alpha.com', 'beta.com']);
  const { test: kept, removed } = leakageControl(train, held);
  assert.deepEqual(kept.map(r => r.domain), ['gamma.io']);
  assert.deepEqual(removed.map(r => r.domain).sort(), ['alpha.net', 'beta.com']);
});

test('retrieval metrics separate shown precision, rejection and ranking', () => {
  const j = [
    { query: 'q', candidate: 'a', label: 'A', predicted: 'A', rank: 1 },
    { query: 'q', candidate: 'b', label: 'C', predicted: 'B', rank: 2 },
    { query: 'q', candidate: 'c', label: 'E', predicted: 'C', rank: 3 },
    { query: 'q', candidate: 'd', label: 'E', predicted: 'E', rank: null },
    { query: 'q', candidate: 'e', label: 'B', predicted: 'D', rank: null },
  ];
  const m = retrievalMetrics(j);
  assert.equal(m.precisionShown, 2 / 3);
  assert.equal(m.irrelevantRejection, 1 / 2);
  assert.equal(m.recallRelevant, 2 / 3);
  assert.equal(m.calibrationPoolPrecision, 1 / 2);
  assert.ok(m.meanNdcgAt5 > 0 && m.meanNdcgAt5 < 1);
  assert.equal(m.confusion.E.C, 1);
});

test('price metrics report abstention, bias and insufficiency honestly', () => {
  const rows = [
    { actual: 1000, low: 800, high: 1250 }, { actual: 1000, low: 4000, high: 5000 },
    { actual: 1000, low: 100, high: 200 }, { actual: 1000, abstained: true },
  ];
  const m = priceMetrics(rows, { minSample: 30 });
  assert.equal(m.answered, 3);
  assert.equal(m.abstentionRate, 0.25);
  assert.equal(m.sufficient, false);
  assert.equal(m.intervalCoverage, 1 / 3);
  assert.equal(m.overvaluedShare, 1 / 3);
  assert.equal(m.undervaluedShare, 1 / 3);
  const seg = breakdown(rows, r => (r.abstained ? 'none' : 'answered'), list => ({ n: list.length }));
  assert.deepEqual(seg.map(s => [s.segment, s.n]).sort(), [['answered', 3], ['none', 1]]);
  const rq = residualQuantiles([{ actual: 100, centerLog10: 2 }, { actual: 1000, centerLog10: 2 }, { actual: 10, centerLog10: 2 }], 0.8);
  assert.equal(rq.n, 3);
  assert.ok(rq.q_low < 0 && rq.q_high > 0);
});

test('commercial intelligence gives reasoned categories, never identified buyers or probabilities', async () => {
  const e = await engine();
  for (const d of ['healthpilot.com', 'zorvexa.com', 'ibm.com']) {
    const r = await e.analyze(d, { now: NOW });
    const text = JSON.stringify(r.commercial).toLowerCase();
    assert.ok(!/probability|likely to buy|interested buyer|will buy|%/.test(text), `${d}: ${text.slice(0, 200)}`);
    for (const b of r.commercial.buyers) assert.ok(b.basis && b.category, d);
    assert.ok(r.commercial.limitations.some(l => /not identified buyers/i.test(l)));
  }
  const h = await e.analyze('healthpilot.com', { now: NOW });
  assert.ok(h.commercial.buyers.some(b => /health/i.test(b.category)));
});

test('threshold hypotheses are judged on 95% intervals, never on point values alone', async () => {
  const { wilson, bootstrapMedian, cohenKappa, judgeHypothesis, evaluateHypotheses, priceMetrics } = await import('../../js/dive/validation.js');
  const [lo, hi] = wilson(80, 100);
  assert.ok(lo > 0.70 && lo < 0.72 && hi > 0.86 && hi < 0.88, `${lo} ${hi}`);
  assert.equal(wilson(0, 0), null);
  const ci = bootstrapMedian([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(ci, bootstrapMedian([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 'bootstrap is reproducible');
  assert.ok(ci[0] <= 5.5 && ci[1] >= 5.5);
  assert.equal(judgeHypothesis({ interval: [0.75, 0.85], n: 100, minSample: 30, min: 0.7, max: 0.9 }), 'SUPPORTED');
  assert.equal(judgeHypothesis({ interval: [0.65, 0.85], n: 100, minSample: 30, min: 0.7, max: 0.9 }), 'INCONCLUSIVE');
  assert.equal(judgeHypothesis({ interval: [0.40, 0.60], n: 100, minSample: 30, min: 0.7, max: 0.9 }), 'CONTRADICTED');
  assert.equal(judgeHypothesis({ interval: [0.75, 0.85], n: 10, minSample: 30, min: 0.7, max: 0.9 }), 'NOT_TESTED');
  // A point value inside the region with a wide interval is not support.
  const rows = Array.from({ length: 12 }, (_, i) => ({ actual: 1000, low: 500 + i * 100, high: 2000 + i * 100 }));
  const m = priceMetrics(rows, { minSample: 30 });
  assert.ok(evaluateHypotheses(m, [{ id: 'H3', metric: 'intervalCoverage', min: 0.7, max: 0.9, min_sample: 30 }]).every(h => h.result === 'NOT_TESTED'));
  const k = cohenKappa([['A', 'A'], ['B', 'B'], ['E', 'E'], ['E', 'D'], ['C', 'C'], ['E', 'E']]);
  assert.equal(k.n, 6);
  assert.equal(k.disagreements, 1);
  assert.ok(k.kappa > 0.7 && k.kappa < 0.85);
  assert.ok(Array.isArray(k.kappaCI));
});
