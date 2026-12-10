import test from 'node:test';
import assert from 'node:assert/strict';
import { engine, readJson, data, NOW } from './helpers.mjs';
import { validatePackage, normalizePackage, toUsd, primaryCategory } from '../../js/dive/evidence.js';
import { findComparables, profileDomain } from '../../js/dive/comparables.js';
import { createEngine } from '../../js/dive/engine.js';
import { fetchJson } from './helpers.mjs';
import fs from 'node:fs';
import { privateAvailable, resolveData } from '../../scripts/private_evidence.mjs';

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

// The transitional reference package is private sales evidence and is not in the repository.
// Its data checks run only where a private copy is configured (scripts/private_evidence.mjs).
const PACKAGE = 'data/dive/evidence/approved-comps.v1.json';
test('the transitional reference package is valid, public-only and never calibration-eligible (private copy)', { skip: privateAvailable(PACKAGE) ? false : 'private evidence not configured' }, () => {
  const p = JSON.parse(fs.readFileSync(resolveData(PACKAGE), 'utf8'));
  assert.deepEqual(validatePackage(p, { mode: 'production' }), []);
  assert.equal(p.synthetic, false);
  assert.ok(p.records.every(r => r.calibration_eligible === false));
  assert.ok(!JSON.stringify(p).match(/drive\.google|docs\.google/));
});

// SYNTHETIC display-only records: real-looking names, invented prices, labelled synthetic. They
// exercise relevance selection without real sale records. The names are neutral examples chosen
// so that they do not mirror the private comparable package.
const DISPLAY_ONLY = { evidence_status: 'REPORTED', license_basis: 'public_fact_citation', calibration_eligible: false, display_eligible: true, venue_class: 'broker', market_side: 'unknown' };
const contextPkg = () => pkg(['lantern.com', 'cider.com', 'brandy.com', '720.com', 'us.com', 'resorts.com', 'talk.com', 'company.com']
  .map((domain, i) => rec({ ...DISPLAY_ONLY, tx_id: `SYN-TX-${String(900 + i).padStart(6, '0')}`, domain, sale_price: 100000 * (i + 1), sale_date: `${2005 + i}-01` })));
const contextEngine = () => createEngine(fetchJson, { evidenceOverride: contextPkg(), evidenceMode: 'test' });

test('unrelated sales are never shown: no class-only or price-driven selection', async () => {
  const e = await contextEngine();
  for (const name of ['paint.com', 'lawn.com', 'enzyme.com', 'sapphire.com', 'flawless.com', 'zuno.com']) {
    const r = await e.analyze(name, { now: NOW });
    const shown = [...r.comparables.direct, ...r.comparables.strong, ...r.comparables.context].map(c => c.domain);
    assert.ok(!shown.some(d => ['lantern.com', 'cider.com', 'brandy.com', '720.com', 'us.com'].includes(d)), `${name}: ${shown}`);
  }
  const travel = await e.analyze('travelnook.com', { now: NOW });
  assert.deepEqual(travel.comparables.context.map(c => c.domain), ['resorts.com']);
  assert.equal(travel.comparables.state, 'context_only');
});

