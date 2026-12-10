// DIVE — Historical transaction architecture (evidence contract).
//
// The private institutional evidence registry remains the institutional master. The engine
// reads only exported packages that follow the `approved-comps.v1` contract
// (docs/dive/EVIDENCE_CONTRACT.md). This module validates a package,
// normalises currencies and dates, detects duplicates, resales, conflicts and
// corrections, and decides per record whether it may be displayed and
// whether it may be used for financial calibration.

export const SCHEMA = 'approved-comps.v1';
// Stable identifiers: the original PREFIX-TX-NNNN form, or the registry form TX-SOURCE-PART[-PART…]
// (contract revision 1.4), so registry identities can travel unchanged.
export const TX_ID = /^(?:[A-Z]{2,8}-TX-\d{4,9}|TX-[A-Z0-9]{2,12}(?:-[A-Z0-9]{1,12}){1,4})$/;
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
  amount_basis: ['gross_venue_display', 'net_cash_proceeds', 'total_consideration', 'lease_to_own_total', 'conditional', 'noncash', 'quoted_conversion', 'unknown'],
  date_kind: ['closing_date', 'agreement_date', 'announcement_date', 'publication_date', 'report_window', 'unknown'],
  // Contract revision 1.2: independent classification axes of the private registry, exported
  // under descriptive names. Each axis is judged separately; none is derived from another.
  evidence_quality: ['primary_source_verified', 'independently_corroborated', 'credibly_reported', 'partially_documented', 'unverified', 'conflicting', 'rejected'],
  transaction_type: ['domain_only_settled', 'ask_bid_or_pending', 'lease_to_own', 'bundle_or_business', 'registry_premium_trustee_or_dispute'],
  // Revision 1.3 adds window, lower_bound and conflict; none of them may carry a sale_date.
  sale_date_precision: ['day', 'month', 'year', 'upper_bound', 'lower_bound', 'window', 'conflict', 'unknown'],
  evidence_class: ['closed_spot_domain_only', 'venue_reported', 'credible_secondary', 'unconfirmed', 'conflict', 'offer_or_bid', 'lease_to_own', 'registry_first_sale', 'bundle_or_business', 'noncash_or_mixed'],
  price_derivation: ['stated', 'allocated_from_bundle', 'bid', 'benchmark', 'aggregate'],
  // Revision 1.4: the detailed mechanism of the transaction, separate from the general
  // transaction_type classification. Two sales are compared only when both mechanisms are
  // established and identical.
  transaction_mechanism: ['auction', 'fixed_price', 'negotiated_offer', 'brokered_private', 'direct_private', 'corporate_acquisition', 'court_or_insolvency', 'other', 'unknown'],
};
// Detailed mechanisms that establish how a sale was made ("other" and "unknown" do not).
export const ESTABLISHED_MECHANISMS = ENUMS.transaction_mechanism.filter(m => !['other', 'unknown'].includes(m));
// Evidence classes whose price can describe a completed domain-only sale.
export const SALE_CLASSES = ['closed_spot_domain_only', 'venue_reported'];
// Classes that must not be presented as a sale price at all.
const NOT_A_SALE = ['offer_or_bid', 'unconfirmed', 'conflict'];
// Amount bases that describe the price a buyer paid for the name.
const PRICE_BASES = ['gross_venue_display', 'total_consideration'];
// Price tiers for segmentation (compared only after a validated currency conversion).
export const PRICE_TIERS = [[0, 100, '< $100'], [100, 1000, '$100–$999'], [1000, 10000, '$1k–$9,999'], [10000, 100000, '$10k–$99,999'], [100000, Infinity, '$100k+']];
const FORMULA = /^[=+@\t\r]/;
// Evidence quality that can support a financial estimate (a party claim, a relay or a partial
// record cannot, however often it is repeated).
const CALIBRATION_QUALITY = ['primary_source_verified', 'independently_corroborated'];
// Evidence tags. "party_corroborated" (two parties or intermediaries of the same deal) is never
// independent corroboration.
const EVIDENCE_TAGS = ['party_reported', 'party_corroborated', 'venue_reported', 'explicit_completion'];
// The five independent permissions. Each is checked on its own; none implies another.
export const PERMISSIONS = ['fact_recording', 'descriptive_analysis', 'automated_ingestion', 'calibration', 'public_display'];
// Optional sixth permission (contract revision 1.3): use as a private validation holdout. Absent
// means not granted. It never opens ingestion into the public engine, calibration or display.
export const OPTIONAL_PERMISSIONS = ['private_validation'];
// Processing contexts. "public" is the engine behind the public page: it needs the automated
// ingestion permission and shows only what may be displayed. "private" is an offline run on a
// private package outside the public repository (descriptive analysis or validation).
export const CONTEXTS = ['public', 'private'];
const CLASSIFICATION_AXES = ['lexical', 'semantic', 'industry', 'industry_basis', 'commercial_function', 'structure', 'language', 'extension_fit', 'market_context'];
// Representative order when one sale is reported on several amount bases.
const BASIS_ORDER = ['gross_venue_display', 'total_consideration', 'net_cash_proceeds', 'lease_to_own_total', 'conditional', 'noncash', 'quoted_conversion', 'unknown'];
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
    // Revision 1.3 date semantics: a report window stays a window, a lower bound stays a lower
    // bound, and conflicting or unknown dates carry no sale_date. No closing day is inferred.
    if (['lower_bound', 'window', 'conflict', 'unknown'].includes(r.sale_date_precision) && r.sale_date) errors.push(`${where}: a ${r.sale_date_precision.replace(/_/g, ' ')} date cannot carry a sale_date`);
    if (r.sale_date_precision === 'lower_bound' && !r.sale_date_lower_bound) errors.push(`${where}: a lower-bound date goes in sale_date_lower_bound`);
    if (r.sale_date_precision === 'window' && (!r.sale_date_window_start || !r.sale_date_window_end)) errors.push(`${where}: a window needs sale_date_window_start and sale_date_window_end`);
    for (const f of ['sale_date_lower_bound', 'sale_date_window_start', 'sale_date_window_end']) if (r[f] && !DATE.test(r[f])) errors.push(`${where}: ${f} must be YYYY, YYYY-MM or YYYY-MM-DD`);
    if (r.sale_date_window_start && r.sale_date_window_end && r.sale_date_window_start > r.sale_date_window_end) errors.push(`${where}: sale_date_window_start is after sale_date_window_end`);
    if (r.sale_date_lower_bound && r.sale_date_upper_bound && r.sale_date_lower_bound > r.sale_date_upper_bound) errors.push(`${where}: sale_date_lower_bound is after sale_date_upper_bound`);
    if ('source_reported_usd' in r && r.source_reported_usd !== null && !(typeof r.source_reported_usd === 'number' && r.source_reported_usd > 0)) errors.push(`${where}: source_reported_usd must be a positive number or null`);
    if (r.domain_unicode) {
      let ascii = null;
      try { ascii = new URL(`http://${r.domain_unicode.normalize('NFC')}`).hostname; } catch { /* invalid */ }
      if (ascii !== r.domain) errors.push(`${where}: domain_unicode does not round-trip to the A-label domain`);
    }
    if ('lineage' in r && r.lineage !== null && typeof r.lineage !== 'string') errors.push(`${where}: lineage must be a string or null`);
    if (r.aggregate === true || r.record_type === 'aggregate') errors.push(`${where}: aggregate statistics are not transactions and belong in a separate aggregate package`);
    for (const [k, v] of Object.entries(r)) if (typeof v === 'string' && FORMULA.test(v)) errors.push(`${where}: ${k} starts with a spreadsheet formula character`);
    // Revision 1.2: quality, type, tags, permissions and classification axes.
    if (r.evidence_tags !== undefined && (!Array.isArray(r.evidence_tags) || r.evidence_tags.some(t => !EVIDENCE_TAGS.includes(t)))) errors.push(`${where}: evidence_tags must be a list of ${EVIDENCE_TAGS.join('|')}`);
    if (r.corroborating_lineages !== undefined && (!Array.isArray(r.corroborating_lineages) || r.corroborating_lineages.some(l => typeof l !== 'string'))) errors.push(`${where}: corroborating_lineages must be a list of strings`);
    if (r.evidence_quality === 'independently_corroborated') {
      const others = new Set((r.corroborating_lineages || []).filter(l => l && l !== r.lineage));
      if (!r.lineage || !others.size) errors.push(`${where}: independently_corroborated needs its own lineage and at least one different corroborating lineage (party corroboration is not independent)`);
    }
    if (r.transaction_type === 'ask_bid_or_pending' && r.sale_price !== null) errors.push(`${where}: an ask, bid or pending deal has no sale price; sale_price must be null`);
    if (r.transaction_type === 'lease_to_own' && r.amount_basis && !['lease_to_own_total', 'conditional', 'unknown'].includes(r.amount_basis)) errors.push(`${where}: a lease-to-own total is not a cash close; use amount_basis lease_to_own_total`);
    if (r.transaction_type && r.evidence_class) {
      const clash = (r.transaction_type === 'domain_only_settled' && ['offer_or_bid', 'lease_to_own', 'bundle_or_business', 'registry_first_sale', 'noncash_or_mixed'].includes(r.evidence_class))
        || (r.transaction_type === 'lease_to_own' && r.evidence_class !== 'lease_to_own')
        || (r.transaction_type === 'bundle_or_business' && r.evidence_class !== 'bundle_or_business');
      if (clash) errors.push(`${where}: transaction_type ${r.transaction_type} contradicts evidence_class ${r.evidence_class}`);
    }
    if (r.permissions !== undefined) {
      if (!r.permissions || typeof r.permissions !== 'object' || PERMISSIONS.some(p => typeof r.permissions[p] !== 'boolean')) errors.push(`${where}: permissions must state ${PERMISSIONS.join(', ')} as true or false`);
      else if (Object.keys(r.permissions).some(k => !PERMISSIONS.includes(k) && !OPTIONAL_PERMISSIONS.includes(k)) || OPTIONAL_PERMISSIONS.some(k => k in r.permissions && typeof r.permissions[k] !== 'boolean')) errors.push(`${where}: unknown permission or non-boolean ${OPTIONAL_PERMISSIONS.join(', ')}`);
      else {
        if (r.display_eligible && !r.permissions.public_display) errors.push(`${where}: display_eligible requires the public_display permission`);
        if (r.calibration_eligible && !r.permissions.calibration) errors.push(`${where}: calibration_eligible requires the calibration permission`);
      }
    }
    if (r.classification !== undefined) {
      if (!r.classification || typeof r.classification !== 'object' || Object.keys(r.classification).some(k => !CLASSIFICATION_AXES.includes(k))) errors.push(`${where}: classification axes must be among ${CLASSIFICATION_AXES.join(', ')}`);
      else if (r.classification.industry_basis && !['known', 'possible'].includes(r.classification.industry_basis)) errors.push(`${where}: classification.industry_basis must be known or possible`);
    }
    if (r.calibration_eligible) {
      if (r.evidence_quality && !CALIBRATION_QUALITY.includes(r.evidence_quality)) errors.push(`${where}: calibration_eligible requires primary-source or independently corroborated evidence`);
      if (r.transaction_type && r.transaction_type !== 'domain_only_settled') errors.push(`${where}: calibration_eligible requires a settled domain-only transaction`);
      const missing = ['amount_basis', 'date_kind', 'evidence_class'].filter(k => !r[k]);
      if (missing.length) errors.push(`${where}: calibration_eligible requires ${missing.join(', ')}`);
      else if (r.date_kind !== 'closing_date' || !PRICE_BASES.includes(r.amount_basis) || !SALE_CLASSES.includes(r.evidence_class) || (r.price_derivation && r.price_derivation !== 'stated')) errors.push(`${where}: calibration_eligible requires a closing date, a buyer-price amount basis and a completed domain-only sale class`);
    }
  }
  // Fail-closed permissions for new exports: a package that declares contract revision 1.3 or
  // later must state the permissions of every record. A browser-delivered (production) package
  // may hold only records cleared for automated ingestion and public display: anything in it is
  // public, so a restricted record must never be shipped and merely hidden.
  const rev = typeof pkg.contract_revision === 'string' ? pkg.contract_revision : null;
  if (rev !== null && !/^1\.\d+$/.test(rev)) errors.push('contract_revision must look like "1.3"');
  const revNum = rev ? Number(rev.split('.')[1]) : 0;
  for (const [i, r] of (pkg.records || []).entries()) {
    const where = `records[${i}]`;
    if (revNum >= 3 && r.permissions === undefined) errors.push(`${where}: permissions are required from contract revision 1.3 (missing permissions are never assumed)`);
    if (mode === 'production') {
      if (!r.display_eligible) errors.push(`${where}: a record without display eligibility must not be delivered in a public package`);
      if (r.permissions && (r.permissions.public_display !== true || r.permissions.automated_ingestion !== true)) errors.push(`${where}: a record without public_display and automated_ingestion must not be delivered in a public package`);
    }
  }
  // Revision 1.3: an explicit resale link. A repeat sale is established by two distinct
  // transaction identities linked by the registry, never by a shared name and two dates alone.
  const byId = new Map((pkg.records || []).map(r => [r.tx_id, r]));
  for (const [i, r] of (pkg.records || []).entries()) {
    if (r.resale_of === undefined || r.resale_of === null) continue;
    const where = `records[${i}]`;
    const prev = byId.get(r.resale_of);
    if (typeof r.resale_of !== 'string' || !TX_ID.test(r.resale_of)) errors.push(`${where}: resale_of must be a tx_id`);
    else if (r.resale_of === r.tx_id) errors.push(`${where}: resale_of cannot point to the record itself`);
    else if (!prev) errors.push(`${where}: resale_of ${r.resale_of} is not in the package`);
    else if (prev.domain !== r.domain) errors.push(`${where}: resale_of ${r.resale_of} is a sale of a different domain`);
    else if (r.correction_of === r.resale_of) errors.push(`${where}: a record cannot both correct and resell ${r.resale_of}`);
    else if (dateBounds(prev).lo && dateBounds(r).hi && dateBounds(prev).lo > dateBounds(r).hi) errors.push(`${where}: resale_of ${r.resale_of} is dated after this sale`);
    else if (prev.sale_date && r.sale_date && prev.sale_date.slice(0, Math.min(prev.sale_date.length, r.sale_date.length)) > r.sale_date.slice(0, Math.min(prev.sale_date.length, r.sale_date.length))) errors.push(`${where}: resale_of ${r.resale_of} is dated after this sale`);
  }
  for (const r of pkg.records || []) {
    const seen = new Set();
    for (let cur = r; cur?.resale_of; cur = byId.get(cur.resale_of)) {
      if (seen.has(cur.tx_id)) { errors.push(`resale chain through ${r.tx_id} is circular`); break; }
      seen.add(cur.tx_id);
    }
  }
  if ('record_count' in pkg && pkg.record_count !== (pkg.records || []).length) errors.push(`record_count ${pkg.record_count} does not match ${(pkg.records || []).length} records`);
  return errors;
}

