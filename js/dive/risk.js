// DIVE module 10 — Risk Intelligence.
//
// Output: automated risk indicators, each with a level (notice / caution /
//         high), the evidence that triggered it and what it does NOT mean.
// Rules:  indicators are never legal determinations. A trademark indicator
//         only says the name matches or contains a widely known mark in the
//         bundled list; absence of an indicator is not clearance.

export const TRADEMARK_SEARCH_LINKS = [
  { name: 'USPTO Trademark Search', url: 'https://tmsearch.uspto.gov/' },
  { name: 'WIPO Global Brand Database', url: 'https://branddb.wipo.int/' },
  { name: 'EUIPO eSearch plus', url: 'https://euipo.europa.eu/eSearch/' },
];

export function analyzeRisk(ctx, lexicon) {
  const { identity, lexical, semantic, registration, crossTld, comparables } = ctx;
  const items = [];
  const add = (category, level, finding, basis, note) => items.push({ category, level, finding, basis, note });
  const words = (lexical.segments || []).filter(s => s.kind === 'word');
  const form = lexical.form || '';

  // Trademark indicators (whole-word matches only, plus exact label).
  if (lexicon.famousMarks.has(form)) add('trademark', 'high', `"${form}" matches a widely known commercial mark`, 'DIVE famous-marks indicator list', 'Use of a famous mark in a domain can infringe trademark rights or breach dispute policies (e.g. UDRP). This is an automated indicator, not a legal finding.');
  else {
    const hits = words.filter(w => lexicon.famousMarks.has(w.text));
    if (hits.length) add('trademark', 'caution', `Contains the widely known mark(s) ${hits.map(h => `"${h.text}"`).join(', ')}`, 'DIVE famous-marks indicator list (whole-word match)', 'Combining a famous mark with other words can still conflict with the mark. Check official registers.');
  }
  // Regulated terms.
  const regulated = words.filter(w => lexicon.regulated.has(w.text) || lexicon.regulated.has(w.lemma));
  if (regulated.length) add('misleading_terminology', 'caution', `Contains regulated term(s): ${regulated.map(r => `"${r.text}"`).join(', ')}`, 'DIVE regulated-terms list', 'Many jurisdictions restrict who may present themselves as a bank, insurer, pharmacy, university, licensed professional or similar. A buyer may need a licence to use the name as intended.');
  // Identity-level risks.
  if (identity.scripts?.confusable) add('technical', 'high', 'Characters from different scripts look alike (possible homograph)', 'Unicode script analysis', 'Browsers may display the name in Punycode, and look-alike names are associated with phishing.');
  else if (identity.scripts?.mixed) add('technical', 'caution', `Mixes ${identity.scripts.scripts.join(' and ')} scripts`, 'Unicode script analysis', 'Mixed-script names can display inconsistently.');
  if (identity.isIDN) add('technical', 'notice', 'Internationalised name', 'IDNA', 'Some e-mail systems and applications handle internationalised names inconsistently.');
  if (identity.extension?.restricted) add('extension', 'caution', `.${identity.suffix} has eligibility rules: ${identity.extension.restricted}`, 'DIVE extension profiles', 'Only eligible registrants may hold or acquire the name.');
  if (semantic.extensionFit?.level === 'mismatch') add('extension', 'notice', 'Extension meaning differs from the name meaning', semantic.extensionFit.reason, 'A mismatch can confuse visitors about what the site offers.');
  if (identity.status === 'reserved') add('technical', 'high', 'Reserved name', 'RFC 2606 / RFC 6761', 'Reserved names cannot be registered.');
  // Complexity.
  const complexity = [];
  if (identity.length > 15) complexity.push(`${identity.length} characters`);
  if (lexical.characters?.hyphens) complexity.push(`${lexical.characters.hyphens} hyphen(s)`);
  if (lexical.characters?.digits && lexical.status !== 'numeric') complexity.push('letters mixed with digits');
  if ((lexical.segments || []).length > 3) complexity.push(`${lexical.segments.length} parts`);
  if (lexical.pronounceability?.level === 'unpronounceable') complexity.push('hard to pronounce');
  if (complexity.length) add('complexity', complexity.length >= 2 ? 'caution' : 'notice', `Naming complexity: ${complexity.join(', ')}`, 'character and segmentation analysis', 'Complex names are harder to say, remember and type correctly.');
  // Ambiguity.
  if (lexical.ambiguity?.ambiguous) add('linguistic', 'caution', `Alternative readings: ${lexical.ambiguity.readings.map(r => `"${r}"`).join(', ')}`, 'segmentation analysis', 'Unintended readings can embarrass a brand or redirect its meaning.');
  // Commercial concentration and volatility.
  if (semantic.industries.length === 1 && semantic.specificity?.level === 'specific') add('commercial_concentration', 'notice', `Meaning concentrated in one industry (${semantic.industries[0].label})`, 'semantic analysis', 'Demand depends on a single sector.');
  const trend = words.filter(w => lexicon.trend.has(w.text));
  if (trend.length) add('market_volatility', 'caution', `Trend-dependent term(s): ${trend.map(t => `"${t.text}"`).join(', ')}`, 'DIVE trend-terms list', 'Attention to these terms has moved with technology and market cycles; interest can fall as well as rise.');
  // Evidence gaps.
  if (comparables && !comparables.direct.length && !comparables.strong.length) add('evidence', 'notice', 'No direct or strong comparable sales in the approved evidence', 'comparable-sales module', 'Market conclusions for this name cannot rest on comparable transactions.');
  if (!registration || registration.state === 'not_requested') add('registration', 'notice', 'Registration facts not retrieved', 'registration module', 'Status, registrar and dates are unknown until a registry lookup is run.');
  else if (['error', 'rate_limited', 'unsupported'].includes(registration.state)) add('registration', 'notice', `Registration facts unavailable (${registration.state.replace('_', ' ')})`, 'registration module', 'Status, registrar and dates could not be confirmed.');
  else if (registration.state === 'registered' && registration.flags?.length) add('registration', 'caution', `Registry status: ${registration.flags.join(', ')}`, 'RDAP status codes', 'These statuses can affect transfer or continued registration.');
  if (crossTld?.results?.some(r => r.usage?.state === 'active')) add('trademark', 'notice', 'The same name is in active use on another extension', 'cross-TLD observations', 'An active user may hold rights in the name. Check before investing in a brand.');

  const order = { high: 0, caution: 1, notice: 2 };
  items.sort((a, b) => order[a.level] - order[b.level]);
  return {
    items,
    summary: { high: items.filter(i => i.level === 'high').length, caution: items.filter(i => i.level === 'caution').length, notice: items.filter(i => i.level === 'notice').length },
    searchLinks: TRADEMARK_SEARCH_LINKS,
    limitations: ['Risk indicators are automated. They are not legal advice or trademark clearance; the bundled mark list is short, and absence of an indicator does not mean a name is free to use.'],
  };
}
