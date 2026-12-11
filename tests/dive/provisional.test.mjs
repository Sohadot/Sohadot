// Provisional conditional sale-price model: coverage, ordering, extensions, premium tail, missing
// signals, brand abstention, transaction invariance, release switch and rendering.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { engine, NOW, readJson, ROOT } from './helpers.mjs';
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
    if (p.priceClass === 'weak_string') assert.equal(p.upperBound, 100, n);
    else assert.ok(p.low > 0 && p.low <= p.central && p.central <= p.high, `${n}: ${p.low} ${p.central} ${p.high}`);
    assert.ok(p.likelihoodOfSale.level, n);
    const again = await run(n);
    assert.deepEqual([again.central, again.low, again.high, again.priceClass], [p.central, p.low, p.high, p.priceClass], `${n} is deterministic`);
  }
});

test('weak, ordinary and premium names are ordered; random strings stay low', async () => {
  const [weak, coined, word, premium] = await Promise.all(['qzvxkt.com', 'arafitaho.com', 'lantern.com', 'loans.com'].map(run));
  assert.equal(weak.priceClass, 'weak_string');
  assert.ok(weak.upperBound <= coined.central && coined.central < word.central && word.central < premium.central);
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
  const ordinary = await run('arafitaho.com');
  assert.ok(two.high / two.low > ordinary.high / ordinary.low);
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
  assert.match(provisionalLine(p), /^About \$[\d,]+ if it sells \(model range \$[\d,]+ – \$[\d,]+\)$/);
  assert.match(html, /Provisional indicative sale price/);
  assert.match(html, /Provisional indicative sale price under stated assumptions \(model conditional-lognormal\/0\.1-provisional\)/);
  assert.match(html, /Neither is an observed percentile or a confidence interval/);
  assert.match(html, /Scale scenarios \(assumptions, not a confidence interval\)/);
  assert.match(html, /unvalidated qualitative signal/);
  assert.match(html, /Historical sales of this exact domain/);
  assert.match(html, /URLV Domain Aggregate, TTM Nov 2026\. url\.ventures\. https:\/\/domainaggregate\.com\/updates\/2026-11\. CC BY 4\.0\./);
  assert.match(html, /upper-tail reference only/);
  assert.match(html, /PROVISIONAL_MODEL/);
  for (const banned of [/sedo/i, /namebio/i, /internetx/i, /drive\.google/i, /docs\.google/i, /@/]) assert.doesNotMatch(html, banned);
  const g = renderProvisional(await run('google.com'));
  assert.match(g, /recognised commercial identity/);
  assert.doesNotMatch(g, /\$\d/);
});

// Founder addendum: weak-string class, preserved positive signals, scale invariance of the class.
const WEAK = ['qzvxkt.com', 'qzvxk.com', 'bcdfgh.com', 'mnbvcxzl.com', 'qwrtpl.net', 'a1b2c3d4e5.info'];
const NOT_WEAK = {
  'kitorami.com': 'coined, pronounceable', 'arafitaho.com': 'coined, pronounceable', 'momtaz.com': 'transliterated Arabic word',
  'momtaze.com': 'spelling variant of a transliterated word', 'salam.ma': 'multilingual word', 'ozark.com': 'place name',
  'nvda.com': 'short letter code (acronym or identifier)', 'xkcd.com': 'short letter code', 'evmax.com': 'semantic compound (EV + Max)',
  'xy.com': 'structural scarcity', '888.com': 'short number', '12345678.com': 'number', 'texasroofing.com': 'sector compound',
};

