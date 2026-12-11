// Indicative monetary estimate: synthetic anchors only (never production evidence).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { indicativeEstimate, roundSig, selectAnchor, anchorProblem, eligibilityProblem, saleHistory, canonicalDomain } from '../../js/dive/indicative.js';
import { indicativeView } from '../../js/dive/valuation.js';

const Qs = { p10: 700, p25: 1500, p50: 3200, p75: 8000, p90: 21000 };
const SYN = (over = {}) => ({ id: 'synthetic-com', source: 'synthetic test fixture', synthetic: true,
  rights: { private_validation: false, production_calibration: false, public_display: false },
  price_basis: 'completed_sale_gross', market_side: 'retail', segment: { extension: 'com' }, n: 500, period: '2025',
  sample: { provenance: 'synthetic' }, quantiles: Qs, ...over });
// A non-synthetic record shape used only to exercise rights rules; values are invented.
const REAL = (over = {}) => SYN({ id: 'rights-case', synthetic: false, source_url: 'https://example.org/report',
  sample: { provenance: 'published by the source', kind: 'published_aggregate' },
  rights: { private_validation: true, production_calibration: true, public_display: true }, ...over });
const base = (over = {}) => ({ identity: { suffix: 'com' }, lexicalStatus: 'compound', extensionClass: 'legacy_gtld', profileLevel: 'moderate', dimensions: [], ...over });
const T = { purpose: 'test' };

test('no anchor gives no figure and names what is needed', () => {
  const r = indicativeEstimate(base(), []);
  assert.equal(r.state, 'no_anchor'); assert.equal(r.central, undefined);
  assert.ok(r.remediation.length >= 2);
});

test('the profile picks a position inside the anchor; nothing is multiplied', () => {
  const [s, m, l] = ['strong', 'moderate', 'limited'].map(p => indicativeEstimate(base({ profileLevel: p }), [SYN()], T));
  assert.deepEqual([s.central, m.central, l.central], [8000, 3200, 700]);
  for (const r of [s, m, l]) { assert.ok(r.low >= 700 && r.high <= 21000); assert.ok(r.low <= r.central && r.central <= r.high); }
});

test('young high-potential vs old weak: context is reported, not applied', () => {
  const young = indicativeEstimate(base({ profileLevel: 'strong', context: { registrationAgeYears: 1, otherExtensionsRegistered: 0, otherExtensionsChecked: 20 } }), [SYN()], T);
  const old = indicativeEstimate(base({ profileLevel: 'limited', context: { registrationAgeYears: 28, otherExtensionsRegistered: 18, otherExtensionsChecked: 20 } }), [SYN()], T);
  assert.ok(young.central > old.central);
  const age = old.contextSignals.find(c => c.signal === 'Current registration age');
  assert.match(age.observation, /28 years/); assert.equal(age.applied, false);
  assert.equal(old.central, indicativeEstimate(base({ profileLevel: 'limited' }), [SYN()], T).central);
});

test('market sides are strict: a mixed source never produces a retail or wholesale figure', () => {
  const mixed = SYN({ id: 'mixed', market_side: 'mixed', n: 5000 });
  assert.equal(indicativeEstimate(base(), [mixed], { ...T, side: 'retail' }).state, 'no_anchor');
  assert.equal(indicativeEstimate(base(), [mixed], { ...T, side: 'wholesale' }).state, 'no_anchor');
  const m = indicativeEstimate(base(), [mixed], { ...T, side: 'mixed' });
  assert.equal(m.side, 'mixed'); assert.match(m.marketLabel, /does not separate/);
  assert.ok(m.assumptions.some(a => /not a wholesale or retail estimate/.test(a)));
});

test('a structurally closer mixed anchor does not beat a broader exact-side anchor (any segment level)', () => {
  const mixedExact = SYN({ id: 'mixed-com-compound', market_side: 'mixed', segment: { extension: 'com', name_types: ['compound'] } });
  const retailClass = SYN({ id: 'retail-class', segment: { extension_class: 'legacy_gtld' } });
  const r = indicativeEstimate(base(), [mixedExact, retailClass], { ...T, side: 'retail' });
  assert.equal(r.anchor.id, 'retail-class'); assert.equal(r.anchor.segment, 'extension class');
});

