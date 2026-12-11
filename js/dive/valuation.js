// DIVE module 12 — SOHADOT Multidimensional Domain Valuation Framework.
//
// Six independent dimensions. They are never added together:
//   1 Intrinsic characteristics  — non-monetary profile of the name itself
//   2 Wholesale market value     — from calibration (investor-to-investor)
//   3 Retail market value        — from calibration (end-user)
//   4 Strategic acquisition value — buyer-specific; indicators only
//   5 Development potential      — possibilities from meaning (no price)
//   6 Developed digital asset value — requires evidence of development
// A monetary range appears only when the calibration module is active and
// the evidence is sufficient; otherwise the dimension states why not.

import { scoringView } from './lexical.js';
import { estimate } from './calibration.js';
import { indicativeEstimate, saleHistory, similarSales } from './indicative.js';
import { provisionalEstimate, provisionalView } from './provisional.js';

export function intrinsicProfile(ctx) {
  const { identity, semantic } = ctx;
  const lexical = scoringView(ctx.lexical);
  const knownName = ctx.lexical.status === 'recognised_mark';
  const factors = [];
  const f = (name, value, effect, basis) => factors.push({ name, value, effect, basis });
  f('Length', `${identity.length} characters`, identity.length <= 6 ? 'positive' : identity.length <= 12 ? 'neutral' : 'negative', 'character count');
  f('Lexical status', lexical.status.replace(/_/g, ' '), ['dictionary_word', 'compound', 'acronym', 'geographic', 'numeric'].includes(lexical.status) ? 'positive' : lexical.status === 'unpronounceable_string' ? 'negative' : 'neutral', knownName ? 'lexical module (structural reading); the brand indicator is reported under risk and is not scored' : 'lexical module');
  if (lexical.pronounceability) f('Pronunciation', lexical.pronounceability.level.replace('_', ' '), lexical.pronounceability.level === 'pronounceable' ? 'positive' : lexical.pronounceability.level === 'not_applicable' ? 'neutral' : 'negative', 'structural pronounceability test');
  f('Semantic clarity', semantic.clarity.level, semantic.clarity.level === 'clear' ? 'positive' : ['ambiguous', 'obscure'].includes(semantic.clarity.level) ? 'negative' : 'neutral', semantic.clarity.reason);
  f('Memorability', semantic.memorability.level, semantic.memorability.level === 'high' ? 'positive' : semantic.memorability.level === 'low' ? 'negative' : 'neutral', semantic.memorability.reasons.join(', '));
  f('Extension', `.${identity.suffixUnicode} (${semantic.extensionFit.className})`, semantic.extensionFit.level === 'aligned' ? 'positive' : ['mismatch', 'restricted'].includes(semantic.extensionFit.level) ? 'negative' : 'neutral', semantic.extensionFit.reason);
  if (semantic.coherence) f('Phrase coherence', semantic.coherence.level, semantic.coherence.level === 'coherent' ? 'positive' : 'negative', semantic.coherence.reason);
  if (lexical.characters.hyphens) f('Hyphens', String(lexical.characters.hyphens), 'negative', 'character analysis');
  // The level comes from four separately rated characteristics, each counted once, so that
  // correlated observations (pronunciation, clarity, memorability, coherence) do not add up.
  // Commercial specificity is only rated when the meaning links to an industry: a name with no
  // fixed industry is open, which is neither better nor worse. These are descriptive bands,
  // not calibrated weights, and no price is derived from them.
  const dims = profileDimensions(identity, lexical, semantic);
  const rated = dims.filter(d => d.rating !== 'open');
  const lows = rated.filter(d => d.rating === 'low').length;
  const get = id => dims.find(d => d.id === id).rating;
  const highs = rated.filter(d => d.rating === 'high' && d.id !== 'extension').length;
  const level = get('linguistic') === 'low' || lows >= 2 ? 'limited'
    : get('linguistic') === 'high' && get('structural') === 'high' && lows === 0 ? 'strong'
      : highs >= 1 && lows === 0 ? 'moderate' : 'modest';
  return { level, dimensions: dims, factors, rule: 'Four characteristics are rated separately (linguistic, structural, commercial specificity, extension). strong = high linguistic and structural ratings and no low rating; moderate = at least one high linguistic, structural or commercial rating and no low rating; modest = no such high rating, or one low rating; limited = low linguistic rating or two low ratings. The observations below explain the ratings; they are not counted again. Descriptive only: no price is derived from this profile.' };
}

const LINGUISTIC_HIGH = new Set(['dictionary_word', 'compound', 'geographic', 'geographic_compound', 'multilingual_word', 'acronym', 'personal_name']);

