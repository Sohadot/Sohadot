// DIVE — Indicative monetary estimate (prototype; release-gated).
//
// What it is: a rounded central value and range for what the name might sell for, read from a
// cleared price distribution ("anchor") for names like it. The name's profile chooses a position
// inside that distribution; nothing is multiplied, and no coefficient is invented.
//
// What it is not: an appraisal, a guaranteed price, an observed sale or an asking price. The
// realised price of one sale depends on one buyer's project fit, the seller's urgency, timing,
// negotiation and alternatives, and can fall far below or above any indication.
//
// Inputs:
//   - anchors: datasets in the "dive-indicative-anchors/1" format (below). Eligibility for the
//     purpose, price basis and market side is checked BEFORE ranking, so an ineligible anchor can
//     never displace an eligible one:
//       purpose "test"               synthetic fixtures only (never production evidence)
//       purpose "private_validation" rights.private_validation, not synthetic
//       purpose "release"            rights.production_calibration and rights.public_display,
//                                    not synthetic, with a source URL
//     The requested price basis (default gross completed-sale price) must match exactly; gross and
//     net are never substituted for each other. Market sides are strict: a retail or wholesale
//     estimate uses only anchors for that side, and a mixed-market source can only produce a
//     separately labelled "mixed" estimate.
//   - the profile ratings from valuation.profileDimensions() (linguistic, structural,
//     commercial specificity, extension); the queried extension and name type.
// Context signals (registration age, registrations on other extensions, development stage) are
// reported beside the figure with the direction they could plausibly point and are not applied:
// no effect size has been validated, so none is invented. The sensitivity shows what a one-level
// change of profile would mean. Never inputs: ownership of the name, owner asking prices, offers
// or third-party appraisals.
//
// Anchor dataset ("dive-indicative-anchors/1"):
//   { id, source, source_url, retrieved_at, period,
//     rights: { private_validation: bool, production_calibration: bool, public_display: bool },
//     synthetic: boolean, price_basis: "completed_sale_gross" | "completed_sale_net",
//     market_side: "retail" | "wholesale" | "mixed" (a source that does not separate the two),
//     sample: { description, provenance } — how the sales behind the quantiles were collected,
//     segment: { extension?: "com", extension_class?: "legacy_gtld", name_types?: [...] },
//     n: number of sales behind the quantiles, quantiles: { p10, p25, p50, p75, p90 } (USD) }

export const INDICATIVE_METHOD = 'segment-quantile-position/1';

// The profile picks a band inside the anchor distribution. This ordinal mapping is an explicit
// assumption to be tested; it is not a measured effect size.
const POSITION = {
  strong: { low: 'p50', mid: 'p75', high: 'p90' },
  moderate: { low: 'p25', mid: 'p50', high: 'p75' },
  modest: { low: 'p10', mid: 'p25', high: 'p50' },
  limited: { low: 'p10', mid: 'p10', high: 'p25' },
};
const ORDER = ['limited', 'modest', 'moderate', 'strong'];
const Q = ['p10', 'p25', 'p50', 'p75', 'p90'];

const STRUCTURE_GROUP = {
  dictionary_word: 'word', rare_word: 'word', multilingual_word: 'word',
  compound: 'phrase', geographic_compound: 'phrase', partial_compound: 'phrase', geographic: 'phrase',
  invented_pronounceable: 'coined', personal_name: 'coined', recognised_mark: 'coined',
  acronym: 'code', letter_string: 'code', numeric: 'code', alphanumeric: 'code', unpronounceable_string: 'code',
};

export function roundSig(x, sig = 2) {
  if (!(x > 0)) return null;
  const p = 10 ** (Math.floor(Math.log10(x)) - sig + 1);
  return Math.round(x / p) * p;
}

// completed_sale_reported: a completed sale whose amount is given as reported, without stating
// gross or net. A reported-basis distribution may mix gross and net amounts and says so.
export const COMPLETED_BASES = new Set(['completed_sale_gross', 'completed_sale_net', 'completed_sale_reported']);