test('an anchor not eligible for the purpose cannot block a broader eligible one', () => {
  const pending = REAL({ id: 'pending-specific', rights: { private_validation: true, production_calibration: false, public_display: false }, segment: { extension: 'com', name_types: ['compound'] } });
  const cleared = REAL({ id: 'cleared-broad', segment: { extension_class: 'legacy_gtld' } });
  const rel = indicativeEstimate(base(), [pending, cleared], { purpose: 'release' });
  assert.equal(rel.anchor.id, 'cleared-broad');
  assert.ok(rel.setAside.some(x => x.id === 'pending-specific' && /calibration right/.test(x.problem)));
  assert.equal(indicativeEstimate(base(), [pending, cleared], { purpose: 'private_validation' }).anchor.id, 'pending-specific');
});

test('price basis must match: net is never used for a gross request, or the reverse', () => {
  const net = SYN({ id: 'net', price_basis: 'completed_sale_net' });
  assert.equal(indicativeEstimate(base(), [net], T).state, 'no_anchor');
  assert.equal(indicativeEstimate(base(), [net], { ...T, basis: 'completed_sale_net' }).anchor.id, 'net');
  const both = indicativeEstimate(base(), [net, SYN({ id: 'gross', n: 10 })], T);
  assert.equal(both.anchor.id, 'gross');
});

test('purpose-specific rights and synthetic data', () => {
  assert.match(eligibilityProblem(SYN(), { purpose: 'release', side: 'retail', basis: 'completed_sale_gross' }), /synthetic/);
  assert.match(eligibilityProblem(REAL(), { purpose: 'test', side: 'retail', basis: 'completed_sale_gross' }), /only synthetic/);
  assert.match(eligibilityProblem(REAL({ rights: { private_validation: true, production_calibration: true, public_display: false } }), { purpose: 'release', side: 'retail', basis: 'completed_sale_gross' }), /public-display/);
  assert.match(eligibilityProblem(REAL({ source_url: undefined }), { purpose: 'release', side: 'retail', basis: 'completed_sale_gross' }), /source URL/);
  assert.match(eligibilityProblem(REAL({ rights: { private_validation: false } }), { purpose: 'private_validation', side: 'retail', basis: 'completed_sale_gross' }), /private-validation/);
  assert.match(anchorProblem(SYN({ rights: undefined })), /rights missing/);
  // A public figure is computed only from a published aggregate statistic, never from a
  // distribution built from individual sales, whatever rights those sales carry.
  assert.match(eligibilityProblem(REAL({ sample: { provenance: 'built from approved transactions' } }), { purpose: 'release', side: 'retail', basis: 'completed_sale_gross' }), /published aggregate/);
});

test('a broader segment is used only with a wider range and is reported', () => {
  const exact = indicativeEstimate(base(), [SYN()], T);
  const broad = indicativeEstimate(base(), [SYN({ segment: { extension_class: 'legacy_gtld' } })], T);
  assert.equal(broad.anchor.segment, 'extension class');
  assert.ok(broad.low <= exact.low && broad.high >= exact.high);
  assert.equal(indicativeEstimate(base({ identity: { suffix: 'xyz' }, extensionClass: 'new_gtld' }), [SYN()], T).state, 'no_anchor');
});

test('figures are withheld unless the gate is open and the estimate was computed for release', () => {
  const open = { release_authorized: true, validation_status: 'ACCEPTED' };
  const testEst = indicativeEstimate(base(), [SYN()], T);
  const v1 = indicativeView(testEst, open);
  assert.equal(v1.state, 'withheld'); assert.equal(v1.central, undefined); assert.equal(v1.low, undefined);
  const rel = indicativeEstimate(base(), [REAL()], { purpose: 'release' });
  assert.equal(indicativeView(rel, { release_authorized: false, validation_status: 'ACCEPTED' }).central, undefined);
  assert.equal(indicativeView(rel, { release_authorized: true, validation_status: 'NOT_STARTED' }).central, undefined);
  assert.equal(indicativeView(rel, open).central, 3200);
});

test('anchors with a median only, non-finite values, a non-sale basis or no provenance are set aside with a reason', () => {
  assert.match(anchorProblem(SYN({ quantiles: { p50: 3000 } })), /only a median/);
  assert.match(anchorProblem(SYN({ quantiles: { ...Qs, p90: Infinity } })), /finite/);
  assert.match(anchorProblem(SYN({ quantiles: { ...Qs, p10: NaN } })), /finite/);
  assert.match(anchorProblem(SYN({ price_basis: 'asking_price' })), /not a completed sale/);
  assert.match(anchorProblem(SYN({ sample: undefined })), /provenance/);
  assert.match(anchorProblem(SYN({ n: 0 })), /sample size/);
  const r = indicativeEstimate(base(), [SYN({ id: 'median-report', quantiles: { p50: 3000 } })], T);
  assert.equal(r.state, 'no_anchor'); assert.deepEqual(r.setAside.map(x => x.id), ['median-report']);
});