test('weak-string class: incoherent strings show under $100 in every scale scenario', async () => {
  for (const n of WEAK) {
    const p = await run(n);
    assert.equal(p.priceClass, 'weak_string', n);
    assert.equal(p.released, true);
    assert.equal(p.central, null);
    assert.equal(provisionalLine(p), '< $100 if it sells', n);
    assert.ok(p.classification.reasons.length >= 3);
    assert.match(p.classification.basis, /Founder-directed provisional policy threshold, not empirically calibrated/);
    assert.equal(p.sensitivity.scale.scenarios.length, 9);
    assert.ok(p.sensitivity.scale.scenarios.every(x => x.display === '< $100'), n);
    assert.equal(p.likelihoodOfSale.level, 'low');
    const html = renderProvisional(p);
    assert.match(html, /&lt; \$100 if it sells/);
    assert.doesNotMatch(html, /About \$/);
  }
});

test('unknown meaning is not negative evidence: names with positive signals stay out of the weak class', async () => {
  for (const [n, why] of Object.entries(NOT_WEAK)) {
    const p = await run(n);
    assert.notEqual(p.priceClass, 'weak_string', `${n} (${why})`);
    assert.ok(p.central >= 100, `${n} (${why}): ${p.central}`);
  }
});

test('length alone does not lift a random string; a transliterated name ranks above it', async () => {
  const [five, six, eight, arabic] = await Promise.all(['qzvxk.com', 'qzvxkt.com', 'mnbvcxzl.com', 'momtaz.com'].map(run));
  for (const w of [five, six, eight]) assert.equal(w.priceClass, 'weak_string');
  assert.ok(arabic.central > five.upperBound);
});