// Why an anchor cannot be used, or null. A median alone is not a distribution: no range or
// position can be read from it, so such a report is set aside, not stretched into one.
export function anchorProblem(d) {
  if (!d || typeof d !== 'object') return 'not an anchor record';
  const q = d.quantiles || {};
  const given = Q.filter(k => q[k] !== undefined && q[k] !== null);
  if (given.length === 1 && given[0] === 'p50') return 'only a median is published; a range cannot be derived from it';
  if (given.length < Q.length) return `incomplete distribution (missing ${Q.filter(k => !given.includes(k)).join(', ')})`;
  if (!Q.every(k => typeof q[k] === 'number' && Number.isFinite(q[k]) && q[k] > 0)) return 'quantiles must be finite positive numbers';
  if (!Q.every((k, i) => i === 0 || q[k] >= q[Q[i - 1]])) return 'quantiles are not in increasing order';
  if (!COMPLETED_BASES.has(d.price_basis)) return `price basis "${d.price_basis ?? 'missing'}" is not a completed sale`;
  if (!['retail', 'wholesale', 'mixed'].includes(d.market_side)) return 'market side missing';
  if (!(Number.isInteger(d.n) && d.n > 0)) return 'sample size missing';
  if (!d.source || !d.period) return 'source or period missing';
  if (!d.sample?.provenance) return 'sample provenance missing';
  if (!d.rights || typeof d.rights !== 'object') return 'purpose-specific rights missing';
  return null;
}
const usable = d => anchorProblem(d) === null;

export const PURPOSES = ['test', 'private_validation', 'release'];

// Why a structurally valid anchor may not be used for this purpose, basis and side, or null.
export function eligibilityProblem(d, { purpose, basis, side }) {
  if (d.market_side !== side) return `market side is ${d.market_side}, not ${side}`;
  if (d.price_basis !== basis) return `price basis is ${d.price_basis}, not ${basis}`;
  if (purpose === 'test') return d.synthetic ? null : 'only synthetic fixtures are used in tests';
  if (d.synthetic) return 'synthetic test data is never evidence';
  if (purpose === 'private_validation') return d.rights.private_validation === true ? null : 'no private-validation right';
  if (purpose === 'release') {
    if (d.rights.production_calibration !== true) return 'no calibration right';
    if (d.rights.public_display !== true) return 'no public-display right';
    if (!d.source_url) return 'no source URL';
    return null;
  }
  return `unknown purpose ${purpose}`;
}

// The closest segment that has an eligible anchor, from the most specific to the broadest. Each
// step down is reported. Ineligible anchors are removed first.
export function selectAnchor(anchors, { extension, extensionClass, nameType, side, purpose, basis = 'completed_sale_gross' }) {
  const group = STRUCTURE_GROUP[nameType] || null;
  const typeOk = d => !d.segment?.name_types?.length || d.segment.name_types.some(t => STRUCTURE_GROUP[t] === group || t === nameType);
  const typed = d => !!d.segment?.name_types?.length;
  const steps = [
    ['extension and name type', d => d.segment?.extension === extension && typed(d) && typeOk(d)],
    ['extension', d => d.segment?.extension === extension && !typed(d)],
    ['extension class and name type', d => !d.segment?.extension && d.segment?.extension_class === extensionClass && typed(d) && typeOk(d)],
    ['extension class', d => !d.segment?.extension && d.segment?.extension_class === extensionClass && !typed(d)],
    // Only a source that itself publishes a whole-market distribution; never built here by
    // carrying sales of one extension over to another.
    ['whole-market reference', d => d.segment?.market === true],
  ];
  const eligible = anchors.filter(d => usable(d) && !eligibilityProblem(d, { purpose, side, basis }));
  for (let level = 0; level < steps.length; level++) {
    const [label, ok] = steps[level];
    const found = eligible.filter(ok).sort((a, b) => b.n - a.n || String(a.id).localeCompare(String(b.id)));
    if (found.length) return { dataset: found[0], level, label };
  }
  return null;
}