export function profileDimensions(identity, lexical, semantic) {
  const words = lexical.segments.filter(s => s.kind === 'word');
  const pron = lexical.pronounceability?.level;
  const coh = semantic.coherence;
  const clear = semantic.clarity.level === 'clear';
  // Linguistic: what kind of name it is and how cleanly it reads.
  // A very short code is said letter by letter or digit by digit (N-F-L, three-M, eight-eight-eight),
  // so pronounceability does not apply to it, and a short form is neither rewarded nor penalised
  // for being an initialism, a number or a letter–digit code: its meaning comes from what it stands for.
  const ch = lexical.characters || {};
  const short = identity.length >= 2 && identity.length <= 4 && !ch.hyphens;
  const spelledCode = short && pron !== 'pronounceable';
  const codeKind = ch.allDigits ? 'number' : ch.digits ? 'letter–digit code' : 'initialism';
  let linguistic, lb;
  if (spelledCode) {
    linguistic = 'medium'; lb = `a short ${codeKind}, read ${ch.allDigits ? 'digit' : 'letter'} by ${ch.allDigits ? 'digit' : 'letter'}: its meaning depends on what it stands for`;
  } else if (lexical.status === 'unpronounceable_string' || coh?.level === 'weak' || (pron === 'unpronounceable' && !['acronym', 'letter_string', 'numeric'].includes(lexical.status))) {
    linguistic = 'low'; lb = lexical.status === 'unpronounceable_string' ? 'a string that is hard to read or say' : coh?.level === 'weak' ? coh.reason : 'hard to pronounce';
  } else if (lexical.status === 'invented_pronounceable' && pron === 'pronounceable' && identity.length <= 7) {
    // A dictionary word is not assumed better than a coined name: a short, easily pronounced
    // coined name is distinctive in its own way.
    linguistic = 'high'; lb = 'a short, pronounceable coined name with no fixed meaning';
  } else if (lexical.status === 'alphanumeric' && !words.length) {
    linguistic = 'low'; lb = 'a letter–digit code with no recognised word';
  } else if (LINGUISTIC_HIGH.has(lexical.status) && clear && !words.some(w => w.text.length <= 2 && !w.functionWord && words.length > 1) && (!coh || (coh.level === 'coherent' && !coh.viaSecondary)) && (pron === 'pronounceable' || lexical.status === 'acronym')) {
    linguistic = 'high'; lb = `${lexical.status.replace(/_/g, ' ')} with a clear meaning${coh ? ' and a natural phrase' : ''}`;
  } else {
    linguistic = 'medium';
    const short = words.length > 1 && words.find(w => w.text.length <= 2 && !w.functionWord);
    lb = short ? `the part "${short.text}" is a short abbreviation or symbol whose reading is uncertain` : !clear ? `meaning is ${semantic.clarity.level}: ${semantic.clarity.reason}` : coh && coh.level !== 'coherent' ? coh.reason : coh?.viaSecondary ? coh.reason
      : `${lexical.status.replace(/_/g, ' ')}: distinctive, but its meaning must be built by use`;
  }
  // Structural: length and composition.
  const n = Math.max(words.length, 1);
  // Mixing letters and digits only lowers the structure of a longer name, where it breaks the reading.
  const mixed = ch.digits && !ch.allDigits && !short;
  const structural = identity.length > 15 || n >= 3 || ch.hyphens || mixed ? 'low'
    : (identity.length <= 8 && n === 1) || (identity.length <= 10 && n === 2) ? 'high' : 'medium';
  const sb = `${identity.length} characters, ${n === 1 ? 'one part' : `${n} parts`}${lexical.characters?.hyphens ? ', hyphenated' : ''}${mixed ? ', letters mixed with digits' : ''}`;
  // Commercial specificity: whether the meaning names an industry or trade.
  const direct = semantic.industries.filter(i => i.strength === 'direct');
  const commercial = direct.length ? 'high' : semantic.industries.length ? 'medium' : 'open';
  const cb = direct.length ? `names ${direct.map(i => i.label).join(', ')} directly` : semantic.industries.length ? `linked to ${semantic.industries.map(i => i.label).join(', ')}` : 'no fixed industry: open to any business';
  // Extension: fit between the meaning and the extension.
  const fit = semantic.extensionFit.level;
  const extension = fit === 'aligned' ? 'high' : ['mismatch', 'restricted'].includes(fit) ? 'low' : 'medium';
  return [
    { id: 'linguistic', label: 'Linguistic', rating: linguistic, basis: lb },
    { id: 'structural', label: 'Structural', rating: structural, basis: sb },
    { id: 'commercial', label: 'Commercial specificity', rating: commercial, basis: cb },
    { id: 'extension', label: 'Extension', rating: extension, basis: `.${identity.suffixUnicode}: ${semantic.extensionFit.reason}` },
  ];
}

