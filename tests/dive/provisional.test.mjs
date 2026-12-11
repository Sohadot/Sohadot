// Provisional conditional sale-price model: coverage, ordering, extensions, premium tail, missing
// signals, brand abstention, transaction invariance, release switch and rendering.
import test from 'node:test';
import assert from 'node:assert/strict';
import { engine, NOW, readJson } from './helpers.mjs';
import { provisionalEstimate, provisionalView, provisionalConfigProblem, referenceMedian, normInv, PROVISIONAL_RELEASE_STATUS } from '../../js/dive/provisional.js';
import { renderProvisional, provisionalLine } from '../../js/dive/ui.js';

const CAL = readJson('data/dive/calibration.json');
const MODEL = CAL.provisional_model;
const run = async name => (await (await engine()).analyze(name, { now: NOW })).valuation.provisional;
const clone = x => JSON.parse(JSON.stringify(x));

// A synthetic input for the pure function: ratings set directly.
const synth = ({ ling = 'medium', struct = 'medium', comm = 'open', ext = 'medium', suffix = 'com', cls = 'legacy_gtld', label = 'examplename', status = 'compound', segments = null } = {}) => ({
  identity: { status: 'ok', suffix, suffixUnicode: suffix, label, extension: { class: cls }, registrable: { ascii: `${label}.${suffix}` } },
  lexical: { status, segments: segments || [{ kind: 'word', text: label }], characters: {} },
  dimensions: [
    { id: 'linguistic', label: 'Linguistic', rating: ling, basis: 'fixture' },
    { id: 'structural', label: 'Structural', rating: struct, basis: 'fixture' },
    { id: 'commercial', label: 'Commercial specificity', rating: comm, basis: 'fixture' },
    { id: 'extension', label: 'Extension', rating: ext, basis: 'fixture' },
  ],
});

test('the shipped configuration is valid, provisional and never ACCEPTED', () => {
  assert.equal(provisionalConfigProblem(MODEL), null);
  assert.equal(MODEL.release.status, PROVISIONAL_RELEASE_STATUS);
  assert.notEqual(MODEL.release.status, 'ACCEPTED');
  assert.equal(CAL.indicative.validation_status, 'NOT_STARTED');
  assert.equal(MODEL.scale_reference.role, 'upper_tail_reference');
  assert.match(MODEL.scale_reference.license, /CC BY 4\.0/);
  for (const banned of ['sedo', 'namebio', 'internetx']) assert.ok(!JSON.stringify(MODEL).toLowerCase().includes(banned), banned);
});

test('reference median follows the stated reporting-selection formula', () => {
  assert.ok(Math.abs(normInv(0.975) - 1.959964) < 1e-5);
  assert.ok(Math.abs(normInv(0.01) + 2.326348) < 1e-5);
  const m = referenceMedian(11599, 0.05, 1.5);
  assert.ok(Math.abs(m - 11599 / Math.exp(1.5 * 1.959964)) < 0.01);
  // A smaller reported share means a more selective tail and a lower ordinary-market reference.
  assert.ok(referenceMedian(11599, 0.02, 1.5) < m && m < referenceMedian(11599, 0.15, 1.5));
});

const NAMES = ['lantern.com', 'lantern.xyz', 'texasroofing.com', 'payotis.com', 'arafitaho.com', 'mycloudhosting.com', 'qzvxkt.com',
  'my-best-cheap-loans-online.net', 'loans.com', 'momtaz.com', 'salam.ma', 'sunflower.org', 'kitorami.io', 'xy.com', '888.com',
  'solar.energy', 'texasroofing.ai', 'a1b2c3d4e5.info', 'bücher.de', 'connect.com'];

test('deterministic coverage: every valid, non-brand name gets a released figure with an ordered range', async () => {
  for (const n of NAMES) {
    const p = await run(n);
    assert.equal(p.state, 'provisional', n);
    assert.equal(p.released, true, n);
    assert.equal(p.estimateType, 'provisional_model');
    assert.equal(p.releaseStatus, 'PROVISIONAL_MODEL');
    assert.equal(p.validated, false);
    assert.ok(p.low > 0 && p.low <= p.central && p.central <= p.high, `${n}: ${p.low} ${p.central} ${p.high}`);
    assert.ok(p.likelihoodOfSale.level, n);
    const again = await run(n);
    assert.deepEqual([again.central, again.low, again.high], [p.central, p.low, p.high], `${n} is deterministic`);
  }
});

