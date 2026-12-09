// DIVE module 7 — Market Intelligence.
//
// Input:  the approved evidence package (individual transactions) and,
//         optionally, an approved aggregate-statistics package (for example
//         descriptive figures from NameBio RetailStats or TLDStats, used
//         only for their permitted descriptive purposes).
// Output: descriptive statistics only — counts by extension and year,
//         price distributions, price bands, segments, venue and market-side
//         distinctions, evidence density for the query, exceptional
//         transactions, period coverage and documented repeat sales of the
//         same domain. No coefficient derived here enters a valuation.
//
// Time: no year is a fixed dividing line. Prices are shown in nominal USD as
// recorded; no inflation index or appreciation rate is applied. Period
// medians compare different domains, so a difference between periods may
// reflect what was sold and reported, not market movement. Only repeat sales
// of the same domain observe one asset at two dates, and even a repeat-sale
// pair is a single observation, not a trend.

import { PRICE_TIERS, ESTABLISHED_MECHANISMS } from './evidence.js';

const BANDS = PRICE_TIERS;

export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function describe(values) {
  const v = [...values].sort((a, b) => a - b);
  return { n: v.length, min: v[0] ?? null, p25: quantile(v, 0.25), median: quantile(v, 0.5), p75: quantile(v, 0.75), max: v[v.length - 1] ?? null };
}

function groupCount(records, key) {
  const m = new Map();
  for (const r of records) { const k = key(r) ?? 'unknown'; m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ key: String(k), n }));
}

// Documented repeat sales. A repeat sale is established only by an explicit registry link
// (`resale_of`) between two distinct transaction identities; a shared name and two dates are
// not enough. Unlinked sales of the same name are listed as unresolved, without any comparison.
// A linked step is compared only when both observations are commensurable: same original
// currency, same transaction classification, same amount basis, the same established detailed
// mechanism (an auction is not compared with a direct sale; an unknown mechanism is never
// assumed), domain-only scope and disclosed amounts.
// Otherwise the step is indeterminate and no ratio or direction is given. Amounts stay in their
// original currency and are never converted, adjusted for inflation or annualised.
const APPROX = ['rounded', 'approximate'];

// Only an observation that may be described is shown; a restricted one is never exposed (no
// amount, date, identifier or source), and no comparison is bridged across it.
function obs(r) {
  return { tx_id: r.tx_id, sale_date: r.sale_date || null, date_precision: r.sale_date_precision || r.date_precision, date_kind: r.date_kind || null,
    reported_date: r.reported_date || null, date_bounds: r.date_bounds || null,
    amount: r.sale_price, currency: r.currency, price_precision: r.price_precision || 'exact',
    transaction_type: r.transaction_type || null, transaction_mechanism: r.transaction_mechanism || null, amount_basis: r.amount_basis || null, transaction_scope: r.transaction_scope,
    market_side: r.market_side || null, venue_class: r.venue_class || null, marketplace: r.marketplace || null,
    source_reference: r.source_reference || null, lineage: r.lineage || null };
}

function monthIndex(ym) { const [y, m] = ym.split('-').map(Number); return y * 12 + (m - 1); }

// Elapsed time between two sales in months, as a range when either date is not exact to the month.
export function elapsedMonths(a, b) {
  const A = a.date_bounds, B = b.date_bounds;
  if (!A?.lo || !A?.hi || !B?.lo || !B?.hi) return null;
  const min = Math.max(0, monthIndex(B.lo) - monthIndex(A.hi)), max = monthIndex(B.hi) - monthIndex(A.lo);
  return { min, max, exact: min === max };
}