// Nearest comparable sales (first fallback step). Comparables are individual completed sales with
// the same eligibility rules as anchors (purpose rights, basis, market side, no synthetic data
// outside tests), on the same extension only. The distance is fixed: structure group, label
// length, profile level. At least COMPARABLE_K comparables are needed.
export const COMPARABLE_K = 5;
// A sale counts as a close comparable only within this distance: a different structure group
// uses the whole allowance, so such a sale must also match in length and profile.
export const COMPARABLE_MAX_DISTANCE = 1;
const LEVEL_INDEX = { limited: 0, modest: 1, moderate: 2, strong: 3 };
const labelOf = d => String(d).toLowerCase().split('.')[0];
export function comparableDistance(a, b) {
  return (STRUCTURE_GROUP[a.name_type] === STRUCTURE_GROUP[b.name_type] ? 0 : 1)
    + Math.abs(labelOf(a.domain).length - labelOf(b.domain).length) / 5
    + (a.extension === b.extension ? 0 : 1)
    + Math.abs((LEVEL_INDEX[a.profile_level] ?? 1.5) - (LEVEL_INDEX[b.profile_level] ?? 1.5)) / 3;
}
export function comparableProblem(c, { purpose, side, basis }) {
  if (!c || !(c.price_usd > 0) || !c.domain || !c.extension || !c.rights || typeof c.rights !== 'object') return 'not a usable comparable';
  return eligibilityProblem({ ...c, quantiles: null }, { purpose, side, basis });
}
export function selectComparables(comparables, target, { purpose, side, basis }) {
  const ok = (comparables || []).filter(c => c.extension === target.extension && labelOf(c.domain) !== labelOf(target.domain) && !comparableProblem(c, { purpose, side, basis })
    && comparableDistance(target, c) <= COMPARABLE_MAX_DISTANCE);
  if (ok.length < COMPARABLE_K) return null;
  return ok.slice().sort((a, b) => comparableDistance(target, a) - comparableDistance(target, b) || a.domain.localeCompare(b.domain)).slice(0, COMPARABLE_K);
}