export function datePrecision(d) {
  return !d ? 'unknown' : d.length === 4 ? 'year' : d.length === 7 ? 'month' : 'day';
}

// Earliest and latest possible month of a sale from its date fields, as "YYYY-MM" strings
// (null where unbounded). A year spans its twelve months; nothing narrower is inferred.
export function dateBounds(r) {
  const lo = d => (d ? (d.length === 4 ? `${d}-01` : d.slice(0, 7)) : null);
  const hi = d => (d ? (d.length === 4 ? `${d}-12` : d.slice(0, 7)) : null);
  if (r.sale_date) return { lo: lo(r.sale_date), hi: hi(r.sale_date) };
  if (r.sale_date_window_start || r.sale_date_window_end) return { lo: lo(r.sale_date_window_start), hi: hi(r.sale_date_window_end) };
  return { lo: lo(r.sale_date_lower_bound), hi: hi(r.sale_date_upper_bound) };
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

export function normalizePackage(pkg, { context = 'public' } = {}) {
  if (!CONTEXTS.includes(context)) throw new Error(`unknown context ${context}`);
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
      const ba = dateBounds(a), bb = dateBounds(b);
      // Close: the possible periods overlap or lie within two months of each other. A year-only
      // date spans its whole year, so it is close to any month of that year.
      const apart = (x, y) => x.hi && y.lo && x.hi < y.lo && monthsBetween(x.hi, y.lo) > 2;
      const close = !apart(ba, bb) && !apart(bb, ba);
      if (!a.sale_date || !b.sale_date) {
        if (b.resale_of === a.tx_id || a.resale_of === b.tx_id) {
          const [earlier, later] = b.resale_of === a.tx_id ? [a, b] : [b, a];
          const independent = a.lineage && b.lineage && a.lineage !== b.lineage && !(a.source_reference?.url && a.source_reference.url === b.source_reference?.url);
          if (close && !independent) {
            earlier.flags.push(`unresolved link with ${later.tx_id}: possible duplicate (dates overlap, no independent lineage)`);
            later.flags.push(`unresolved link with ${earlier.tx_id}: possible duplicate (dates overlap, no independent lineage)`);
          } else later.flags.push(`resale of ${earlier.tx_id}`);
        }
        continue;
      }
      // Same name, compatible dates and the same price: one event reported twice (for example a
      // venue statement and a republication), whatever the venue. Same lineage is never corroboration.
      // An explicit resale link between distinct transactions settles the relation, even within the
      // duplicate window and at an equal price.
      if (b.resale_of === a.tx_id || a.resale_of === b.tx_id) {
        const [earlier, later] = b.resale_of === a.tx_id ? [a, b] : [b, a];
        // A link cannot override a duplicate signature: close in time and not shown to come from
        // different evidence lineages and sources, the two records may be one sale reported twice.
        const sameSource = (x, y) => !!x.source_reference?.url && x.source_reference.url === y.source_reference?.url;
        const independent = a.lineage && b.lineage && a.lineage !== b.lineage && !sameSource(a, b);
        if (close && !independent) {
          earlier.flags.push(`unresolved link with ${later.tx_id}: possible duplicate (same period, no independent lineage)`);
          later.flags.push(`unresolved link with ${earlier.tx_id}: possible duplicate (same period, no independent lineage)`);
        } else later.flags.push(`resale of ${earlier.tx_id}`);
        continue;
      }
      if (close && a.price_usd === b.price_usd) b.flags.push(`duplicate of ${a.tx_id}`);
      else if (close && a.amount_basis && b.amount_basis && a.amount_basis !== b.amount_basis) {
        // One sale reported on two bases (for example the buyer's gross price and the seller's net
        // proceeds) is not contradictory. Both observations are kept; the buyer-price observation
        // represents the sale and the other is linked to it, so the sale is never counted twice.
        const [rep, other] = BASIS_ORDER.indexOf(a.amount_basis) <= BASIS_ORDER.indexOf(b.amount_basis) ? [a, b] : [b, a];
        rep.flags.push(`same sale as ${other.tx_id} (${other.amount_basis.replace(/_/g, ' ')})`);
        other.flags.push(`same sale as ${rep.tx_id} (${rep.amount_basis.replace(/_/g, ' ')})`);
        other.secondary_observation = true;
      }
      else if (close) { a.flags.push(`conflicts with ${b.tx_id}`); b.flags.push(`conflicts with ${a.tx_id}`); }
      // Same name, distant dates, no registry link: a possible repeat sale, not an established one.
      else b.flags.push(`possible resale (earlier sale ${a.tx_id}; not linked)`);
    }
  }
  for (const r of records) {
    const blockers = [];
    if (r.flags.some(f => /^(duplicate|superseded|conflicts|unresolved)/.test(f))) blockers.push('duplicate, superseded, conflicting or unresolved record');
    if (r.transaction_scope !== 'domain_only') blockers.push(`transaction scope: ${r.transaction_scope.replace(/_/g, ' ')}`);
    if (r.price_usd == null) blockers.push(r.fx_method);
    if (!['VERIFIED', 'REPORTED'].includes(r.evidence_status)) blockers.push(`evidence status ${r.evidence_status}`);
    if (r.evidence_class && !SALE_CLASSES.includes(r.evidence_class)) blockers.push(`evidence class: ${r.evidence_class.replace(/_/g, ' ')}`);
    if (r.amount_basis && !PRICE_BASES.includes(r.amount_basis)) blockers.push(`amount basis: ${r.amount_basis.replace(/_/g, ' ')}`);
    if (r.date_kind && r.date_kind !== 'closing_date') blockers.push(`date is a ${r.date_kind.replace(/_/g, ' ')}, not a closing date`);
    if (r.price_derivation && r.price_derivation !== 'stated') blockers.push(`price is ${r.price_derivation.replace(/_/g, ' ')}`);
    if (r.secondary_observation) blockers.push('another observation of the same sale represents it');
    if (r.evidence_quality && !CALIBRATION_QUALITY.includes(r.evidence_quality)) blockers.push(`evidence quality: ${r.evidence_quality.replace(/_/g, ' ')}`);
    if (r.transaction_type && r.transaction_type !== 'domain_only_settled') blockers.push(`transaction type: ${r.transaction_type.replace(/_/g, ' ')}`);
    if (r.permissions && !r.permissions.calibration) blockers.push('no calibration permission');
    const perm = p => !r.permissions || r.permissions[p] === true;
    // Each purpose is decided on its own permission; none is inferred from another.
    const ingestible = context === 'private' || perm('automated_ingestion');
    const notASale = NOT_A_SALE.includes(r.evidence_class) || ['unverified', 'conflicting', 'rejected'].includes(r.evidence_quality) || r.transaction_type === 'ask_bid_or_pending';
    r.primary_category = r.classification ? primaryCategory(r) : null;
    r.not_a_sale = notASale;
    r.ingestible = ingestible;
    // Display rights are judged apart from currency conversion: an original-currency amount may be
    // shown in a sales history even where no USD conversion exists.
    const displayRight = ingestible && !!r.display_eligible && !notASale && !(r.permissions && !r.permissions.public_display) && !['restricted', 'not_established'].includes(r.license_basis) && !blockers.some(b => /duplicate|superseded|unresolved/.test(b));
    r.display_right = displayRight;
    r.date_bounds = dateBounds(r);
    r.usable_for_display = displayRight && r.price_usd != null;
    // Aggregate description (market statistics) needs its own permission and counts each sale once.
    // In the public context it is also published, so it needs the display right as well.
    const describable = ingestible && !notASale && perm('descriptive_analysis') && !blockers.some(b => /duplicate|superseded|unresolved/.test(b)) && (context === 'private' || displayRight);
    r.usable_for_description = describable && r.price_usd != null && !r.secondary_observation && (!r.amount_basis || PRICE_BASES.includes(r.amount_basis));
    // Repeat-sale description compares original amounts, so it does not need a USD conversion.
    r.usable_for_sale_history = describable && r.sale_price != null && !r.secondary_observation && !r.flags.some(f => /^conflicts/.test(f));
    // Private validation: only in the private context, only with its own permission, and only for
    // records that could describe a completed domain-only sale. It does not need the calibration right.
    const saleBlockers = blockers.filter(b => !/calibration permission/.test(b));
    r.usable_for_validation = context === 'private' && r.permissions?.private_validation === true && saleBlockers.length === 0 && r.date_kind === 'closing_date' && PRICE_BASES.includes(r.amount_basis) && SALE_CLASSES.includes(r.evidence_class);
    if (!ingestible) blockers.push('no automated ingestion permission');
    r.usable_for_calibration = ingestible && !!r.calibration_eligible && r.evidence_status === 'VERIFIED' && blockers.length === 0 && ['exact', 'rounded'].includes(r.price_precision || 'exact')
      && r.date_kind === 'closing_date' && PRICE_BASES.includes(r.amount_basis) && SALE_CLASSES.includes(r.evidence_class);
    r.blockers = blockers;
  }
  return { ...pkg, context, records };
}

