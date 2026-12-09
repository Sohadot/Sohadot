import test from 'node:test';
import assert from 'node:assert/strict';
import { engine, readJson, data, NOW } from './helpers.mjs';
import { validatePackage, normalizePackage, toUsd, primaryCategory } from '../../js/dive/evidence.js';
import { findComparables, profileDomain } from '../../js/dive/comparables.js';
import { createEngine } from '../../js/dive/engine.js';
import { fetchJson } from './helpers.mjs';

const rec = (o = {}) => ({ tx_id: 'TST-TX-000001', domain: 'paint.com', sale_price: 10000, currency: 'USD', price_precision: 'exact', sale_date: '2020-01', marketplace: 'test', venue_class: 'marketplace', market_side: 'retail', source_reference: { title: 't', url: 'https://example.org/x' }, transaction_scope: 'domain_only', evidence_status: 'VERIFIED', license_basis: 'licensed', calibration_eligible: true, display_eligible: true, amount_basis: 'gross_venue_display', date_kind: 'closing_date', evidence_class: 'closed_spot_domain_only', ...o });
const pkg = (records, extra = {}) => ({ schema: 'approved-comps.v1', package_id: 't', export_version: '1', synthetic: true, purpose: 'test', fx: { method: 'annual average', source: 'test table', rates: { EUR: { 2020: 1.1 } } }, records, ...extra });

test('production mode rejects synthetic packages; contract errors are explicit', () => {
  assert.ok(validatePackage(pkg([rec()]), { mode: 'production' }).some(e => /synthetic/.test(e)));
  assert.deepEqual(validatePackage(pkg([rec()]), { mode: 'test' }), []);
  const bad = validatePackage(pkg([rec({ tx_id: 'x', currency: 'usd', sale_date: '20-1-1', evidence_status: 'REPORTED' })]), { mode: 'test' });
  assert.ok(bad.some(e => /tx_id/.test(e)) && bad.some(e => /ISO 4217/.test(e)) && bad.some(e => /sale_date/.test(e)) && bad.some(e => /calibration_eligible requires/.test(e)));
  assert.ok(validatePackage(pkg([rec({ source_reference: { url: 'https://docs.google.com/x' } })]), { mode: 'test' }).some(e => /private document/.test(e)));
});

test('duplicates, resales, conflicts and corrections are detected; currencies normalised traceably', () => {
  const n = normalizePackage(pkg([
    rec({ tx_id: 'TST-TX-000001', sale_date: '2015-01' }),
    rec({ tx_id: 'TST-TX-000002', sale_date: '2015-02' }),
    rec({ tx_id: 'TST-TX-000003', sale_date: '2020-06', sale_price: 50000 }),
    rec({ tx_id: 'TST-TX-000004', sale_date: '2020-07', sale_price: 70000 }),
    rec({ tx_id: 'TST-TX-000005', domain: 'lawn.com', sale_date: '2020-03', currency: 'EUR', sale_price: 1000 }),
    rec({ tx_id: 'TST-TX-000006', domain: 'lawn.net', sale_date: '2021-03', correction_of: 'TST-TX-000005' }),
  ]));
  const by = Object.fromEntries(n.records.map(r => [r.tx_id, r]));
  assert.ok(by['TST-TX-000002'].flags.includes('duplicate of TST-TX-000001'));
  assert.ok(by['TST-TX-000003'].flags.some(f => /resale/.test(f)));
  assert.ok(by['TST-TX-000003'].flags.some(f => /conflicts/.test(f)) && !by['TST-TX-000003'].usable_for_calibration);
  assert.equal(by['TST-TX-000005'].price_usd, 1100);
  assert.match(by['TST-TX-000005'].fx_method, /EUR→USD at 1.1/);
  assert.ok(by['TST-TX-000005'].flags.some(f => /superseded/.test(f)));
  assert.equal(toUsd(rec({ currency: 'JPY' }), {}).usd, null);
});

