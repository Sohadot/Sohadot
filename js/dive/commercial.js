// DIVE modules 4 and 9 — Commercial Intelligence and Buyer Intelligence.
//
// Input:  identity, lexical and semantic analyses (and, when present, the
//         cross-TLD observations).
// Output: reasoned buyer categories, commercial use cases, naming
//         suitability (business, product, institutional), market breadth,
//         strategic-acquisition indicators and brand-architecture options.
// Rules:  buyer categories are market possibilities derived from the name's
//         meaning; the engine never names real buyers, never states buying
//         intent and never estimates purchase probability.

import { scoringView } from './lexical.js';

const TYPE_BUYERS = {
  dictionary_word: ['companies whose product or service is described by the word', 'brand builders seeking a recognisable word'],
  compound: ['businesses whose offer matches the phrase', 'start-ups naming a product or service in that field'],
  partial_compound: ['start-ups seeking a distinctive name with a recognisable element'],
  invented_pronounceable: ['start-ups and product teams seeking a distinctive coined name'],
  personal_name: ['people with that name (personal sites, professionals)', 'businesses trading under that name'],
  geographic: ['local businesses and services in that place', 'tourism, civic and media organisations for that place'],
  geographic_compound: ['businesses operating in that place and field', 'local lead-generation and directory services'],
  acronym: ['organisations whose name has these initials', 'businesses in the field the acronym denotes'],
  letter_string: ['organisations whose name has these initials'],
  numeric: ['businesses using the number as a brand or code'],
  alphanumeric: ['businesses using the letter–number combination as a brand or code'],
  rare_word: ['brands seeking an unusual but real word'],
  multilingual_word: ['businesses serving speakers of the source language'],
};

