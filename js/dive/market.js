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

import { PRICE_TIERS } from './evidence.js';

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
// currency, same transaction type, same amount basis, domain-only scope and disclosed amounts.
// Otherwise the step is indeterminate and no ratio or direction is given. Amounts stay in their
// original currency and are never converted, adjusted for inflation or annualised.
const APPROX = ['rounded', 'approximate'];

function step(a, b) {
  const reasons = [];
  if (!a.usable_for_sale_history) reasons.push('earlier sale not available for description');
  if (!b.usable_for_sale_history) reasons.push('later sale not available for description');
  if (a.currency !== b.currency) reasons.push(`different currencies (${a.currency}, ${b.currency})`);
  if ((a.transaction_type || null) !== (b.transaction_type || null)) reasons.push('different transaction mechanisms');
  if ((a.amount_basis || null) !== (b.amount_basis || null)) reasons.push('different amount bases');
  if (a.transaction_scope !== 'domain_only' || b.transaction_scope !== 'domain_only') reasons.push('not both domain-only');
  if ([a, b].some(r => r.sale_price == null || r.price_precision === 'undisclosed')) reasons.push('amount not disclosed');
  const obs = r => ({ tx_id: r.tx_id, sale_date: r.sale_date || null, date_precision: r.sale_date_precision || r.date_precision, date_kind: r.date_kind || null,
    reported_date: r.reported_date || null, sale_date_upper_bound: r.sale_date_upper_bound || null,
    amount: r.sale_price, currency: r.currency, price_precision: r.price_precision || 'exact',
    transaction_type: r.transaction_type || null, amount_basis: r.amount_basis || null, market_side: r.market_side || null, venue_class: r.venue_class || null });
  const out = { from: obs(a), to: obs(b), years: a.year && b.year ? b.year - a.year : null };
  if (reasons.length) return { ...out, status: 'indeterminate', reasons, direction: null, nominalRatio: null, approximate: null, caveats: [] };
  const approximate = APPROX.includes(a.price_precision) || APPROX.includes(b.price_precision);
  const direction = b.sale_price > a.sale_price ? 'higher' : b.sale_price < a.sale_price ? 'lower' : approximate ? 'approximately_unchanged' : 'unchanged';
  return {
    ...out, status: 'compared', reasons: [], direction, approximate,
    nominalRatio: Math.round((b.sale_price / a.sale_price) * 100) / 100,
    caveats: [
      a.market_side && b.market_side && a.market_side !== b.market_side ? 'different market sides' : null,
      a.venue_class && b.venue_class && a.venue_class !== b.venue_class ? 'different venue types' : null,
      approximate ? 'at least one amount is rounded or approximate' : null,
      out.years === null ? 'interval between sales not established' : null,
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
    for (let i = 1; i < list.length; i++) steps.push(step(list[i - 1], list[i]));
    chains.push({ domain: list[0].domain, sales: list.length, steps });
  }
  const byDomain = new Map();
  for (const r of records) if (r.usable_for_sale_history && !inChain.has(r.tx_id)) { if (!byDomain.has(r.domain)) byDomain.set(r.domain, []); byDomain.get(r.domain).push(r); }
  for (const [domain, list] of [...byDomain.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const linked = records.filter(r => r.domain === domain && inChain.has(r.tx_id));
    if (list.length + linked.length < 2) continue;
    unresolved.push({ domain, tx_ids: list.map(r => r.tx_id).sort(), reason: 'same name, but no registry link establishes these as distinct sales of one asset; not compared' });
  }
  const counts = { higher: 0, lower: 0, unchanged: 0, approximately_unchanged: 0, indeterminate: 0 };
  for (const c of chains) for (const st of c.steps) counts[st.status === 'compared' ? st.direction : 'indeterminate']++;
  return {
    domains: chains, unresolved, counts,
    note: chains.length
      ? 'Linked repeat sales only, in original currency as recorded; not converted, not adjusted for inflation and not annualised. A step is compared only when currency, transaction mechanism and amount basis match. The change can also reflect the buyer, venue, development of the name and which sales were reported. One pair, or a few, is not a market trend.'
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