// Public view of the indicative estimate: figures are removed unless the release gate is open and
// the estimate was computed for the "release" purpose (only release-eligible anchors).
export function indicativeView(est, cfg) {
  const gateOpen = !!cfg?.release_authorized && cfg?.validation_status === 'ACCEPTED';
  if (gateOpen && est.purpose === 'release' && est.state === 'indicative') return { ...est, released: true };
  // Comparable sales, past sales of the name and the model basis carry prices, so they are removed
  // with the figure.
  const { central, low, high, sensitivity, comparables, saleHistory, similarSales, divergence, anchor, ...rest } = est;
  const safeAnchor = anchor ? { id: anchor.id, source: anchor.source, period: anchor.period, n: anchor.n, segment: anchor.segment, fallbackLevel: anchor.fallbackLevel } : anchor;
  // A documented past sale cleared for public display stays visible as a fact about the name even
  // when no estimate is released: display rights are separate from calibration rights. Only the
  // public (release) path keeps it; test and private records never reach a view.
  const facts = est.purpose === 'release' ? {
    ...(saleHistory?.exactDomain?.length || saleHistory?.sameLabelOtherExtensions?.length ? { saleHistory } : {}),
    ...(similarSales?.length ? { similarSales } : {}) } : {};
  if (est.state !== 'indicative') return { ...rest, ...facts, ...(anchor === undefined ? {} : { anchor: safeAnchor }), released: false };
  return { ...rest, ...facts, anchor: safeAnchor, state: 'withheld', released: false,
    reason: est.purpose === 'release' ? 'An eligible anchor exists, but the method has not passed independent validation and release has not been authorised.' : 'Computed for private use only.' };
}

