// DIVE — Provisional conditional sale-price model (assumption-based; separately release-gated).
//
// What it answers: if this name sells, at about what price, under stated assumptions. It is a
// conditional price indication, not a probability of sale, an appraisal, an offer or an observed
// price. A separate qualitative label describes how readily a buyer might be found.
//
// How it works (every number comes from the versioned configuration, never from this file):
//   1. Scale. A lawful published aggregate (a median of publicly reported sales) is used, in this
//      scenario, as an UPPER-TAIL reference; that the reported sales are the top of the market is an
//      assumption. An explicit reporting-selection assumption maps it to an assumed ordinary-market
//      reference median:
//        reported sales = the top fraction q of completed sales, prices log-normal with spread s,
//        so the reported median sits at the (1 - q/2) quantile and
//        reference median = published median / exp(s * z(1 - q/2)).
//      The assumption grid (q, s) gives the scale sensitivity shown beside the figure.
//   2. Position. The name's own characteristics multiply the reference: linguistic clarity,
//      structure, commercial specificity, fit between meaning and extension, the extension's
//      market, and premium signals (very short common words or codes). Factors multiply; a
//      padded or unclear name cannot add its way up, and there is no ceiling.
//   3. Range. A residual spread that widens with the name's position and with missing signals.
// Individual transactions are never inputs: no sale price, comparable or past sale of this name
// changes any figure (sales are displayed separately). Ownership, asking prices, offers and
// third-party appraisals are never inputs.
// Abstention: a recognised commercial identity (brand) is not priced, because its value depends
// on the brand holder; reserved names are not applicable.

export const PROVISIONAL_SCHEMA = 'dive-provisional-model/1';
export const PROVISIONAL_RELEASE_STATUS = 'PROVISIONAL_MODEL';

const Z90 = 1.2815515655446004;

// Inverse standard normal CDF (Acklam's rational approximation; |error| < 1.2e-9).
export function normInv(p) {
  if (!(p > 0 && p < 1)) throw new Error('probability out of range');
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - lo) return -normInv(1 - p);
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// Two significant figures, in whole dollars (never below $1).
export function roundSig(x, sig = 2) {
  if (!(x > 0)) return null;
  const p = 10 ** (Math.floor(Math.log10(x)) - sig + 1);
  return Math.max(1, Math.round(Math.round(x / p) * p));
}

// Assumed ordinary-market reference median from the published upper-tail median.
export function referenceMedian(publishedMedian, q, s) {
  return publishedMedian / Math.exp(s * normInv(1 - q / 2));
}

// Why a model configuration cannot be used, or null. Structural checks only; rights are checked
// separately so that a test fixture and a release configuration are told apart.
export function provisionalConfigProblem(m) {
  if (!m || typeof m !== 'object') return 'no provisional model configured';
  if (m.schema !== PROVISIONAL_SCHEMA) return `schema must be ${PROVISIONAL_SCHEMA}`;
  if (!m.model_version) return 'model version missing';
  const r = m.scale_reference || {};
  if (!(r.published_median_usd > 0)) return 'published reference median missing';
  if (!r.source || !r.source_url || !r.period || !r.license) return 'reference source, URL, period or licence missing';
  if (r.role !== 'upper_tail_reference') return 'the published reference must be declared an upper-tail reference';
  const a = m.scale_assumption || {};
  const okQ = x => x > 0 && x < 1, okS = x => x > 0 && x < 5;
  if (!okQ(a.reported_share) || !okS(a.log_spread)) return 'scale assumption (reported share, log spread) missing';
  if (!Array.isArray(a.sensitivity_grid?.reported_share) || !a.sensitivity_grid.reported_share.every(okQ)
    || !Array.isArray(a.sensitivity_grid?.log_spread) || !a.sensitivity_grid.log_spread.every(okS)) return 'scale sensitivity grid missing';
  const f = m.factors || {};
  for (const k of ['linguistic', 'structural', 'commercial', 'extension_fit']) {
    if (!f[k] || typeof f[k] !== 'object' || !Object.values(f[k]).every(v => v > 0)) return `factor table ${k} missing`;
  }
  if (!f.extension_market?.by_extension || !f.extension_market?.by_class || !(f.extension_market.unprofiled > 0)) return 'extension market factors missing';
  if (!Array.isArray(f.premium_signals)) return 'premium signal table missing';
  const rs = m.residual_spread || {};
  if (!(rs.base > 0) || !(rs.per_missing_signal >= 0) || !(rs.per_log_position >= 0) || !(rs.unprofiled_extension >= 0)) return 'residual spread missing';
  if (!Array.isArray(m.likelihood_labels) || !m.likelihood_labels.length) return 'likelihood labels missing';
  if (!m.rights || typeof m.rights !== 'object') return 'rights missing';
  return null;
}

