// DIVE module 3 — Semantic Intelligence.
//
// Input:  identity + lexical analysis + data source.
// Output: meanings per word (WordNet glosses, cited), industry relevance with
//         the exact evidence for each link, commercial function, conceptual
//         specificity and breadth, semantic clarity, memorability, naming
//         coherence and extension compatibility.
// Rules:  an industry is linked only through a whole segment (keyword list
//         or WordNet topic of that segment), never through a substring.
//         Facts (dictionary meanings) and interpretations are kept apart.

import { hasStatedRegister } from './lexical.js';

const FUNCTION_OF_LEXNAME = {
  'noun.artifact': 'product or object', 'noun.act': 'activity or service', 'noun.food': 'food or drink',
  'noun.location': 'place', 'noun.person': 'person or profession', 'noun.cognition': 'field of knowledge or idea',
  'noun.communication': 'communication or media', 'noun.group': 'group or organisation', 'noun.substance': 'material or substance',
  'noun.possession': 'asset or money', 'noun.event': 'event', 'noun.state': 'state or condition', 'noun.attribute': 'quality',
  'noun.feeling': 'feeling', 'noun.animal': 'animal', 'noun.plant': 'plant', 'noun.body': 'body', 'noun.process': 'process',
  'noun.phenomenon': 'natural phenomenon', 'noun.object': 'natural object', 'noun.time': 'time', 'noun.quantity': 'measure',
  'noun.relation': 'relation', 'noun.shape': 'shape', 'noun.motive': 'motive', 'noun.Tops': 'general concept',
};

