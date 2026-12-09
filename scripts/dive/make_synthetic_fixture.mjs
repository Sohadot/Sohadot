#!/usr/bin/env node
// Writes tests/fixtures/dive/synthetic-package.json: a SYNTHETIC evidence
// package used only to exercise the calibration and validation code paths.
// Prices follow an invented rule; they are not market data and the package
// carries "synthetic": true, which the production loader rejects.
import fs from 'node:fs';
const words = ['solar', 'pay', 'cloud', 'health', 'travel', 'shop', 'law', 'data', 'coffee', 'auto'];
const heads = ['hub', 'base', 'works', 'point', 'line', 'zone'];
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const records = [];
let n = 0;
for (const w of words) for (const h of heads) for (const year of [2016, 2019, 2022, 2024]) {
  n++;
  const base = 2000 * (1 + words.indexOf(w) / 3);
  const price = Math.round(base * Math.pow(10, (rnd() - 0.5) * 0.6) * (year >= 2022 ? 1.1 : 1));
  records.push({
    tx_id: `SYN-TX-${String(n).padStart(6, '0')}`, domain: `${w}${h}.com`,
    sale_price: price, currency: 'USD', price_precision: 'exact', sale_date: `${year}-0${1 + (n % 9)}`, marketplace: 'synthetic',
    venue_class: n % 3 ? 'marketplace' : 'auction', market_side: n % 3 ? 'retail' : 'wholesale',
    source_reference: { title: 'synthetic fixture', url: null }, transaction_scope: 'domain_only', evidence_status: 'VERIFIED',
    license_basis: 'licensed', calibration_eligible: true, display_eligible: true, resale_of: null, correction_of: null,
    amount_basis: 'gross_venue_display', date_kind: 'closing_date', evidence_class: 'closed_spot_domain_only', price_derivation: 'stated',
  });
}
// Make names unique by suffixing the year index where needed.
const seen = new Map();
for (const r of records) { const c = seen.get(r.domain) || 0; seen.set(r.domain, c + 1); if (c) r.domain = r.domain.replace('.com', `${c + 1}.com`); }
fs.writeFileSync(new URL('../../tests/fixtures/dive/synthetic-package.json', import.meta.url), JSON.stringify({
  schema: 'approved-comps.v1', package_id: 'synthetic-test-fixture', export_version: 'synthetic.1', synthetic: true, purpose: 'test',
  description: 'SYNTHETIC — invented prices for code-path tests only. Never market evidence.', currency_base: 'USD', fx: { rates: {} }, records,
}, null, 1) + '\n');
console.log(`synthetic-package.json: ${records.length} synthetic records`);