// The kind of object a gloss describes: its opening noun phrase ("measuring instrument" from
// "measuring instrument consisting of …"), when it is specific enough to name a buyer group.
const GENERIC_HEADS = new Set(['material', 'device', 'thing', 'object', 'structure', 'product', 'artifact', 'part', 'article', 'item', 'equipment', 'covering', 'implement', 'instrumentality', 'container', 'system', 'building']);
export function objectHead(gloss) {
  const m = String(gloss).toLowerCase().replace(/^(an?|the)\s+/, '').match(/^([a-z-]+(?:\s+[a-z-]+){0,2}?)(?=\s+(?:consisting|that|which|used|for|with|of|in|on|to|by|from|made|having|designed|where|when)\b|[,;(]|$)/);
  if (!m) return null;
  const head = m[1].trim();
  const words = head.split(/\s+/);
  if (GENERIC_HEADS.has(words[words.length - 1]) && words.length === 1) return null;
  return head;
}

export function analyzeCommercial(identity, lexicalIn, semantic, lexicon, crossTld = null) {
  // Structural reading for every assessment; the known-name match only adds the organisation as a
  // listed buyer category and a rights note.
  const lexical = scoringView(lexicalIn);
  const out = { buyers: [], useCases: [], suitability: {}, breadth: null, strategic: [], brandArchitecture: [], facts: [], interpretations: [], limitations: [] };

  // Buyer categories: from linked industries, then from the name's type.
  for (const ind of semantic.industries) {
    const def = lexicon.industryById.get(ind.id);
    for (const b of def?.buyers || []) {
      out.buyers.push({ category: b, basis: `${ind.label}: ${ind.evidence.map(e => e.via).join('; ')}`, strength: ind.strength });
    }
  }
  // A word that names a specific object (an artifact sense such as the Pitot tube, a measuring
  // instrument) gives a more specific buyer group than its whole industry: the makers, suppliers
  // and users of that kind of object. Industry-wide buyers then become related.
  // Only uncommon words that are themselves the source of the name's industry qualify; common
  // words ("store", "hub") name everyday objects and add no specific buyer group.
  const industryWords = new Set(semantic.industries.flatMap(i => i.evidence.map(e => e.word)));
  const segInfo = w => lexical.segments.find(x => x.kind === 'word' && x.text === w);
  const objects = (semantic.meanings || []).filter(m => m.category === 'noun.artifact' && m.gloss && industryWords.has(m.word)
      && !segInfo(m.word)?.common && ['uncommon', 'rare'].includes(segInfo(m.word)?.rarity))
    .map(m => ({ word: m.word, head: objectHead(m.gloss) })).filter(o => o.head);
  if (objects.length && semantic.clarity?.level !== 'partial') {
    for (const b of out.buyers) if (b.strength === 'direct') { b.strength = 'related'; b.basis += ' (industry-wide; the name names a specific kind of object)'; }
    for (const o of objects.slice(0, 2)) out.buyers.unshift({ category: `makers, suppliers and users of the ${o.head} "${o.word}" names`, basis: `"${o.word}" names a kind of ${o.head} (WordNet 3.0)`, strength: 'direct' });
  }
  // A place joined to a trade ("texas roofing") names a local service, so local businesses come
  // first and industry-wide buyers are only related.
  const place = lexical.segments.find(x => x.kind === 'word' && x.geo);
  const trade = semantic.industries.find(i => i.strength === 'direct')?.evidence.find(x => x.word !== place?.text)?.word;
  if (place && trade) {
    for (const b of out.buyers) if (b.strength === 'direct') { b.strength = 'related'; b.basis += ' (industry-wide; the name names a local trade)'; }
    out.buyers.unshift(
      { category: `local businesses in the "${trade}" field, in the ${place.geo} the name refers to`, basis: `place + trade phrase: "${place.text}" (${place.geo}) and "${trade}"`, strength: 'direct' },
      { category: `local directories and lead-generation services for "${trade}"`, basis: 'place + trade phrase', strength: 'related' });
  }
  // When only part of the name is a recognised term ("pay" in payotis), that part alone does not
  // establish what the whole name offers, so its industry buyers are related, not direct.
  if (semantic.clarity.level === 'partial') {
    for (const b of out.buyers) if (b.strength === 'direct') { b.strength = 'related'; b.basis += '; only this part of the name is a recognised term, so what the whole name offers is not established'; }
  }
  for (const b of TYPE_BUYERS[lexical.status] || []) out.buyers.push({ category: b, basis: `name type: ${lexical.status.replace(/_/g, ' ')}`, strength: 'structural' });
  if (lexicalIn.recognised?.some(r => r.type === 'famous_mark')) out.buyers.push({ category: 'the organisation already known by this name (see the brand indicator)', basis: 'known commercial identity (indicator only)', strength: 'structural' });
  const seen = new Set();
  out.buyers = out.buyers.filter(b => !seen.has(b.category) && seen.add(b.category));

  // Use cases: concrete pairings of meaning and industry.
  const words = lexical.segments.filter(s => s.kind === 'word');
  const phrase = words.map(w => w.text).join(' ');
  if (place && trade) out.useCases.push({ useCase: `Local "${trade}" service, lead-generation site or directory for the ${place.geo} named`, basis: `place + trade phrase: "${place.text}" and "${trade}"` });
  const partial = semantic.clarity.level === 'partial';
  for (const ind of semantic.industries.slice(0, 4)) {
    const basis = ind.evidence.map(e => e.via).join('; ');
    // A partial meaning gives at most a tentative reading, never a named business in that industry.
    if (partial) out.useCases.push({ useCase: `Possibly a ${ind.label} name, if the recognised part is the intended reading`, basis: `${basis}; only part of the name has a recognised meaning, so this reading is not established`, tentative: true });
    else out.useCases.push({ useCase: `${ind.label} business or product named "${phrase || identity.labelUnicode}"`, basis });
  }
  if (!semantic.industries.length && semantic.functions.length) {
    out.useCases.push({ useCase: `Brand for ${/^[aeiou]/i.test(semantic.functions[0].function) ? 'an' : 'a'} ${semantic.functions[0].function}`, basis: semantic.functions[0].basis });
  }
  if (lexical.status === 'invented_pronounceable') out.useCases.push({ useCase: 'Coined brand for a new company or product', basis: 'pronounceable invented name with no fixed meaning' });
  if (lexical.status === 'personal_name') out.useCases.push({ useCase: 'Personal site, professional practice or family brand', basis: 'recognised personal name' });

  // Naming suitability.
  const pr = lexical.pronounceability?.level;
  const hasRegulated = words.some(w => lexicon.regulated.has(w.text) || lexicon.regulated.has(w.lemma));
  const clarity = semantic.clarity?.level;
  const reasons = (...r) => r.filter(Boolean);
  const business = (() => {
    const neg = reasons(pr && pr !== 'pronounceable' && pr !== 'not_applicable' && `pronunciation ${pr.replace('_', ' ')}`, identity.length > 15 && `long (${identity.length} characters)`, lexical.characters.hyphens && 'hyphenated', clarity === 'ambiguous' && 'ambiguous reading', hasRegulated && 'contains a regulated term');
    const pos = reasons(['clear', 'opaque'].includes(clarity) && (clarity === 'clear' ? 'clear meaning' : 'free of fixed meaning'), semantic.memorability?.level === 'high' && 'memorable structure', semantic.coherence?.level === 'coherent' && 'coherent phrase');
    return { level: neg.length >= 2 ? 'limited' : neg.length === 1 ? 'conditional' : pos.length ? 'suitable' : 'conditional', reasons: [...pos, ...neg] };
  })();
  const product = (() => {
    const pos = reasons(identity.length <= 10 && 'short enough for a product name', pr === 'pronounceable' && 'pronounceable', ['invented_pronounceable', 'dictionary_word', 'rare_word', 'partial_compound'].includes(lexical.status) && 'distinctive single name');
    const neg = reasons(identity.length > 14 && 'long for a product name', lexical.characters.hyphens && 'hyphenated', words.length > 2 && 'descriptive phrase rather than a name');
    return { level: neg.length ? (pos.length ? 'conditional' : 'limited') : pos.length >= 2 ? 'suitable' : 'conditional', reasons: [...pos, ...neg] };
  })();
  const institutional = (() => {
    const inst = semantic.industries.some(i => ['education', 'science', 'government', 'health', 'legal'].includes(i.id));
    const pos = reasons(inst && 'meaning fits a knowledge, public or professional body', ['org', 'info'].includes(identity.tld) && `.${identity.tld} is commonly used by organisations`, lexical.register?.register && lexical.register.register !== 'general' && 'specialist vocabulary');
    const neg = reasons(semantic.industries.some(i => ['gaming', 'dating'].includes(i.id)) && 'consumer-entertainment meaning', lexical.status === 'invented_pronounceable' && 'coined name without institutional meaning');
    return { level: pos.length && !neg.length ? 'suitable' : pos.length ? 'conditional' : 'limited', reasons: [...pos, ...neg] };
  })();
  // A known commercial identity is reported beside the suitability reading and never lowers it:
  // whether a use conflicts depends on the field and manner of use, which the engine cannot judge.
  const knownName = lexicalIn.recognised?.some(r => r.type === 'famous_mark');
  if (knownName) for (const x of [business, product]) x.rightsNote = 'The name matches a known commercial identity: check trademark rights for the intended use (indicator only; it does not change this reading).';
  out.suitability = { business, product, institutional };

  // Market breadth = how many distinct buyer groups the meaning admits.
  const nInd = semantic.industries.length;
  out.breadth = nInd >= 3 ? { level: 'broad', reason: `${nInd} linked industries` }
    : nInd >= 1 ? { level: semantic.breadth?.level === 'multi-industry' ? 'moderate' : 'focused', reason: `${nInd} linked industr${nInd === 1 ? 'y' : 'ies'}` }
      : ['invented_pronounceable', 'dictionary_word'].includes(lexical.status) && semantic.specificity?.level !== 'specific'
        ? { level: 'open', reason: 'no fixed industry: any business could adopt it' }
        : semantic.specificity?.level === 'specific'
          ? { level: 'narrow', reason: 'a specific meaning that no listed industry covers' }
          // No match in the curated industry list says nothing about how many buyers exist.
          : { level: 'undetermined', reason: 'no industry is linked in the curated term list, so breadth cannot be judged from meaning alone' };

  // Strategic acquisition indicators (no probabilities).
  if (crossTld?.summary) {
    const active = crossTld.results.filter(r => r.usage?.state === 'active');
    const registered = crossTld.results.filter(r => r.registration?.state === 'registered');
    if (active.length) out.strategic.push({ indicator: `The same name is in active use on ${active.map(r => '.' + r.extension).join(', ')}`, meaning: 'Organisations already using the name on other extensions are a defined group of potential upgrade or consolidation buyers.' });
    else if (registered.length) out.strategic.push({ indicator: `The same name is registered on ${registered.length} other checked extension(s)`, meaning: 'Registration alone does not show use; it may be defensive or speculative.' });
  }
  if (lexical.status === 'acronym' || lexical.status === 'letter_string') out.strategic.push({ indicator: 'Initialisms are shared by many organisations', meaning: 'Any organisation with these initials is a potential strategic buyer; none is identified here.' });
  if (semantic.industries.some(i => i.strength === 'direct') && words.length === 1) out.strategic.push({ indicator: 'Exact industry term', meaning: 'A category-defining term can matter strategically to leaders in that category.' });

  // Brand architecture: whether the name supports a family of sub-brands.
  if (words.length >= 1 && lexical.status !== 'recognised_mark') {
    const headWord = words[words.length - 1];
    if (words.length === 1 && identity.length <= 10) out.brandArchitecture.push({ option: `Master brand with descriptive extensions ("${identity.labelUnicode} Labs", "${identity.labelUnicode} Pay")`, basis: 'single short word' });
    if (words.length === 2) out.brandArchitecture.push({ option: `Series built on the head word "${headWord.text}" with different modifiers`, basis: 'two-word phrase with a clear head word' });
  } else if (lexical.status === 'invented_pronounceable') {
    out.brandArchitecture.push({ option: 'Coined master brand: the name carries no meaning that limits future product lines', basis: 'invented name' });
  }
  out.limitations.push('Buyer categories are reasoned possibilities based on meaning. They are not identified buyers, expressions of interest or purchase probabilities.');
  return out;
}