const LANGUAGE = { en: 'English', de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese', ar: 'Arabic' };
// Senses are grouped by language: a transliterated spelling with several senses reads
// 'Arabic (Latin spelling) for "hope" or "work"'.
const translationText = tr => {
  const byLang = new Map();
  for (const t of tr) { if (!byLang.has(t.lang)) byLang.set(t.lang, { t, senses: [] }); byLang.get(t.lang).senses.push(`"${t.english}"`); }
  return [...byLang.values()].map(({ t, senses }) => `${LANGUAGE[t.lang] || t.lang}${t.transliterated ? ' (Latin spelling)' : ''} for ${senses.join(' or ')}`).join('; ');
};

export async function analyzeSemantic(identity, lexical, data) {
  const lex = await data.lexicon();
  const tld = await data.tld();
  const out = {
    meanings: [], industries: [], functions: [], specificity: null, breadth: null, clarity: null,
    memorability: null, coherence: null, extensionFit: null, facts: [], interpretations: [], limitations: [],
  };
  const words = (lexical.segments || []).filter(s => s.kind === 'word');

  // Meanings (facts with sources).
  for (const w of words) {
    if (w.functionWord) {
      const langs = w.functionWord.languages.map(l => LANGUAGE[l] || l).join('/');
      const role = w.functionWord.role === 'pron' ? 'pronoun' : 'function word';
      out.meanings.push({ word: w.text, lemma: w.text, gloss: `${langs} ${role} ("${w.functionWord.gloss}")`, category: 'function word', source: 'DIVE function-word list' });
      continue;
    }
    // An eponym ("Pitot", the physicist) whose word is not name-led is read through the thing
    // named after the person (the Pitot tube), when that sense is described.
    const eponym = !w.nameLed && w.senses[0]?.lexname === 'noun.person' && w.senses[1]?.gloss ? w.senses[1] : null;
    if (eponym) {
      out.meanings.push({ word: w.text, lemma: w.lemma, gloss: eponym.gloss, category: eponym.lexname, source: 'WordNet 3.0' });
      out.facts.push({ fact: `"${w.lemma}": ${eponym.gloss}`, source: `WordNet 3.0 (the sense named after the person: ${w.senses[0].gloss})` });
    } else if (w.senses.length && w.senses[0].gloss) {
      out.meanings.push({ word: w.text, lemma: w.lemma, gloss: w.senses[0].gloss, category: w.senses[0].lexname, source: 'WordNet 3.0' });
      out.facts.push({ fact: `"${w.lemma}": ${w.senses[0].gloss}`, source: 'WordNet 3.0 (first sense)' });
    } else if (w.acronym) {
      out.meanings.push({ word: w.text, lemma: w.text, gloss: w.acronym, category: 'acronym', source: 'DIVE acronym list' });
      out.facts.push({ fact: `${w.text.toUpperCase()}: commonly ${w.acronym}`, source: 'DIVE acronym list' });
    } else if (w.translation) {
      out.meanings.push({ word: w.text, lemma: w.lemma, gloss: translationText(w.translation), category: 'translation', translation: w.translation, source: lex.translationSource });
      out.facts.push({ fact: `"${w.lemma}": ${translationText(w.translation)}`, source: lex.translationSource });
    } else if (w.geo) {
      out.meanings.push({ word: w.text, lemma: w.text, gloss: `place name (${w.geo})`, category: 'place', source: 'DIVE geography list' });
    } else if (w.given || w.surname) {
      out.meanings.push({ word: w.text, lemma: w.text, gloss: w.given ? 'given name' : 'surname', category: 'name', source: 'names list' });
    }
  }
  if (lexical.status === 'acronym' && !out.meanings.length) {
    const a = lexical.recognised.find(r => r.type === 'acronym');
    if (a) out.meanings.push({ word: a.value, lemma: a.value, gloss: a.detail, category: 'acronym', source: a.source });
  }

  // Industry links, each with the segment and the rule that produced it.
  const links = new Map();
  const add = (id, word, via, strength) => {
    const ind = lex.industryById.get(id);
    if (!ind) return;
    if (!links.has(id)) links.set(id, { id, label: ind.label, evidence: [], strength });
    const l = links.get(id);
    l.evidence.push({ word, via });
    if (strength === 'direct') l.strength = 'direct';
  };
  for (const w of words) {
    if (w.functionWord) continue; // an article or preposition carries no industry
    if (w.nameLed) continue; // a word read mainly as a proper name ("otis") does not place the name in an industry
    let direct = false;
    for (const key of new Set([w.text, w.lemma])) {
      // Letters read as a chemical symbol do not also carry their abbreviation's industry ("ar").
      if (w.acronymSetAside && key === w.text) continue;
      for (const id of lex.keywordIndex.get(key) || []) { add(id, w.text, `"${key}" is an industry term`, 'direct'); direct = true; }
    }
    // A word that is itself the name of a WordNet subject field ("medicine", "law", "music")
    // belongs to that field directly; WordNet does not list a field as its own topic.
    if (!direct && !w.acronym) {
      for (const key of new Set([w.text, w.lemma])) {
        for (const id of lex.topicIndex.get(key) || []) { add(id, w.text, `"${key}" names the WordNet subject field "${key}"`, 'direct'); direct = true; }
      }
    }
    // A foreign word links through its curated English equivalent, by the same rules.
    if (!direct && w.translation) {
      for (const t of w.translation) {
        for (const id of new Set([...(lex.keywordIndex.get(t.english) || []), ...(lex.topicIndex.get(t.english) || [])])) {
          add(id, w.text, `"${w.lemma}" is ${LANGUAGE[t.lang] || t.lang} for "${t.english}"`, 'direct'); direct = true;
        }
      }
    }
    // A word with a commercial industry term takes that sense; WordNet topics
    // of other senses ("bank" as sloping land) are not added on top.
    if (direct) continue;
    // Acronyms take their meaning from the acronym list, not from unrelated
    // WordNet senses of the same letters. Industry links follow the main
    // (first) sense only: a secondary sense ("lumen" in anatomy) is not
    // enough to place a name in an industry.
    const senseList = w.acronym ? [] : w.senses.slice(0, 1);
    for (const s of senseList) for (const t of s.topics) {
      for (const id of lex.topicIndex.get(t) || []) add(id, w.text, `WordNet topic "${t}"`, 'related');
    }
  }
  if (lexical.status === 'acronym') {
    for (const id of lex.keywordIndex.get(lexical.form) || []) add(id, lexical.form, 'acronym is an industry term', 'direct');
  }
  const REGISTER_INDUSTRY = { medical: 'health', scientific: 'science', industrial: 'industrial' };
  const regInd = REGISTER_INDUSTRY[lexical.register?.register];
  const commonWord = words.length === 1 && words[0].common;
  // Only a register stated with high confidence creates an industry link; a low or unrecorded
  // confidence (an anatomy category, a secondary sense, a word-formation element) does not.
  if (regInd && !links.has(regInd) && hasStatedRegister(lexical.register) && !commonWord) {
    add(regInd, lexical.form, `specialist ${lexical.register.register} vocabulary (${lexical.register.basis})`, 'related');
  }
  out.industries = [...links.values()].sort((a, b) => (a.strength === b.strength ? b.evidence.length - a.evidence.length : a.strength === 'direct' ? -1 : 1));
  // In an invented name, words found inside the string are not evidence of what the name means
  // ("fit" in "arafitaho"): their industry links are kept apart as embedded-word associations and
  // never stated as the name's meaning or used downstream.
  out.embeddedIndustries = [];
  if (lexical.status === 'invented_pronounceable' || lexical.status === 'unpronounceable_string') {
    out.embeddedIndustries = out.industries;
    out.industries = [];
  }

  // Commercial function from the head (last) word's main sense.
  const head = words[words.length - 1];
  if (head?.senses.length) {
    const fn = FUNCTION_OF_LEXNAME[head.senses[0].lexname];
    if (fn) out.functions.push({ function: fn, basis: `head word "${head.text}" (WordNet category ${head.senses[0].lexname})` });
    else if (head.senses[0].pos === 'v') out.functions.push({ function: 'action', basis: `head word "${head.text}" is a verb` });
    else if (head.senses[0].pos === 'a' || head.senses[0].pos === 's') out.functions.push({ function: 'descriptor or quality', basis: `head word "${head.text}" is an adjective` });
  }
  if (lexical.status === 'personal_name') out.functions.push({ function: 'personal or family identity', basis: 'recognised name' });
  if (lexical.status === 'geographic' || lexical.status === 'geographic_compound') out.functions.push({ function: 'place-based identity', basis: 'recognised place name' });

  // Specificity and breadth (interpretations with explicit criteria).
  const specialist = lexical.register?.register && !['general', null].includes(lexical.register.register);
  const lexnames = new Set(words.flatMap(w => w.senses.map(s => s.lexname)));
  if (!words.length) {
    out.specificity = { level: 'undefined', reason: 'No recognised meaning to assess.' };
  } else if (specialist || out.industries.some(i => i.strength === 'direct') && words.length > 1) {
    out.specificity = { level: 'specific', reason: specialist ? `specialist ${lexical.register.register} vocabulary` : 'names a defined industry activity' };
  } else if (words.length === 1 && head?.common && lexnames.size >= 3) {
    out.specificity = { level: 'broad', reason: `a common word with senses in ${lexnames.size} WordNet categories` };
  } else {
    out.specificity = { level: 'moderate', reason: 'a recognised meaning without a single specialist field' };
  }
  const nInd = out.industries.length;
  out.breadth = !words.length
    ? { level: 'open', reason: 'Without a fixed meaning the name can be given any meaning by its user.' }
    : nInd === 0
      ? { level: specialist ? 'narrow' : 'general', reason: specialist ? 'specialist meaning with no mapped industry' : 'meaning not tied to a mapped industry' }
      : nInd === 1 ? { level: 'focused', reason: `linked to one industry (${out.industries[0].label})` }
        : { level: 'multi-industry', reason: `linked to ${nInd} industries` };

  // Semantic clarity.
  const unknown = (lexical.segments || []).filter(s => s.kind === 'unknown').length;
  if (!words.length) out.clarity = { level: 'opaque', reason: 'no recognised words: meaning must be built by the user' };
  else if (lexical.ambiguity?.ambiguous && lexical.ambiguity.resolvedBy) out.clarity = { level: 'clear', reason: `read as "${lexical.ambiguity.readings[0]}" in context; ${lexical.ambiguity.readings.slice(1).map(r => `"${r}"`).join(', ')} ranked lower` };
  else if (lexical.ambiguity?.ambiguous) out.clarity = { level: 'ambiguous', reason: `alternative readings: ${lexical.ambiguity.readings.map(r => `"${r}"`).join(', ')}` };
  else if (words.every(w => !w.senses.length && !w.functionWord && !w.acronym && !w.geo && !w.given && !w.surname && !w.translation && !lex.keywordIndex.has(w.text))) out.clarity = { level: 'obscure', reason: 'attested in a word list, but no definition is available in the bundled dictionary' };
  else if (unknown) out.clarity = { level: 'partial', reason: 'part of the name is not a recognised word' };
  else if (words.some(w => w.nameLed)) out.clarity = { level: 'partial', reason: `${words.filter(w => w.nameLed).map(w => `"${w.text}"`).join(', ')} is known mainly as a proper name, not as an ordinary word` };
  else if (words.length === 1 && head?.senses.length >= 2 && new Set(head.senses.map(s => s.lexname)).size >= 2 && !head.common) out.clarity = { level: 'ambiguous', reason: 'several unrelated dictionary senses' };
  else out.clarity = { level: 'clear', reason: words.length > 1 ? 'every part is a recognised word' : 'a recognised single word' };

  // Memorability: structural criteria only.
  const len = identity.length;
  const reasons = [];
  if (len <= 6) reasons.push('short'); else if (len <= 12) reasons.push('moderate length'); else reasons.push(`long (${len} characters)`);
  if (lexical.pronounceability?.level === 'pronounceable') reasons.push('pronounceable'); else if (lexical.pronounceability) reasons.push(`pronunciation: ${lexical.pronounceability.level.replace('_', ' ')}`);
  if (words.length && !unknown && lexical.status !== 'rare_word') reasons.push('spelled as it sounds in recognised words');
  if (lexical.characters?.hyphens) reasons.push('contains hyphens');
  if (lexical.characters?.digits && lexical.status !== 'numeric') reasons.push('mixes letters and digits');
  if ((lexical.segments || []).length > 3) reasons.push(`${lexical.segments.length} parts`);
  const negatives = reasons.filter(r => /long|pronunciation|hyphens|mixes|parts/.test(r)).length;
  const positives = reasons.filter(r => /short|pronounceable|spelled/.test(r)).length;
  out.memorability = { level: negatives === 0 && positives >= 2 ? 'high' : negatives >= 2 ? 'low' : 'moderate', reasons };

  // Naming coherence for multi-word names.
  if (words.length >= 2) {
    // A phrase pattern is judged on what each word can be (any of its parts of speech), so a
    // noun used as a modifier ("trust path") is not misread because its commonest sense is a verb.
    // An article or preposition joins the phrase as a modifier ("la belle", "de luxe").
    // A word read through a glossary equivalent may be a noun or a qualifier; its part of speech
    // is not recorded, so both patterns are allowed.
    const can = words.map(w => new Set(w.functionWord ? (w.functionWord.role === 'pron' ? ['n'] : ['a']) : !w.senses.length && w.translation ? ['n', 'a'] : w.posAll?.length ? w.posAll : [w.senses[0]?.pos || (w.acronym || w.geo ? 'n' : '?')]));
    const poss = words.map(w => w.senses[0]?.pos || (w.acronym ? 'n' : w.geo ? 'n' : '?'));
    const isMod = c => c.has('a') || c.has('s') || c.has('n');
    let level, reason;
    if (words.length > 3) { level = 'weak'; reason = 'more than three words'; }
    else if (can[can.length - 1].has('n') && can.slice(0, -1).every(isMod)) { level = 'coherent'; reason = 'modifier + noun phrase'; }
    else if (can[0].has('v') && can[can.length - 1].has('n')) { level = 'coherent'; reason = 'verb + object phrase'; }
    else { level = 'loose'; reason = 'the words do not form a standard phrase pattern'; }
    // Whether the pattern also holds with each word's leading part of speech; when it holds only
    // through a rarer one ("do" as a noun, a party), the phrase is valid but not the natural reading.
    const lead = words.map((w, i) => w.senses.length && !w.functionWord ? new Set([w.senses[0].pos]) : can[i]);
    const leadOk = (lead[lead.length - 1].has('n') && lead.slice(0, -1).every(isMod)) || (lead[0].has('v') && lead[lead.length - 1].has('n'));
    out.coherence = { level, reason, pattern: poss.join('+'), viaSecondary: level === 'coherent' && !leadOk };
    if (out.coherence.viaSecondary) out.coherence.reason += ' (only through a less common part of speech of one word)';
  }

  // Extension compatibility.
  const ext = identity.extension || { class: 'unknown', semantic: [] };
  const extInd = ext.semantic || [];
  const nameInd = out.industries.map(i => i.id);
  let fit;
  if (ext.restricted) fit = { level: 'restricted', reason: `.${identity.suffix} is restricted to ${ext.restricted}` };
  else if (!extInd.length) fit = { level: 'neutral', reason: `.${identity.suffixUnicode} carries no industry meaning of its own` };
  else if (['legacy_gtld', 'cctld_generic', 'cctld'].includes(ext.class) && !nameInd.some(i => extInd.includes(i))) fit = { level: 'neutral', reason: `.${identity.suffixUnicode} is used across industries` };
  else if (nameInd.some(i => extInd.includes(i))) fit = { level: 'aligned', reason: `.${identity.suffix} is associated with ${extInd.map(i => lex.industryById.get(i)?.label).join(', ')}, which matches the name` };
  else if (!nameInd.length) fit = { level: 'neutral', reason: `.${identity.suffix} is associated with ${extInd.map(i => lex.industryById.get(i)?.label).join(', ')}; the name has no mapped industry` };
  else fit = { level: 'mismatch', reason: `.${identity.suffix} is associated with ${extInd.map(i => lex.industryById.get(i)?.label).join(', ')}, while the name relates to ${out.industries.map(i => i.label).join(', ')}` };
  out.extensionFit = { ...fit, extensionClass: ext.class, className: tld.classes[ext.class] || 'Extension not profiled' };

  if (out.embeddedIndustries.length) {
    out.interpretations.push(`Words embedded in this invented name relate to ${out.embeddedIndustries.map(i => i.label).join(', ')}; this is not a reading of the name and is not used in the analysis.`);
  }
  if (out.industries.length) {
    out.interpretations.push(`Relates to ${out.industries.map(i => `${i.label} (${i.evidence.map(e => e.via).join('; ')})`).join(', ')}.`);
  }
  out.limitations.push('Meanings come from WordNet 3.0 (English); foreign words are given a curated English equivalent where one is listed, not a full definition. Industry links use a curated term list and WordNet topic labels; they describe plausible relevance, not demand.');
  return out;
}
