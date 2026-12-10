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

function rate(positives, negatives) {
  if (negatives >= 2) return 'limited';
  if (positives >= 3 && negatives === 0) return 'strong';
  if (positives >= 2) return 'moderate';
  return negatives ? 'limited' : 'moderate';
}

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
  const pos = factors.filter(x => x.effect === 'positive').length, neg = factors.filter(x => x.effect === 'negative').length;
  return { level: rate(pos, neg), factors, rule: 'strong = at least 3 positive and no negative factors; limited = 2 or more negative factors; otherwise moderate. Descriptive only: no price is derived from this profile.' };
}

export function multidimensionalValuation(ctx, calibrationConfig, activation) {
  const { identity, comparables, commercial, development, crossTld } = ctx;
  const intrinsic = intrinsicProfile(ctx);
  const fin = identity.status === 'reserved'
    ? { state: 'not_applicable', reasons: ['Reserved names cannot be registered or sold.'] }
    : estimate(ctx, comparables, calibrationConfig, activation);
  const finDim = side => {
    if (fin.state === 'not_applicable') return { state: 'not_applicable', summary: 'Not applicable', reasons: fin.reasons };
    if (fin.state === 'inactive') return { state: 'evidence_insufficient', summary: 'Not estimated: insufficient validated evidence', reasons: fin.reasons, comparableState: comparables.explanation };
    const d = fin[side];
    if (d.state !== 'estimated') return { state: 'evidence_insufficient', summary: 'Not estimated: insufficient comparable evidence', reasons: [d.reason], comparableState: comparables.explanation };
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
    crossTldNote: crossTld ? 'Cross-TLD observations inform strategic indicators only; they do not change any monetary dimension.' : null,
  };
}
