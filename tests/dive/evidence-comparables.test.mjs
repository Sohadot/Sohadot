import test from 'node:test';
import assert from 'node:assert/strict';
import { engine, readJson, data, NOW } from './helpers.mjs';
import { validatePackage, normalizePackage, toUsd } from '../../js/dive/evidence.js';
import { findComparables, profileDomain } from '../../js/dive/comparables.js';
import { createEngine } from '../../js/dive/engine.js';
import { fetchJson } from './helpers.mjs';

const rec = (o = {}) => ({ tx_id: 'TST-TX-000001', domain: 'paint.com', sale_price: 10000, currency: 'USD', price_precision: 'exact', sale_date: '2020-01', marketplace: 'test', venue_class: 'marketplace', market_side: 'retail', source_reference: { title: 't', url: 'https://example.org/x' }, transaction_scope: 'domain_only', evidence_status: 'VERIFIED', license_basis: 'licensed', calibration_eligible: true, display_eligible: true, ...o });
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
