// Indicative monetary estimate: synthetic anchors only (never production evidence).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indicativeEstimate, roundSig, selectAnchor, anchorProblem } from '../../js/dive/indicative.js';
import { indicativeView } from '../../js/dive/valuation.js';

const SYN = (over = {}) => ({ id: 'synthetic-com', source: 'synthetic test fixture', synthetic: true, rights_status: 'SYNTHETIC',
  price_basis: 'completed_sale_gross', market_side: 'retail', segment: { extension: 'com' }, n: 500, period: '2025', sample: { provenance: 'synthetic' },
  quantiles: { p10: 700, p25: 1500, p50: 3200, p75: 8000, p90: 21000 }, ...over });
const base = (over = {}) => ({ identity: { suffix: 'com' }, lexicalStatus: 'compound', extensionClass: 'legacy_gtld', profileLevel: 'moderate', dimensions: [], ...over });

test('no anchor gives no figure and names what is needed', () => {
  const r = indicativeEstimate(base(), []);
  assert.equal(r.state, 'no_anchor');
  assert.equal(r.central, undefined);
  assert.ok(r.remediation.length >= 2);
});

test('the profile picks a position inside the anchor; nothing is multiplied', () => {
  const s = indicativeEstimate(base({ profileLevel: 'strong' }), [SYN()]);
  const m = indicativeEstimate(base({ profileLevel: 'moderate' }), [SYN()]);
  const l = indicativeEstimate(base({ profileLevel: 'limited' }), [SYN()]);
  assert.deepEqual([s.central, m.central, l.central], [8000, 3200, 700]);
  for (const r of [s, m, l]) { assert.ok(r.low >= 700 && r.high <= 21000); assert.ok(r.low <= r.central && r.central <= r.high); }
});

test('young high-potential vs old weak: context is reported, not applied', () => {
  const young = indicativeEstimate(base({ profileLevel: 'strong', context: { registrationAgeYears: 1, otherExtensionsRegistered: 0, otherExtensionsChecked: 20 } }), [SYN()]);
  const old = indicativeEstimate(base({ profileLevel: 'limited', context: { registrationAgeYears: 28, otherExtensionsRegistered: 18, otherExtensionsChecked: 20 } }), [SYN()]);
  assert.ok(young.central > old.central);
  const age = old.contextSignals.find(c => c.signal === 'Current registration age');
  assert.match(age.observation, /28 years/); assert.equal(age.applied, false);
  const without = indicativeEstimate(base({ profileLevel: 'limited' }), [SYN()]);
  assert.equal(old.central, without.central);
  assert.equal(without.contextSignals.find(c => c.signal === 'Same name on other extensions').observation, 'not checked');
});

test('an exact market side is preferred to a mixed one regardless of sample size; mixed is labelled', () => {
  const mixedBig = SYN({ id: 'mixed', market_side: 'mixed', n: 5000, quantiles: { p10: 100, p25: 200, p50: 400, p75: 900, p90: 2000 } });
  const retailSmall = SYN({ id: 'retail', n: 40 });
  const r = indicativeEstimate(base(), [mixedBig, retailSmall]);
  assert.equal(r.anchor.id, 'retail'); assert.equal(r.marketSide, 'retail');
  const w = indicativeEstimate(base(), [mixedBig, retailSmall], { side: 'wholesale' });
  assert.equal(w.anchor.id, 'mixed'); assert.equal(w.marketSide, 'mixed');
  assert.match(w.marketLabel, /does not separate/);
  assert.ok(w.assumptions.some(a => /mixed-market/.test(a)));
});

test('anchors with a median only, non-finite values, a non-sale basis or no provenance are set aside with a reason', () => {
  assert.match(anchorProblem(SYN({ quantiles: { p50: 3000 } })), /only a median/);
  assert.match(anchorProblem(SYN({ quantiles: { p10: 1, p25: 2, p50: 3, p75: 4, p90: Infinity } })), /finite/);
  assert.match(anchorProblem(SYN({ quantiles: { p10: NaN, p25: 2, p50: 3, p75: 4, p90: 5 } })), /finite/);
  assert.match(anchorProblem(SYN({ price_basis: 'asking_price' })), /not a completed sale/);
  assert.match(anchorProblem(SYN({ sample: undefined })), /provenance/);
  assert.match(anchorProblem(SYN({ n: 0 })), /sample size/);
  const r = indicativeEstimate(base(), [SYN({ id: 'median-report', quantiles: { p50: 3000 } })]);
  assert.equal(r.state, 'no_anchor');
  assert.deepEqual(r.setAside.map(x => x.id), ['median-report']);
});

test('a broader segment is used only with a wider range and is reported', () => {
  const cls = SYN({ segment: { extension_class: 'legacy_gtld' } });
  const exact = indicativeEstimate(base(), [SYN()]);
  const broad = indicativeEstimate(base(), [cls]);
  assert.equal(broad.anchor.segment, 'extension class');
  assert.ok(broad.low <= exact.low && broad.high >= exact.high);
  assert.equal(indicativeEstimate(base({ identity: { suffix: 'xyz' }, extensionClass: 'new_gtld' }), [SYN()]).state, 'no_anchor');
});

test('wholesale and retail anchors are not mixed', () => {
  assert.equal(indicativeEstimate(base(), [SYN()], { side: 'wholesale' }).state, 'no_anchor');
});

test('figures are withheld unless the gate is open and the anchor is cleared', () => {
  const syn = indicativeEstimate(base(), [SYN()]);
  const open = { release_authorized: true, validation_status: 'ACCEPTED' };
  const v1 = indicativeView(syn, open);
  assert.equal(v1.state, 'withheld'); assert.equal(v1.central, undefined); assert.equal(v1.low, undefined);
  const noUrl = indicativeEstimate(base(), [SYN({ synthetic: false, rights_status: 'CLEARED' })]);
  assert.equal(noUrl.releasable, false);
  const cleared = indicativeEstimate(base(), [SYN({ synthetic: false, rights_status: 'CLEARED', source_url: 'https://example.org/report' })]);
  assert.equal(indicativeView(cleared, { release_authorized: false, validation_status: 'ACCEPTED' }).central, undefined);
  assert.equal(indicativeView(cleared, { release_authorized: true, validation_status: 'NOT_STARTED' }).central, undefined);
  assert.equal(indicativeView(cleared, open).central, 3200);
});

test('rounding is to two significant figures', () => {
  assert.deepEqual([roundSig(24409), roundSig(595), roundSig(1234567)], [24000, 600, 1200000]);
});

test('malformed or non-monotonic anchors are ignored', () => {
  const bad = SYN({ quantiles: { p10: 900, p25: 500, p50: 3200, p75: 8000, p90: 21000 } });
  assert.equal(selectAnchor([bad], { extension: 'com', extensionClass: 'legacy_gtld', nameType: 'compound', side: 'retail' }), null);
});

test('production config ships no anchors, no synthetic data and a closed gate', async () => {
  const { readFileSync } = await import('node:fs');
  const cfg = JSON.parse(readFileSync(new URL('../../data/dive/calibration.json', import.meta.url))).indicative;
  assert.equal(cfg.release_authorized, false);
  assert.ok(cfg.anchors.every(a => !a.synthetic && a.rights_status === 'CLEARED'));
});