test('the transitional reference package is valid, public-only and never calibration-eligible', () => {
  const p = readJson('data/dive/evidence/approved-comps.v1.json');
  assert.deepEqual(validatePackage(p, { mode: 'production' }), []);
  assert.equal(p.synthetic, false);
  assert.ok(p.records.every(r => r.calibration_eligible === false));
  assert.ok(!JSON.stringify(p).match(/drive\.google|docs\.google/));
});

test('unrelated sales are never shown: no class-only or price-driven selection', async () => {
  const e = await engine();
  for (const name of ['paint.com', 'lawn.com', 'enzyme.com', 'sapphire.com', 'flawless.com', 'zuno.com']) {
    const r = await e.analyze(name, { now: NOW });
    const shown = [...r.comparables.direct, ...r.comparables.strong, ...r.comparables.context].map(c => c.domain);
    assert.ok(!shown.some(d => ['voice.com', 'beer.com', 'whisky.com', '360.com', 'we.com'].includes(d)), `${name}: ${shown}`);
  }
  const travel = await e.analyze('travelnook.com', { now: NOW });
  assert.deepEqual(travel.comparables.context.map(c => c.domain), ['hotels.com']);
  assert.equal(travel.comparables.state, 'context_only');
});

test('cross-extension sales are context only and never transfer a price', async () => {
  const e = await engine();
  const r = await e.analyze('voice.net', { now: NOW });
  assert.equal(r.comparables.direct.length + r.comparables.strong.length, 0);
  assert.equal(r.comparables.context[0].domain, 'voice.com');
  assert.ok(r.comparables.context[0].reasons.some(x => /no cross-extension price transfer/.test(x)));
  assert.equal(r.valuation.dimensions.find(x => x.id === 'retail').state, 'evidence_insufficient');
});

test('ranking is invariant to prices (no price tie-breaker)', async () => {
  const base = [rec({ tx_id: 'TST-TX-000011', domain: 'solarhub.com' }), rec({ tx_id: 'TST-TX-000012', domain: 'solarbase.com' }), rec({ tx_id: 'TST-TX-000013', domain: 'solarline.com' })];
  const order = async prices => {
    const e = await createEngine(fetchJson, { evidenceOverride: pkg(base.map((r, i) => ({ ...r, sale_price: prices[i] }))), evidenceMode: 'test' });
    const c = await findComparables(await profileDomain('solarworks.com', e.data, e.lexicon), e.evidence, e.data, e.lexicon, { now: NOW });
    return [...c.direct, ...c.strong, ...c.context].map(x => x.domain);
  };
  assert.deepEqual(await order([1000, 50000, 9000000]), await order([9000000, 1000, 50000]));
});

test('non-domain-only and non-displayable evidence is excluded', async () => {
  const e = await createEngine(fetchJson, { evidenceOverride: pkg([rec({ domain: 'paints.com', transaction_scope: 'bundle' }), rec({ tx_id: 'TST-TX-000002', domain: 'paintshop.com', evidence_status: 'UNVERIFIED', calibration_eligible: false })]), evidenceMode: 'test' });
  const r = await e.analyze('paint.com', { now: NOW });
  assert.equal(r.comparables.direct.length + r.comparables.strong.length + r.comparables.context.length, 0);
  assert.equal(r.comparables.excludedCount, 2);
});

