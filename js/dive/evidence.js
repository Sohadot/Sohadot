// DIVE — Historical transaction architecture (evidence contract).
//
// The private institutional evidence registry remains the institutional master. The engine
// reads only exported packages that follow the `approved-comps.v1` contract
// (docs/dive/EVIDENCE_CONTRACT.md). This module validates a package,
// normalises currencies and dates, detects duplicates, resales, conflicts and
// corrections, and decides per record whether it may be displayed and
// whether it may be used for financial calibration.

export const SCHEMA = 'approved-comps.v1';
export const TX_ID = /^[A-Z]{2,8}-TX-\d{4,9}$/;
const CURRENCY = /^[A-Z]{3}$/;
const DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;
const ENUMS = {
  price_precision: ['exact', 'rounded', 'approximate', 'undisclosed'],
  venue_class: ['auction', 'marketplace', 'broker', 'private', 'corporate', 'bankruptcy', 'unknown'],
  market_side: ['wholesale', 'retail', 'unknown'],
  transaction_scope: ['domain_only', 'bundle', 'domain_plus_assets', 'business', 'unknown'],
  evidence_status: ['VERIFIED', 'REPORTED', 'DISPUTED', 'UNVERIFIED'],
  license_basis: ['public_fact_citation', 'public_record', 'licensed', 'written_permission', 'restricted', 'not_established'],
};
const REQUIRED = ['tx_id', 'domain', 'sale_price', 'currency', 'sale_date', 'marketplace', 'source_reference', 'transaction_scope', 'evidence_status', 'license_basis', 'calibration_eligible', 'display_eligible'];