test('cross-extension sales are context only and never transfer a price', async () => {
  const e = await contextEngine();
  const r = await e.analyze('lantern.net', { now: NOW });
  assert.equal(r.comparables.direct.length + r.comparables.strong.length, 0);
  assert.equal(r.comparables.context[0].domain, 'lantern.com');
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
  const n = normalizePackage(pkg([rec({ calibration_eligible: false, permissions: { ...all, automated_ingestion: true, descriptive_analysis: false } })]));
  assert.equal(n.records[0].usable_for_display, true);
  assert.equal(n.records[0].usable_for_description, false);
  // Revision 1.3: the public engine needs the automated-ingestion permission for any use.
  const noIngest = normalizePackage(pkg([rec({ calibration_eligible: false, permissions: { ...all } })])).records[0];
  assert.deepEqual([noIngest.usable_for_display, noIngest.usable_for_description, noIngest.usable_for_sale_history, noIngest.usable_for_calibration], [false, false, false, false]);
  assert.ok(noIngest.blockers.includes('no automated ingestion permission'));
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

test('time: no fixed recency cut-off; a display limit favours neither older nor newer sales', async () => {
  const { spreadByPeriod, periodCoverage, relevance, balancedOrder } = await import('../../js/dive/comparables.js');
  const e = await engine();
  const q = await profileDomain('paint.com', e.data, e.lexicon);
  const c = await profileDomain('paints.com', e.data, e.lexicon);
  for (const sale_date of ['2001-01', '2026-01']) {
    const r = relevance(q, c, { ...rec({ sale_date }), year: Number(sale_date.slice(0, 4)), flags: [], usable_for_display: true }, { now: NOW });
    assert.ok(!r.features.includes('recent'));
  }
  assert.deepEqual(balancedOrder(5), [0, 4, 2, 1, 3]);
  const it = (domain, year, n = 2) => ({ tx_id: `T-${domain}-${year}`, domain, year, sale_date: year ? `${year}-01` : null, features: Array(n).fill('f') });
  const out = spreadByPeriod([it('a', 2024), it('b', 2024), it('c', 2024), it('d', 2005), it('e', 2015), it('f', null), it('g', 1999, 3)]);
  assert.deepEqual(out.map(x => x.domain), ['g', 'd', 'a', 'e', 'f', 'b', 'c']);
  assert.deepEqual(periodCoverage(out), { earliest: 1999, latest: 2024, distinctYears: 4, undated: 1 });
  // Mirror test: with one sale per year, the first two shown are the oldest and the newest, and
  // the first k shown are symmetric about the middle of the period.
  const many = Array.from({ length: 21 }, (_, k) => it(`n${k}`, 2000 + k));
  const first = spreadByPeriod(many).slice(0, 5).map(x => x.year);
  assert.deepEqual(first.slice(0, 2), [2000, 2020]);
  const mean = first.reduce((a, b) => a + b, 0) / first.length;
  assert.ok(Math.abs(mean - 2010) <= 1, `prefix mean ${mean}`);
});

test('repeat sales: only explicit links between distinct transactions are compared', async () => {
  const { analyzeMarket } = await import('../../js/dive/market.js');
  const P = { fact_recording: true, descriptive_analysis: true, automated_ingestion: true, calibration: false, public_display: true };
  const r = o => rec({ calibration_eligible: false, permissions: P, transaction_mechanism: 'negotiated_offer', ...o });
  const n = normalizePackage(pkg([
    // Linked chain in EUR without any FX rate: compared in its original currency.
    r({ tx_id: 'TST-TX-000001', domain: 'kaffee.de', currency: 'EUR', sale_price: 100000, sale_date: '2014' }),
    r({ tx_id: 'TST-TX-000002', domain: 'kaffee.de', currency: 'EUR', sale_price: 200000, sale_date: '2017', resale_of: 'TST-TX-000001' }),
    // Same name, distant dates, no link: unresolved, never compared.
    r({ tx_id: 'TST-TX-000003', domain: 'lawn.com', sale_date: '2009', sale_price: 5000 }),
    r({ tx_id: 'TST-TX-000004', domain: 'lawn.com', sale_date: '2019', sale_price: 9000 }),
    // Linked within two months at the same price, from independent lineages and sources: a resale.
    r({ tx_id: 'TST-TX-000005', domain: 'flip.com', sale_date: '2021-03', sale_price: 4000, lineage: 'venue-a', source_reference: { title: 'a', url: 'https://example.org/a' } }),
    r({ tx_id: 'TST-TX-000006', domain: 'flip.com', sale_date: '2021-04', sale_price: 4000, resale_of: 'TST-TX-000005', lineage: 'venue-b', source_reference: { title: 'b', url: 'https://example.org/b' } }),
    // Approximate equality is not exact stability.
    r({ tx_id: 'TST-TX-000007', domain: 'medicine.org', sale_date: '2005', sale_price: 80000, price_precision: 'rounded' }),
    r({ tx_id: 'TST-TX-000008', domain: 'medicine.org', sale_date: '2013', sale_price: 80000, resale_of: 'TST-TX-000007' }),
  ]), {});
  const before = JSON.stringify(n.records.map(x => [x.tx_id, x.sale_price, x.currency, x.sale_date]));
  const m = analyzeMarket(n);
  assert.equal(JSON.stringify(n.records.map(x => [x.tx_id, x.sale_price, x.currency, x.sale_date])), before, 'recorded amounts, currencies and dates are never changed');
  const by = Object.fromEntries(m.repeatSales.domains.map(d => [d.domain, d.steps]));
  assert.deepEqual([by['kaffee.de'][0].status, by['kaffee.de'][0].direction, by['kaffee.de'][0].nominalRatio, by['kaffee.de'][0].from.currency], ['compared', 'higher', 2, 'EUR']);
  assert.deepEqual([by['flip.com'][0].status, by['flip.com'][0].direction], ['compared', 'exactly_unchanged']);
  assert.deepEqual(by['flip.com'][0].elapsed, { min: 1, max: 1, exact: true });
  assert.deepEqual(by['kaffee.de'][0].nominalChange, { amount: 100000, currency: 'EUR' });
  assert.deepEqual(by['kaffee.de'][0].elapsed, { min: 25, max: 47, exact: false });
  assert.equal(by['kaffee.de'][0].from.source_reference.url, 'https://example.org/x');
  assert.ok(!n.records.find(x => x.tx_id === 'TST-TX-000006').flags.some(f => /duplicate/.test(f)));
  assert.deepEqual([by['medicine.org'][0].direction, by['medicine.org'][0].approximate], ['approximately_unchanged', true]);
  assert.equal(by['lawn.com'], undefined);
  assert.deepEqual(m.repeatSales.unresolved.map(u => [u.domain, u.tx_ids]), [['lawn.com', ['TST-TX-000003', 'TST-TX-000004']]]);
  assert.ok(n.records.find(x => x.tx_id === 'TST-TX-000004').flags.some(f => /possible resale .*not linked/.test(f)));
  assert.ok(m.repeatSales.domains.every(d => d.steps.every(st => !('annualRate' in st) && !('trend' in st) && !('inflationAdjusted' in st))));
  assert.deepEqual(m.repeatSales.counts, { higher: 1, lower: 0, exactly_unchanged: 1, approximately_unchanged: 1, indeterminate: 0 });
});

test('repeat sales: incommensurable steps get no ratio or direction', async () => {
  const { repeatSales } = await import('../../js/dive/market.js');
  const P = { fact_recording: true, descriptive_analysis: true, automated_ingestion: true, calibration: false, public_display: true };
  const pair = (a, b) => repeatSales(normalizePackage(pkg([
    rec({ tx_id: 'TST-TX-000001', calibration_eligible: false, permissions: P, sale_date: '2010', transaction_mechanism: 'auction', ...a }),
    rec({ tx_id: 'TST-TX-000002', calibration_eligible: false, permissions: P, sale_date: '2018', resale_of: 'TST-TX-000001', transaction_mechanism: 'auction', ...b }),
  ])).records).domains[0]?.steps[0];
  const cases = [
    [{ currency: 'EUR' }, {}, /different currencies/],
    [{ transaction_type: 'lease_to_own', evidence_class: 'lease_to_own', amount_basis: 'lease_to_own_total' }, { transaction_type: 'domain_only_settled' }, /mechanisms|amount bases|not available/],
    [{}, { amount_basis: 'net_cash_proceeds' }, /amount bases|not available/],
    [{ transaction_scope: 'bundle' }, {}, /domain-only|not available/],
    // Same general classification, different detailed mechanisms: an auction is not a direct sale.
    [{ transaction_type: 'domain_only_settled' }, { transaction_type: 'domain_only_settled', transaction_mechanism: 'direct_private' }, /different transaction mechanisms \(auction, direct private\)/],
    // Missing or unknown mechanism evidence is never assumed to match.
    [{ transaction_mechanism: undefined }, {}, /mechanism not established/],
    [{}, { transaction_mechanism: 'unknown' }, /mechanism not established/],
    [{ transaction_mechanism: 'other' }, { transaction_mechanism: 'other' }, /mechanism not established/],
  ];
  for (const [a, b, why] of cases) {
    const st = pair(a, b);
    assert.ok(st, `no step for ${JSON.stringify(a)} ${JSON.stringify(b)}`);
    assert.equal(st.status, 'indeterminate');
    assert.equal(st.direction, null);
    assert.equal(st.nominalRatio, null);
    assert.ok(st.reasons.some(x => why.test(x)), st.reasons.join('; '));
  }
  assert.equal(pair({ currency: 'EUR' }, {}).status, 'indeterminate');
  // Control: the same established mechanism and otherwise commensurable observations are compared.
  const same = pair({ transaction_type: 'domain_only_settled' }, { transaction_type: 'domain_only_settled' });
  assert.equal(same.status, 'compared');
  assert.equal(same.from.transaction_mechanism, 'auction');
});

test('contract revision 1.4: detailed mechanism values and registry-form identifiers are validated', () => {
  const ok = pkg([rec({ tx_id: 'TX-SYN-20261209-A01', transaction_mechanism: 'auction' }), rec({ tx_id: 'TST-TX-000009', domain: 'other.com', transaction_mechanism: 'direct_private' })]);
  assert.deepEqual(validatePackage(ok, { mode: 'test' }).filter(e => /tx_id|transaction_mechanism/.test(e)), []);
  const bad = pkg([rec({ tx_id: 'TX-SYN-20261209-A02', transaction_mechanism: 'handshake' }), rec({ tx_id: 'tx syn 1', domain: 'x.com' })]);
  const errs = validatePackage(bad, { mode: 'test' });
  assert.ok(errs.some(e => /transaction_mechanism "handshake"/.test(e)));
  assert.ok(errs.some(e => /not a stable identifier/.test(e)));
});

test('resale links are validated: distinct identity, same domain, earlier date, no cycles', () => {
  const errs = recs => validatePackage(pkg(recs), { mode: 'test' });
  const a = rec({ tx_id: 'TST-TX-000001', sale_date: '2012' });
  assert.ok(errs([a, rec({ tx_id: 'TST-TX-000002', resale_of: 'TST-TX-000009' })]).some(e => /not in the package/.test(e)));
  assert.ok(errs([a, rec({ tx_id: 'TST-TX-000002', domain: 'lawn.com', resale_of: 'TST-TX-000001' })]).some(e => /different domain/.test(e)));
  assert.ok(errs([rec({ tx_id: 'TST-TX-000001', resale_of: 'TST-TX-000001' })]).some(e => /itself/.test(e)));
  assert.ok(errs([a, rec({ tx_id: 'TST-TX-000002', sale_date: '2010', resale_of: 'TST-TX-000001' })]).some(e => /dated after/.test(e)));
  assert.ok(errs([rec({ tx_id: 'TST-TX-000001', sale_date: null, date_kind: 'unknown', calibration_eligible: false, resale_of: 'TST-TX-000002' }), rec({ tx_id: 'TST-TX-000002', sale_date: null, date_kind: 'unknown', calibration_eligible: false, resale_of: 'TST-TX-000001' })]).some(e => /circular/.test(e)));
  assert.deepEqual(errs([a, rec({ tx_id: 'TST-TX-000002', sale_date: '2019', resale_of: 'TST-TX-000001' })]), []);
});

test('permissions are purpose-specific: descriptive, validation, ingestion, calibration and display', () => {
  const base = { fact_recording: true, descriptive_analysis: true, automated_ingestion: false, calibration: false, public_display: false };
  const r = (perm, o = {}) => rec({ calibration_eligible: false, display_eligible: false, permissions: { ...base, ...perm }, ...o });
  const get = (perm, context, o) => normalizePackage(pkg([r(perm, o)]), { context }).records[0];
  // Private descriptive analysis does not open public use.
  const privDesc = get({}, 'private');
  assert.deepEqual([privDesc.usable_for_description, privDesc.usable_for_sale_history, privDesc.usable_for_display, privDesc.usable_for_validation, privDesc.usable_for_calibration], [true, true, false, false, false]);
  const pubDesc = get({}, 'public');
  assert.deepEqual([pubDesc.usable_for_description, pubDesc.usable_for_sale_history, pubDesc.usable_for_display], [false, false, false]);
  // Private validation needs its own permission and the private context; it does not need calibration.
  assert.equal(get({ private_validation: true }, 'private').usable_for_validation, true);
  assert.equal(get({ private_validation: true }, 'public').usable_for_validation, false);
  assert.equal(get({}, 'private').usable_for_validation, false);
  assert.equal(get({ private_validation: true, descriptive_analysis: false }, 'private').usable_for_description, false);
  // Validation never opens calibration or display.
  const v = get({ private_validation: true }, 'private');
  assert.deepEqual([v.usable_for_calibration, v.usable_for_display], [false, false]);
  assert.ok(validatePackage(pkg([r({ private_validation: 'yes' })]), { mode: 'test' }).some(e => /non-boolean/.test(e)));
  assert.ok(validatePackage(pkg([r({ resale: true })]), { mode: 'test' }).some(e => /unknown permission/.test(e)));
  assert.throws(() => normalizePackage(pkg([rec()]), { context: 'staging' }));
});

test('own sales history is separate from comparables; semantic relevance is kept apart from eligibility', async () => {
  const e = await engine();
  const P = { fact_recording: true, descriptive_analysis: true, automated_ingestion: true, calibration: false, public_display: true };
  const ev = normalizePackage(pkg([
    rec({ tx_id: 'TST-TX-000001', domain: 'paint.com', sale_date: '2011', calibration_eligible: false, permissions: P }),
    rec({ tx_id: 'TST-TX-000002', domain: 'paint.com', sale_date: '2020', resale_of: 'TST-TX-000001', calibration_eligible: false, permissions: { ...P, public_display: false }, display_eligible: false }),
    rec({ tx_id: 'TST-TX-000003', domain: 'paints.com', sale_date: '2016', transaction_scope: 'bundle', calibration_eligible: false, permissions: P }),
  ]));
  const q = await profileDomain('paint.com', e.data, e.lexicon);
  const c = await findComparables(q, { ...ev, records: ev.records }, e.data, e.lexicon, { now: NOW });
  assert.deepEqual(c.ownHistory.map(x => x.tx_id), ['TST-TX-000001']);
  // The restricted second sale is neither listed nor counted anywhere in the output.
  assert.ok(!JSON.stringify(c).includes('TST-TX-000002'));
  assert.equal(c.ownHistoryWithheld, undefined);
  assert.ok(![...c.direct, ...c.strong, ...c.context].some(x => x.domain === 'paint.com'));
  assert.ok(c.calibrationInputs.every(x => x.domain !== 'paint.com'));
  const bundle = c.excludedRelevant.find(x => x.domain === 'paints.com');
  assert.ok(bundle && ['A', 'B', 'C'].includes(bundle.semanticClass) && bundle.exclusions.some(x => /domain-only/.test(x)));
  assert.ok(![...c.direct, ...c.strong, ...c.context].some(x => x.domain === 'paints.com'));
});

const P13 = { fact_recording: true, descriptive_analysis: true, automated_ingestion: true, calibration: false, public_display: true };
const r13 = o => rec({ calibration_eligible: false, permissions: P13, ...o });

test('review: a restricted episode inside a chain exposes nothing and no comparison bridges it', async () => {
  const { analyzeMarket } = await import('../../js/dive/market.js');
  const n = normalizePackage(pkg([
    r13({ tx_id: 'TST-TX-000001', sale_date: '2008', sale_price: 1000 }),
    r13({ tx_id: 'TST-TX-000002', sale_date: '2013-07', sale_price: 777777, resale_of: 'TST-TX-000001', marketplace: 'hidden-venue', permissions: { ...P13, descriptive_analysis: false, public_display: false }, display_eligible: false }),
    r13({ tx_id: 'TST-TX-000003', sale_date: '2020', sale_price: 5000, resale_of: 'TST-TX-000002' }),
  ]));
  const m = analyzeMarket(n);
  const out = JSON.stringify(m);
  for (const secret of ['TST-TX-000002', '777777', '777,777', '2013-07', 'hidden-venue']) assert.ok(!out.includes(secret), `leaked ${secret}`);
  const st = m.repeatSales.domains[0].steps;
  assert.equal(m.repeatSales.domains[0].sales, 2);
  assert.equal(st.length, 1);
  assert.deepEqual([st[0].status, st[0].direction, st[0].nominalRatio], ['indeterminate', null, null]);
});

test('review: related but excluded sales are named only with a display right', async () => {
  const e = await engine();
  const ev = normalizePackage(pkg([
    r13({ tx_id: 'TST-TX-000001', domain: 'paints.com', sale_date: '2016-04', transaction_scope: 'bundle', display_eligible: false, permissions: { ...P13, public_display: false } }),
    r13({ tx_id: 'TST-TX-000002', domain: 'painter.com', sale_date: '2017-05', transaction_scope: 'bundle' }),
  ]));
  const q = await profileDomain('paint.com', e.data, e.lexicon);
  const c = await findComparables(q, ev, e.data, e.lexicon, { now: NOW });
  const out = JSON.stringify(c);
  for (const secret of ['paints.com', 'TST-TX-000001', '2016-04']) assert.ok(!out.includes(secret), `leaked ${secret}`);
  assert.equal(c.considered, 1, 'a record without a display right is not even counted');
});

test('review: browser-delivered packages fail closed on permissions', () => {
  const prod = recs => validatePackage({ ...pkg(recs), synthetic: false }, { mode: 'production' });
  assert.ok(prod([r13({ permissions: { ...P13, public_display: false }, display_eligible: false })]).some(e => /must not be delivered in a public package/.test(e)));
  assert.ok(prod([r13({ permissions: { ...P13, automated_ingestion: false } })]).some(e => /must not be delivered in a public package/.test(e)));
  assert.ok(prod([rec({ calibration_eligible: false, display_eligible: false })]).some(e => /display eligibility/.test(e)));
  // From revision 1.3 missing permissions are an error, never an assumption.
  assert.ok(validatePackage({ ...pkg([rec()]), contract_revision: '1.3' }, { mode: 'test' }).some(e => /permissions are required/.test(e)));
  assert.deepEqual(validatePackage({ ...pkg([r13()]), contract_revision: '1.3' }, { mode: 'test' }), []);
  assert.ok(validatePackage({ ...pkg([r13()]), contract_revision: 'x' }, { mode: 'test' }).some(e => /contract_revision/.test(e)));
});

test('review: a resale link cannot override a duplicate signature or an unresolved identity', async () => {
  const { analyzeMarket } = await import('../../js/dive/market.js');
  // Same period, same lineage: the link is unresolved and neither record is described.
  const n = normalizePackage(pkg([
    r13({ tx_id: 'TST-TX-000001', sale_date: '2021-03', lineage: 'press' }),
    r13({ tx_id: 'TST-TX-000002', sale_date: '2021-04', lineage: 'press', resale_of: 'TST-TX-000001' }),
  ]));
  assert.ok(n.records.every(x => x.flags.some(f => /^unresolved link/.test(f))));
  assert.ok(n.records.every(x => !x.usable_for_sale_history && !x.usable_for_display && !x.usable_for_calibration));
  assert.equal(analyzeMarket(n).repeatSales.domains.length, 0);
  // Overlapping windows without lineages are unresolved too.
  const w = normalizePackage(pkg([
    r13({ tx_id: 'TST-TX-000001', sale_date: null, date_kind: 'report_window', sale_date_precision: 'window', sale_date_window_start: '2021-01', sale_date_window_end: '2021-06' }),
    r13({ tx_id: 'TST-TX-000002', sale_date: null, date_kind: 'report_window', sale_date_precision: 'window', sale_date_window_start: '2021-05', sale_date_window_end: '2021-09', resale_of: 'TST-TX-000001' }),
  ]));
  assert.ok(w.records.every(x => x.flags.some(f => /^unresolved link/.test(f))));
  // A link to a superseded or conflicting record yields no comparison.
  const c = normalizePackage(pkg([
    r13({ tx_id: 'TST-TX-000001', sale_date: '2010' }),
    r13({ tx_id: 'TST-TX-000002', sale_date: '2010-02', sale_price: 12000 }),
    r13({ tx_id: 'TST-TX-000003', sale_date: '2018', resale_of: 'TST-TX-000001' }),
  ]));
  assert.ok(c.records[0].flags.some(f => /^conflicts/.test(f)));
  assert.equal(analyzeMarket(c).repeatSales.domains.length, 0);
});

test('review: M5 date semantics: windows, lower bounds, conflicts and unknown dates are never turned into closing dates', async () => {
  const { dateBounds } = await import('../../js/dive/evidence.js');
  const { elapsedMonths } = await import('../../js/dive/market.js');
  const errs = o => validatePackage(pkg([rec({ calibration_eligible: false, sale_date: null, date_kind: 'unknown', ...o })]), { mode: 'test' });
  assert.deepEqual(errs({ sale_date_precision: 'window', sale_date_window_start: '2015-01-01', sale_date_window_end: '2015-01-07', date_kind: 'report_window' }), []);
  assert.ok(errs({ sale_date_precision: 'window', sale_date_window_start: '2015-02' }).some(e => /needs sale_date_window_start and sale_date_window_end/.test(e)));
  assert.ok(errs({ sale_date_precision: 'window', sale_date_window_start: '2015-03', sale_date_window_end: '2015-01' }).some(e => /after sale_date_window_end/.test(e)));
  assert.ok(errs({ sale_date_precision: 'lower_bound' }).some(e => /sale_date_lower_bound/.test(e)));
  assert.deepEqual(errs({ sale_date_precision: 'lower_bound', sale_date_lower_bound: '2019-06' }), []);
  assert.deepEqual(errs({ sale_date_precision: 'conflict' }), []);
  assert.ok(validatePackage(pkg([rec({ sale_date_precision: 'conflict' })]), { mode: 'test' }).some(e => /cannot carry a sale_date/.test(e)));
  assert.ok(validatePackage(pkg([rec({ sale_date_precision: 'unknown' })]), { mode: 'test' }).some(e => /cannot carry a sale_date/.test(e)));
  assert.deepEqual(dateBounds({ sale_date: '2014' }), { lo: '2014-01', hi: '2014-12' });
  assert.deepEqual(dateBounds({ sale_date: null, sale_date_window_start: '2006-07-24', sale_date_window_end: '2006-07-30' }), { lo: '2006-07', hi: '2006-07' });
  assert.deepEqual(dateBounds({ sale_date: null, sale_date_upper_bound: '2015-01-07' }), { lo: null, hi: '2015-01' });
  const n = normalizePackage(pkg([rec({ calibration_eligible: false, sale_date: null, date_kind: 'report_window', sale_date_precision: 'window', sale_date_window_start: '2006-07-24', sale_date_window_end: '2006-07-30' })]));
  assert.equal(n.records[0].sale_date, null);
  assert.equal(n.records[0].year, null);
  assert.equal(n.records[0].usable_for_calibration, false);
  assert.equal(elapsedMonths({ date_bounds: { lo: '2006-07', hi: '2006-07' } }, { date_bounds: { lo: null, hi: '2015-01' } }), null);
  assert.deepEqual(elapsedMonths({ date_bounds: { lo: '2006-07', hi: '2006-07' } }, { date_bounds: { lo: '2014-01', hi: '2014-12' } }), { min: 90, max: 101, exact: false });
  // A link whose earlier sale certainly falls after the later one is rejected.
  assert.ok(validatePackage(pkg([
    rec({ tx_id: 'TST-TX-000001', calibration_eligible: false, sale_date: null, date_kind: 'unknown', sale_date_precision: 'lower_bound', sale_date_lower_bound: '2020-01' }),
    rec({ tx_id: 'TST-TX-000002', calibration_eligible: false, sale_date: '2015', resale_of: 'TST-TX-000001' }),
  ]), { mode: 'test' }).some(e => /dated after this sale/.test(e)));
});

test('own-domain history: assessed separately, never a floor or ceiling, and tested only on linked commensurable pairs', async () => {
  const { assessOwnHistory } = await import('../../js/dive/calibration.js');
  const { ownHistoryPairs } = await import('../../js/dive/validation.js');
  const Pc = { ...P13, calibration: true };
  const n = normalizePackage(pkg([
    rec({ tx_id: 'TST-TX-000001', sale_date: '2012-05', sale_price: 10000, permissions: Pc, lineage: 'a' }),
    rec({ tx_id: 'TST-TX-000002', sale_date: '2019-05', sale_price: 40000, resale_of: 'TST-TX-000001', permissions: Pc, lineage: 'b' }),
    rec({ tx_id: 'TST-TX-000003', domain: 'lawn.com', sale_date: '2012-05', sale_price: 5000, permissions: Pc }),
    rec({ tx_id: 'TST-TX-000004', domain: 'lawn.com', sale_date: '2019-05', sale_price: 9000, currency: 'EUR', resale_of: 'TST-TX-000003', permissions: Pc }),
  ]));
  const a = assessOwnHistory(n.records.filter(r => r.domain === 'paint.com'), { now: NOW });
  assert.equal(a.active, false);
  assert.match(a.rule, /never sets a current floor, ceiling or appreciation multiplier/);
  assert.ok(a.items.every(i => !('floor' in i) && !('ceiling' in i) && !('multiplier' in i)));
  const p = ownHistoryPairs(n.records);
  assert.equal(p.n, 1, 'the cross-currency pair is not used');
  assert.deepEqual([p.pairs[0].earlier, p.pairs[0].later], ['TST-TX-000001', 'TST-TX-000002']);
  assert.ok(Math.abs(p.pairs[0].log10Ratio - Math.log10(4)) < 1e-9);
  // Without the calibration permission nothing is paired for the public purpose.
  assert.equal(ownHistoryPairs(normalizePackage(pkg(n.records.map(({ flags, blockers, ...r }) => ({ ...r, permissions: P13, calibration_eligible: false })))).records).n, 0);
});
