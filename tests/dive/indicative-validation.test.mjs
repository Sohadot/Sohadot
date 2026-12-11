// Holdout validation harness: synthetic records only. Passing these tests says nothing about
// market accuracy; it shows the harness measures, refuses and abstains as specified.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateIndicative, buildAnchors, quantile, recordProblem, holdoutGroups, MIN_HOLDOUT, MIN_ANCHOR_SALES } from '../../js/dive/indicative-validation.js';

const LEVELS = ['limited', 'modest', 'moderate', 'strong'];
// Deterministic pseudo-random numbers (no Math.random), so results are reproducible.
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function synthetic(n, { informative, seed = 7 }) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const level = LEVELS[i % 4];
    const centre = informative ? [800, 2500, 8000, 25000][i % 4] : 4000;
    const price = Math.round(centre * 10 ** ((r() - 0.5) * 0.4));
    return { domain: `example${i}.test`, price_usd: price, event_date: `${2010 + (i % 12)}-06-01`, market_side: 'retail',
      price_basis: 'completed_sale_gross', synthetic: true, rights: {}, extension: 'com', extension_class: 'legacy_gtld',
      name_type: 'compound', profile_level: level };
  });
}

test('quantiles interpolate', () => {
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([10, 20], 0.25), 12.5);
});

test('anchors need the minimum number of training sales', () => {
  const few = synthetic(MIN_ANCHOR_SALES - 1, { informative: true });
  assert.equal(buildAnchors(few, { mode: 'test', side: 'retail', basis: 'completed_sale_gross' }).length, 0);
  const enough = synthetic(MIN_ANCHOR_SALES, { informative: true });
  assert.ok(buildAnchors(enough, { mode: 'test', side: 'retail', basis: 'completed_sale_gross' }).every(a => a.n >= MIN_ANCHOR_SALES));
});

test('records without a validation right, or synthetic records outside tests, are refused', () => {
  const real = { ...synthetic(1, { informative: true })[0], synthetic: false };
  assert.match(recordProblem(real, { mode: 'private_validation' }), /no validation right/);
  assert.equal(recordProblem({ ...real, rights: { private_validation: true } }, { mode: 'private_validation' }), null);
  assert.match(recordProblem(synthetic(1, { informative: true })[0], { mode: 'private_validation' }), /never evidence/);
  assert.match(recordProblem(real, { mode: 'test' }), /only synthetic/);
  const v = validateIndicative([real], { mode: 'private_validation' });
  assert.equal(v.records.usable, 0);
  assert.equal(v.summary.measurable, false);
});

test('too few held-out estimates: the error is not measured, not zero', () => {
  const v = validateIndicative(synthetic(12, { informative: true }), { mode: 'test', split: { kind: 'time', cutoffYear: 2021 } });
  assert.equal(v.summary.measurable, false);
  assert.ok(!('medianAbsLog10Error' in v.summary));
  assert.match(v.summary.reason, /not measured, not zero/);
});

test('when the profile carries information, the harness shows it beating the segment median', () => {
  const v = validateIndicative(synthetic(80, { informative: true }), { mode: 'test' });
  assert.equal(v.summary.measurable, true);
  assert.equal(v.summary.profileBeatsMedian, true);
  assert.ok(v.summary.coverage > 0.5);
});

test('when the profile carries no information, the harness does not credit it', () => {
  const v = validateIndicative(synthetic(80, { informative: false }), { mode: 'test' });
  assert.equal(v.summary.measurable, true);
  assert.equal(v.summary.profileBeatsMedian, false);
});

test('a held-out sale never informs its own estimate, and sensitivity is reported', () => {
  const recs = synthetic(40, { informative: true });
  const huge = { ...recs[0], domain: 'outlier.test', price_usd: 10 ** 9 };
  const v = validateIndicative([...recs, huge], { mode: 'test' });
  const row = v.rows.find(x => x.domain === 'outlier.test');
  assert.ok(row.central < 10 ** 6, 'the outlier is not in its own anchor');
  assert.ok(typeof v.sensitivity.maxCentralShiftLog10WhenOneSaleRemoved === 'number');
});

test('sign test', async () => {
  const { signTestOneSided } = await import('../../js/dive/indicative-validation.js');
  assert.equal(signTestOneSided(0, 0), 1);
  assert.ok(Math.abs(signTestOneSided(10, 10) - 1 / 1024) < 1e-12);
  assert.ok(Math.abs(signTestOneSided(5, 10) - 638 / 1024) < 1e-12);
});