test('rounding is to two significant figures; unknown purpose or side is refused', () => {
  assert.deepEqual([roundSig(24409), roundSig(595), roundSig(1234567)], [24000, 600, 1200000]);
  assert.throws(() => indicativeEstimate(base(), [], { purpose: 'public' }));
  assert.throws(() => indicativeEstimate(base(), [], { side: 'any' }));
  assert.equal(selectAnchor([SYN({ quantiles: { ...Qs, p25: 100 } })], { extension: 'com', extensionClass: 'legacy_gtld', nameType: 'compound', side: 'retail', purpose: 'test' }), null);
});

test('production config ships no anchors, no synthetic data and a closed gate', () => {
  const cfg = JSON.parse(readFileSync(new URL('../../data/dive/calibration.json', import.meta.url))).indicative;
  assert.equal(cfg.release_authorized, false);
  assert.ok(cfg.anchors.every(a => !a.synthetic && a.rights?.production_calibration === true && a.rights?.public_display === true));
});

test('a reported-basis estimate is labelled as a reported transaction amount, separately from scenario labels', () => {
  const rep = SYN({ id: 'reported', market_side: 'mixed', price_basis: 'completed_sale_reported' });
  const r = indicativeEstimate(base(), [rep], { ...T, side: 'mixed', basis: 'completed_sale_reported' });
  assert.equal(r.state, 'indicative');
  assert.match(r.marketLabel, /^reported transaction amount reference/);
  assert.ok(r.assumptions.some(a => /gross or net not stated/.test(a)));
  assert.equal(indicativeEstimate(base(), [rep], { ...T, side: 'mixed' }).state, 'no_anchor', 'a gross request never uses a reported-basis anchor');
});

test('similar sales are shown with a match reason and never set the figure; segments are reported and never called specific', () => {
  const comp = (i, over = {}) => ({ domain: `name${i}.com`, extension: 'com', name_type: 'compound', profile_level: 'moderate', price_usd: 1000 * (i + 1),
    event_date: '2024', market_side: 'retail', price_basis: 'completed_sale_gross', synthetic: true, rights: {}, ...over });
  const target = base({ domain: 'target.com' });
  const without = indicativeEstimate(target, [SYN()], T);
  // Property: adding, removing or changing individual sales changes no figure (owner directive).
  for (const cs of [[0, 1, 2, 3, 4].map(i => comp(i)), [0, 1, 2, 3, 4].map(i => comp(i, { price_usd: 9e6 })), [comp(0)]]) {
    const r = indicativeEstimate({ ...target, comparables: cs }, [SYN()], T);
    assert.deepEqual([r.central, r.low, r.high, r.evidenceLevel.step], [without.central, without.low, without.high, without.evidenceLevel.step]);
  }
  const shown = indicativeEstimate({ ...target, comparables: [0, 1, 2, 3, 4].map(i => comp(i)) }, [SYN()], T).similarSales;
  assert.equal(shown.length, 5);
  assert.match(shown[0].match, /same extension \(\.com\); same kind of name \(phrase\)/);
  // Other extensions and ineligible records are not shown as similar sales.
  assert.equal(indicativeEstimate({ ...target, comparables: [0, 1].map(i => comp(i, { extension: 'net', domain: `n${i}.net` })) }, [SYN()], T).similarSales, undefined);
  assert.equal(indicativeEstimate({ ...target, comparables: [comp(0, { synthetic: false })] }, [SYN()], T).similarSales, undefined);
  // With no anchor or model basis, similar sales still produce no figure.
  const none = indicativeEstimate({ ...target, comparables: [0, 1, 2, 3, 4].map(i => comp(i)) }, [], T);
  assert.equal(none.state, 'no_anchor'); assert.equal(none.central, undefined);
  // Segment references are labelled as generic, never as specific to the name.
  assert.equal(without.evidenceLevel.specific, false);
  assert.ok(without.assumptions.some(x => /not a valuation specific to this name/.test(x)));
  const market = SYN({ id: 'market', segment: { market: true } });
  const other = base({ identity: { suffix: 'xyz' }, extensionClass: 'new_gtld' });
  assert.equal(indicativeEstimate(other, [market], T).evidenceLevel.scope, 'whole-market reference');
  assert.equal(indicativeEstimate(other, [SYN()], T).state, 'no_anchor', 'a .com anchor is never carried to another extension');
});