export function multidimensionalValuation(ctx, calibrationConfig, activation) {
  const { identity, comparables, commercial, development, crossTld } = ctx;
  const intrinsic = intrinsicProfile(ctx);
  const fin = identity.status === 'reserved'
    ? { state: 'not_applicable', reasons: ['Reserved names cannot be registered or sold.'] }
    : estimate(ctx, comparables, calibrationConfig, activation);
  const finDim = side => {
    if (fin.state === 'not_applicable') return { state: 'not_applicable', summary: 'Not applicable', reasons: fin.reasons };
    if (fin.state === 'inactive') return { state: 'evidence_insufficient', summary: 'No validated estimate: insufficient validated evidence', reasons: fin.reasons, comparableState: comparables.explanation };
    const d = fin[side];
    if (d.state !== 'estimated') return { state: 'evidence_insufficient', summary: 'No validated estimate: insufficient comparable evidence', reasons: [d.reason], comparableState: comparables.explanation };
    return { state: 'estimated', summary: `$${d.low.toLocaleString('en-US')} – $${d.high.toLocaleString('en-US')}`, low: d.low, high: d.high, coverage: d.coverage, basis: d.basis, n: d.n, method: fin.method };
  };
  const strategicIndicators = commercial.strategic || [];
  const devStage = development.stage;
  return {
    note: 'The six dimensions answer different questions and are never added together.',
    dimensions: [
      { id: 'intrinsic', title: 'Intrinsic domain characteristics', kind: 'qualitative', state: 'assessed', summary: `${intrinsic.level[0].toUpperCase()}${intrinsic.level.slice(1)} intrinsic profile`, detail: intrinsic },
      { id: 'wholesale', title: 'Wholesale market value', kind: 'monetary', ...finDim('wholesale'), definition: 'What a domain investor would typically pay, based on investor-market transactions.' },
      { id: 'retail', title: 'Retail market value', kind: 'monetary', ...finDim('retail'), definition: 'What an end user would typically pay, based on end-user transactions.' },
      { id: 'strategic', title: 'Strategic acquisition value', kind: 'buyer-specific', state: 'indicators_only', summary: strategicIndicators.length ? `${strategicIndicators.length} strategic indicator(s)` : 'No strategic indicator observed', indicators: strategicIndicators, definition: 'What the name is worth to one specific buyer for whom it is unusually important. It cannot be estimated without that buyer and is never inferred from market data.' },
      { id: 'development', title: 'Development potential', kind: 'qualitative', state: 'assessed', summary: development.possibilities.length ? `${development.possibilities.length} defensible development path(s)` : 'No clear development path from meaning', possibilities: development.possibilities, definition: 'What the name could become. Potential is not value: it is realised only through development.' },
      { id: 'developed', title: 'Developed digital asset value', kind: 'evidence-gated', state: ['functional', 'developed', 'revenue'].includes(devStage) ? 'evidence_insufficient' : 'not_applicable', summary: ['functional', 'developed', 'revenue'].includes(devStage) ? 'A website responds, but traffic, users and revenue were not measured' : 'Not applicable: no evidence of development', definition: 'The value of a working site or business on the name. It requires evidence of actual development, usage or revenue.' },
    ],
    financial: fin,
    indicative: (() => {
      const cfg = calibrationConfig?.indicative;
      if (identity.status === 'reserved' || !cfg) return null;
      const xs = crossTld?.summary;
      const context = {
        registrationAgeYears: ctx.registration?.currentRegistrationAgeYears ?? null,
        otherExtensionsRegistered: xs && xs.checked ? xs.registered : null,
        otherExtensionsChecked: xs && xs.checked ? xs.checked : null,
        developmentStage: development?.stage || null,
      };
      const input = { identity, lexicalStatus: scoringView(ctx.lexical).status, extensionClass: ctx.semantic.extensionFit.extensionClass, profileLevel: intrinsic.level, dimensions: intrinsic.dimensions, context,
        domain: identity.registrable?.ascii || null, comparables: cfg.comparables || [], modelBases: cfg.model_bases || [], sales: cfg.exact_sales || [] };
      return { method: cfg.method_version, gate: cfg.release_gate,
        retail: indicativeView(indicativeEstimate(input, cfg.anchors, { side: 'retail', purpose: 'release' }), cfg),
        wholesale: indicativeView(indicativeEstimate(input, cfg.anchors, { side: 'wholesale', purpose: 'release' }), cfg),
        // A mixed-market source never stands in for a side: it is reported on its own, labelled.
        mixed: indicativeView(indicativeEstimate(input, cfg.anchors, { side: 'mixed', purpose: 'release' }), cfg) };
    })(),
    // Provisional conditional sale-price model: a separate release status (PROVISIONAL_MODEL), never
    // ACCEPTED. Past and similar sales are attached for display only and never read by the model.
    provisional: (() => {
      const pm = calibrationConfig?.provisional_model;
      if (!pm) return null;
      const lexical = scoringView(ctx.lexical);
      const est = provisionalEstimate({ identity, lexical, recognisedMark: ctx.lexical.status === 'recognised_mark', dimensions: intrinsic.dimensions }, pm, { purpose: 'release' });
      const ind = calibrationConfig?.indicative || {};
      const domain = identity.registrable?.ascii || null;
      const history = domain ? saleHistory(ind.exact_sales || [], { domain, purpose: 'release' }) : null;
      const similar = domain ? similarSales(ind.comparables || [], { domain, extension: identity.suffix, name_type: lexical.status, profile_level: intrinsic.level }, { purpose: 'release' }) : [];
      const view = provisionalView(est, pm);
      return { ...view,
        ...(history?.exactDomain?.length || history?.sameLabelOtherExtensions?.length ? { saleHistory: history, divergence: provisionalDivergence(view, history) } : {}),
        ...(similar.length ? { similarSales: similar } : {}) };
    })(),
    crossTldNote: crossTld ? 'Cross-TLD observations inform strategic indicators only; they do not change any monetary dimension.' : null,
  };
}

// Why the provisional figure differs from a documented past sale of the same name, when it does.
function provisionalDivergence(view, history) {
  const usd = history.exactDomain.find(x => typeof x.amount === 'number' && x.amount > 0 && /usd/i.test(String(x.currency)));
  if (!usd || !view.released || !(view.central > 0)) return null;
  const ratio = view.central / usd.amount;
  const year = String(usd.date ?? '').slice(0, 4) || 'an unstated date';
  if (ratio >= 0.5 && ratio <= 2) return `This name was reported sold for ${usd.amount.toLocaleString('en-US')} USD in ${year}; the provisional estimate is within a factor of 2 of that sale.`;
  return `This name was reported sold for ${usd.amount.toLocaleString('en-US')} USD in ${year}; the provisional estimate is about ${ratio > 1 ? Math.round(ratio) : Math.round(1 / ratio)} times ${ratio > 1 ? 'higher' : 'lower'}. The model prices a name from general characteristics and never from its own past sale; one sale reflects one buyer, one time and one set of terms. The documented sale is the stronger fact about this name.`;
}
