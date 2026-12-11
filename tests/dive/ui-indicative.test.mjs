// Rendering of the indicative value box: every field the estimator returns is mapped to the page
// when (and only when) the estimate is released. Synthetic fixtures; no sales data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indicativeEstimate } from '../../js/dive/indicative.js';
import { indicativeView } from '../../js/dive/valuation.js';
import { renderIndicative } from '../../js/dive/ui.js';

const Qs = { p10: 700, p25: 1500, p50: 3200, p75: 8000, p90: 21000 };
const SYN = { id: 'synthetic-com', source: 'synthetic test fixture', source_url: 'https://example.org/reference', synthetic: true,
  rights: {}, price_basis: 'completed_sale_gross', market_side: 'retail', segment: { extension: 'com' }, n: 500, period: '2025',
  sample: { provenance: 'synthetic' }, quantiles: Qs };
const sale = (domain, amount, date, over = {}) => ({ domain, amount, currency: 'USD', date, date_precision: 'day', venue: 'Example venue',
  source: 'Example source', source_url: 'https://example.org/sale', evidence: 'documentary_disclosure', market_side: 'retail',
  price_basis: 'completed_sale_gross', synthetic: true, rights: {}, ...over });
const input = { identity: { suffix: 'com' }, lexicalStatus: 'compound', extensionClass: 'legacy_gtld', profileLevel: 'moderate', dimensions: [],
  domain: 'target.com', sales: [sale('target.com', 400, '2012-05-01'), sale('target.com', 900, '2019-01-01'), sale('target.net', 50, '2020-03-01', { source_url: 'javascript:alert(1)' }), sale('<b>x</b>.com', 1, '2020')] };

// The released state is set directly on a synthetic estimate to check the field mapping; release
// itself is gated elsewhere (indicativeView) and tested there.
const released = () => ({ ...indicativeEstimate(input, [SYN], { purpose: 'test' }), released: true });

test('a released estimate shows its basis, uncertainty, reference, sale history with provenance, note and divergence', () => {
  const est = released();
  const html = renderIndicative({ retail: est, gate: 'gate text' });
  assert.match(html, /About \$3,200 \(range \$700 – \$21,000\)/);
  assert.ok(html.includes(`Basis: ${est.evidenceLevel.label}`));
  assert.ok(html.includes(est.uncertainty.statement.slice(0, 40)));
  assert.match(html, /Reference: <a href="https:\/\/example.org\/reference"[^>]*>synthetic test fixture<\/a> · 2025/);
  assert.match(html, /Historical sales of this exact domain/);
  // Each exact sale: domain, amount, currency, date, precision, venue, linked source, evidence; newest first.
  const i900 = html.indexOf('900 USD · 2019-01-01 · day · Example venue'), i400 = html.indexOf('400 USD · 2012-05-01 · day · Example venue');
  assert.ok(i900 > 0 && i400 > i900, 'repeat sales listed newest first');
  assert.match(html, /<a href="https:\/\/example.org\/sale" rel="noopener nofollow" target="_blank">Example source<\/a> · documentary_disclosure/);
  assert.match(html, /Same label on other extensions \(different assets\)/);
  assert.match(html, /no trend is inferred/);
  assert.match(html, /reported sold for 900 USD in 2019/);
  // Unsafe source links are not rendered as links; markup is escaped.
  assert.ok(!html.includes('javascript:'));
  assert.ok(!html.includes('<b>x</b>'));
});

test('a withheld or unavailable estimate renders no price, sale or comparable', () => {
  const est = indicativeEstimate(input, [SYN], { purpose: 'test' });
  for (const view of [indicativeView(est, { release_authorized: false }), indicativeView(indicativeEstimate({ ...input, sales: [] }, [], { purpose: 'test' }), {})]) {
    const html = renderIndicative({ retail: view, gate: 'gate text' });
    for (const s of ['3,200', '3200', '900 USD', '400 USD', 'Historical sales', 'Comparable completed sales', 'Reference:']) assert.ok(!html.includes(s), s);
  }
});