export function validatePackage(pkg, { mode = 'production' } = {}) {
  const errors = [];
  if (!pkg || typeof pkg !== 'object') return ['package is not an object'];
  if (pkg.schema !== SCHEMA) errors.push(`schema must be "${SCHEMA}"`);
  if (mode === 'production' && pkg.synthetic) errors.push('synthetic packages are never accepted as production market evidence');
  if (!Array.isArray(pkg.records)) errors.push('records must be an array');
  const ids = new Set();
  for (const [i, r] of (pkg.records || []).entries()) {
    const where = `records[${i}]`;
    for (const f of REQUIRED) if (!(f in r)) errors.push(`${where}: missing ${f}`);
    if (r.tx_id && !TX_ID.test(r.tx_id)) errors.push(`${where}: tx_id "${r.tx_id}" is not a stable identifier`);
    if (ids.has(r.tx_id)) errors.push(`${where}: duplicate tx_id ${r.tx_id}`);
    ids.add(r.tx_id);
    if (r.domain && !/^[a-z0-9.-]+$/.test(r.domain)) errors.push(`${where}: domain must be lower-case ASCII (Punycode for IDN)`);
    if (r.sale_price !== null && !(typeof r.sale_price === 'number' && r.sale_price > 0)) errors.push(`${where}: sale_price must be a positive number or null`);
    if (r.currency && !CURRENCY.test(r.currency)) errors.push(`${where}: currency must be ISO 4217`);
    if (r.sale_date && !DATE.test(r.sale_date)) errors.push(`${where}: sale_date must be YYYY, YYYY-MM or YYYY-MM-DD`);
    for (const [f, allowed] of Object.entries(ENUMS)) if (f in r && !allowed.includes(r[f])) errors.push(`${where}: ${f} "${r[f]}" not in ${allowed.join('|')}`);
    if (r.source_reference && typeof r.source_reference === 'object' && r.source_reference.url && !/^https:\/\//.test(r.source_reference.url)) errors.push(`${where}: source_reference.url must be https`);
    if (r.source_reference?.url && /drive\.google|docs\.google/.test(r.source_reference.url)) errors.push(`${where}: private document links are not allowed in a public package`);
    if (r.calibration_eligible && (r.evidence_status !== 'VERIFIED' || !['licensed', 'written_permission', 'public_record'].includes(r.license_basis))) errors.push(`${where}: calibration_eligible requires VERIFIED evidence and an established modelling right`);
    if (r.display_eligible && ['restricted', 'not_established'].includes(r.license_basis)) errors.push(`${where}: display_eligible requires a citation or display right`);
  }
  return errors;
}

export function datePrecision(d) {
  return !d ? 'unknown' : d.length === 4 ? 'year' : d.length === 7 ? 'month' : 'day';
}

export function toUsd(record, fx) {
  if (record.sale_price == null) return { usd: null, method: 'price not disclosed' };
  if (record.currency === 'USD') return { usd: record.sale_price, method: 'reported in USD' };
  const year = (record.sale_date || '').slice(0, 4);
  const rate = fx?.rates?.[record.currency]?.[year];
  if (!rate) return { usd: null, method: `no ${record.currency}→USD rate for ${year || 'unknown year'} in package` };
  return { usd: Math.round(record.sale_price * rate), method: `${record.currency}→USD at ${rate} (${fx.method || 'annual average'}, ${fx.source || 'source not stated'}, ${year})` };
}

function monthsBetween(a, b) {
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.abs((pa[0] - pb[0]) * 12 + ((pa[1] || 6) - (pb[1] || 6)));
}

export function normalizePackage(pkg) {
  const records = (pkg.records || []).map(r => {
    const fx = toUsd(r, pkg.fx);
    return {
      ...r,
      sld: r.domain.split('.')[0],
      extension: r.domain.slice(r.domain.indexOf('.') + 1),
      date_precision: datePrecision(r.sale_date),
      year: r.sale_date ? Number(r.sale_date.slice(0, 4)) : null,
      price_usd: fx.usd, fx_method: fx.method,
      flags: [],
    };
  });
  const byId = new Map(records.map(r => [r.tx_id, r]));
  // Corrections supersede the record they correct.
  for (const r of records) {
    if (r.correction_of && byId.has(r.correction_of)) byId.get(r.correction_of).flags.push(`superseded by ${r.tx_id}`);
  }
  // Duplicates, resales and conflicts per domain.
  const byDomain = new Map();
  for (const r of records) {
    if (!byDomain.has(r.domain)) byDomain.set(r.domain, []);
    byDomain.get(r.domain).push(r);
  }
  for (const list of byDomain.values()) {
    list.sort((a, b) => (a.sale_date || '').localeCompare(b.sale_date || '') || a.tx_id.localeCompare(b.tx_id));
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (!a.sale_date || !b.sale_date) continue;
      const close = monthsBetween(a.sale_date, b.sale_date) <= 2;
      if (close && a.price_usd === b.price_usd) b.flags.push(`duplicate of ${a.tx_id}`);
      else if (close) { a.flags.push(`conflicts with ${b.tx_id}`); b.flags.push(`conflicts with ${a.tx_id}`); }
      else b.flags.push(`resale (earlier sale ${a.tx_id})`);
    }
  }
  for (const r of records) {
    const blockers = [];
    if (r.flags.some(f => /^(duplicate|superseded|conflicts)/.test(f))) blockers.push('duplicate, superseded or conflicting record');
    if (r.transaction_scope !== 'domain_only') blockers.push(`transaction scope: ${r.transaction_scope.replace(/_/g, ' ')}`);
    if (r.price_usd == null) blockers.push(r.fx_method);
    if (!['VERIFIED', 'REPORTED'].includes(r.evidence_status)) blockers.push(`evidence status ${r.evidence_status}`);
    r.usable_for_display = !!r.display_eligible && !['restricted', 'not_established'].includes(r.license_basis) && !blockers.some(b => /duplicate|superseded/.test(b)) && r.price_usd != null;
    r.usable_for_calibration = !!r.calibration_eligible && r.evidence_status === 'VERIFIED' && blockers.length === 0 && ['exact', 'rounded'].includes(r.price_precision || 'exact');
    r.blockers = blockers;
  }
  return { ...pkg, records };
}

export async function loadEvidence(data, { mode = 'production' } = {}) {
  let pkg;
  try { pkg = await data.evidence(); } catch { return { state: 'unavailable', records: [], errors: ['evidence package could not be loaded'] }; }
  const errors = validatePackage(pkg, { mode });
  if (errors.length) return { state: 'rejected', records: [], errors, meta: pkg?.package_id || null };
  const norm = normalizePackage(pkg);
  const calibration = norm.records.filter(r => r.usable_for_calibration).length;
  return {
    state: norm.records.length ? 'loaded' : 'empty',
    meta: { package_id: pkg.package_id, export_version: pkg.export_version, generated_at: pkg.generated_at, purpose: pkg.purpose, description: pkg.description, content_sha256: pkg.content_sha256 },
    records: norm.records,
    counts: { records: norm.records.length, display: norm.records.filter(r => r.usable_for_display).length, calibration },
    errors: [],
  };
}
