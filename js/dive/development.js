// DIVE module 11 — Development & Strategic Asset Intelligence.
//
// Output: the observed development stage (from evidence only) and reasoned
//         development possibilities, each tied to the name's meaning.
// Rules:  a suggested concept is a possibility, never realised value. The
//         stage is "not assessed" unless lookups produced usage evidence.

export const STAGES = {
  not_assessed: 'Not assessed: no usage evidence was collected',
  undeveloped: 'Undeveloped: no website or only registry/parking infrastructure observed',
  parked: 'Parked or listed for sale',
  conceptual: 'Conceptual asset: a defined concept without a functional product',
  functional: 'Functional utility: a working tool or site',
  developed: 'Developed platform',
  revenue: 'Revenue-generating asset (requires financial evidence)',
};

const SUPPORT_ORDER = { meaning: 0, structural: 1, weak: 2 };

// Paths whose basis is the name's meaning (industry, register or function). When only part of the
// name has a recognised meaning ("pay" in payotis), that part does not say what the whole name is
// about, so these paths are kept as tentative (weak) indications with the reason, not removed. Brand, product, local and personal paths rest on the
// name's form or type and are unaffected; an institutional path from the extension alone is kept.
const PARTIAL_WEAK = new Set(['knowledge', 'utility', 'information', 'intelligence', 'service', 'research', 'institutional']);

const ARCHETYPES = [
  { id: 'knowledge', label: 'Knowledge infrastructure', when: (l, s) => ['science', 'health', 'education', 'legal'].some(i => s.industries.some(x => x.id === i)) || ['scientific', 'medical', 'professional'].includes(l.register?.register), why: 'specialist or knowledge-field meaning suits a reference resource' },
  // A tool suggested only by the head word's part of speech ("do" is a verb) says nothing about
  // what the tool would do, so it is listed as a weak indication after better-supported paths.
  { id: 'utility', label: 'Public utility or tool', when: (l, s) => s.functions.some(f => /action|process|measure/.test(f.function)) || s.industries.some(i => i.id === 'software'),
    support: (l, s) => s.industries.some(i => i.id === 'software') ? 'meaning' : 'weak',
    why: (l, s) => s.industries.some(i => i.id === 'software') ? 'the name describes a software function' : `only the ${s.functions.find(f => /action|process|measure/.test(f.function))?.basis || 'head word'} suggests an action; the name does not say what a tool would do` },
  { id: 'information', label: 'Specialised information platform', when: (l, s) => s.industries.length >= 1 && s.specificity?.level === 'specific', why: 'a specific meaning defines an audience for focused information' },
  { id: 'intelligence', label: 'Industry intelligence', when: (l, s) => s.industries.some(i => i.strength === 'direct') && ['compound', 'dictionary_word', 'acronym'].includes(l.status), why: 'an exact industry term can host data, news or analysis for that industry' },
  { id: 'service', label: 'Commercial service', when: (l, s) => s.industries.length >= 1 || s.functions.some(f => /service|activity|profession/.test(f.function)), why: 'the meaning names a service or trade' },
  { id: 'research', label: 'Research framework', when: (l) => ['scientific', 'medical'].includes(l.register?.register), why: 'scientific or medical vocabulary' },
  { id: 'brand', label: 'Brand architecture', when: (l) => ['invented_pronounceable', 'dictionary_word', 'rare_word', 'partial_compound'].includes(l.status), why: 'a distinctive single name can anchor a brand family' },
  { id: 'product', label: 'Digital product', when: (l, s, id) => id.length <= 12 && l.pronounceability?.level === 'pronounceable', support: () => 'structural', why: 'short and pronounceable enough to name an app or product' },
  { id: 'institutional', label: 'Strategic institutional positioning', when: (l, s, id) => ['org', 'info'].includes(id.tld) || s.industries.some(i => ['government', 'education'].includes(i.id)), why: 'meaning or extension suits an institution or public body' },
  { id: 'local', label: 'Local or regional platform', when: (l) => ['geographic', 'geographic_compound'].includes(l.status), why: 'contains a place name' },
  { id: 'personal', label: 'Personal or professional identity', when: (l) => l.status === 'personal_name', why: 'recognised personal name' },
];

const localTrade = (l, s) => {
  const place = l.segments?.find(x => x.kind === 'word' && x.geo);
  return !!place && !!s.industries.find(i => i.strength === 'direct')?.evidence.some(x => x.word !== place.text);
};

export function analyzeDevelopment(ctx) {
  const { identity, lexical, semantic, registration, usage } = ctx;
  const possibilities = ARCHETYPES
    .filter(a => { try { return a.when(lexical, semantic, identity); } catch { return false; } })
    .map(a => ({ id: a.id, label: a.label, rationale: typeof a.why === 'function' ? a.why(lexical, semantic, identity) : a.why, support: a.support ? a.support(lexical, semantic, identity) : 'meaning' }))
    .map(p => {
      const extensionOnly = p.id === 'institutional' && !semantic.industries.some(i => ['government', 'education'].includes(i.id));
      if (semantic.clarity?.level !== 'partial' || p.support !== 'meaning' || !PARTIAL_WEAK.has(p.id) || extensionOnly) return p;
      return { ...p, support: 'weak', rationale: `${p.rationale}; but only part of the name has a recognised meaning (${semantic.clarity.reason}), so this is not established for the whole name` };
    })
    // Paths supported by meaning first, then structural ones, then weak indications. A place
    // joined to a trade ("texas roofing") names a local service, so its local path leads.
    .sort((x, y) => SUPPORT_ORDER[x.support] - SUPPORT_ORDER[y.support] || (localTrade(lexical, semantic) ? (y.id === 'local') - (x.id === 'local') : 0));
  let stage = 'not_assessed';
  const evidence = [];
  if (usage?.state) {
    evidence.push({ fact: `Usage observation: ${usage.state.replace(/_/g, ' ')}`, source: usage.source });
    if (['parked', 'for_sale'].includes(usage.state)) stage = 'parked';
    else if (['inactive', 'no_address'].includes(usage.state)) stage = 'undeveloped';
    else if (usage.state === 'active') stage = 'functional';
    else if (usage.state === 'resolves') stage = 'not_assessed';
  } else if (registration?.state === 'registered' && registration.parkingIndicator) {
    stage = 'parked';
    evidence.push({ fact: `Nameservers indicate a parking or sale service (${registration.parkingIndicator})`, source: 'RDAP nameservers' });
  }
  // A name already known as a company or brand (indicator only): any development path assumes
  // the rights holder's involvement or consent, which this tool cannot check.
  const known = lexical.recognised?.find(r => r.type === 'famous_mark');
  const rightsNote = known ? `This name matches a known commercial identity (${known.detail.replace(/^matches the commercial identity /, '')}, ${known.source}). These paths are realistic only for the rights holder or with its consent; rights are not checked here.` : null;
  return {
    stage, stageLabel: STAGES[stage], evidence, possibilities, rightsNote,
    limitations: [
      'Development possibilities are reasoned from meaning. They are concepts, not realised value.',
      'A "functional" stage only means a website responded; traffic, users and revenue are not measured.',
    ],
  };
}