function step(a, b) {
  const reasons = [];
  if (a.currency !== b.currency) reasons.push(`different currencies (${a.currency}, ${b.currency})`);
  // The general classification and the detailed mechanism are separate conditions: matching
  // classifications (e.g. both settled domain-only sales) say nothing about how each was sold.
  if ((a.transaction_type || null) !== (b.transaction_type || null)) reasons.push('different transaction classifications');
  const ma = a.transaction_mechanism || null, mb = b.transaction_mechanism || null;
  if (!ESTABLISHED_MECHANISMS.includes(ma) || !ESTABLISHED_MECHANISMS.includes(mb)) reasons.push('detailed transaction mechanism not established for both sales');
  else if (ma !== mb) reasons.push(`different transaction mechanisms (${ma.replace(/_/g, ' ')}, ${mb.replace(/_/g, ' ')})`);
  if ((a.amount_basis || null) !== (b.amount_basis || null)) reasons.push('different amount bases');
  if (a.transaction_scope !== 'domain_only' || b.transaction_scope !== 'domain_only') reasons.push('not both domain-only');
  if ([a, b].some(r => r.sale_price == null || r.price_precision === 'undisclosed')) reasons.push('amount not disclosed');
  const out = { from: obs(a), to: obs(b), elapsed: elapsedMonths(a, b) };
  if (reasons.length) return { ...out, status: 'indeterminate', reasons, direction: null, nominalRatio: null, nominalChange: null, approximate: null, caveats: [] };
  // Exact stability needs two exact amounts; equal amounts with a rounded or approximate one are
  // only approximately unchanged. No percentage tolerance is applied.
  const approximate = APPROX.includes(a.price_precision) || APPROX.includes(b.price_precision);
  const direction = b.sale_price > a.sale_price ? 'higher' : b.sale_price < a.sale_price ? 'lower' : approximate ? 'approximately_unchanged' : 'exactly_unchanged';
  return {
    ...out, status: 'compared', reasons: [], direction, approximate,
    nominalChange: { amount: b.sale_price - a.sale_price, currency: a.currency },
    nominalRatio: Math.round((b.sale_price / a.sale_price) * 100) / 100,
    caveats: [
      a.market_side && b.market_side && a.market_side !== b.market_side ? 'different market sides' : null,
      a.venue_class && b.venue_class && a.venue_class !== b.venue_class ? 'different venue types' : null,
      approximate ? 'at least one amount is rounded or approximate' : null,
      !out.elapsed ? 'interval between sales not established' : null,
    ].filter(Boolean),
  };
}