// Profile level: the existing intrinsic level, which already counts each characteristic once.
export function indicativeEstimate({ identity, lexicalStatus, extensionClass, profileLevel, dimensions, context = {}, domain = null, comparables = null, modelBases = null, sales = null }, anchors = [], { side = 'retail', purpose = 'release', basis = 'completed_sale_gross' } = {}) {
  if (!PURPOSES.includes(purpose)) throw new Error(`unknown purpose ${purpose}`);
  if (!['retail', 'wholesale', 'mixed'].includes(side)) throw new Error(`unknown side ${side}`);
  const remediation = [
    'Clear the rights to use a published price distribution for the segment (for example a marketplace or registry sales report) and record its source, period, sample size and price basis.',
    'Or approve an evidence package of completed sales with calibration rights for this extension and name type.',
    'Then test the position mapping on independent completed sales before release.',
  ];
  // Step 1: nearest comparable sales on the same extension, when enough eligible ones exist.
  const near = domain ? selectComparables(comparables, { domain, extension: identity.suffix, name_type: lexicalStatus, profile_level: profileLevel }, { purpose, side, basis }) : null;
  const history = domain ? saleHistory(sales, { domain, purpose }) : null;
  const finish = est => ({ ...est, ...(history ? { saleHistory: history, divergence: divergenceNote(est, history) } : {}), comparableReferences: (near || []).map(c => ({ domain: c.domain, price_usd: c.price_usd, event_date: c.event_date ?? null, source: c.source ?? null, source_url: c.source_url ?? null, displayOnly: true })) });
  // Individual transaction prices are display-only; never use them to compute the estimate.
  const sel = selectAnchor(anchors || [], { extension: identity.suffix, extensionClass, nameType: lexicalStatus, side, purpose, basis });
  const setAside = (anchors || []).map(d => ({ id: d?.id ?? null, problem: anchorProblem(d) || eligibilityProblem(d, { purpose, side, basis }) })).filter(x => x.problem);
  if (!sel) {
    const mb = selectModelBasis(modelBases, { extension: identity.suffix, extensionClass, side, purpose, basis });
    if (mb) return finish(modelEstimate(mb, { side, purpose, basis, profileLevel, dimensions, context }));
    return finish({ state: 'no_anchor', blocker: 'No eligible comparable sales, reference distribution or model basis for this extension, market side and price basis (an open product gap, not a final outcome).', method: INDICATIVE_METHOD, side, purpose, basis, released: false, setAside,
      reason: `No price distribution eligible for this purpose, price basis and market side (${side}) exists for this extension or its class, so no figure is given rather than an unsupported one.`, remediation });
  }
  const d = sel.dataset;
  // The range is where 80% of the reference sales fell (p10–p90): its width comes from the
  // evidence, not from the fallback step. The profile only places the central value.
  const pos = POSITION[profileLevel] || POSITION.modest;
  const low = roundSig(d.quantiles.p10);
  const high = roundSig(d.quantiles.p90);
  const mid = roundSig(d.quantiles[pos.mid]);
  const idx = ORDER.indexOf(profileLevel);
  const neighbour = l => (l ? roundSig(d.quantiles[POSITION[l].mid]) : null);
  const mixed = side === 'mixed';
  return finish({
    state: 'indicative', method: INDICATIVE_METHOD, side, purpose, basis,
    central: mid, low, high,
        marketLabel: basis === 'completed_sale_reported' ? 'reported transaction amount reference: the amounts are as reported, without a stated gross or net basis' : mixed ? 'mixed reference: the source does not separate investor (wholesale) and end-user (retail) sales' : side === 'retail' ? 'end-user retail reference' : 'wholesale reference',
    released: false,
    releasable: purpose === 'release',
    evidenceLevel: { step: sel.level + 2, label: sel.label, scope: d.segment?.market === true ? 'whole-market reference' : 'segment reference', specific: false },
    anchor: { id: d.id, source: d.source, source_url: d.source_url || null, period: d.period, n: d.n, sample: d.sample, price_basis: d.price_basis, market_side: d.market_side, rights: d.rights, synthetic: !!d.synthetic, segment: sel.label, fallbackLevel: sel.level },
    setAside,
    contextSignals: contextSignals(context),
    drivers: (dimensions || []).map(x => ({ characteristic: x.label, rating: x.rating, basis: x.basis })),
    position: `${profileLevel} profile: central value at the ${pos.mid.slice(1)}th percentile of the reference distribution; the range is its 10th–90th percentile`,
    uncertainty: uncertaintyOf({ n: d.n, low: d.quantiles.p10, high: d.quantiles.p90, measured: d.measured_error ?? null }),
    sensitivity: { oneLevelLower: neighbour(ORDER[idx - 1]), oneLevelHigher: neighbour(ORDER[idx + 1]) },
    assumptions: [
      'Unvalidated assumption: the name\'s profile is assumed to place it in the matching part of the price distribution of comparable names. This mapping has not been tested on independent sales and is not an approved valuation method.',
      ...(mixed ? ['This is a mixed-market figure: the source does not separate investor (wholesale) from end-user (retail) prices, so it is not a wholesale or retail estimate.'] : []),
      `Price basis: ${basis === 'completed_sale_net' ? 'net seller proceeds after fees' : basis === 'completed_sale_reported' ? 'completed-sale amounts as reported (gross or net not stated)' : 'gross completed-sale price'}.`,
      sel.level ? `No reference exists for the exact segment; the broader segment "${sel.label}" is used. The range is that segment's own spread of sales.` : `Reference segment: ${sel.label}.`,
      `This is a ${d.segment?.market === true ? 'whole-market' : 'segment'} reference for names of this kind, not a valuation specific to this name.`,
      'Context signals are shown beside the figure and not applied automatically, because no effect size for them has been validated. Ownership never changes the figure.',
    ],
    limitations: [
      'An indicative value: a position in a named reference distribution of completed sales, shown with its basis, sample, period and uncertainty. It is not an observed sale, an asking price, an offer, a certified valuation or a guarantee of any negotiated price.',
      'A single sale depends on one buyer\'s need, the seller\'s urgency, timing and negotiation, and can be far below or above this range.',
      'Asking prices, offers and third-party appraisals are not sales and are not used.',
    ],
    remediation: purpose === 'release' ? [] : [`Computed for ${purpose === 'test' ? 'tests with synthetic data' : 'private validation'} only; it is never shown publicly.`],
  });
}