test('weak, ordinary and premium names are ordered; random strings stay low', async () => {
  const [weak, coined, word, premium] = await Promise.all(['qzvxkt.com', 'arafitaho.com', 'lantern.com', 'loans.com'].map(run));
  assert.ok(weak.central < coined.central && coined.central < word.central && word.central < premium.central);
  assert.equal(weak.likelihoodOfSale.level, 'low');
  assert.equal(premium.likelihoodOfSale.level, 'higher');
});

test('a keyword inside a padded name never beats the clean keyword', async () => {
  for (const [clean, padded] of [['loans.com', 'my-best-cheap-loans-online.com'], ['loans.com', 'bestloansonline.com'], ['lantern.com', 'mylanternshop.com']]) {
    const [c, p] = await Promise.all([run(clean), run(padded)]);
    assert.ok(c.central > p.central, `${clean} ${c.central} vs ${padded} ${p.central}`);
  }
});

test('extensions: .com is the reference, other extensions are lower, a fitting extension beats a non-fitting one', async () => {
  const [com, net, xyz] = await Promise.all(['texasroofing.com', 'texasroofing.net', 'texasroofing.xyz'].map(run));
  assert.ok(com.central > net.central && net.central > xyz.central);
  const fit = provisionalEstimate(synth({ ext: 'high', suffix: 'energy', cls: 'new_gtld' }), MODEL);
  const misfit = provisionalEstimate(synth({ ext: 'low', suffix: 'energy', cls: 'new_gtld' }), MODEL);
  assert.ok(fit.central > misfit.central);
});

test('premium names are not capped and the range widens with position', async () => {
  const two = await run('xy.com');
  assert.ok(two.central >= 100000, `two-character .com: ${two.central}`);
  const weak = await run('qzvxkt.com');
  assert.ok(two.high / two.low > weak.high / weak.low);
  // Scaling the premium multiplier scales the figure: no ceiling anywhere.
  const big = clone(MODEL); big.factors.premium_signals[0].multiplier *= 100;
  const x = provisionalEstimate(synth({ label: 'xy', status: 'letter_string', segments: [] }), MODEL);
  const y = provisionalEstimate(synth({ label: 'xy', status: 'letter_string', segments: [] }), big);
  assert.ok(Math.abs(y.central / x.central - 100) < 5, `${x.central} -> ${y.central}`);
});

test('multilingual names are priced from their reading', async () => {
  for (const n of ['momtaz.com', 'salam.ma', 'bücher.de']) {
    const p = await run(n);
    assert.equal(p.state, 'provisional', n);
    assert.ok(p.central > 0);
  }
});

test('missing signals use a neutral multiplier, are named, and widen the range', () => {
  const full = provisionalEstimate(synth(), MODEL);
  const input = synth(); input.dimensions = input.dimensions.filter(d => d.id !== 'commercial' && d.id !== 'extension');
  const part = provisionalEstimate(input, MODEL);
  assert.deepEqual(part.missingSignals.sort(), ['Commercial specificity', 'Fit between meaning and extension'].sort());
  assert.equal(part.central, full.central);
  assert.ok(part.high / part.low > full.high / full.low);
  const none = provisionalEstimate({ ...synth(), dimensions: [] }, MODEL);
  assert.equal(none.state, 'provisional');
  assert.equal(none.missingSignals.length, 4);
});

test('an unprofiled extension gets a low assumed factor and a wider range', () => {
  const known = provisionalEstimate(synth({ suffix: 'xyz', cls: 'new_gtld' }), MODEL);
  const unknown = provisionalEstimate(synth({ suffix: 'zzunlisted', cls: null }), MODEL);
  assert.ok(unknown.central < known.central);
  assert.ok(unknown.high / unknown.low > known.high / known.low);
});