// Release needs a lawful computational right on the reference and a public-display right.
export function provisionalRightsProblem(m, purpose) {
  if (purpose === 'test') return m.synthetic ? null : 'only synthetic fixtures are used in tests';
  if (m.synthetic) return 'synthetic test data is never evidence';
  if (purpose === 'release') {
    if (m.rights.computation !== true) return 'no computational-use right for the reference';
    if (m.rights.public_display !== true) return 'no public-display right for the reference';
    return null;
  }
  return `unknown purpose ${purpose}`;
}

// Premium signals: very short common words and short codes, which sell in a different part of the
// market. Each signal is an explicit configured multiplier; the first matching signal applies.
function premiumSignal(signals, { label, status, words, characters }) {
  const len = label.length;
  const one = words.length === 1 && words[0].text.length === len;
  const kind = characters?.allDigits ? 'numeric' : characters?.digits ? 'alphanumeric' : 'letters';
  for (const s of signals) {
    if (s.min_length && len < s.min_length) continue;
    if (s.max_length && len > s.max_length) continue;
    if (s.name_types && !s.name_types.includes(status)) continue;
    if (s.single_word && !one) continue;
    if (s.character_kinds && !s.character_kinds.includes(kind)) continue;
    if (characters?.hyphens) continue;
    return s;
  }
  return null;
}

const ORDER = ['low', 'medium', 'high'];

// The weak-string class: a demonstrably incoherent string with none of the positive signals a
// buyer could look for. Every condition is required; an unknown meaning alone never qualifies.
// Returns the reasons it qualifies, or null.
export function weakStringClass(wc, { label, lexical, dims, premium }) {
  if (!wc) return null;
  const status = lexical?.status;
  if (!wc.name_types.includes(status)) return null;
  if (label.length < wc.min_length) return null;
  const ch = lexical?.characters || {};
  if (ch.allDigits || ch.hyphens) return null;
  // Positive evidence of incoherence is required; missing reading data never qualifies a name.
  //   letter strings: the structural test found the string unpronounceable;
  //   letter–digit strings: every run of letters is at most two letters or has no vowel, so the
  //   letters cannot form a word or syllable (qz7vx, 8xkcdq, a1b2c3), unlike abc12 or web3.
  if (status === 'unpronounceable_string' && lexical?.pronounceability?.level !== 'unpronounceable') return null;
  if (status === 'alphanumeric') {
    const runs = label.toLowerCase().match(/[a-z]+/g) || [];
    if (!runs.length || !/\d/.test(label)) return null;
    if (!runs.every(r => r.length <= 2 || !/[aeiouy]/.test(r))) return null;
  }
  const segs = lexical?.segments || [];
  if (segs.some(w => w.kind === 'word' && (w.text.length >= 3 || w.geo || w.multilingual || w.given || w.surname || w.translation))) return null;
  if ((lexical?.recognised || []).length) return null;
  if (dims.commercial && dims.commercial.rating !== 'open') return null;
  if (premium) return null;
  return [
    status === 'alphanumeric' ? 'a letter–digit string with no recognised word' : 'a letter string that is hard to read or say, with no recognised word',
    'no acronym, place, personal name or multilingual reading',
    'no link to an industry',
    `${label.length} characters: not a short, scarce form`,
  ];
}