test('observation metadata (contract 1.1): negative controls are rejected or blocked, never silently priced', () => {
  const errs = (o, extra) => validatePackage(pkg([rec(o)], extra), { mode: 'test' });
  // A bid, a bundle allocation or an aggregate is not a sale price.
  assert.ok(errs({ price_derivation: 'bid' }).some(e => /not a sale price/.test(e)));
  assert.ok(errs({ price_derivation: 'allocated_from_bundle' }).some(e => /not a sale price/.test(e)));
  assert.ok(errs({ aggregate: true }).some(e => /aggregate statistics/.test(e)));
  // A publication or agreement date never becomes a sale date; upper bounds stay bounds.
  assert.ok(errs({ date_kind: 'publication_date' }).some(e => /sale_date must stay null/.test(e)));
  assert.deepEqual(errs({ date_kind: 'publication_date', sale_date: null, reported_date: '2020-03', calibration_eligible: false }), []);
  assert.ok(errs({ sale_date_precision: 'upper_bound', sale_date_upper_bound: '2020' }).some(e => /upper-bound/.test(e)));
  assert.ok(errs({ sale_date_precision: 'day' }).some(e => /precision does not match/.test(e)));
  // Decimal amounts must agree with the numeric price; IDN identity must round-trip.
  assert.ok(errs({ amount_decimal: '10000.50' }).some(e => /disagree/.test(e)));
  assert.deepEqual(errs({ amount_decimal: '10000' }), []);
  assert.deepEqual(errs({ domain: 'xn--mnchen-3ya.de', domain_unicode: 'münchen.de' }), []);
  assert.ok(errs({ domain: 'xn--mnchen-3ya.de', domain_unicode: 'munchen.de' }).some(e => /round-trip/.test(e)));
  // Spreadsheet formula injection and count mismatches are rejected.
  assert.ok(errs({ marketplace: '=HYPERLINK("x")' }).some(e => /formula/.test(e)));
  assert.ok(errs({}, { record_count: 2 }).some(e => /record_count/.test(e)));
  // Calibration needs a closing date, a buyer-price basis and a completed-sale class.
  assert.ok(errs({ amount_basis: undefined }).some(e => /requires amount_basis/.test(e)));
  assert.ok(errs({ amount_basis: 'net_cash_proceeds' }).some(e => /buyer-price amount basis/.test(e)));
  assert.ok(errs({ evidence_class: 'lease_to_own' }).some(e => /completed domain-only sale/.test(e)));
});

test('observation metadata: non-sale classes are not displayed as sales; GBP needs a sourced rate', () => {
  const n = normalizePackage(pkg([
    rec({ tx_id: 'TST-TX-000010', evidence_class: 'offer_or_bid', calibration_eligible: false }),
    rec({ tx_id: 'TST-TX-000011', domain: 'lawn.com', evidence_class: 'registry_first_sale', calibration_eligible: false }),
    rec({ tx_id: 'TST-TX-000012', domain: 'pond.com', currency: 'GBP', calibration_eligible: false }),
  ], { fx: { rates: { GBP: { 2020: 1.28 } } } }));
  const by = Object.fromEntries(n.records.map(r => [r.tx_id, r]));
  assert.equal(by['TST-TX-000010'].usable_for_display, false);
  assert.equal(by['TST-TX-000011'].usable_for_calibration, false);
  assert.ok(by['TST-TX-000011'].blockers.some(b => /registry first sale/.test(b)));
  assert.equal(by['TST-TX-000012'].price_usd, null);
  assert.match(by['TST-TX-000012'].fx_method, /no stated source/);
});

test('observation metadata: republication is a duplicate; gross price and net proceeds are one sale, not a conflict', () => {
  const n = normalizePackage(pkg([
    rec({ tx_id: 'TST-TX-000020', marketplace: 'venue a', sale_date: '2020-01' }),
    rec({ tx_id: 'TST-TX-000021', marketplace: 'news site', sale_date: '2020-02' }),
    rec({ tx_id: 'TST-TX-000022', domain: 'lawn.com', sale_date: '2020-01' }),
    rec({ tx_id: 'TST-TX-000023', domain: 'lawn.com', sale_date: '2020-01', sale_price: 9000, amount_basis: 'net_cash_proceeds', calibration_eligible: false }),
  ]));
  const by = Object.fromEntries(n.records.map(r => [r.tx_id, r]));
  assert.ok(by['TST-TX-000021'].flags.includes('duplicate of TST-TX-000020'));
  // Both observations are preserved and linked; neither is marked as conflicting.
  assert.ok(by['TST-TX-000022'].flags.some(f => /same sale as TST-TX-000023/.test(f)));
  assert.ok(by['TST-TX-000023'].flags.some(f => /same sale as TST-TX-000022/.test(f)));
  assert.ok(![...by['TST-TX-000022'].flags, ...by['TST-TX-000023'].flags].some(f => /conflict/.test(f)));
  // The gross observation keeps its permissions; the net one is linked and never counted twice.
  assert.equal(by['TST-TX-000022'].usable_for_calibration, true);
  assert.equal(by['TST-TX-000022'].usable_for_description, true);
  assert.equal(by['TST-TX-000023'].secondary_observation, true);
  assert.equal(by['TST-TX-000023'].usable_for_calibration, false);
  assert.equal(by['TST-TX-000023'].usable_for_description, false);
});