test('recognised commercial identities are not priced; reserved names are not applicable', async () => {
  const g = await run('google.com');
  assert.equal(g.state, 'abstained');
  assert.equal(g.central, undefined);
  const r = provisionalEstimate({ ...synth(), identity: { ...synth().identity, status: 'reserved' } }, MODEL);
  assert.equal(r.state, 'not_applicable');
});

test('transaction invariance: past and similar sales never change a figure', async () => {
  const e = await engine();
  const before = (await e.analyze('connect.com', { now: NOW })).valuation.provisional;
  assert.ok(before.saleHistory.exactDomain.length >= 1, 'the documented sale is shown');
  assert.match(before.divergence, /times lower/);
  const saved = clone(e.calibration.indicative);
  try {
    e.calibration.indicative.exact_sales = [];
    e.calibration.indicative.comparables = [{ domain: 'linked.com', extension: 'com', price_usd: 9e6, name_type: 'dictionary_word', profile_level: 'strong', rights: { public_display: true, production_calibration: true }, source: 'x', source_url: 'https://example.org/x' }];
    const after = (await e.analyze('connect.com', { now: NOW })).valuation.provisional;
    assert.deepEqual([after.central, after.low, after.high, after.likelihoodOfSale.level], [before.central, before.low, before.high, before.likelihoodOfSale.level]);
    assert.equal(after.saleHistory, undefined);
  } finally { e.calibration.indicative = saved; }
});

test('release switch: off or not for release, no figure leaves the model', () => {
  const est = provisionalEstimate(synth(), MODEL);
  const off = clone(MODEL); off.release.provisional_release_authorized = false;
  const v = provisionalView(est, off);
  assert.equal(v.released, false); assert.equal(v.state, 'withheld');
  for (const k of ['central', 'low', 'high', 'sensitivity', 'scale', 'factors']) assert.equal(v[k], undefined, k);
  const accepted = clone(MODEL); accepted.release.status = 'ACCEPTED';
  assert.equal(provisionalView(est, accepted).released, false, 'ACCEPTED is not the provisional status');
  const fixture = { ...clone(MODEL), synthetic: true };
  assert.equal(provisionalEstimate(synth(), fixture).state, 'not_eligible');
  assert.equal(provisionalView(provisionalEstimate(synth(), fixture, { purpose: 'test' }), fixture).released, false);
  const noRight = clone(MODEL); noRight.rights.computation = false;
  assert.equal(provisionalEstimate(synth(), noRight).state, 'not_eligible');
});

test('sensitivity: the scale grid brackets the central value and each factor moves it', () => {
  const p = provisionalEstimate(synth({ ling: 'medium', struct: 'medium' }), MODEL);
  assert.ok(p.sensitivity.scale.lowestCentral < p.central && p.central < p.sensitivity.scale.highestCentral);
  assert.equal(p.sensitivity.scale.grid.length, 9);
  const ling = p.sensitivity.factors.find(f => f.characteristic === 'linguistic');
  assert.ok(ling.oneLevelLower < p.central && p.central < ling.oneLevelHigher);
});

test('rendering: prominent figure, conditional wording, attribution, separate history; no uncleared sources or private links', async () => {
  const p = await run('connect.com');
  const html = renderProvisional(p);
  assert.match(provisionalLine(p), /^About \$[\d,]+ \(range \$[\d,]+ – \$[\d,]+\) if it sells$/);
  assert.match(html, /Provisional model estimate/);
  assert.match(html, /Historical sales of this exact domain/);
  assert.match(html, /URLV Domain Aggregate, TTM Nov 2026\. url\.ventures\. https:\/\/domainaggregate\.com\/updates\/2026-11\. CC BY 4\.0\./);
  assert.match(html, /upper-tail reference only/);
  assert.match(html, /PROVISIONAL_MODEL/);
  for (const banned of [/sedo/i, /namebio/i, /internetx/i, /drive\.google/i, /docs\.google/i, /@/]) assert.doesNotMatch(html, banned);
  const g = renderProvisional(await run('google.com'));
  assert.match(g, /recognised commercial identity/);
  assert.doesNotMatch(g, /\$\d/);
});
