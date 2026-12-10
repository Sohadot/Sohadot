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
//   - anchors: datasets in the "dive-indicative-anchors/1" format (below). Only datasets whose
//     rights are cleared and that are not synthetic can support a released estimate.
//   - the profile ratings from valuation.profileDimensions() (linguistic, structural,
//     commercial specificity, extension); the queried extension and name type.
// Not inputs (contextual only, never a premium or discount): registration age, the number of
// other extensions on which the label is registered (often one holder's defensive
// registrations), ownership of the name, owner asking prices, offers, or third-party appraisals.
//
// Anchor dataset ("dive-indicative-anchors/1"):
//   { id, source, source_url, retrieved_at, period, rights_status: "CLEARED" | "PENDING" | …,
//     synthetic: boolean, price_basis: "completed_sale_gross" | "completed_sale_net" | …,
//     market_side: "retail" | "wholesale" | "mixed",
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

const usable = d => d && d.quantiles && Q.every(q => typeof d.quantiles[q] === 'number' && d.quantiles[q] > 0)
  && Q.every((q, i) => i === 0 || d.quantiles[q] >= d.quantiles[Q[i - 1]]);

// The closest segment that has an anchor, from the most specific to the broadest. Each step
// down is reported and widens the range.
export function selectAnchor(anchors, { extension, extensionClass, nameType, side }) {
  const group = STRUCTURE_GROUP[nameType] || null;
  const sideOk = d => d.market_side === side || d.market_side === 'mixed';
  const typeOk = d => !d.segment?.name_types?.length || d.segment.name_types.some(t => STRUCTURE_GROUP[t] === group || t === nameType);
  const typed = d => !!d.segment?.name_types?.length;
  const steps = [
    ['extension and name type', d => d.segment?.extension === extension && typed(d) && typeOk(d)],
    ['extension', d => d.segment?.extension === extension && !typed(d)],
    ['extension class and name type', d => !d.segment?.extension && d.segment?.extension_class === extensionClass && typed(d) && typeOk(d)],
    ['extension class', d => !d.segment?.extension && d.segment?.extension_class === extensionClass && !typed(d)],
  ];
  for (let level = 0; level < steps.length; level++) {
    const [label, ok] = steps[level];
    const found = anchors.filter(d => usable(d) && sideOk(d) && ok(d)).sort((a, b) => (b.n || 0) - (a.n || 0) || (a.market_side === side ? -1 : 1));
    if (found.length) return { dataset: found[0], level, label };
  }
  return null;
}

// Profile level: the existing intrinsic level, which already counts each characteristic once.
export function indicativeEstimate({ identity, lexicalStatus, extensionClass, profileLevel, dimensions }, anchors = [], { side = 'retail', release = false } = {}) {
  const remediation = [
    'Clear the rights to use a published price distribution for the segment (for example a marketplace or registry sales report) and record its source, period, sample size and price basis.',
    'Or approve an evidence package of completed sales with calibration rights for this extension and name type.',
    'Then test the position mapping on independent completed sales before release.',
  ];
  const sel = selectAnchor(anchors || [], { extension: identity.suffix, extensionClass, nameType: lexicalStatus, side });
  if (!sel) {
    return { state: 'no_anchor', method: INDICATIVE_METHOD, side, released: false,
      reason: 'No cleared price distribution exists for this extension or its class, so no figure is given rather than an unsupported one.', remediation };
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
  const releasable = d.rights_status === 'CLEARED' && !d.synthetic;
  return {
    state: 'indicative', method: INDICATIVE_METHOD, side,
    central: mid, low, high,
    released: release && releasable,
    releasable,
    anchor: { id: d.id, source: d.source, period: d.period, n: d.n, price_basis: d.price_basis, market_side: d.market_side, rights_status: d.rights_status, synthetic: !!d.synthetic, segment: sel.label, fallbackLevel: sel.level },
    drivers: (dimensions || []).map(x => ({ characteristic: x.label, rating: x.rating, basis: x.basis })),
    position: `${profileLevel} profile: central value at the ${pos.mid.slice(1)}th percentile of the anchor distribution, range ${widen(pos.low, -1).slice(1)}th–${widen(pos.high, 1).slice(1)}th percentile`,
    sensitivity: { oneLevelLower: neighbour(ORDER[idx - 1]), oneLevelHigher: neighbour(ORDER[idx + 1]) },
    assumptions: [
      'The name\'s profile is assumed to place it in the matching part of the price distribution of comparable names; this ordinal mapping has not yet been tested on independent sales.',
      sel.level ? `No anchor exists for the exact segment; the broader segment "${sel.label}" is used and the range is widened.` : `Anchor segment: ${sel.label}.`,
      'Registration age, registrations on other extensions and ownership do not change the figure.',
    ],
    limitations: [
      'An indication of a typical sale for names like this one, not an appraisal or a guaranteed price.',
      'A single sale depends on one buyer\'s need, the seller\'s urgency, timing and negotiation, and can be far below or above this range.',
      'Asking prices, offers and third-party appraisals are not sales and are not used.',
    ],
    remediation: releasable ? [] : ['This anchor is not cleared for release (rights pending or synthetic test data); the figure can be used only for private testing.', ...remediation],
  };
}