// The conditional price indication for one name.
//   input: { identity, lexical (scoring view), dimensions (valuation.profileDimensions), domain,
//            sales (exact_sales; display only), comparables (display only) }
export function provisionalEstimate(input, model, { purpose = 'release' } = {}) {
  const base = { estimateType: 'provisional_model', purpose, releaseStatus: PROVISIONAL_RELEASE_STATUS, validated: false };
  const cp = provisionalConfigProblem(model);
  if (cp) return { ...base, state: 'not_configured', reason: cp };
  const rp = provisionalRightsProblem(model, purpose);
  if (rp) return { ...base, state: 'not_eligible', reason: rp, modelVersion: model.model_version };
  const { identity, lexical } = input;
  if (!identity || identity.status === 'reserved') return { ...base, state: 'not_applicable', reason: 'Reserved names cannot be registered or sold.', modelVersion: model.model_version };
  if (identity.scripts?.confusable) {
    return { ...base, state: 'abstained', modelVersion: model.model_version,
      reason: 'Not priced: the name uses characters from another script that look like Latin letters (a possible homograph). Look-alike names are associated with phishing and impersonation, so no price is given.' };
  }
  if (input.recognisedMark || lexical?.status === 'recognised_mark') {
    return { ...base, state: 'abstained', modelVersion: model.model_version,
      reason: 'Not priced: the name matches a recognised commercial identity. Its value depends on the rights holder and on trademark constraints, which a general model cannot price.' };
  }
  const f = model.factors;
  const dims = Object.fromEntries((input.dimensions || []).map(d => [d.id, d]));
  const missing = [];
  const applied = [];
  const factorOf = (id, table, rating, label, basis) => {
    if (rating === undefined || rating === null || table[rating] === undefined) {
      missing.push(label);
      applied.push({ id, label, rating: 'not assessed', multiplier: 1, basis: 'signal missing: neutral multiplier assumed and the range widened' });
      return 1;
    }
    applied.push({ id, label, rating, multiplier: table[rating], basis });
    return table[rating];
  };
  const fitRating = dims.extension?.rating === 'high' ? 'aligned' : dims.extension?.rating === 'low' ? 'mismatch' : dims.extension?.rating === 'medium' ? 'neutral' : null;
  let mult = 1;
  mult *= factorOf('linguistic', f.linguistic, dims.linguistic?.rating, 'Linguistic clarity', dims.linguistic?.basis);
  mult *= factorOf('structural', f.structural, dims.structural?.rating, 'Structure', dims.structural?.basis);
  mult *= factorOf('commercial', f.commercial, dims.commercial?.rating, 'Commercial specificity', dims.commercial?.basis);
  mult *= factorOf('extension_fit', f.extension_fit, fitRating, 'Fit between meaning and extension', dims.extension?.basis);
  // Extension market: an assumed relative factor with .com as the reference (1.0).
  const ext = identity.suffix;
  const cls = identity.extension?.class || null;
  const em = f.extension_market;
  const extKnown = em.by_extension[ext] !== undefined;
  const classKnown = !extKnown && cls && em.by_class[cls] !== undefined;
  const extFactor = extKnown ? em.by_extension[ext] : classKnown ? em.by_class[cls] : em.unprofiled;
  applied.push({ id: 'extension_market', label: 'Extension market', rating: `.${identity.suffixUnicode || ext}`, multiplier: extFactor,
    basis: extKnown ? `assumed factor for .${ext}, relative to .com` : classKnown ? `assumed factor for its class (${cls.replace(/_/g, ' ')}), relative to .com` : 'extension not profiled: a low assumed factor and a wider range' });
  mult *= extFactor;
  const label = String(identity.label || identity.registrable?.ascii?.split('.')[0] || '').toLowerCase();
  const words = (lexical?.segments || []).filter(s => s.kind === 'word');
  const prem = premiumSignal(f.premium_signals, { label, status: lexical?.status, words, characters: lexical?.characters });
  if (prem) { applied.push({ id: 'premium', label: 'Premium signal', rating: prem.id, multiplier: prem.multiplier, basis: prem.description }); mult *= prem.multiplier; }
  const weak = weakStringClass(model.weak_class, { label, lexical, dims, premium: prem });
  if (weak) {
    const wc = model.weak_class, bound = wc.display_upper_usd;
    const lowest = model.likelihood_labels[model.likelihood_labels.length - 1];
    const g = model.scale_assumption.sensitivity_grid;
    return {
      ...base, state: 'provisional', modelVersion: model.model_version, method: model.method, priceClass: wc.id,
      central: null, low: null, high: null, upperBound: bound, currency: 'USD',
      label: `${model.model_label || 'Provisional model estimate'} (model ${model.model_version}); not validated against sales`,
      conditional: `Under $${bound} if it sells: the name is in the weak-string class, shown as under $${bound} in every scale scenario.`,
      classification: { id: wc.id, reasons: weak, basis: wc.basis },
      likelihoodOfSale: { level: lowest.level, statement: lowest.statement, note: 'An unvalidated qualitative signal from the same characteristics; not a probability.' },
      factors: applied, positionMultiplier: +mult.toFixed(3), missingSignals: missing,
      scale: null,
      sensitivity: { scale: { scenarios: g.reported_share.flatMap(q => g.log_spread.map(sp => ({ reportedShare: q, logSpread: sp, display: `< $${bound}` }))) },
        factors: [], statement: `Scale scenarios (assumptions, not a confidence interval): under $${bound} in every scenario, because the class is set by the name's characteristics, not by the scale.` },
      reference: { source: model.scale_reference.source, source_url: model.scale_reference.source_url, release_tag: model.scale_reference.release_tag ?? null, period: model.scale_reference.period, license: model.scale_reference.license, attribution: model.scale_reference.attribution, statistic: model.scale_reference.statistic, role: model.scale_reference.role, n: model.scale_reference.n ?? null },
      assumptions: [wc.basis, ...(model.assumptions || [])],
      limitations: model.limitations || [],
    };
  }

  const a = model.scale_assumption, ref = model.scale_reference;
  const refMedian = referenceMedian(ref.published_median_usd, a.reported_share, a.log_spread);
  const centralRaw = refMedian * mult;
  const rs = model.residual_spread;
  const spread = rs.base + rs.per_missing_signal * missing.length + (extKnown || classKnown ? 0 : rs.unprofiled_extension) + rs.per_log_position * Math.max(0, Math.log(mult));
  const low = centralRaw * Math.exp(-Z90 * spread), high = centralRaw * Math.exp(Z90 * spread);
  // Scale sensitivity: the same name under every (q, s) pair of the assumption grid.
  const grid = [];
  for (const q of a.sensitivity_grid.reported_share) for (const s of a.sensitivity_grid.log_spread) grid.push({ reportedShare: q, logSpread: s, central: roundSig(referenceMedian(ref.published_median_usd, q, s) * mult) });
  const centrals = grid.map(g => g.central);
  // Factor sensitivity: each rated characteristic one level lower and higher.
  const factorSensitivity = ['linguistic', 'structural'].filter(id => dims[id] && f[id][dims[id].rating] !== undefined).map(id => {
    const i = ORDER.indexOf(dims[id].rating), cur = f[id][dims[id].rating];
    const at = r => (r && f[id][r] !== undefined ? roundSig(centralRaw / cur * f[id][r]) : null);
    return { characteristic: id, oneLevelLower: at(ORDER[i - 1]), oneLevelHigher: at(ORDER[i + 1]) };
  });
  const likelihood = model.likelihood_labels.find(l => mult >= l.min_multiplier) || model.likelihood_labels[model.likelihood_labels.length - 1];
  return {
    ...base, state: 'provisional', modelVersion: model.model_version, method: model.method,
    central: roundSig(centralRaw), low: roundSig(low), high: roundSig(high), currency: 'USD',
    priceClass: 'modelled',
    label: `${model.model_label || 'Provisional model estimate'} (model ${model.model_version}); not validated against sales`,
    conditional: 'If the name sells, about this price under the model\'s assumptions. It does not say whether or when it will sell.',
    likelihoodOfSale: { level: likelihood.level, statement: likelihood.statement, note: 'An unvalidated qualitative signal from the same characteristics; not a probability.' },
    factors: applied, positionMultiplier: +mult.toFixed(3), missingSignals: missing,
    scale: { referenceMedianUsd: roundSig(refMedian), publishedMedianUsd: ref.published_median_usd, reportedShare: a.reported_share, logSpread: a.log_spread,
      statement: `Assumed ordinary-market reference: about $${roundSig(refMedian).toLocaleString('en-US')} for a name with neutral characteristics on .com, derived from the published median of reported sales ($${ref.published_median_usd.toLocaleString('en-US')}) under the assumption that reported sales are the top ${Math.round(a.reported_share * 100)}% of completed sales with a log spread of ${a.log_spread}.` },
    sensitivity: { scale: { lowestCentral: Math.min(...centrals), highestCentral: Math.max(...centrals), grid }, factors: factorSensitivity,
      statement: `Scale scenarios (assumptions, not a confidence interval): under the other scale assumptions in the grid the central value would range from $${Math.min(...centrals).toLocaleString('en-US')} to $${Math.max(...centrals).toLocaleString('en-US')}.` },
    reference: { source: ref.source, source_url: ref.source_url, release_tag: ref.release_tag ?? null, period: ref.period, license: ref.license, attribution: ref.attribution, statistic: ref.statistic, role: ref.role, n: ref.n ?? null },
    assumptions: model.assumptions || [],
    limitations: model.limitations || [],
  };
}

// Public view: a figure only when the provisional release switch is on and the estimate was
// computed for release. The release status is PROVISIONAL_MODEL, never ACCEPTED.
export function provisionalView(est, model) {
  const on = model?.release?.provisional_release_authorized === true && model?.release?.status === PROVISIONAL_RELEASE_STATUS;
  if (on && est.purpose === 'release' && est.state === 'provisional') return { ...est, released: true };
  if (est.state !== 'provisional') return { ...est, released: false };
  const { central, low, high, sensitivity, scale, factors, ...rest } = est;
  return { ...rest, state: 'withheld', released: false,
    reason: est.purpose === 'release' ? 'The provisional model is configured, but its release switch is off.' : 'Computed for tests only.' };
}
