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

  // Brand and trademark indicators (exact label and whole-word segments only).
  const brand = brandIndicators(lexical, lexicon);
  for (const it of brand.items) add('trademark', it.level, it.finding, it.basis, it.note);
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
    brand,
    searchLinks: TRADEMARK_SEARCH_LINKS,
    limitations: ['Risk indicators are automated. They are not legal advice or trademark clearance; the bundled lists of marks and commercial identities are incomplete, and absence of an indicator does not mean a name is free to use. Brand indicators do not change any price or score.'],
  };
}

// Ordinary meaning: the label reads as words a buyer could use in their ordinary sense.
const ORDINARY = new Set(['dictionary_word', 'compound', 'geographic', 'geographic_compound', 'personal_name', 'multilingual_word']);
const ordinaryWord = w => !!((w.wordnet && w.frequency > 0) || w.geo || w.translation);

function identityText(e) {
  return `"${e.label}" (Wikidata ${e.qid}, articles in ${e.sitelinks} language editions${e.website_host ? `, website ${e.website_host}` : ''})`;
}

// Separates five things that are easily confused: an ordinary dictionary meaning, a known
// commercial identity, a distinctive mark, a potential conflict and documented trademark
// information. Indicators are never legal determinations and never change a price.
export function brandIndicators(lexical, lexicon) {
  const form = lexical.form || '';
  const words = (lexical.segments || []).filter(s => s.kind === 'word');
  const ids = lexicon.knownIdentities || new Map();
  const exactIds = ids.get(form) || [];
  const exactCurated = lexicon.famousMarks.has(form);
  // The lexical module already decides whether a known name reads primarily as a mark
  // (status recognised_mark) or as ordinary words with a ranked dictionary sense.
  const ordinary = ORDINARY.has(lexical.status);
  const out = {
    ordinaryMeaning: ordinary,
    identities: exactIds.map(e => ({ match: 'exact', key: form, label: e.label, qid: e.qid, sitelinks: e.sitelinks, website: e.website_host })),
    curatedMark: exactCurated,
    distinctive: null,
    conflict: { level: 'none_found', basis: 'no exact or whole-word match in the indicator lists' },
    documented: {
      status: 'not_checked',
      text: 'No trademark register was searched. Whether marks are registered, by whom, for which goods or services and in which territories is unknown.',
      registers: TRADEMARK_SEARCH_LINKS,
    },
    items: [],
    identityList: lexicon.identitySource
      ? { status: 'available', text: `Known-identity list from ${lexicon.identitySource.source}, retrieved ${lexicon.identitySource.retrieved}. Inclusion requires articles in at least ${lexicon.identitySource.criteria?.min_sitelinks} Wikipedia language editions: a notability heuristic only, not evidence of trademark rights, commercial importance or legal risk.` }
      : { status: 'unavailable', text: 'The known-identity list is not available, so only the short curated list of widely known marks was checked.' },
    sources: [lexicon.identitySource ? `${lexicon.identitySource.source} (${lexicon.identitySource.license}), retrieved ${lexicon.identitySource.retrieved}` : null, 'DIVE famous-marks indicator list'].filter(Boolean),
    disclaimer: 'Automated indicators only: not a legal determination, not proof of infringement and not trademark clearance. They do not change any price or score.',
  };
  const exactKnown = exactIds.length || exactCurated;
  if (exactKnown && !ordinary) {
    out.distinctive = { level: 'distinctive', reason: 'the label has no ordinary dictionary meaning and is known as a commercial identity' };
    out.conflict = { level: 'high', basis: 'the whole label matches a distinctive commercial identity' };
    out.items.push({ level: 'high', finding: `"${form}" matches ${exactIds.length ? `the commercial identity ${identityText(exactIds[0])}` : 'a widely known commercial mark'}`,
      basis: exactIds.length ? `Wikidata ${exactIds[0].qid}` : 'DIVE famous-marks indicator list',
      note: 'Using a distinctive known name in a domain can conflict with trademark rights or dispute policies (e.g. UDRP). This is an automated indicator, not a legal finding.' });
  } else if (exactKnown) {
    out.distinctive = { level: 'ordinary_word', reason: 'the label is an ordinary word that is also used as a commercial identity' };
    out.conflict = { level: 'depends_on_use', basis: 'an ordinary word can be used freely in its ordinary sense; a conflict depends on the field and manner of use' };
    out.items.push({ level: 'caution', finding: `The ordinary word "${form}" is also the name of ${exactIds.length ? identityText(exactIds[0]) : 'a widely known commercial mark'}`,
      basis: exactIds.length ? `Wikidata ${exactIds[0].qid}` : 'DIVE famous-marks indicator list',
      note: 'Use in the field of that business, or in a way that suggests a connection with it, carries more risk than use in the word\'s ordinary sense.' });
  } else {
    // Whole-word matches: any run of consecutive segments, so that a known name is found whether
    // the reading splits it ("face" + "book") or keeps it as one segment. Runs never start or end
    // inside a segment, so a name hidden inside a longer word ("apple" in "appleton") is not hit.
    const segs = lexical.segments || [];
    const hits = [];
    for (let i = 0; i < segs.length; i++) {
      let text = '';
      for (let j = i; j < segs.length; j++) {
        text += segs[j].text;
        if (text.length < 4 || text === form) continue;
        if (j === i && segs[i].kind === 'word' && ordinaryWord(segs[i])) continue;
        const e = ids.get(text)?.[0];
        if ((e || lexicon.famousMarks.has(text)) && !hits.some(h => h.w.text === text)) hits.push({ w: { text }, e });
      }
    }
    for (const { w, e } of hits) out.identities.push(e ? { match: 'segment', key: w.text, label: e.label, qid: e.qid, sitelinks: e.sitelinks, website: e.website_host } : { match: 'segment', key: w.text, label: w.text, qid: null });
    if (hits.length) {
      out.conflict = { level: 'possible', basis: 'contains a distinctive commercial identity as a whole word' };
      out.items.push({ level: 'caution', finding: `Contains the distinctive known name(s) ${hits.map(h => h.e ? identityText(h.e) : `"${h.w.text}"`).join(', ')}`,
        basis: hits.map(h => h.e ? `Wikidata ${h.e.qid}` : 'DIVE famous-marks indicator list').join('; ') + ' (whole-word match)',
        note: 'Combining a distinctive mark with other words can still conflict with it. Check official registers.' });
    }
  }
  return out;
}
