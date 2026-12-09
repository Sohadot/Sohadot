// DIVE module 12a — Financial calibration framework.
//
// Separates feature extraction (lexical/semantic), comparable retrieval
// (comparables.js), market segmentation (segmentOf), financial estimation
// (estimate) and uncertainty (validation residuals). The estimator is
// deliberately simple and testable: the median log price of calibration-
// eligible A (then B) comparables, widened by residual quantiles measured
// on independent evidence. It stays INACTIVE until every activation
// condition in data/dive/calibration.json is met.

export function segmentOf(profile) {
  const ext = profile.identity?.extension?.class || 'unknown';
  const struct = profile.lexical?.status || 'unknown';
  const len = profile.identity?.length ?? 0;
  return `${ext}|${struct}|${len <= 4 ? 'short' : len <= 10 ? 'medium' : 'long'}`;
}

export function activationState(config, evidenceCounts, holdoutStatus = 'NOT_READY') {
  const reasons = [];
  const a = config?.activation || {};
  if (!config) reasons.push('No calibration configuration is published.');
  if (a.requires_calibration_eligible_records && !(evidenceCounts?.calibration > 0)) reasons.push('No approved transaction is cleared for financial calibration (verification and modelling rights are required).');
  if (a.requires_holdout_status && holdoutStatus !== a.requires_holdout_status) reasons.push(`The independent holdout is ${holdoutStatus.replace('_', ' ').toLowerCase()}; it must be ${a.requires_holdout_status.toLowerCase()} before any estimate is validated.`);
  if (a.requires_validation_report_status && config?.validation_report?.status !== a.requires_validation_report_status) reasons.push('No validation report has been accepted for this method.');
  for (const k of ['min_comparables_per_estimate', 'min_segment_validation_sample', 'max_interval_ratio']) {
    if (a[k] === null || a[k] === undefined) { reasons.push('Activation thresholds have not been set by General Management.'); break; }
  }
  return { active: reasons.length === 0, reasons };
}

const sig2 = x => { if (!x) return x; const p = Math.pow(10, Math.floor(Math.log10(x)) - 1); return Math.round(x / p) * p; };

export function estimate(profile, comparables, config, activation) {
  if (!activation.active) return { state: 'inactive', reasons: activation.reasons };
  const a = config.activation;
  const report = config.validation_report;
  const pick = side => {
    const pool = comparables.calibrationInputs.filter(c => side === 'any' || c.market_side === side);
    const A = pool.filter(c => c.relevance === 'A');
    return A.length >= a.min_comparables_per_estimate ? A : pool;
  };
  const segment = segmentOf(profile);
  const resid = report.residuals?.[segment] && report.residuals[segment].n >= a.min_segment_validation_sample ? report.residuals[segment] : report.residuals?.all;
  const out = { state: 'estimated', segment, method: config.method_version, residualBasis: resid === report.residuals?.all ? 'all segments' : `segment ${segment}` };
  for (const side of ['wholesale', 'retail']) {
    const comps = pick(side);
    if (comps.length < a.min_comparables_per_estimate || !resid) {
      out[side] = { state: 'insufficient_evidence', reason: `${comps.length} eligible ${side} comparable(s); at least ${a.min_comparables_per_estimate} are required.` };
      continue;
    }
    const logs = comps.map(c => Math.log10(c.price_usd)).sort((x, y) => x - y);
    const mid = logs.length % 2 ? logs[(logs.length - 1) / 2] : (logs[logs.length / 2 - 1] + logs[logs.length / 2]) / 2;
    const low = Math.pow(10, mid + resid.q_low), high = Math.pow(10, mid + resid.q_high);
    if (high / low > a.max_interval_ratio) {
      out[side] = { state: 'insufficient_evidence', reason: `The validated uncertainty for this segment is too wide (×${Math.round(high / low)}) to publish a range.` };
      continue;
    }
    out[side] = { state: 'estimated', low: sig2(low), high: sig2(high), coverage: resid.coverage, n: comps.length, basis: comps.map(c => c.tx_id) };
  }
  return out;
}

// Own-domain sales history as a possible future estimation input (private, inactive).
// Each earlier sale of the queried domain is assessed for eligibility and comparability; the
// output is evidence for a reviewer and for private validation, never a number used here. An
// earlier sale never sets a floor, a ceiling or an appreciation multiplier.
export function assessOwnHistory(ownRecords, { now = new Date() } = {}) {
  const items = ownRecords.map(r => {
    const limits = [];
    if (!r.usable_for_calibration) limits.push('not cleared for financial calibration');
    if (r.transaction_scope && r.transaction_scope !== 'domain_only') limits.push('not a domain-only sale');
    if (r.transaction_type && r.transaction_type !== 'domain_only_settled') limits.push(`mechanism: ${r.transaction_type.replace(/_/g, ' ')}`);
    if (r.date_kind && r.date_kind !== 'closing_date') limits.push('no closing date');
    const hi = r.date_bounds?.hi;
    const ageMonths = hi ? (now.getUTCFullYear() * 12 + now.getUTCMonth()) - (Number(hi.slice(0, 4)) * 12 + Number(hi.slice(5, 7)) - 1) : null;
    return { tx_id: r.tx_id, currency: r.currency, amount: r.sale_price, date_bounds: r.date_bounds || null, ageMonthsAtLeast: ageMonths, eligibleForPrivateTesting: limits.length === 0, limits };
  });
  return {
    items,
    considerations: [
      'Time since the sale and changes in the sector, the concept and the extension since then',
      'Changes in development, content, rights and commercial positioning of the domain',
      'Whether the earlier transaction scope and mechanism match a current domain-only sale',
      'Leakage: in validation only sales dated before the holdout sale may be used',
    ],
    rule: 'An earlier sale is evidence about that transaction only. It never sets a current floor, ceiling or appreciation multiplier.',
    active: false,
  };
}