// Estimate from the nearest comparable sales: central value is their median, the range spans them.
// No profile position is applied: the comparables are already chosen by structure and profile.
function comparableEstimate(near, { side, purpose, basis, profileLevel, dimensions, context }) {
  const prices = near.map(c => c.price_usd).sort((a, b) => a - b);
  const mixed = side === 'mixed';
  return {
    state: 'indicative', method: INDICATIVE_METHOD, side, purpose, basis,
    central: roundSig(quantileOf(prices, 0.5)), low: roundSig(prices[0]), high: roundSig(prices[prices.length - 1]),
    marketLabel: basis === 'completed_sale_reported' ? 'reported transaction amount reference: the amounts are as reported, without a stated gross or net basis' : mixed ? 'mixed reference: the source does not separate investor (wholesale) and end-user (retail) sales' : side === 'retail' ? 'end-user retail reference' : 'wholesale reference',
    released: false, releasable: purpose === 'release',
    evidenceLevel: { step: 1, label: 'nearest comparable sales', scope: 'comparables chosen for this name', specific: true },
    comparables: near.map(c => ({ domain: c.domain, price_usd: c.price_usd, event_date: c.event_date ?? null, source: c.source ?? null, source_url: c.source_url ?? null, distance: null })),
    anchor: null, setAside: [],
    contextSignals: contextSignals(context),
    drivers: (dimensions || []).map(x => ({ characteristic: x.label, rating: x.rating, basis: x.basis })),
    position: `${profileLevel} profile: median and span of the ${near.length} nearest eligible comparable sales on this extension`,
    uncertainty: uncertaintyOf({ n: near.length, low: prices[0], high: prices[prices.length - 1], measured: null }),
    assumptions: [
      `Comparables are the ${near.length} eligible completed sales on this extension closest in structure, label length and assessed profile; the distance is fixed in advance, not tuned.`,
      `Price basis: ${basis === 'completed_sale_net' ? 'net seller proceeds after fees' : basis === 'completed_sale_reported' ? 'completed-sale amounts as reported (gross or net not stated)' : 'gross completed-sale price'}.`,
      'Context signals are shown beside the figure and not applied automatically, because no effect size for them has been validated. Ownership never changes the figure.',
    ],
    limitations: [
      'An indicative value from a small set of comparable sales; each sale reflects its own buyer, timing and channel, so a sale of this name can fall outside the span.',
      'Asking prices, offers and third-party appraisals are not sales and are not used.',
    ],
    remediation: purpose === 'release' ? [] : [`Computed for ${purpose === 'test' ? 'tests with synthetic data' : 'private validation'} only; it is never shown publicly.`],
  };
}
// Uncertainty from the evidence itself: sample size, how far apart the range ends are, and the
// measured holdout error where one exists. Never inferred from the fallback step alone.
function uncertaintyOf({ n, low, high, measured }) {
  return { basisSales: n, spreadFactor: low > 0 ? +(high / low).toFixed(1) : null,
    measuredError: measured ?? 'not measured for this basis',
    statement: `Based on ${n} sales; the high end of the range is about ${low > 0 ? Math.round(high / low) : '?'} times the low end. ${measured ? `Measured holdout error: ${measured}.` : 'Accuracy for this basis has not been measured.'}` };
}
const quantileOf = (sorted, p) => { const h = (sorted.length - 1) * p, lo = Math.floor(h), hi = Math.ceil(h); return sorted[lo] + (sorted[hi] - sorted[lo]) * (h - lo); };

