// Indicative monetary estimate: synthetic anchors only (never production evidence).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indicativeEstimate, roundSig, selectAnchor } from '../../js/dive/indicative.js';
import { indicativeView } from '../../js/dive/valuation.js';

const SYN = (over = {}) => ({ id: 'synthetic-com', source: 'synthetic test fixture', synthetic: true, rights_status: 'SYNTHETIC',
  price_basis: 'completed_sale_gross', market_side: 'retail', segment: { extension: 'com' }, n: 500,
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

test('young high-potential vs old weak: registration age and other-extension registrations do not change the figure', () => {
  const young = indicativeEstimate(base({ profileLevel: 'strong', registrationAgeYears: 1, otherExtensions: 0 }), [SYN()]);
  const old = indicativeEstimate(base({ profileLevel: 'limited', registrationAgeYears: 28, otherExtensions: 40 }), [SYN()]);
  assert.ok(young.central > old.central);
  const sameProfile = indicativeEstimate(base({ profileLevel: 'moderate', otherExtensions: 60 }), [SYN()]);
  assert.equal(sameProfile.central, indicativeEstimate(base({ profileLevel: 'moderate', otherExtensions: 0 }), [SYN()]).central);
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
  const cleared = indicativeEstimate(base(), [SYN({ synthetic: false, rights_status: 'CLEARED' })]);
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
