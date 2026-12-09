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
  // Optional observation metadata (contract revision 1.1). Enforced whenever present;
  // required before a record may influence a financial estimate.
  amount_basis: ['gross_venue_display', 'net_cash_proceeds', 'total_consideration', 'conditional', 'noncash', 'quoted_conversion', 'unknown'],
  date_kind: ['closing_date', 'agreement_date', 'announcement_date', 'publication_date', 'unknown'],
  sale_date_precision: ['day', 'month', 'year', 'upper_bound', 'unknown'],
  evidence_class: ['closed_spot_domain_only', 'venue_reported', 'credible_secondary', 'unconfirmed', 'conflict', 'offer_or_bid', 'lease_to_own', 'registry_first_sale', 'bundle_or_business', 'noncash_or_mixed'],
  price_derivation: ['stated', 'allocated_from_bundle', 'bid', 'benchmark', 'aggregate'],
};
// Evidence classes whose price can describe a completed domain-only sale.
export const SALE_CLASSES = ['closed_spot_domain_only', 'venue_reported'];
// Classes that must not be presented as a sale price at all.
const NOT_A_SALE = ['offer_or_bid', 'unconfirmed', 'conflict'];
// Amount bases that describe the price a buyer paid for the name.
const PRICE_BASES = ['gross_venue_display', 'total_consideration'];
// Price tiers for segmentation (compared only after a validated currency conversion).
export const PRICE_TIERS = [[0, 100, '< $100'], [100, 1000, '$100–$999'], [1000, 10000, '$1k–$9,999'], [10000, 100000, '$10k–$99,999'], [100000, Infinity, '$100k+']];
const FORMULA = /^[=+@\t\r]/;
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
    // Contract revision 1.1 rules (see EVIDENCE_CONTRACT.md, "Observation metadata").
    if ('amount_decimal' in r && r.amount_decimal !== null) {
      if (typeof r.amount_decimal !== 'string' || !/^\d+(\.\d+)?$/.test(r.amount_decimal)) errors.push(`${where}: amount_decimal must be a plain decimal string`);
      else if (r.sale_price !== null && Number(r.amount_decimal) !== r.sale_price) errors.push(`${where}: amount_decimal and sale_price disagree`);
    }
    if (r.price_derivation && r.price_derivation !== 'stated' && r.sale_price !== null) errors.push(`${where}: a ${r.price_derivation.replace(/_/g, ' ')} figure is not a sale price; sale_price must be null`);
    if (r.date_kind && r.date_kind !== 'closing_date' && r.sale_date) errors.push(`${where}: sale_date must stay null when the only date is a ${r.date_kind.replace(/_/g, ' ')}; use reported_date`);
    if (r.reported_date && !DATE.test(r.reported_date)) errors.push(`${where}: reported_date must be YYYY, YYYY-MM or YYYY-MM-DD`);
    if (r.sale_date_precision === 'upper_bound' && (r.sale_date || !r.sale_date_upper_bound)) errors.push(`${where}: an upper-bound date goes in sale_date_upper_bound with sale_date null`);
    if (r.sale_date_upper_bound && !DATE.test(r.sale_date_upper_bound)) errors.push(`${where}: sale_date_upper_bound must be YYYY, YYYY-MM or YYYY-MM-DD`);
    if (r.sale_date && r.sale_date_precision && ['day', 'month', 'year'].includes(r.sale_date_precision) && r.sale_date_precision !== datePrecision(r.sale_date)) errors.push(`${where}: sale_date_precision does not match sale_date`);
    if ('source_reported_usd' in r && r.source_reported_usd !== null && !(typeof r.source_reported_usd === 'number' && r.source_reported_usd > 0)) errors.push(`${where}: source_reported_usd must be a positive number or null`);
    if (r.domain_unicode) {
      let ascii = null;
      try { ascii = new URL(`http://${r.domain_unicode.normalize('NFC')}`).hostname; } catch { /* invalid */ }
      if (ascii !== r.domain) errors.push(`${where}: domain_unicode does not round-trip to the A-label domain`);
    }
    if ('lineage' in r && r.lineage !== null && typeof r.lineage !== 'string') errors.push(`${where}: lineage must be a string or null`);
    if (r.aggregate === true || r.record_type === 'aggregate') errors.push(`${where}: aggregate statistics are not transactions and belong in a separate aggregate package`);
    for (const [k, v] of Object.entries(r)) if (typeof v === 'string' && FORMULA.test(v)) errors.push(`${where}: ${k} starts with a spreadsheet formula character`);
    if (r.calibration_eligible) {
      const missing = ['amount_basis', 'date_kind', 'evidence_class'].filter(k => !r[k]);
      if (missing.length) errors.push(`${where}: calibration_eligible requires ${missing.join(', ')}`);
      else if (r.date_kind !== 'closing_date' || !PRICE_BASES.includes(r.amount_basis) || !SALE_CLASSES.includes(r.evidence_class) || (r.price_derivation && r.price_derivation !== 'stated')) errors.push(`${where}: calibration_eligible requires a closing date, a buyer-price amount basis and a completed domain-only sale class`);
    }
  }
  if ('record_count' in pkg && pkg.record_count !== (pkg.records || []).length) errors.push(`record_count ${pkg.record_count} does not match ${(pkg.records || []).length} records`);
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
  // A conversion needs a stated rate source and convention; otherwise the price stays unconverted.
  // A USD figure reported by the source (source_reported_usd) is kept separately and never used here.
  if (!fx.source || !fx.method) return { usd: null, method: `${record.currency}→USD rate has no stated source or convention` };
  return { usd: Math.round(record.sale_price * rate), method: `${record.currency}→USD at ${rate} (${fx.method}, ${fx.source}, ${year}; rounded to whole USD)` };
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
      // Same name, compatible dates and the same price: one event reported twice (for example a
      // venue statement and a republication), whatever the venue. Same lineage is never corroboration.
      if (close && a.price_usd === b.price_usd) b.flags.push(`duplicate of ${a.tx_id}`);
      else if (close && a.amount_basis && b.amount_basis && a.amount_basis !== b.amount_basis) { a.flags.push(`conflicts with ${b.tx_id} (different amount basis)`); b.flags.push(`conflicts with ${a.tx_id} (different amount basis)`); }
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
    if (r.evidence_class && !SALE_CLASSES.includes(r.evidence_class)) blockers.push(`evidence class: ${r.evidence_class.replace(/_/g, ' ')}`);
    if (r.amount_basis && !PRICE_BASES.includes(r.amount_basis)) blockers.push(`amount basis: ${r.amount_basis.replace(/_/g, ' ')}`);
    if (r.date_kind && r.date_kind !== 'closing_date') blockers.push(`date is a ${r.date_kind.replace(/_/g, ' ')}, not a closing date`);
    if (r.price_derivation && r.price_derivation !== 'stated') blockers.push(`price is ${r.price_derivation.replace(/_/g, ' ')}`);
    const notASale = NOT_A_SALE.includes(r.evidence_class);
    r.usable_for_display = !!r.display_eligible && !notASale && !['restricted', 'not_established'].includes(r.license_basis) && !blockers.some(b => /duplicate|superseded/.test(b)) && r.price_usd != null;
    r.usable_for_calibration = !!r.calibration_eligible && r.evidence_status === 'VERIFIED' && blockers.length === 0 && ['exact', 'rounded'].includes(r.price_precision || 'exact')
      && r.date_kind === 'closing_date' && PRICE_BASES.includes(r.amount_basis) && SALE_CLASSES.includes(r.evidence_class);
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