test('the weak class is independent of the scale; changing the scale scales every other name equally and never reorders', async () => {
  const e = await engine();
  const names = ['qzvxkt.com', 'arafitaho.com', 'texasroofing.com', 'lantern.com', 'loans.com', 'xy.com', 'lantern.xyz', 'momtaz.com'];
  const base = await Promise.all(names.map(n => e.analyze(n, { now: NOW }).then(r => r.valuation.provisional)));
  const saved = clone(e.calibration.provisional_model);
  try {
    for (const factor of [0.25, 4]) {
      e.calibration.provisional_model.scale_reference.published_median_usd = saved.scale_reference.published_median_usd * factor;
      const scaled = await Promise.all(names.map(n => e.analyze(n, { now: NOW }).then(r => r.valuation.provisional)));
      scaled.forEach((p, i) => {
        assert.equal(p.priceClass, base[i].priceClass, names[i]);
        if (p.priceClass === 'weak_string') assert.equal(provisionalLine(p), '< $100 if it sells');
        else assert.ok(Math.abs(p.central / base[i].central / factor - 1) < 0.1, `${names[i]} x${factor}: ${base[i].central} -> ${p.central}`);
      });
      const order = arr => arr.map((p, i) => [p.central ?? 0, names[i]]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
      assert.deepEqual(order(scaled), order(base), `order under x${factor}`);
    }
  } finally { e.calibration.provisional_model = saved; }
});

test('a clear commercial name ranks above its hyphenated form and above a mismatched extension', async () => {
  const [clean, hyphen] = await Promise.all(['texasroofing.com', 'texas-roofing.com'].map(run));
  assert.ok(clean.central > hyphen.central, `${clean.central} vs ${hyphen.central}`);
  const fit = provisionalEstimate(synth({ comm: 'high', ext: 'high', suffix: 'energy', cls: 'new_gtld' }), MODEL);
  const misfit = provisionalEstimate(synth({ comm: 'high', ext: 'low', suffix: 'energy', cls: 'new_gtld' }), MODEL);
  assert.ok(fit.central > misfit.central);
});

test('the same name on two extensions differs only by the stated extension factors', async () => {
  const [com, net] = await Promise.all(['texasroofing.com', 'texasroofing.net'].map(run));
  const f = (p, id) => p.factors.find(x => x.id === id);
  assert.equal(f(com, 'extension_market').multiplier, 1);
  assert.equal(f(net, 'extension_market').multiplier, 0.25);
  assert.match(f(net, 'extension_market').basis, /relative to \.com/);
  const ratio = (com.positionMultiplier / net.positionMultiplier);
  const expected = (f(com, 'extension_market').multiplier * f(com, 'extension_fit').multiplier) / (f(net, 'extension_market').multiplier * f(net, 'extension_fit').multiplier);
  assert.ok(Math.abs(ratio / expected - 1) < 0.01, `${ratio} vs ${expected}`);
});

test('the documented derivation reproduces the configured reference', () => {
  const d = MODEL.scale_assumption.derivation.join(' ');
  assert.match(d, /11,599 \/ 18\.915 = 613\.2/);
  assert.ok(Math.abs(referenceMedian(MODEL.scale_reference.published_median_usd, MODEL.scale_assumption.reported_share, MODEL.scale_assumption.log_spread) - 613.2) < 0.1);
});

test('the provisional gate is separate from ACCEPTED and from sale-display rights', async () => {
  assert.equal(CAL.indicative.release_authorized, false);
  assert.equal(CAL.indicative.validation_status, 'NOT_STARTED');
  const e = await engine();
  const saved = clone(e.calibration.indicative.exact_sales);
  try {
    e.calibration.indicative.exact_sales = saved.map(x => ({ ...x, rights: { ...x.rights, public_display: false } }));
    const p = (await e.analyze('connect.com', { now: NOW })).valuation.provisional;
    assert.equal(p.released, true, 'the price does not depend on a sale display right');
    assert.equal(p.saleHistory, undefined, 'a sale without a display right is not shown');
  } finally { e.calibration.indicative.exact_sales = saved; }
});

// Review round: extension independence of the weak class, exact derivation, alphanumeric and numeric
// names, brand path independence, summary wording, source record and retired page claims.
test('the weak class and its "< $100" are the same for one label on .com, .net and .xyz', async () => {
  for (const label of ['qzvxkt', 'bcdfgh']) {
    const ps = await Promise.all(['com', 'net', 'xyz'].map(x => run(`${label}.${x}`)));
    for (const p of ps) { assert.equal(p.priceClass, 'weak_string', label); assert.equal(provisionalLine(p), '< $100 if it sells'); }
  }
});

test('derivation numbers: 613.2 and a scenario grid of 176.1 to 2,061.6', () => {
  const g = MODEL.scale_assumption.sensitivity_grid;
  const ms = g.reported_share.flatMap(q => g.log_spread.map(sp => referenceMedian(MODEL.scale_reference.published_median_usd, q, sp)));
  assert.ok(Math.abs(Math.min(...ms) - 176.1) < 0.1, String(Math.min(...ms)));
  assert.ok(Math.abs(Math.max(...ms) - 2061.6) < 0.1, String(Math.max(...ms)));
  assert.match(MODEL.scale_assumption.derivation.join(' '), /176\.1 to 2,061\.6/);
});

test('meaningful alphanumeric names are not weak; long numbers get no automatic premium', async () => {
  for (const n of ['web3.com', '4you.com', '24hours.com', 'covid19.com']) {
    const p = await run(n);
    assert.notEqual(p.priceClass, 'weak_string', n);
  }
  for (const n of ['12345678.com', '20241231.com', '5551234.com']) {
    const p = await run(n);
    assert.notEqual(p.priceClass, 'weak_string', n);
    assert.ok(!p.factors.some(f => f.id === 'premium'), `${n} has no premium signal`);
  }
});

test('brand abstention is independent of the weak class', async () => {
  const brand = await run('bmw.com');
  assert.equal(brand.state, 'abstained');
  assert.equal(brand.priceClass, undefined);
  const weak = await run('qzvxkt.com');
  assert.equal(weak.state, 'provisional');
  assert.equal(weak.priceClass, 'weak_string');
});

test('summary and stored result agree with the displayed class', async () => {
  const e = await engine();
  const weak = await e.analyze('qzvxkt.com', { now: NOW });
  assert.match(weak.summary, /under \$100 if it sells \(weak-string class\)/);
  assert.doesNotMatch(weak.summary, /No price figure is stated/);
  assert.equal(weak.valuation.provisional.central, null);
  assert.equal(weak.valuation.provisional.upperBound, 100);
  const ord = await e.analyze('arafitaho.com', { now: NOW });
  assert.match(ord.summary, /about \$[\d,]+ if it sells \(model range/);
  assert.doesNotMatch(ord.summary, /No price figure is stated/);
});

test('the scale reference records the verified page, release tag and statistic location', () => {
  const r = MODEL.scale_reference;
  assert.equal(r.source_url, 'https://domainaggregate.com/');
  assert.equal(r.release_tag, 'UVDA-2026-11-94d23690b0');
  assert.match(r.location, /MONTH IN REVIEW.*Median sale.*trailing-twelve-month/);
  assert.equal(r.published_median_usd, 11599);
  assert.match(r.role_note, /in this scenario/);
});

test('likelihood statements are worded as unvalidated assumptions', () => {
  for (const l of MODEL.likelihood_labels) assert.match(l.statement, /^Assumed \(unvalidated\)/);
});

test('the page no longer carries retired no-price claims', () => {
  const page = fs.readFileSync(path.join(ROOT, 'valuation.html'), 'utf8');
  for (const retired of ['Why is no price shown for my domain?', 'No price is stated unless validated evidence supports it', 'no market price is currently published by the engine',
    'so the tool shows no individual sales', 'a price appears only when validated, relevant evidence supports it', 'Until then every price dimension reports that evidence is insufficient']) assert.ok(!page.includes(retired), retired);
  // Validated prices and the provisional estimate are distinguished; display of a documented sale is separate from computation.
  assert.match(page, /A validated market price appears only when validated, relevant evidence supports it; until then the figure shown is a separately labelled provisional indicative sale price/);
  assert.match(page, /Showing a sale needs a public-display right only; no individual sale, of this name or any other, is used to compute any figure\./);
  assert.match(page, /What does the price figure mean\?/);
});

test('look-alike (homograph) names are not priced', async () => {
  const p = await run('аррӏе.com');
  assert.equal(p.state, 'abstained');
  assert.match(p.reason, /homograph/);
  assert.equal(p.central, undefined);
});

test('the weak class needs positive evidence of incoherence, not missing data', async () => {
  const { weakStringClass } = await import('../../js/dive/provisional.js');
  const wc = MODEL.weak_class;
  const dims = { commercial: { rating: 'open' } };
  // Incomplete metadata: no pronounceability reading at all.
  assert.equal(weakStringClass(wc, { label: 'qzvxkt', lexical: { status: 'unpronounceable_string', segments: [], characters: {} }, dims }), null);
  assert.equal(weakStringClass(wc, { label: 'qzvxkt', lexical: { status: 'unpronounceable_string', pronounceability: { level: 'difficult' }, segments: [], characters: {} }, dims }), null);
  assert.ok(weakStringClass(wc, { label: 'qzvxkt', lexical: { status: 'unpronounceable_string', pronounceability: { level: 'unpronounceable' }, segments: [], characters: {} }, dims }));
  // Letter–digit strings: letters that can form a syllable are not proof of incoherence.
  for (const label of ['abc12', 'web3x', 'hbm4lab', 'covid19']) assert.equal(weakStringClass(wc, { label, lexical: { status: 'alphanumeric', segments: [], characters: { digits: true } }, dims }), null, label);
  for (const label of ['qz7vx', '8xkcdq', 'a1b2c3d4e5']) assert.ok(weakStringClass(wc, { label, lexical: { status: 'alphanumeric', segments: [], characters: { digits: true } }, dims }), label);
  // Engine path for names absent from the dictionary.
  for (const n of ['b2bcrm.com', '5gantenna.com', 'abc12.com', 'hbm4lab.com']) assert.notEqual((await run(n)).priceClass, 'weak_string', n);
  for (const n of ['qz7vx.com', '8xkcdq.com']) assert.equal((await run(n)).priceClass, 'weak_string', n);
});