// Model-based fallback (last step, used only when no comparable or reference distribution is
// eligible). A model basis is a cited published central statistic (a median sale price) for an
// extension, an extension class or the whole market, plus a cited dispersion (the ratios of the
// 10th and 90th percentiles to the median, from a named source or measured aggregate). Positions
// between them assume a log-normal shape; that assumption is stated, not fitted. Nothing is
// invented: without a configured, eligible basis no figure is produced and the gap is named.
const Z = { p10: -1.2816, p25: -0.6745, p50: 0, p75: 0.6745, p90: 1.2816 };
export function modelBasisProblem(b) {
  if (!b || typeof b !== 'object') return 'not a model basis';
  if (!(typeof b.median_usd === 'number' && b.median_usd > 0)) return 'published median missing';
  const r = b.dispersion || {};
  if (!(r.p10_ratio > 0 && r.p10_ratio < 1 && r.p90_ratio > 1)) return 'cited dispersion missing (p10 below and p90 above the median)';
  if (!r.source) return 'dispersion source missing';
  if (!b.source || !b.period) return 'source or period missing';
  if (!COMPLETED_BASES.has(b.price_basis)) return 'price basis is not a completed sale';
  if (!['retail', 'wholesale', 'mixed'].includes(b.market_side)) return 'market side missing';
  if (!b.rights || typeof b.rights !== 'object') return 'purpose-specific rights missing';
  const sc = b.scope || {};
  if (!sc.extension && !sc.extension_class && sc.market !== true) return 'scope missing';
  return null;
}
export function selectModelBasis(bases, { extension, extensionClass, side, purpose, basis }) {
  const ok = (bases || []).filter(b => !modelBasisProblem(b) && !eligibilityProblem({ ...b, quantiles: null }, { purpose, side, basis }));
  for (const [label, test] of [['extension', b => b.scope.extension === extension], ['extension class', b => !b.scope.extension && b.scope.extension_class === extensionClass], ['whole market', b => b.scope.market === true]]) {
    const found = ok.filter(test);
    if (found.length) return { basis: found[0], label };
  }
  return null;
}
function modelEstimate(sel, { side, purpose, basis, profileLevel, dimensions, context }) {
  const b = sel.basis, r = b.dispersion;
  const sigma = Math.log(r.p90_ratio / r.p10_ratio) / (2 * Z.p90);
  const centre = Math.log(b.median_usd) + (Math.log(r.p90_ratio) + Math.log(r.p10_ratio)) / 2;
  const at = q => Math.exp(centre + Z[q] * sigma);
  const pos = POSITION[profileLevel] || POSITION.modest;
  const low = b.median_usd * r.p10_ratio, high = b.median_usd * r.p90_ratio;
  return {
    state: 'indicative', method: INDICATIVE_METHOD, side, purpose, basis,
    central: roundSig(at(pos.mid)), low: roundSig(low), high: roundSig(high),
    marketLabel: 'model-based indicative estimate: no comparable sales or reference distribution was found for this name; computed from a published statistic under stated assumptions and not checked against market transactions',
    released: false, releasable: purpose === 'release',
    evidenceLevel: { step: 'model', label: `model from a published ${sel.label} statistic`, scope: 'model-based, assumption-driven', specific: false },
    anchor: { id: b.id, source: b.source, source_url: b.source_url || null, period: b.period, statistic: 'median', median_usd: b.median_usd, dispersion: r, scope: b.scope, rights: b.rights },
    setAside: [], contextSignals: contextSignals(context),
    drivers: (dimensions || []).map(x => ({ characteristic: x.label, rating: x.rating, basis: x.basis })),
    position: `${profileLevel} profile: central value at the ${pos.mid.slice(1)}th percentile of a modelled distribution around the published median`,
    uncertainty: uncertaintyOf({ n: b.n ?? null, low, high, measured: null }),
    sensitivity: { oneLevelLower: ORDER[ORDER.indexOf(profileLevel) - 1] ? roundSig(at(POSITION[ORDER[ORDER.indexOf(profileLevel) - 1]].mid)) : null,
      oneLevelHigher: ORDER[ORDER.indexOf(profileLevel) + 1] ? roundSig(at(POSITION[ORDER[ORDER.indexOf(profileLevel) + 1]].mid)) : null },
    assumptions: [
      `Monetary basis: the published median of ${b.source} (${b.period}) for ${sel.label === 'whole market' ? 'the whole market' : `this ${sel.label}`}, and the spread cited from ${r.source}.`,
      'Assumption: prices around that median follow a log-normal shape; the profile places the name at a percentile of it. Neither assumption has been checked against sales of names like this one.',
      `Price basis: ${basis === 'completed_sale_net' ? 'net seller proceeds after fees' : basis === 'completed_sale_reported' ? 'completed-sale amounts as reported (gross or net not stated)' : 'gross completed-sale price'}.`,
      'This is a general model, not a valuation specific to this name, a predicted sale or a favourable-sale price.',
    ],
    limitations: ['Not checked against market transactions: the figure can be far from any actual sale of this name.', 'Asking prices, offers and third-party appraisals are not sales and are not used.'],
    remediation: purpose === 'release' ? [] : [`Computed for ${purpose === 'test' ? 'tests with synthetic data' : 'private validation'} only; it is never shown publicly.`],
  };
}