// One primary display category, derived at read time from the independent axes and never stored
// back: non-ASCII → IDN; meaning only with the suffix → semantic combination; digits → numeric;
// initials → acronym; place or person → geographic / personal name; a field term → that field;
// one general word → dictionary word; several words → compound; otherwise brandable.
export function primaryCategory(r) {
  const c = r.classification || {};
  const lex = String(c.lexical || '').toLowerCase();
  const label = (r.domain_unicode || r.domain || '').split('.')[0];
  if (/[^\x00-\x7f]/.test(label) || r.domain.split('.')[0].startsWith('xn--')) return 'idn';
  if (/semantic.*(combination|extension)|hack/.test(lex)) return 'semantic_combination';
  if (/^\d+$/.test(label) || /numeric/.test(lex) && !/alpha/.test(lex)) return 'numeric';
  if (/acronym|initial|letter/.test(lex)) return 'acronym';
  if (/geograph|place/.test(lex)) return 'geographic';
  if (/personal|person|surname|given name/.test(lex)) return 'personal_name';
  for (const field of ['scientific', 'medical', 'technical', 'industrial', 'financial']) if (lex.includes(field)) return field;
  if (/emerging|crypto|\bai\b/.test(lex)) return 'emerging_technology';
  if (/compound|multi|two|several/.test(lex)) return 'compound';
  if (/dictionary|single.*word|real word/.test(lex)) return 'dictionary_word';
  if (/brandable|coined|invented/.test(lex)) return 'brandable';
  return 'unclassified';
}

export async function loadEvidence(data, { mode = 'production', context = 'public' } = {}) {
  let pkg;
  try { pkg = await data.evidence(); } catch (e) {
    if (e?.code === 'NOT_PUBLISHED') return { state: 'not_published', records: [], counts: { records: 0, display: 0, calibration: 0 }, errors: [], note: 'No comparable-sales package is published while its source rights are reviewed, so no individual sales are shown.' };
    return { state: 'unavailable', records: [], errors: ['evidence package could not be loaded'] };
  }
  const errors = validatePackage(pkg, { mode });
  if (errors.length) return { state: 'rejected', records: [], errors, meta: pkg?.package_id || null };
  const norm = normalizePackage(pkg, { context });
  const calibration = norm.records.filter(r => r.usable_for_calibration).length;
  return {
    state: norm.records.length ? 'loaded' : 'empty',
    meta: { package_id: pkg.package_id, export_version: pkg.export_version, generated_at: pkg.generated_at, purpose: pkg.purpose, description: pkg.description, content_sha256: pkg.content_sha256 },
    context,
    records: norm.records,
    counts: { records: norm.records.length, display: norm.records.filter(r => r.usable_for_display).length, calibration },
    errors: [],
  };
}