export function repeatSales(records) {
  const byId = new Map(records.map(r => [r.tx_id, r]));
  const chains = [], unresolved = [];
  const inChain = new Set();
  const heads = records.filter(r => r.resale_of && byId.has(r.resale_of) && !records.some(x => x.resale_of === r.tx_id));
  for (const head of heads.sort((a, b) => a.domain.localeCompare(b.domain) || a.tx_id.localeCompare(b.tx_id))) {
    const list = [];
    for (let cur = head; cur; cur = cur.resale_of ? byId.get(cur.resale_of) : null) { list.unshift(cur); inChain.add(cur.tx_id); if (list.length > records.length) break; }
    const visible = list.filter(r => r.usable_for_sale_history);
    if (visible.length < 2) continue;
    const steps = [];
    for (let i = 1; i < visible.length; i++) {
      const a = visible[i - 1], b = visible[i];
      steps.push(b.flags.includes(`resale of ${a.tx_id}`)
        ? step(a, b)
        : { from: obs(a), to: obs(b), elapsed: elapsedMonths(a, b), status: 'indeterminate', reasons: ['not directly linked in the evidence available here'], direction: null, nominalRatio: null, nominalChange: null, approximate: null, caveats: [] });
    }
    chains.push({ domain: visible[0].domain, sales: visible.length, steps });
  }
  const byDomain = new Map();
  for (const r of records) if (r.usable_for_sale_history && !inChain.has(r.tx_id)) { if (!byDomain.has(r.domain)) byDomain.set(r.domain, []); byDomain.get(r.domain).push(r); }
  for (const [domain, list] of [...byDomain.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (list.length < 2) continue;
    unresolved.push({ domain, tx_ids: list.map(r => r.tx_id).sort(), reason: 'same name, but no registry link establishes these as distinct sales of one asset; not compared' });
  }
  const counts = { higher: 0, lower: 0, exactly_unchanged: 0, approximately_unchanged: 0, indeterminate: 0 };
  for (const c of chains) for (const st of c.steps) counts[st.status === 'compared' ? st.direction : 'indeterminate']++;
  return {
    domains: chains, unresolved, counts,
    note: chains.length
      ? 'Linked repeat sales only, in original currency as recorded; not converted, not adjusted for inflation and not annualised. A step is compared only when currency, transaction classification, amount basis and the detailed transaction mechanism match, and both mechanisms are established. The change can also reflect the buyer, venue, development of the name and which sales were reported. One pair, or a few, is not a market trend.'
      : 'No linked repeat sales of the same domain are available in the approved package.',
  };
}

export function analyzeMarket(evidence, query = null, comparables = null, aggregates = null) {
  const usable = (evidence?.records || []).filter(r => (r.usable_for_description ?? r.usable_for_display) && r.price_usd != null && r.transaction_scope === 'domain_only');
  const out = {
    state: usable.length ? 'descriptive' : 'no_evidence',
    package: evidence?.meta || null,
    transactions: usable.length,
    note: usable.length < 30 ? `Only ${usable.length} approved domain-only transaction(s) are available. Distributions from so few records describe the package, not the market.` : null,
  };
  if (usable.length) {
    const logs = usable.map(r => Math.log10(r.price_usd));
    const lq = describe(logs);
    const iqr = lq.p75 - lq.p25;
    out.priceDistribution = describe(usable.map(r => r.price_usd));
    out.priceBands = BANDS.map(([lo, hi, label]) => ({ band: label, n: usable.filter(r => r.price_usd >= lo && r.price_usd < hi).length })).filter(b => b.n);
    out.byExtension = groupCount(usable, r => '.' + r.extension);
    out.byYear = groupCount(usable, r => r.year).sort((a, b) => a.key.localeCompare(b.key));
    out.byVenue = groupCount(usable, r => r.venue_class);
    out.byMarketSide = groupCount(usable, r => r.market_side);
    out.byEvidence = groupCount(usable, r => r.evidence_status);
    out.medianByDecade = groupCount(usable, r => r.year ? `${Math.floor(r.year / 10) * 10}s` : null).map(g => ({
      decade: g.key, n: g.n,
      median: describe(usable.filter(r => r.year && `${Math.floor(r.year / 10) * 10}s` === g.key).map(r => r.price_usd)).median,
    }));
    const years = [...new Set(usable.map(r => r.year).filter(Boolean))].sort((a, b) => a - b);
    out.periodCoverage = {
      earliest: years[0] ?? null,
      latest: years[years.length - 1] ?? null,
      distinctYears: years.length,
      undated: usable.filter(r => !r.year).length,
      note: 'Period medians compare different domains; differences between periods can reflect which names were sold and publicly reported, transaction mechanisms and inflation, not only market movement. No trend is inferred from them.',
    };
    out.exceptional = usable.filter(r => Math.log10(r.price_usd) > lq.p75 + 1.5 * iqr || Math.log10(r.price_usd) < lq.p25 - 1.5 * iqr)
      .map(r => ({ domain: r.domain, price_usd: r.price_usd, sale_date: r.sale_date, rule: 'outside 1.5 × IQR of log10 prices in this package' }));
    out.selectionBias = usable.filter(r => r.price_usd >= 1e6).length / usable.length > 0.5
      ? 'Most approved transactions are publicly reported high-value sales. Public reporting favours large sales, so this package over-represents the top of the market.'
      : null;
    out.wholesaleRetail = out.byMarketSide.some(s => s.key === 'wholesale') && out.byMarketSide.some(s => s.key === 'retail')
      ? 'Both wholesale and retail transactions are present.'
      : 'Wholesale and retail cannot be compared: the package does not contain both market sides.';
  }
  out.repeatSales = repeatSales(evidence?.records || []);
  if (query?.identity?.label) {
    const ext = query.identity.suffix;
    out.queryContext = {
      sameExtension: usable.filter(r => r.extension === ext).length,
      relatedIndustry: comparables ? comparables.direct.length + comparables.strong.length + comparables.context.length : null,
      density: comparables ? (comparables.direct.length + comparables.strong.length >= 5 ? 'dense' : comparables.direct.length + comparables.strong.length ? 'sparse' : comparables.context.length ? 'context only' : 'none') : null,
    };
  }
  out.aggregates = aggregates?.datasets?.length
    ? aggregates.datasets.map(d => ({ source: d.source, source_url: d.source_url, retrieved_at: d.retrieved_at, license_basis: d.license_basis, period: d.period, metrics: d.metrics, note: 'Aggregate statistic: not an individual transaction.' }))
    : null;
  out.aggregateState = aggregates?.datasets?.length ? 'loaded' : 'none_approved';
  out.limitations = [
    'Descriptive statistics of the approved package only; no market-wide totals are inferred.',
    'Aggregate resources (for example NameBio RetailStats or TLDStats) are shown only after their use has been approved and are never treated as individual transactions.',
  ];
  return out;
}