test('a withheld view keeps no similar-sale price unless that sale is cleared for public display', () => {
  const comp = i => ({ domain: `c${i}.com`, extension: 'com', name_type: 'compound', profile_level: 'moderate', price_usd: 900 + i,
    market_side: 'retail', price_basis: 'completed_sale_gross', synthetic: true, rights: {} });
  const est = indicativeEstimate({ ...base({ domain: 'target.com' }), comparables: [0, 1, 2, 3, 4].map(comp) }, [SYN()], T);
  assert.equal(est.similarSales.length, 5);
  const view = indicativeView(est, { release_authorized: false, validation_status: 'NOT_STARTED' });
  assert.equal(view.state, 'withheld'); assert.equal(view.similarSales, undefined); assert.equal(view.central, undefined);
  assert.ok(!JSON.stringify(view).includes('900'));
});

test('range width comes from the evidence spread, not from the fallback step', () => {
  const exact = indicativeEstimate(base(), [SYN({ segment: { extension: 'com', name_types: ['compound'] } })], T);
  const broad = indicativeEstimate(base(), [SYN({ segment: { extension_class: 'legacy_gtld' } })], T);
  assert.notEqual(exact.evidenceLevel.step, broad.evidenceLevel.step);
  assert.deepEqual([exact.low, exact.high], [broad.low, broad.high]);
  assert.deepEqual([exact.low, exact.high], [700, 21000]);
  assert.equal(exact.uncertainty.basisSales, 500); assert.equal(exact.uncertainty.spreadFactor, 30);
  assert.match(exact.uncertainty.statement, /has not been measured/);
});

test('distant sales are not presented as similar sales', () => {
  const far = i => ({ domain: `averyveryverylongname${i}.com`, extension: 'com', name_type: 'acronym', profile_level: 'limited', price_usd: 100 + i,
    market_side: 'retail', price_basis: 'completed_sale_gross', synthetic: true, rights: {} });
  const r = indicativeEstimate({ ...base({ domain: 'target.com' }), comparables: [0, 1, 2, 3, 4, 5].map(far) }, [SYN()], T);
  assert.equal(r.similarSales, undefined); assert.equal(r.evidenceLevel.specific, false);
});

const MODEL = (over = {}) => ({ id: 'synthetic-model', source: 'synthetic published statistic', period: '2025', synthetic: true,
  median_usd: 2000, dispersion: { p10_ratio: 0.2, p90_ratio: 6, source: 'synthetic spread' }, price_basis: 'completed_sale_gross',
  market_side: 'retail', scope: { market: true }, rights: {}, ...over });

test('model-based fallback: only without any eligible sales or distribution, labelled, assumptions and sensitivity stated', () => {
  const m = indicativeEstimate({ ...base({ domain: 'target.com' }), modelBases: [MODEL()] }, [], T);
  assert.equal(m.state, 'indicative'); assert.equal(m.evidenceLevel.step, 'model'); assert.equal(m.evidenceLevel.specific, false);
  assert.match(m.marketLabel, /^model-based indicative estimate/); assert.match(m.marketLabel, /not checked against market transactions/);
  assert.equal(m.low, 400); assert.equal(m.high, 12000);
  assert.ok(m.low <= m.central && m.central <= m.high);
  assert.ok(m.sensitivity.oneLevelLower < m.central && m.central < m.sensitivity.oneLevelHigher);
  assert.ok(m.assumptions.some(a => /log-normal/.test(a)));
  // Any eligible distribution takes precedence over the model.
  assert.notEqual(indicativeEstimate({ ...base({ domain: 'target.com' }), modelBases: [MODEL()] }, [SYN()], T).evidenceLevel.step, 'model');
  // The most specific model scope wins; incomplete bases are refused, never filled in.
  const ext = indicativeEstimate({ ...base({ domain: 'target.com' }), modelBases: [MODEL(), MODEL({ id: 'com', scope: { extension: 'com' }, median_usd: 5000 })] }, [], T);
  assert.equal(ext.anchor.id, 'com');
  for (const bad of [MODEL({ median_usd: 0 }), MODEL({ dispersion: { p10_ratio: 0.2, p90_ratio: 6 } }), MODEL({ scope: {} }), MODEL({ synthetic: false })]) {
    const r = indicativeEstimate({ ...base({ domain: 'target.com' }), modelBases: [bad] }, [], T);
    assert.equal(r.state, 'no_anchor'); assert.match(r.blocker, /open product gap/);
  }
});