test('repeated sales of a name and sales from one disclosure are held out together', () => {
  const recs = synthetic(40, { informative: true });
  recs[1] = { ...recs[1], domain: 'EXAMPLE0.test' };          // same name as record 0, different case
  recs[2] = { ...recs[2], source_id: 'filing-a' };
  recs[3] = { ...recs[3], source_id: 'filing-a' };            // same disclosure as record 2
  const g = holdoutGroups(recs);
  assert.equal(g.get(recs[0]), g.get(recs[1]));
  assert.equal(g.get(recs[2]), g.get(recs[3]));
  assert.notEqual(g.get(recs[0]), g.get(recs[2]));
  const v = validateIndicative(recs, { mode: 'test' });
  assert.equal(v.records.holdoutGroups, 38);
  // A repeated name held out with its twin: the twin's price cannot inform the estimate.
  const twin = synthetic(40, { informative: true });
  twin[1] = { ...twin[0], domain: 'example0.test', price_usd: twin[0].price_usd };
  const time = validateIndicative(twin.map((r, i) => (i === 1 ? { ...r, event_date: '2030-01-01' } : r)),
    { mode: 'test', split: { kind: 'time', cutoffYear: 2021 } });
  assert.ok(time.rows.some(x => x.domain === 'example0.test'), 'the earlier sale of a held-out name is held out too');
});

test('reported-basis runs use every completed sale; gross runs stay exact; groups are named', () => {
  const recs = synthetic(40, { informative: true }).map((r, i) => ({ ...r,
    price_basis: ['completed_sale_gross', 'completed_sale_net', 'completed_sale_reported'][i % 3],
    evidence_strength: ['corroborated', 'documentary_disclosure', 'self_reported'][i % 3 === 0 ? 0 : i % 2 ? 2 : 1] }));
  const reported = validateIndicative(recs, { mode: 'test', basis: 'completed_sale_reported' });
  const gross = validateIndicative(recs, { mode: 'test', basis: 'completed_sale_gross' });
  assert.equal(reported.records.usable, 40);
  assert.equal(gross.records.usable + gross.records.outsideThisRun, 40);
  assert.ok(reported.summary.estimated > gross.summary.estimated, 'gross anchors use gross sales only');
  assert.deepEqual(reported.byEvidenceStrength.map(x => x.key).sort(), ['corroborated', 'documentary_disclosure', 'self_reported']);
  assert.ok(reported.bySegment.every(x => x.measurable || /not measured, not zero/.test(x.reason)));
  assert.match(recordProblem({ ...recs[0], evidence_strength: 'rumour' }, { mode: 'test' }), /unknown evidence strength/);
});

test('method comparison: fixed methods on the same grouped holdout; structure-driven prices favour comparables', async () => {
  const { compareMethods, COMPARE_METHODS } = await import('../../js/dive/indicative-validation.js');
  const types = ['dictionary_word', 'compound', 'invented_pronounceable', 'acronym'];
  const recs = synthetic(48, { informative: false }).map((r, i) => ({ ...r, name_type: types[i % 4],
    price_usd: [40000, 6000, 1500, 300][i % 4] * (1 + (i % 3) / 10) }));
  const c = compareMethods(recs, { mode: 'test', side: 'retail', basis: 'completed_sale_gross' });
  assert.deepEqual(c.methods.map(m => m.method), COMPARE_METHODS);
  const by = Object.fromEntries(c.methods.map(m => [m.method, m]));
  assert.ok(by.nearest_comparables_k5.medianAbsLog10Error < by.global_median.medianAbsLog10Error);
  assert.ok(by.nearest_comparables_k5.versusGlobalMedian.signTestP < 0.05);
  const few = compareMethods(recs.slice(0, 8), { mode: 'test', side: 'retail', basis: 'completed_sale_gross' });
  assert.ok(few.methods.every(m => !m.measurable && /not measured, not zero/.test(m.reason)));
});

test('paired coverage diagnostic: the fallback adds figures when close evidence is withheld; nothing leaks', async () => {
  const { coverageDiagnostic, DIAGNOSTIC_SCENARIOS } = await import('../../js/dive/indicative-validation.js');
  const types = ['dictionary_word', 'compound', 'invented_pronounceable', 'acronym'];
  const recs = synthetic(60, { informative: false }).map((r, i) => ({ ...r, name_type: types[i % 4] }));
  const d = coverageDiagnostic(recs, { mode: 'test', side: 'retail', basis: 'completed_sale_gross' });
  assert.deepEqual(Object.keys(d.scenarios), DIAGNOSTIC_SCENARIOS);
  for (const sc of DIAGNOSTIC_SCENARIOS) {
    assert.equal(d.scenarios[sc].withNumericBasis.progressive, '60/60');
    assert.equal(d.scenarios[sc].withNumericBasis.comparables_only, '0/60', 'individual sales never form a figure');
  }
  assert.ok(d.scenarios.natural.sharedCases.progressive.measurable);
  // Individual sales are never an estimator step: no figure comes from comparables.
  for (const sc of DIAGNOSTIC_SCENARIOS) assert.ok(!Object.keys(d.scenarios[sc].progressiveSteps).includes('1'), sc);
  // A group never feeds its own estimate: identical twins held out together give no zero error.
  const twins = recs.map((r, i) => (i < 2 ? { ...r, domain: 'twin.test', price_usd: 1234 } : r));
  assert.equal(coverageDiagnostic(twins, { mode: 'test', side: 'retail', basis: 'completed_sale_gross' }).holdoutGroups, 59);
});