// Reported sales of the exact domain, and of the same label on other extensions, shown apart from
// the estimate with their own amount, currency, date and source. An exact-domain sale is a direct
// reference; the estimate is not set equal to it, and a large difference is explained.
// The full canonical name a sale is matched on: lowercase, no scheme, path, trailing dot or
// leading "www.", and internationalised labels in their ASCII (Punycode) form, so "Example.COM.",
// "www.example.com" and an IDN in Unicode or Punycode each match their own name. The extension is
// part of the name: a sale of the same label on another extension never matches.
export function canonicalDomain(d) {
  let s = String(d ?? '').trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0].replace(/\.+$/, '');
  if (s.startsWith('www.') && s.split('.').length > 2) s = s.slice(4);
  if (!s || !s.includes('.')) return null;
  try { s = new URL(`http://${s}/`).hostname; } catch { return null; }
  return s.replace(/\.+$/, '') || null;
}

// Whether a documented past sale may be SHOWN for this purpose. Display is a separate right from
// computation: a public sale needs a public-display right and a source link, not a calibration
// right, and showing it never puts it into any calculation. Market side and price basis are not
// conditions of display and are never filled in from the scenario: an unknown one stays unknown.
// Internal records (test fixtures, private-validation records) never reach a public view.
export function displayProblem(x, purpose) {
  if (!x || !x.domain || x.amount === undefined || !x.rights || typeof x.rights !== 'object') return 'incomplete record';
  if (x.test_fact || x.republication) return 'test facts and republications are never shown as sales';
  if (purpose === 'test') return x.synthetic ? null : 'only synthetic fixtures are used in tests';
  if (x.synthetic) return 'synthetic test data is never shown';
  if (purpose === 'private_validation') return x.rights.private_validation === true ? null : 'no private-validation right';
  if (purpose === 'release') {
    if (x.rights.public_display !== true) return 'no public-display right';
    if (!x.source_url) return 'no source URL';
    return null;
  }
  return `unknown purpose ${purpose}`;
}

