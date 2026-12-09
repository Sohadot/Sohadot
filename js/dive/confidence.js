// DIVE module 14 — Evidence, Confidence & Explainability.
//
// Confidence is reported per component, separately from value, with the
// basis for each level. Levels: high · medium · low · none.

export function confidenceReport(ctx) {
  const { identity, lexical, semantic, registration, crossTld, comparables, valuation, evidence } = ctx;
  const c = [];
  const add = (component, level, basis) => c.push({ component, level, basis });
  add('Input validity', identity.status === 'valid' ? 'high' : ['subdomain', 'private_suffix'].includes(identity.status) ? 'medium' : 'low',
    identity.status === 'valid' ? `parsed and validated against the Public Suffix List ${identity.pslVersion}` : identity.notes.join(' '));
  const lexLevel = !lexical.form ? 'none'
    : ['dictionary_word', 'acronym', 'numeric', 'geographic', 'personal_name', 'recognised_mark'].includes(lexical.status) && !lexical.ambiguity.ambiguous ? 'high'
      : ['compound', 'geographic_compound', 'rare_word', 'letter_string'].includes(lexical.status) && !lexical.ambiguity.ambiguous ? 'medium' : 'low';
  add('Linguistic classification', lexLevel, lexical.form ? `${lexical.status.replace(/_/g, ' ')}${lexical.ambiguity.ambiguous ? '; alternative readings exist' : ''}` : 'non-Latin script not analysed');
  const semLevel = !semantic.meanings.length ? (lexical.status === 'invented_pronounceable' ? 'low' : 'none') : semantic.clarity.level === 'clear' ? 'medium' : 'low';
  add('Semantic interpretation', semLevel, semantic.meanings.length ? 'dictionary meanings are facts; industry links and functions are reasoned interpretations' : 'no dictionary meaning available');
  const regLevel = !registration || registration.state === 'not_requested' ? 'none' : registration.state === 'registered' ? 'high' : registration.state === 'no_record' ? 'medium' : 'none';
  add('Registration evidence', regLevel, !registration || registration.state === 'not_requested' ? 'registry lookup not run' : registration.state === 'registered' ? `authoritative RDAP record from ${registration.source?.registryHost}` : registration.message);
  add('Cross-TLD observations', !crossTld ? 'none' : crossTld.summary.checked >= 5 ? 'medium' : 'low', !crossTld ? 'not run' : crossTld.summary.statement);
  const ab = comparables.direct.length + comparables.strong.length;
  add('Market evidence', evidence?.counts?.calibration ? 'medium' : evidence?.counts?.records ? 'low' : 'none', evidence?.counts ? `${evidence.counts.records} approved transaction(s), ${evidence.counts.calibration} cleared for calibration` : 'no approved package');
  add('Comparable relevance', ab ? 'medium' : comparables.context.length ? 'low' : 'none', comparables.explanation);
  const fin = valuation.financial;
  add('Financial estimation', fin.state === 'estimated' ? 'medium' : 'none', fin.state === 'estimated' ? `validated method ${fin.method}` : (fin.reasons || []).join(' '));
  return c;
}

export function traceability(ctx) {
  // Collects every conclusion with its evidence type, so the interface can
  // show facts, calculations, assumptions, interpretations and limitations
  // separately.
  const t = { facts: [], calculated: [], evidence: [], assumptions: [], interpretations: [], limitations: [] };
  const { identity, lexical, semantic, registration, comparables, valuation, development, risk, market } = ctx;
  t.facts.push(...identity.facts, ...lexical.facts, ...semantic.facts);
  if (registration?.state === 'registered') {
    if (registration.created) t.facts.push({ fact: `Current registration created ${registration.created.slice(0, 10)}`, source: `RDAP ${registration.source.registryHost}` });
    if (registration.expires) t.facts.push({ fact: `Registration expires ${registration.expires.slice(0, 10)}`, source: `RDAP ${registration.source.registryHost}` });
    if (registration.registrar?.name) t.facts.push({ fact: `Registrar: ${registration.registrar.name}`, source: `RDAP ${registration.source.registryHost}` });
  }
  t.calculated.push({ item: `Length ${identity.length}; ${lexical.segments?.length || 0} segment(s)`, method: 'character and dictionary segmentation' });
  t.calculated.push({ item: `Intrinsic profile: ${valuation.dimensions[0].detail.level}`, method: valuation.dimensions[0].detail.rule });
  for (const c of [...comparables.direct, ...comparables.strong, ...comparables.context]) {
    t.evidence.push({ item: `${c.displayDomain}: ${c.relevanceLabel}`, source: c.source_reference?.title || 'approved package', url: c.source_reference?.url || null });
  }
  t.assumptions.push('Industry term lists and WordNet topic labels are treated as indicators of relevance, not of demand.');
  t.assumptions.push('Approved evidence packages are assumed to reflect their recorded verification and rights decisions.');
  t.interpretations.push(...lexical.interpretations, ...semantic.interpretations);
  t.limitations.push(...lexical.limitations, ...semantic.limitations, ...development.limitations, ...risk.limitations, ...market.limitations);
  return t;
}