test('exact-domain sales are shown apart from the estimate; other extensions are labelled as different assets; divergence is explained', () => {
  const sale = (domain, amount, date, over = {}) => ({ domain, amount, currency: 'USD', date, source: 'synthetic', market_side: 'retail', price_basis: 'completed_sale_gross', synthetic: true, rights: {}, ...over });
  const est = indicativeEstimate({ ...base({ domain: 'target.com' }), sales: [sale('target.com', 400, '2012-05-01'), sale('target.com', 900, '2019-01-01'), sale('target.net', 50, '2020'), sale('other.com', 7, '2021')] }, [SYN()], T);
  assert.deepEqual(est.saleHistory.exactDomain.map(x => x.amount), [900, 400]);
  assert.deepEqual(est.saleHistory.sameLabelOtherExtensions.map(x => x.domain), ['target.net']);
  assert.match(est.saleHistory.note, /different asset/);
  assert.equal(est.central, 3200, 'the estimate is not set equal to the past sale');
  assert.match(est.divergence, /900 USD in 2019/); assert.match(est.divergence, /about 4 times higher/);
  // Ineligible sale records are not shown.
  assert.equal(indicativeEstimate({ ...base({ domain: 'target.com' }), sales: [sale('target.com', 400, '2012', { synthetic: false })] }, [SYN()], T).saleHistory.exactDomain.length, 0);
});

test('past sales match on the full canonical name with its extension, never on the label alone', () => {
  for (const [input, canon] of [['Target.COM.', 'target.com'], ['https://www.target.com/page', 'target.com'], ['www.com', 'www.com'],
    ['münchen.de', 'xn--mnchen-3ya.de'], ['XN--MNCHEN-3YA.de', 'xn--mnchen-3ya.de'], ['target', null], ['', null], [null, null]]) {
    assert.equal(canonicalDomain(input), canon, String(input));
  }
  const sale = (domain, amount, date) => ({ domain, amount, currency: 'USD', date, source: 'synthetic', market_side: 'retail', price_basis: 'completed_sale_gross', synthetic: true, rights: {} });
  const opts = { purpose: 'test', side: 'retail', basis: 'completed_sale_gross' };
  const sales = [sale('TARGET.com.', 400, '2012-05-01'), sale('www.target.com', 900, '2019-01-01'), sale('target.com.au', 70, '2015'),
    sale('target.net', 50, '2020'), sale('targets.com', 5, '2021'), sale('mytarget.com', 6, '2021'), sale('münchen.de', 30, '2018')];
  const h = saleHistory(sales, { domain: 'target.com', ...opts });
  assert.deepEqual(h.exactDomain.map(x => x.amount), [900, 400], 'spelling variants of the same full name match');
  assert.deepEqual(h.exactDomain.map(x => x.domain), ['www.target.com', 'TARGET.com.'], 'each sale is shown as reported');
  assert.deepEqual(h.sameLabelOtherExtensions.map(x => x.domain).sort(), ['target.com.au', 'target.net']);
  // A repeat-sale sequence is kept newest first, with no trend inferred.
  assert.equal(h.repeatSales, true);
  assert.match(h.note, /no trend is inferred/);
  assert.ok(!/increase|decrease|apprecia|grew|fell/i.test(h.note));
  // Another extension's sale is never an exact match, and an IDN matches in either form.
  assert.deepEqual(saleHistory(sales, { domain: 'target.com.au', ...opts }).exactDomain.map(x => x.amount), [70]);
  assert.deepEqual(saleHistory(sales, { domain: 'xn--mnchen-3ya.de', ...opts }).exactDomain.map(x => x.amount), [30]);
  const one = saleHistory(sales, { domain: 'targets.com', ...opts });
  assert.equal(one.repeatSales, false); assert.doesNotMatch(one.note, /several reported sales/);
  assert.deepEqual(saleHistory(sales, { domain: 'target', ...opts }).exactDomain, []);
});

test('a withheld view keeps no price: figure, comparables, sale history, divergence and model basis are removed', () => {
  const sale = { domain: 'target.com', amount: 8765, currency: 'USD', date: '2019', market_side: 'retail', price_basis: 'completed_sale_gross', synthetic: true, rights: {} };
  for (const est of [indicativeEstimate({ ...base({ domain: 'target.com' }), modelBases: [MODEL({ median_usd: 4321 })], sales: [sale] }, [], T),
                     indicativeEstimate({ ...base({ domain: 'target.com' }), sales: [sale] }, [], T)]) {
    const view = indicativeView(est, { release_authorized: false, validation_status: 'NOT_STARTED' });
    const text = JSON.stringify(view);
    assert.ok(!text.includes('8765') && !text.includes('4321'), text.slice(0, 200));
  }
});
