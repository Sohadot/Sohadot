// DIVE module 13 — Liquidity Intelligence and the Value–Liquidity Matrix.
//
// Liquidity (ease of sale) is assessed separately from value. Each factor
// is categorical with its evidence. No sale probability or time-to-sale is
// produced.

import { scoringView } from './lexical.js';

export function analyzeLiquidity(ctx) {
  const { identity, semantic, commercial, comparables, market, crossTld, valuation } = ctx;
  const lexical = scoringView(ctx.lexical);
  const knownName = ctx.lexical.status === 'recognised_mark';
  const factors = [];
  const add = (name, level, basis) => factors.push({ name, level, basis });
  add('Buyer breadth', commercial.breadth.level === 'broad' || commercial.breadth.level === 'open' ? 'supports' : commercial.breadth.level === 'narrow' ? 'limits' : commercial.breadth.level === 'undetermined' ? 'unknown' : 'neutral', commercial.breadth.reason);
  const cls = identity.extension?.class;
  add('Extension adoption', cls === 'legacy_gtld' && identity.tld === 'com' ? 'supports' : ['sponsored_or_restricted', 'unknown'].includes(cls) ? 'limits' : 'neutral', `.${identity.suffixUnicode}: ${semantic.extensionFit.className}${identity.extension?.restricted ? ' (restricted)' : ''}`);
  add('Commercial specificity', semantic.specificity.level === 'specific' && semantic.industries.length === 1 ? 'limits' : 'neutral', semantic.specificity.reason);
  // A match with a known commercial identity is reported as a separate indicator; it does not
  // count against liquidity, because whether it matters depends on the buyer and the use.
  add('Naming flexibility', ['invented_pronounceable', 'dictionary_word'].includes(lexical.status) && semantic.specificity.level !== 'specific' ? 'supports' : 'neutral', `name type: ${lexical.status.replace(/_/g, ' ')}${knownName ? '; also a known commercial name (indicator only, not scored)' : ''}`);
  const ab = comparables.direct.length + comparables.strong.length;
  add('Comparable transaction frequency', ab >= 5 ? 'supports' : ab ? 'neutral' : 'unknown', ab ? `${ab} direct or strong comparable transaction(s) in the approved evidence` : 'no direct or strong comparable transactions: market activity for this kind of name is not documented');
  add('Historical market coverage', market.transactions >= 100 ? 'neutral' : 'unknown', `${market.transactions} approved domain-only transaction(s) in total`);
  if (crossTld?.summary) add('Market concentration', crossTld.summary.active ? 'limits' : 'neutral', crossTld.summary.active ? 'the name is actively used elsewhere: some buyers are already served by another extension' : 'no active use observed on the checked extensions');
  const supports = factors.filter(f => f.level === 'supports').length, limits = factors.filter(f => f.level === 'limits').length;
  const unknown = factors.filter(f => f.level === 'unknown').length;
  // When half or more of the factors cannot be assessed, no level is asserted.
  const level = unknown * 2 >= factors.length ? 'not determined'
    : limits >= 2 ? 'restricted' : supports >= 2 && limits === 0 ? 'broader' : 'moderate';
  const valueState = valuation.dimensions.find(d => d.id === 'retail');
  const valueAxis = valueState.state === 'estimated' ? 'established' : 'not established';
  return {
    level, factors,
    evidenceNote: unknown ? `${unknown} factor(s) cannot be assessed because market-activity evidence is missing; the liquidity reading rests on the name's structure and meaning.` : null,
    matrix: {
      value: valueAxis, liquidity: level,
      cell: valueAxis === 'not established'
        ? `Value not established · liquidity indicators ${level}`
        : `Value established · liquidity indicators ${level}`,
      explanation: valueAxis === 'not established'
        ? 'The matrix places the name on the liquidity axis only. Its value position remains open until validated market evidence exists.'
        : 'Value position comes from the validated estimate; liquidity from the factors listed.',
    },
    rule: 'not determined = half or more of the factors cannot be assessed; otherwise broader = at least 2 supporting and no limiting factors; restricted = 2 or more limiting factors; otherwise moderate. No probability of sale or time to sale is estimated.',
  };
}
