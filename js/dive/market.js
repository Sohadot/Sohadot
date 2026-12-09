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

// Documented repeat sales: the same domain with two or more usable sales at
// different dates. Each consecutive pair reports the nominal prices, the years
// between them and the observed direction. 'unchanged' means an identical
// nominal price; no tolerance band is invented. No annualised rate is given.
export function repeatSales(usable) {
  const byDomain = new Map();
  for (const r of usable) {
    if (!r.sale_date || r.secondary_observation) continue;
    if (!byDomain.has(r.domain)) byDomain.set(r.domain, []);
    byDomain.get(r.domain).push(r);
  }
  const out = [];
  for (const [domain, list] of [...byDomain.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.sale_date.localeCompare(b.sale_date) || a.tx_id.localeCompare(b.tx_id));
    const steps = [];
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      steps.push({
        from: { tx_id: a.tx_id, sale_date: a.sale_date, price_usd: a.price_usd, transaction_type: a.transaction_type || null, market_side: a.market_side || null },
        to: { tx_id: b.tx_id, sale_date: b.sale_date, price_usd: b.price_usd, transaction_type: b.transaction_type || null, market_side: b.market_side || null },
        years: a.year && b.year ? b.year - a.year : null,
        nominalRatio: Math.round((b.price_usd / a.price_usd) * 100) / 100,
        direction: b.price_usd > a.price_usd ? 'higher' : b.price_usd < a.price_usd ? 'lower' : 'unchanged',
        comparability: [
          a.market_side && b.market_side && a.market_side !== b.market_side ? 'different market sides' : null,
          a.venue_class && b.venue_class && a.venue_class !== b.venue_class ? 'different venue types' : null,
          a.amount_basis && b.amount_basis && a.amount_basis !== b.amount_basis ? 'different amount bases' : null,
        ].filter(Boolean),
      });
    }
    out.push({ domain, sales: list.length, steps });
  }
  return {
    domains: out,
    note: out.length
      ? 'Nominal USD as recorded; not adjusted for inflation. A repeat sale observes one domain at two dates, but the price change can also reflect the buyer, venue, transaction mechanism and development of the name. One pair is not a market trend.'
      : 'No domain in the approved package has two or more usable sales at different dates.',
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
    out.repeatSales = repeatSales(usable);
    out.exceptional = usable.filter(r => Math.log10(r.price_usd) > lq.p75 + 1.5 * iqr || Math.log10(r.price_usd) < lq.p25 - 1.5 * iqr)
      .map(r => ({ domain: r.domain, price_usd: r.price_usd, sale_date: r.sale_date, rule: 'outside 1.5 × IQR of log10 prices in this package' }));
    out.selectionBias = usable.filter(r => r.price_usd >= 1e6).length / usable.length > 0.5
      ? 'Most approved transactions are publicly reported high-value sales. Public reporting favours large sales, so this package over-represents the top of the market.'
      : null;
    out.wholesaleRetail = out.byMarketSide.some(s => s.key === 'wholesale') && out.byMarketSide.some(s => s.key === 'retail')
      ? 'Both wholesale and retail transactions are present.'
      : 'Wholesale and retail cannot be compared: the package does not contain both market sides.';
  }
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