test('contract 1.2: evidence quality, transaction type, permissions and classification are independent axes', () => {
  const errs = (o) => validatePackage(pkg([rec(o)]), { mode: 'test' });
  // Party corroboration is not independent corroboration.
  assert.ok(errs({ evidence_quality: 'independently_corroborated', lineage: 'seller post', evidence_tags: ['party_corroborated'] }).some(e => /different corroborating lineage/.test(e)));
  assert.ok(errs({ evidence_quality: 'independently_corroborated', lineage: 'a', corroborating_lineages: ['a'] }).some(e => /different corroborating lineage/.test(e)));
  assert.deepEqual(errs({ evidence_quality: 'independently_corroborated', lineage: 'venue', corroborating_lineages: ['filing'] }), []);
  // A party report can be displayed with a citation right but never calibrates.
  assert.ok(errs({ evidence_quality: 'credibly_reported', evidence_tags: ['party_reported'] }).some(e => /primary-source or independently corroborated/.test(e)));
  assert.deepEqual(errs({ evidence_quality: 'credibly_reported', evidence_tags: ['party_reported'], calibration_eligible: false }), []);
  // Transaction type rules.
  assert.ok(errs({ transaction_type: 'ask_bid_or_pending', calibration_eligible: false }).some(e => /no sale price/.test(e)));
  assert.ok(errs({ transaction_type: 'lease_to_own', evidence_class: 'lease_to_own', calibration_eligible: false }).some(e => /lease-to-own total/.test(e)));
  assert.ok(errs({ transaction_type: 'bundle_or_business', calibration_eligible: false }).some(e => /contradicts/.test(e)));
  assert.ok(errs({ transaction_type: 'registry_premium_trustee_or_dispute' }).some(e => /settled domain-only/.test(e)));
  // Five independent permissions; each gate checks its own.
  const all = { fact_recording: true, descriptive_analysis: true, automated_ingestion: false, calibration: false, public_display: true };
  assert.ok(errs({ permissions: { ...all } }).some(e => /calibration permission/.test(e)));
  assert.deepEqual(errs({ permissions: { ...all }, calibration_eligible: false }), []);
  assert.ok(errs({ permissions: { public_display: true } }).some(e => /permissions must state/.test(e)));
  assert.ok(errs({ permissions: { ...all, public_display: false }, calibration_eligible: false }).some(e => /public_display permission/.test(e)));
  assert.ok(errs({ classification: { buyer_country: 'x' } }).some(e => /classification axes/.test(e)));
  const n = normalizePackage(pkg([rec({ calibration_eligible: false, permissions: { ...all, descriptive_analysis: false } })]));
  assert.equal(n.records[0].usable_for_display, true);
  assert.equal(n.records[0].usable_for_description, false);
});