export function saleHistory(sales, { domain, purpose }) {
  const canon = canonicalDomain(domain);
  if (!canon) return { exactDomain: [], sameLabelOtherExtensions: [], repeatSales: false, note: 'No valid name to match past sales against.' };
  const label = labelOf(canon), ext = canon.split('.').slice(1).join('.');
  const ok = (sales || []).filter(x => !displayProblem(x, purpose));
  const view = x => ({ domain: x.domain, amount: x.amount, currency: x.currency ?? 'not stated', date: x.date ?? null, date_precision: x.date_precision ?? null,
    venue: x.venue ?? 'not stated', market_side: x.market_side ?? 'not stated', price_basis: x.price_basis ?? 'not stated',
    source: x.source ?? null, source_url: x.source_url ?? null, evidence: x.evidence ?? null });
  const byDate = (a, b) => String(b.date ?? '').localeCompare(String(a.date ?? ''));
  const keyed = ok.map(x => ({ x, c: canonicalDomain(x.domain) })).filter(k => k.c);
  const exact = keyed.filter(k => k.c === canon).map(k => k.x).sort(byDate).map(view);
  const other = keyed.filter(k => labelOf(k.c) === label && k.c.split('.').slice(1).join('.') !== ext).map(k => k.x).sort(byDate).map(view);
  // Several sales of the same name are kept as a sequence, newest first, each as reported; no trend
  // is inferred from them (amounts can differ in currency, basis, venue and terms).
  const repeatSales = exact.length > 1;
  return { exactDomain: exact, sameLabelOtherExtensions: other, repeatSales,
    displayOnly: true,
    note: 'Reported past sales, shown as reported; they are facts about this name and are not used to compute the estimate. A sale of the same label on another extension is a different asset and does not set this name\'s figure.'
      + (repeatSales ? ' This name has several reported sales; they are listed newest first, each as reported, and no trend is inferred from them.' : '') };
}
function divergenceNote(est, history) {
  const usd = history.exactDomain.find(x => typeof x.amount === 'number' && x.amount > 0 && /usd/i.test(String(x.currency)));
  if (!usd || est.state !== 'indicative') return null;
  const ratio = est.central / usd.amount;
  const year = String(usd.date ?? '').slice(0, 4) || 'an unstated date';
  if (ratio >= 0.5 && ratio <= 2) return `This name was reported sold for ${usd.amount} USD in ${year}; the estimate is within a factor of 2 of that sale.`;
  return `This name was reported sold for ${usd.amount} USD in ${year}; the estimate is about ${ratio > 1 ? Math.round(ratio) : Math.round(1 / ratio)} times ${ratio > 1 ? 'higher' : 'lower'}. Prices change with time, the market and the conditions of each sale; the estimate is not set equal to the past price, and the past sale is shown as reported.`;
}

// Contextual signals, reported with what they could plausibly indicate. None is applied.
export function contextSignals({ registrationAgeYears = null, otherExtensionsRegistered = null, otherExtensionsChecked = null, developmentStage = null } = {}) {
  const out = [];
  const add = (signal, observation, couldIndicate) => out.push({ signal, observation, couldIndicate, applied: false, why: 'No validated effect size; shown for judgement, not applied.' });
  add('Current registration age', registrationAgeYears === null ? 'not checked' : `${registrationAgeYears} years (current registration; not the first-ever registration)`,
    'Long continuous holding can reflect a holder\'s valuation of the name, but age alone does not show demand; a young name can be stronger than an old one.');
  add('Same name on other extensions', otherExtensionsRegistered === null ? 'not checked' : `registered on ${otherExtensionsRegistered} of ${otherExtensionsChecked} checked`,
    'Registrations elsewhere can show interest in the label, but they are often one holder\'s defensive registrations and are correlated, so they are not counted as independent demand.');
  add('Development', developmentStage || 'not observed', 'A developed site can add value to the name, but that value belongs to the site and is assessed separately, not added to the name\'s indication.');
  return out;
}