test('similar sales show domain, price, date, linked source and match reason, apart from the estimate', () => {
  const comp = i => ({ domain: `name${i}.com`, extension: 'com', name_type: 'compound', profile_level: 'moderate', price_usd: 1000 * (i + 1),
    event_date: `2024-0${i + 1}-01`, source: 'Example comparable source', source_url: 'https://example.org/comp',
    market_side: 'retail', price_basis: 'completed_sale_gross', synthetic: true, rights: {} });
  const est = { ...indicativeEstimate({ ...input, sales: [], comparables: [0, 1, 2, 3, 4].map(comp) }, [SYN], { purpose: 'test' }), released: true };
  assert.equal(est.central, 3200, 'the figure comes from the reference, not from the similar sales');
  const html = renderIndicative({ retail: est, gate: 'gate text' });
  assert.match(html, /Similar completed sales \(shown for context, not used in the estimate\)/);
  for (let i = 0; i < 5; i++) assert.ok(html.includes(`<strong>name${i}.com</strong> · ${1000 * (i + 1)} USD · 2024-0${i + 1}-01 · <a href="https://example.org/comp"`), `similar ${i}`);
  assert.match(html, /matched on: same extension/);
});

test('a documented public sale cleared only for display is shown as history and never enters the computation', () => {
  const fact = { domain: 'target.com', amount: 7777, currency: 'USD', date: '2015-06-01', date_precision: 'day', venue: 'Example venue',
    source: 'Example filing', source_url: 'https://example.org/filing', evidence: 'documentary_disclosure', synthetic: false,
    rights: { public_display: true, production_calibration: false, private_validation: false } };
  const internal = { ...fact, amount: 5555, source_url: 'https://example.org/internal', rights: { private_validation: true } };
  const testFact = { ...fact, amount: 4444, test_fact: true };
  const inp = { ...input, sales: [fact, internal, testFact] };
  // Release path with no eligible anchor: no estimate, but the cleared fact is shown.
  const est = indicativeEstimate(inp, [], { purpose: 'release' });
  assert.equal(est.state, 'no_anchor'); assert.equal(est.central, undefined);
  assert.deepEqual(est.saleHistory.exactDomain.map(x => x.amount), [7777]);
  // Unknown market side and price basis stay unknown; they are not filled in from the scenario.
  assert.equal(est.saleHistory.exactDomain[0].market_side, 'not stated');
  assert.equal(est.saleHistory.exactDomain[0].price_basis, 'not stated');
  const view = indicativeView(est, { release_authorized: false });
  const html = renderIndicative({ retail: view, gate: 'gate text' });
  assert.match(html, /Historical sales of this exact domain/);
  assert.ok(html.includes('7777 USD · 2015-06-01'));
  assert.match(html, /not used to compute the estimate/);
  for (const leak of ['5555', '4444', 'example.org/internal']) assert.ok(!JSON.stringify(view).includes(leak) && !html.includes(leak), leak);
  // The same fact does not change an estimate computed from a reference distribution.
  const withRef = indicativeEstimate({ ...input, sales: [] }, [SYN], { purpose: 'test' });
  const withRefAndFact = indicativeEstimate({ ...input, sales: [{ ...fact, synthetic: true }] }, [SYN], { purpose: 'test' });
  assert.equal(withRefAndFact.central, withRef.central); assert.equal(withRefAndFact.low, withRef.low); assert.equal(withRefAndFact.high, withRef.high);
  // A private-validation view never carries history into a withheld public view.
  const priv = indicativeView(indicativeEstimate(inp, [], { purpose: 'private_validation' }), { release_authorized: false });
  assert.equal(priv.saleHistory, undefined);
});

test('the published configuration shows the documented connect.com purchase as a fact, with no estimate', async () => {
  const { engine, NOW } = await import('./helpers.mjs');
  const e = await engine();
  const r = (await e.analyze('connect.com', { now: NOW })).valuation.indicative;
  assert.equal(r.retail.released, false);
  assert.equal(r.retail.central, undefined, 'the fact sets no estimate');
  const row = r.retail.saleHistory.exactDomain[0];
  assert.deepEqual([row.domain, row.amount, row.currency, row.date, row.date_precision, row.venue], ['connect.com', 10000000, 'USD', '2022-04', 'month', 'not stated']);
  assert.match(row.source_url, /^https:\/\/www\.sec\.gov\/Archives\/edgar\//);
  const html = renderIndicative(r);
  assert.ok(html.includes('<strong>connect.com</strong> · 10000000 USD · 2022-04 · month · not stated'));
  assert.match(html, /not used to compute the estimate/);
  assert.doesNotMatch(html, /About \$/);
  // Another extension sees it only as a different asset; an unrelated name sees nothing.
  const net = (await e.analyze('connect.net', { now: NOW })).valuation.indicative.retail.saleHistory;
  assert.deepEqual(net.exactDomain, []); assert.deepEqual(net.sameLabelOtherExtensions.map(x => x.domain), ['connect.com']);
  assert.equal((await e.analyze('lantern.com', { now: NOW })).valuation.indicative.retail.saleHistory, undefined);
});
