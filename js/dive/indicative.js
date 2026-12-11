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
// step down is reported and widens the range. Ineligible anchors are removed first.
export function selectAnchor(anchors, { extension, extensionClass, nameType, side, purpose, basis = 'completed_sale_gross' }) {
  const group = STRUCTURE_GROUP[nameType] || null;
  const typeOk = d => !d.segment?.name_types?.length || d.segment.name_types.some(t => STRUCTURE_GROUP[t] === group || t === nameType);
  const typed = d => !!d.segment?.name_types?.length;
  const steps = [
    ['extension and name type', d => d.segment?.extension === extension && typed(d) && typeOk(d)],
    ['extension', d => d.segment?.extension === extension && !typed(d)],
    ['extension class and name type', d => !d.segment?.extension && d.segment?.extension_class === extensionClass && typed(d) && typeOk(d)],
    ['extension class', d => !d.segment?.extension && d.segment?.extension_class === extensionClass && !typed(d)],
  ];
  const eligible = anchors.filter(d => usable(d) && !eligibilityProblem(d, { purpose, side, basis }));
  for (let level = 0; level < steps.length; level++) {
    const [label, ok] = steps[level];
    const found = eligible.filter(ok).sort((a, b) => b.n - a.n || String(a.id).localeCompare(String(b.id)));
    if (found.length) return { dataset: found[0], level, label };
  }
  return null;
}

// Profile level: the existing intrinsic level, which already counts each characteristic once.
export function indicativeEstimate({ identity, lexicalStatus, extensionClass, profileLevel, dimensions, context = {} }, anchors = [], { side = 'retail', purpose = 'release', basis = 'completed_sale_gross' } = {}) {
  if (!PURPOSES.includes(purpose)) throw new Error(`unknown purpose ${purpose}`);
  if (!['retail', 'wholesale', 'mixed'].includes(side)) throw new Error(`unknown side ${side}`);
  const remediation = [
    'Clear the rights to use a published price distribution for the segment (for example a marketplace or registry sales report) and record its source, period, sample size and price basis.',
    'Or approve an evidence package of completed sales with calibration rights for this extension and name type.',
    'Then test the position mapping on independent completed sales before release.',
  ];
  const sel = selectAnchor(anchors || [], { extension: identity.suffix, extensionClass, nameType: lexicalStatus, side, purpose, basis });
  const setAside = (anchors || []).map(d => ({ id: d?.id ?? null, problem: anchorProblem(d) || eligibilityProblem(d, { purpose, side, basis }) })).filter(x => x.problem);
  if (!sel) {
    return { state: 'no_anchor', method: INDICATIVE_METHOD, side, purpose, basis, released: false, setAside,
      reason: `No price distribution eligible for this purpose, price basis and market side (${side}) exists for this extension or its class, so no figure is given rather than an unsupported one.`, remediation };
  }
  const d = sel.dataset;
  // Each fallback step widens the band by one quantile on each side.
  const pos = POSITION[profileLevel] || POSITION.modest;
  const widen = (q, dir) => Q[Math.max(0, Math.min(Q.length - 1, Q.indexOf(q) + dir * sel.level))];
  const low = roundSig(d.quantiles[widen(pos.low, -1)]);
  const high = roundSig(d.quantiles[widen(pos.high, 1)]);
  const mid = roundSig(d.quantiles[pos.mid]);
  const idx = ORDER.indexOf(profileLevel);
  const neighbour = l => (l ? roundSig(d.quantiles[POSITION[l].mid]) : null);
  const mixed = side === 'mixed';
  return {
    state: 'indicative', method: INDICATIVE_METHOD, side, purpose, basis,
    central: mid, low, high,
        marketLabel: basis === 'completed_sale_reported' ? 'reported transaction amount reference: the amounts are as reported, without a stated gross or net basis' : mixed ? 'mixed reference: the source does not separate investor (wholesale) and end-user (retail) sales' : side === 'retail' ? 'end-user retail reference' : 'wholesale reference',
    released: false,
    releasable: purpose === 'release',
    anchor: { id: d.id, source: d.source, source_url: d.source_url || null, period: d.period, n: d.n, sample: d.sample, price_basis: d.price_basis, market_side: d.market_side, rights: d.rights, synthetic: !!d.synthetic, segment: sel.label, fallbackLevel: sel.level },
    setAside,
    contextSignals: contextSignals(context),
    drivers: (dimensions || []).map(x => ({ characteristic: x.label, rating: x.rating, basis: x.basis })),
    position: `${profileLevel} profile: central value at the ${pos.mid.slice(1)}th percentile of the anchor distribution, range ${widen(pos.low, -1).slice(1)}th–${widen(pos.high, 1).slice(1)}th percentile`,
    sensitivity: { oneLevelLower: neighbour(ORDER[idx - 1]), oneLevelHigher: neighbour(ORDER[idx + 1]) },
    assumptions: [
      'Unvalidated assumption: the name\'s profile is assumed to place it in the matching part of the price distribution of comparable names. This mapping has not been tested on independent sales and is not an approved valuation method.',
      ...(mixed ? ['This is a mixed-market figure: the source does not separate investor (wholesale) from end-user (retail) prices, so it is not a wholesale or retail estimate.'] : []),
      `Price basis: ${basis === 'completed_sale_net' ? 'net seller proceeds after fees' : basis === 'completed_sale_reported' ? 'completed-sale amounts as reported (gross or net not stated)' : 'gross completed-sale price'}.`,
      sel.level ? `No anchor exists for the exact segment; the broader segment "${sel.label}" is used and the range is widened.` : `Anchor segment: ${sel.label}.`,
      'Context signals are shown beside the figure and not applied automatically, because no effect size for them has been validated. Ownership never changes the figure.',
    ],
    limitations: [
      'An indicative value: a position in a named reference distribution of completed sales, shown with its basis, sample, period and uncertainty. It is not an observed sale, an asking price, an offer, a certified valuation or a guarantee of any negotiated price.',
      'A single sale depends on one buyer\'s need, the seller\'s urgency, timing and negotiation, and can be far below or above this range.',
      'Asking prices, offers and third-party appraisals are not sales and are not used.',
    ],
    remediation: purpose === 'release' ? [] : [`Computed for ${purpose === 'test' ? 'tests with synthetic data' : 'private validation'} only; it is never shown publicly.`],
  };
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