test('contract 1.2: one primary category is derived at read time without changing the stored axes', () => {
  const cat = (domain, lexical, extra = {}) => primaryCategory({ domain, classification: { lexical }, ...extra });
  assert.equal(cat('xn--mnchen-3ya.de', 'single dictionary word', { domain_unicode: 'münchen.de' }), 'idn');
  assert.equal(cat('4567.com', 'numeric'), 'numeric');
  assert.equal(cat('ibm.com', 'acronym'), 'acronym');
  assert.equal(cat('enzyme.com', 'scientific term'), 'scientific');
  assert.equal(cat('paint.com', 'single dictionary word'), 'dictionary_word');
  assert.equal(cat('solarhub.com', 'compound'), 'compound');
  assert.equal(cat('zuno.com', 'brandable'), 'brandable');
  assert.equal(cat('zuno.com', ''), 'unclassified');
  const r = rec({ calibration_eligible: false, classification: { lexical: 'single dictionary word', industry: 'possible: arts', industry_basis: 'possible' } });
  const n = normalizePackage(pkg([r])).records[0];
  assert.equal(n.primary_category, 'dictionary_word');
  assert.deepEqual(n.classification, r.classification);
});

test('time: no fixed recency cut-off; equally relevant sales are spread across sale years', async () => {
  const { spreadByPeriod, periodCoverage, relevance } = await import('../../js/dive/comparables.js');
  const e = await engine();
  const q = await profileDomain('paint.com', e.data, e.lexicon);
  const c = await profileDomain('paints.com', e.data, e.lexicon);
  for (const sale_date of ['2001-01', '2026-01']) {
    const r = relevance(q, c, { ...rec({ sale_date }), year: Number(sale_date.slice(0, 4)), flags: [], usable_for_display: true }, { now: NOW });
    assert.ok(!r.features.includes('recent'));
  }
  const it = (domain, year, n = 2) => ({ tx_id: `T-${domain}-${year}`, domain, year, sale_date: year ? `${year}-01` : null, features: Array(n).fill('f') });
  const out = spreadByPeriod([it('a', 2024), it('b', 2024), it('c', 2024), it('d', 2005), it('e', 2015), it('f', null), it('g', 1999, 3)]);
  assert.deepEqual(out.map(x => x.domain), ['g', 'd', 'e', 'a', 'f', 'b', 'c']);
  assert.deepEqual(periodCoverage(out), { earliest: 1999, latest: 2024, distinctYears: 4, undated: 1 });
});

test('time: repeat sales are reported in nominal USD without trends, rates or adjustment', async () => {
  const { analyzeMarket } = await import('../../js/dive/market.js');
  const n = normalizePackage(pkg([
    rec({ tx_id: 'TST-TX-000001', sale_date: '2012-05', sale_price: 10000 }),
    rec({ tx_id: 'TST-TX-000002', sale_date: '2019-05', sale_price: 50000, market_side: 'wholesale' }),
    rec({ tx_id: 'TST-TX-000003', sale_date: '2019-06', sale_price: 50000 }),
    rec({ tx_id: 'TST-TX-000004', sale_date: '2025-02', sale_price: 50000 }),
    rec({ tx_id: 'TST-TX-000005', domain: 'lawn.com', sale_date: '2018-01' }),
  ]));
  const before = n.records.map(r => [r.tx_id, r.sale_price, r.price_usd]);
  const m = analyzeMarket(n);
  assert.deepEqual(n.records.map(r => [r.tx_id, r.sale_price, r.price_usd]), before, 'recorded prices are never changed');
  const rs = m.repeatSales.domains;
  assert.equal(rs.length, 1);
  assert.equal(rs[0].domain, 'paint.com');
  assert.equal(rs[0].sales, 3, 'the republication within two months is a duplicate and is not a sale');
  assert.deepEqual(rs[0].steps.map(s => [s.direction, s.years, s.nominalRatio]), [['higher', 7, 5], ['unchanged', 6, 1]]);
  assert.deepEqual(rs[0].steps[0].comparability, ['different market sides']);
  assert.ok(rs[0].steps.every(s => !('annualRate' in s) && !('trend' in s)));
  assert.match(m.repeatSales.note, /not adjusted for inflation/);
  assert.deepEqual([m.periodCoverage.earliest, m.periodCoverage.latest, m.periodCoverage.distinctYears], [2012, 2025, 4]);
  assert.match(m.periodCoverage.note, /No trend is inferred/);
  assert.equal(analyzeMarket(normalizePackage(pkg([rec()]))).repeatSales.domains.length, 0);
});
