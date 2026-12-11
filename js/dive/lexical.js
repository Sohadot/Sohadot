// DIVE module 2 — Lexical Intelligence.
//
// Input:  the identity (label and its lexical form) and the data source.
// Output: character profile, segmentation into known words (with
//         alternatives), per-segment evidence (WordNet, common-English list,
//         extended list, multilingual list, names, geography, acronyms),
//         lexical status, register (general / scientific / medical /
//         technical / industrial) kept separate from rarity, pronounceability
//         and recognised special categories.
// Limits: English-centred. Multilingual recognition covers five languages
//         without per-word language tags. Non-Latin scripts are profiled
//         but not segmented. Rarity is relative to the bundled lists, not to
//         live usage data.

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);
const VOWELS_Y = new Set(['a', 'e', 'i', 'o', 'u', 'y']);

// Regular inflections tried when a word is not itself a WordNet lemma.
const MORPH_RULES = [
  ['ies', 'y'], ['ves', 'f'], ['ses', 's'], ['xes', 'x'], ['zes', 'z'], ['ches', 'ch'], ['shes', 'sh'],
  ['men', 'man'], ['s', ''], ['ied', 'y'], ['ed', 'e'], ['ed', ''], ['ing', 'e'], ['ing', ''],
  ['er', ''], ['er', 'e'], ['est', ''], ['est', 'e'], ['ly', ''],
];

// Regular plural and inflection endings of the languages in the common-word list
// (fr, es, de, it, pt), applied only to a word that nothing else recognises and only
// when the remaining base is itself on that list. German umlauts reach this point with
// their diacritics removed ("bücher" -> "bucher") or written out ("buecher").
const FOREIGN_FORM_RULES = [
  ['nen', ''], ['en', ''], ['er', ''], ['es', ''], ['n', ''], ['e', ''], ['s', ''], ['x', ''],
  ['i', 'o'], ['e', 'a'],
];

export function characterProfile(label) {
  const chars = Array.from(label);
  const letters = chars.filter(c => /[a-z]/.test(c)).length;
  const digits = chars.filter(c => /[0-9]/.test(c)).length;
  const hyphens = chars.filter(c => c === '-').length;
  const pattern = chars.map(c => /[0-9]/.test(c) ? 'N' : c === '-' ? '-' : VOWELS.has(c) ? 'V' : /[a-z]/.test(c) ? 'C' : 'U').join('');
  const lettersOnly = label.replace(/[^a-z]/g, '');
  let maxCluster = 0, run = 0;
  for (const c of lettersOnly) {
    if (VOWELS_Y.has(c)) run = 0; else { run++; maxCluster = Math.max(maxCluster, run); }
  }
  const vowelCount = [...lettersOnly].filter(c => VOWELS_Y.has(c)).length;
  return {
    length: chars.length, letters, digits, hyphens,
    shape: chars.map(c => /[0-9]/.test(c) ? 'N' : c === '-' ? '-' : 'L').join(''),
    pattern,
    allDigits: digits === chars.length,
    vowelRatio: lettersOnly.length ? vowelCount / lettersOnly.length : 0,
    maxConsonantCluster: maxCluster,
  };
}

export function pronounceability(word) {
  // Deterministic structural test, not a phonetic model: a pronounceable
  // string has vowels, no long consonant runs and no triple letters.
  if (!word || /[^a-z]/.test(word)) return { level: 'not_applicable', reasons: ['contains digits or hyphens'] };
  const p = characterProfile(word);
  const reasons = [];
  if (p.vowelRatio === 0) reasons.push('no vowels');
  if (p.maxConsonantCluster >= 4) reasons.push(`a run of ${p.maxConsonantCluster} consonants`);
  if (/(.)\1\1/.test(word)) reasons.push('a letter repeated three times');
  if (p.vowelRatio > 0 && p.vowelRatio < 0.2 && word.length > 4) reasons.push('very few vowels');
  if (/^[^aeiouy]{3}/.test(word) && !/^(sch|scr|spl|spr|str|thr|shr|chr|phr|sph)/.test(word)) reasons.push('three opening consonants');
  const level = reasons.length === 0 ? 'pronounceable' : reasons.length === 1 && !reasons.includes('no vowels') ? 'difficult' : 'unpronounceable';
  return { level, reasons };
}

export class Lexicon {
  constructor(data) {
    this.data = data;
    this.wordCache = new Map();
  }

  async init() {
    [this.english, this.extended, this.multi, this.names, this.lex] = await Promise.all([
      this.data.english(), this.data.extended(), this.data.multilingual(), this.data.names(), this.data.lexicon(),
    ]);
    return this;
  }

  async wn(word) {
    if (word.length < 2) return null;
    const shard = await this.data.wordnetShard(word.slice(0, 2));
    return shard[word] || null;
  }

  // Look up one word. Returns null when no list attests it.
  async lookup(word) {
    if (this.wordCache.has(word)) return this.wordCache.get(word);
    const result = await this._lookup(word);
    this.wordCache.set(word, result);
    return result;
  }

  async _lookup(word) {
    const sources = [];
    let entry = await this.wn(word);
    let lemma = word;
    if (entry && !entry.s.length && entry.b) {
      for (const b of entry.b) {
        const base = await this.wn(b);
        if (base && base.s.length) { entry = base; lemma = b; sources.push(`WordNet (inflection of "${b}")`); break; }
      }
    } else if (entry && entry.s.length) {
      sources.push('WordNet 3.0');
    }
    // WordNet folds proper nouns into lower case: "banks" is listed only as a person (the
    // botanist), which would hide the plural of "bank". When an exact entry is unranked (no
    // frequency) and names only a person or a place, a regular inflection whose base is a ranked
    // common word is taken as the main reading; the proper-noun reading is kept as an alternative.
    let alternative = null;
    if (entry && entry.s.length && !entry.f && entry.s.every(s => ['noun.person', 'noun.location'].includes(s[1])) && word.length > 3) {
      for (const [suffix, repl] of MORPH_RULES) {
        if (!word.endsWith(suffix) || word.length - suffix.length < 2) continue;
        const base = word.slice(0, -suffix.length) + repl;
        const be = await this.wn(base);
        if (be && be.s.length && be.f > 0) {
          alternative = { reading: word, gloss: entry.s[0][3] || null, category: entry.s[0][1], source: 'WordNet 3.0' };
          entry = be; lemma = base; sources.length = 0; sources.push(`WordNet (form of "${base}")`);
          break;
        }
      }
    }
    if ((!entry || !entry.s.length) && word.length > 3) {
      for (const [suffix, repl] of MORPH_RULES) {
        if (!word.endsWith(suffix) || word.length - suffix.length < 2) continue;
        const base = word.slice(0, -suffix.length) + repl;
        const be = await this.wn(base);
        if (be && be.s.length) { entry = be; lemma = base; sources.push(`WordNet (form of "${base}")`); break; }
      }
    }
    // A current ordinary or technical word missing from WordNet 3.0 ("meta", "app"), or one whose
    // WordNet senses are unranked and older ("spam" as a canned meat), takes its curated modern
    // sense first; the WordNet senses are kept after it.
    const modern = this.lex.modernTerms?.get(word);
    if (modern && (!entry || !entry.s.length || (!(entry.f > 0) && lemma === word))) {
      const sense = [modern.pos, modern.lexname, [], modern.gloss];
      const rest = entry?.s?.length ? entry.s : [];
      entry = { ...(entry || {}), s: [sense, ...rest], f: entry?.f || 0, p: [...new Set([modern.pos, ...(entry?.p || rest.map(x => x[0]).join(''))])].join(''), modern: true };
      lemma = word;
      sources.length = 0;
      sources.push('DIVE modern-vocabulary list', ...(rest.length ? ['WordNet 3.0 (older senses)'] : []));
    }
    if (entry && !entry.s.length) entry = null;
    const common = this.english.has(word);
    const extended = this.extended.has(word);
    // A curated translation is used only for a word that is not recognised as English.
    const translation = !common && !entry ? this.lex.translations.get(word) || null : null;
    const multilingual = !common && !entry && (this.multi.words.has(word) || !!translation);
    if (common) sources.push('common English list');
    if (extended && !entry) sources.push('extended English list');
    if (multilingual && this.multi.words.has(word)) sources.push(`common-word list (${this.multi.languages.join('/')})`);
    if (translation) sources.push(`${this.lex.translationSource} (${translation.map(t => `${t.lang}: "${t.english}"`).join(', ')})`);
    const given = this.names.given.has(word), surname = this.names.surnames.has(word);
    const geo = this.lex.geo.get(word) || null;
    const acronym = this.lex.acronyms.get(word) || null;
    if (!entry && !common && !extended && !multilingual && !given && !surname && !geo && !acronym) {
      // Known commercial names are deliberately not word entries: a brand match is an indicator
      // added after the structural reading (see analyzeLexical and the risk module), so it can
      // never change how a name is split, read or scored.
      const form = this.foreignForm(word);
      if (!form) return null;
      const tr = this.lex.translations.get(form) || null;
      return {
        word, lemma: form, wordnet: null, common: false, extended: false, multilingual: true, inflected: true,
        given: false, surname: false, geo: null, acronym: null, alternative: null, frequency: 0, translation: tr,
        sources: [tr?.some(t => t.transliterated) && !this.multi.words.has(form)
          ? `spelling variant of the transliterated word "${form}", low confidence`
          : `form of "${form}" in the common-word list (${this.multi.languages.join('/')}), low confidence`,
          ...(tr ? [`${this.lex.translationSource} (${tr.map(t => `${t.lang}: "${t.english}"`).join(', ')})`] : [])],
      };
    }
    return {
      word, lemma, wordnet: entry, common, extended, multilingual,
      given, surname, geo, acronym, sources, alternative, translation,
      // Listed equivalents even for a word also read as English ("sol"), used only in context.
      translationAvailable: this.lex.translations.get(word) || null,
      foreignListed: this.multi.words.has(word),
      glossaryOnly: !!translation && !this.multi.words.has(word) && !extended && !given && !surname && !geo && !acronym,
      frequency: entry ? entry.f : 0,
    };
  }

  // A regular inflected form of a word on the common-word list, or null. Bases shorter
  // than four letters are not accepted, so short fragments are not read as foreign words.
  foreignForm(word) {
    if (word.length < 5) return null;
    const variants = [word];
    const unfolded = word.replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u');
    if (unfolded !== word) variants.push(unfolded);
    for (const v of variants) {
      const known = w => this.multi.words.has(w) || this.lex.translations.has(w);
      if (v !== word && v.length >= 4 && known(v)) return v;
      for (const [suffix, repl] of FOREIGN_FORM_RULES) {
        if (!v.endsWith(suffix)) continue;
        const base = v.slice(0, -suffix.length) + repl;
        if (base.length >= 4 && base !== v && known(base)) return base;
      }
    }
    return null;
  }

  // Cost of using `word` as one segment; lower is better. Unknown chunks are
  // allowed at a high cost so partial coinages still segment.
  segmentCost(info, word) {
    if (!info) return 4 + word.length * 0.6;
    if (word.length === 1) return 6;
    if (word.length <= 2 && !info.common && !info.acronym) return 5;
    if (word.length <= 3 && !info.common && !info.wordnet && !info.acronym) return 4;
    if (info.acronym && !info.common && !info.wordnet) return 1.6;
    if (info.mark) return 1.7;
    if (info.common) return word.length <= 2 ? 1.3 : 1;
    if (info.wordnet && info.frequency > 0) return 1.15;
    if (info.wordnet) return 1.35;
    if (info.geo || info.given || info.surname) return 1.3;
    if (info.extended) return 1.6;
    if (info.multilingual) return info.inflected ? 2.1 : 1.8;
    return 3;
  }

  async segment(text) {
    // Dynamic programme over every split point; collects the best and the
    // near-best segmentations (ambiguity).
    const n = text.length;
    const infos = new Map();
    // An inflected foreign form, and a glossary word of under four letters known from no
    // other list ("cha", "te"), are accepted only for the whole run: inside a split they
    // too easily turn a fragment of an unknown word into a foreign word.
    const get = async (i, j) => {
      const key = `${i}:${j}`;
      if (!infos.has(key)) {
        const info = await this.lookup(text.slice(i, j));
        const fragile = info?.inflected || (info?.glossaryOnly && j - i < 4);
        infos.set(key, fragile && !(i === 0 && j === n) ? null : info);
      }
      return infos.get(key);
    };
    const best = Array(n + 1).fill(null);
    best[0] = [{ cost: 0, parts: [] }];
    for (let j = 1; j <= n; j++) {
      const candidates = [];
      for (let i = Math.max(0, j - 24); i < j; i++) {
        if (!best[i]) continue;
        const word = text.slice(i, j);
        const info = await get(i, j);
        if (!info && word.length > 1 && j - i < n && !(i === 0 || j === n)) continue;
        // An interior "n" between two words is read as the contraction of "and"
        // ("rock n roll", "bio n tech"); elsewhere a single letter keeps its high cost.
        const c = word === 'n' && i > 0 && j < n ? 3 : this.segmentCost(info, word);
        for (const prev of best[i]) candidates.push({ cost: prev.cost + c, parts: [...prev.parts, [i, j]] });
      }
      candidates.sort((a, b) => a.cost - b.cost);
      best[j] = candidates.slice(0, 4);
    }
    const finals = best[n] || [];
    const out = [];
    for (const cand of finals) {
      const segs = [];
      for (const [i, j] of cand.parts) {
        const seg = { text: text.slice(i, j), info: await get(i, j) };
        if (seg.text === 'n' && i > 0 && j < n) seg.connector = 'and';
        segs.push(seg);
      }
      out.push({ cost: Math.round(cand.cost * 100) / 100, segments: segs });
    }
    return out;
  }
}

// Every specialist register states its confidence explicitly: 'high' when a WordNet topic of the
// leading sense or a field-of-study name supports it, 'low' when it rests on a secondary sense, a
// WordNet category or a word-formation element. A register without a stated confidence is not
// evidence of anything (see hasStatedRegister).
function registerOf(info, lex) {
  if (!info) return { register: null, topics: [], basis: null, confidence: null };
  const topics = [];
  // A common word is specialist only when its main (first) sense is; an
  // uncommon word may take the topic of any listed sense.
  // A topic found only in a secondary sense is reported with low confidence.
  const senses = info.wordnet ? (info.common ? info.wordnet.s.slice(0, 1) : info.wordnet.s) : [];
  const firstTopics = new Set(senses[0]?.[2] || []);
  for (const s of senses) for (const t of s[2]) if (!topics.includes(t)) topics.push(t);
  const ordered = [...topics.filter(t => firstTopics.has(t)), ...topics.filter(t => !firstTopics.has(t))];
  for (const t of ordered) {
    const r = lex.registerOfTopic.get(t);
    if (r) return firstTopics.has(t)
      ? { register: r, topics, basis: `WordNet topic "${t}"`, confidence: 'high' }
      : { register: r, topics, basis: `WordNet topic "${t}" of a secondary sense`, confidence: 'low', lowConfidence: true };
  }
  if (info.wordnet && !info.common) {
    const first = info.wordnet.s[0][1];
    if (first === 'noun.body') return { register: 'medical', topics, basis: 'WordNet category "body" (anatomy)', confidence: 'low', lowConfidence: true };
    if (['noun.substance', 'noun.process', 'noun.phenomenon'].includes(first) && !info.frequency) {
      return { register: 'scientific', topics, basis: `WordNet category "${first.split('.')[1]}" for an uncommon word`, confidence: 'low', lowConfidence: true };
    }
  }
  if (info.wordnet) {
    const lexnames = info.wordnet.s.map(s => s[1]);
    if (lexnames[0] === 'noun.cognition' && /(ology|ics|graphy|metry|nomy)$/.test(info.lemma)) {
      return { register: 'scientific', topics, basis: 'WordNet: name of a field of study', confidence: 'high' };
    }
  }
  return { register: 'general', topics, basis: info.wordnet ? 'WordNet senses carry no specialist topic' : null, confidence: null };
}

// True only for a specialist register whose confidence is explicitly 'high'. A low or missing
// confidence never counts as positive evidence.
export function hasStatedRegister(register) {
  return !!register?.register && register.register !== 'general' && register.confidence === 'high';
}

function affixRegister(word, lex, suffixOnly = false) {
  for (const [register, affixes] of Object.entries(lex.affixRegisters)) {
    for (const a of affixes) {
      if (a.length >= 3 && word.length >= a.length + 3 && (word.endsWith(a) || (!suffixOnly && word.startsWith(a)))) {
        return { register, basis: `word-formation element "${a}" (low confidence)` };
      }
    }
  }
  return null;
}

// Whether a dictionary entry gives independent evidence of an ordinary word, as opposed to a
// proper name or a sense that describes the brand itself. A sense counts when:
//  - it is not a person, place or group sense, or it is one whose gloss is a common description
//    ("an authoritative person who divines the future"), not a named individual or place
//    ("United States film maker (1896-1973)");
//  - the entry is not brand-derived: when its defining sense describes a product, company or
//    trade name ("a widely used search engine…"), every sense of that entry (the verb "google")
//    derives from the brand and is not independent ordinary meaning.
// Senses without a gloss in the bundled shards cannot be checked and count only when their
// category is not person, place or group. The result is a classification aid, not a legal view.
// The lexical result as scoring modules must see it: a brand match is an indicator only, so
// scores, breadth and liquidity are computed from the structural reading of the name.
export function scoringView(lexical) {
  return lexical?.structuralStatus && lexical.structuralStatus !== lexical.status ? { ...lexical, status: lexical.structuralStatus } : lexical;
}

const PROPER_CATS = new Set(['noun.person', 'noun.location', 'noun.group']);
const BRAND_GLOSS = /\b(search engine|trade ?mark|trade ?name|brand|company|corporation|manufacturer|social network)\b/i;
const NAMED_GLOSS = /^[A-Z]|\(\d{3,4}[-–]\d{0,4}\)|\b(born|died) \d{3,4}\b/;
function ordinaryWordEntry(info) {
  const senses = info?.wordnet?.s || [];
  const defining = senses.find(x => typeof x[3] === 'string');
  if (defining && BRAND_GLOSS.test(defining[3])) return false;
  return senses.some(x => {
    const gloss = typeof x[3] === 'string' ? x[3] : null;
    if (!PROPER_CATS.has(x[1])) return true;
    return !!gloss && !NAMED_GLOSS.test(gloss);
  });
}

// A word whose defining dictionary sense is a named individual or place ("otis": the inventor
// Elisha Otis), that is not in the common-English list and has no corpus frequency, is read
// mainly as a proper name: its rarer common senses (a bird genus) do not make it a clear word.
// Senses that make an eponym a specialist term in its own right: the Pitot tube, the Fahrenheit
// scale, the venturi, the ohm. Taxonomic genus senses (noun.animal, noun.plant) are Latin labels,
// not terms in ordinary or technical use, so they do not count.
const TERM_CATS = new Set(['noun.artifact', 'noun.quantity', 'noun.phenomenon', 'noun.process', 'noun.cognition', 'adj.pert']);
const escapeRe = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function nameLed(info, word) {
  if (!info?.wordnet || info.common || info.frequency > 0 || info.geo) return false;
  const [d, ...rest] = info.wordnet.s || [];
  if (!d || !PROPER_CATS.has(d[1]) || typeof d[3] !== 'string' || !NAMED_GLOSS.test(d[3])) return false;
  // A person known for a term carrying their name ("for whom the Pitot tube was named",
  // "developed the Geiger counter") is the origin of a direct specialist term, not just a name.
  if (word && new RegExp(`\\b${escapeRe(word)}\\b`, 'i').test(d[3])) return false;
  if (/\b(named|after whom)\b/i.test(d[3])) return false;
  return !rest.some(x => TERM_CATS.has(x[1]));
}

function rarityOf(info) {
  if (!info) return 'unattested';
  if (info.common) return 'common';
  if (info.wordnet && info.frequency > 0) return 'attested';
  if (info.wordnet) return 'uncommon';
  if (info.extended) return 'rare';
  if (info.multilingual) return 'foreign_common';
  return 'proper_or_special';
}

export async function analyzeLexical(identity, data, lexicon = null) {
  const lx = lexicon || await new Lexicon(data).init();
  const lex = lx.lex;
  const form = identity.lexicalForm;
  const result = {
    form, characters: characterProfile(identity.lexicalForm || identity.labelUnicode),
    status: null, segments: [], alternatives: [], ambiguity: { ambiguous: false, readings: [] }, languageReadings: [],
    register: { register: null, basis: null, topics: [], confidence: null }, rarity: null,
    pronounceability: null, recognised: [], facts: [], interpretations: [], limitations: [],
  };
  if (!form) {
    result.status = 'non_latin_idn';
    result.facts.push({ fact: `Written in ${identity.scripts.scripts.join(' and ')} script`, source: 'Unicode script property' });
    result.limitations.push('Lexical analysis of non-Latin scripts is not supported in this version; the name is profiled by script only.');
    return result;
  }
  if (identity.scripts?.latinDiacritics) {
    result.facts.push({ fact: `Analysed as "${form}" after removing diacritics from "${identity.labelUnicode}"`, source: 'Unicode decomposition' });
  }
  result.pronounceability = pronounceability(form);

  if (/^\d+$/.test(form)) {
    result.status = 'numeric';
    result.facts.push({ fact: `${form.length}-digit numeric name`, source: 'character analysis' });
    result.interpretations.push('Numeric names form their own market segment; their meaning depends on the digits (dates, codes, lucky numbers in some cultures) rather than on words.');
    return result;
  }

  const tokens = form.split('-');
  const segments = [];
  const alternatives = [];
  const altPhrase = []; // per alternative: true when phrase context ranks it below the chosen reading
  for (const token of tokens) {
    if (/^\d+$/.test(token)) { segments.push({ text: token, kind: 'number', info: null }); continue; }
    const letterRuns = token.match(/[a-z]+|\d+/g) || [];
    for (const run of letterRuns) {
      if (/^\d+$/.test(run)) { segments.push({ text: run, kind: 'number', info: null }); continue; }
      const segs = await lx.segment(run);
      // Phrase context breaks near-ties: a reading in which a foreign article or preposition
      // opens a phrase with a foreign word is preferred to an equally cheap one without it.
      const near = segs.filter(c => c.segments.every(x => x.info) && c.cost - segs[0].cost <= 0.7);
      const phrased = near.find(c => phraseScore(c.segments, lex) > phraseScore(segs[0].segments, lex));
      if (phrased && phrased !== segs[0]) {
        segs.splice(segs.indexOf(phrased), 1);
        segs.unshift(phrased);
        result.chosenByContext = phrased.segments.map(x => x.text);
      }
      const top = segs[0];
      top.segments.forEach(s => segments.push({ ...s, kind: s.connector ? 'connector' : s.info ? 'word' : 'unknown' }));
      const topScore = phraseScore(top.segments, lex);
      // An alternative that only splits a word of the chosen reading into a word and a fragment
      // with no dictionary entry ("roofing" → "roof" + "ing") is not a competing reading.
      const topCuts = new Set(); { let k = 0; for (const x of top.segments) topCuts.add(k += x.text.length); }
      const splitsOff = alt => { let k = 0, extra = false; for (const x of alt.segments) { k += x.text.length; if (!topCuts.has(k)) extra = true; } return extra
        && [...topCuts].every(c => { let m = 0; return alt.segments.some(x => (m += x.text.length) === c); })
        && alt.segments.some(x => !top.segments.some(t => t.text === x.text) && !x.info?.wordnet && !lex.functionWords?.has(x.text)); };
      // A dictionary word read as its own parts ("sunflower" → "sun" + "flower") is the same word,
      // not a competing reading, when its dictionary definition names its head part: the split adds
      // no meaning. A split that reads differently ("therapist" → "the" + "rapist") stays listed.
      const sameWord = alt => {
        if (top.segments.length !== 1 || !top.segments[0].info?.wordnet || alt.segments.length !== 2) return false;
        const head = alt.segments[1].text;
        if (head.length < 3) return false;
        const re = new RegExp(`\\b${head}(s|es)?\\b`);
        return top.segments[0].info.wordnet.s.some(x => re.test(String(x[3] || '').toLowerCase()));
      };
      for (const alt of segs.slice(1)) {
        if (splitsOff(alt) || sameWord(alt)) continue;
        const fullyKnown = alt.segments.every(s => s.info);
        if (fullyKnown && Math.abs(alt.cost - top.cost) <= 0.7 && alt.segments.length > 0) {
          alternatives.push(alt.segments.map(s => s.text));
          altPhrase.push(phraseScore(alt.segments, lex) < topScore);
        }
      }
    }
  }
  result.segments = segments.map(s => describeSegment(s, lex));
  result.alternatives = alternatives.slice(0, 3);
  const knownWords = result.segments.filter(s => s.kind === 'word');
  let unknown = result.segments.filter(s => s.kind === 'unknown');
  const numbers = result.segments.filter(s => s.kind === 'number');

  // Lexical status, decided by explicit evidence in a fixed order.
  const whole = form.includes('-') ? null : await lx.lookup(form);
  // A WordNet collocation ("john smith", "ice cream") is read as its parts.
  if (whole?.wordnet?.c && result.segments.length === 1) {
    const parts = whole.wordnet.c.split(' ');
    const partSegs = [];
    for (const p of parts) partSegs.push(describeSegment({ text: p, kind: 'word', info: await lx.lookup(p) }, lex));
    if (partSegs.every(x => x.kind === 'word')) {
      result.segments = partSegs;
      result.facts.push({ fact: `"${form}" is the WordNet collocation "${whole.wordnet.c}"`, source: 'WordNet 3.0' });
    }
  }
  applyPhraseContext(result, lex);
  const knownWordsNow = result.segments.filter(s => s.kind === 'word');
  if (result.segments.length > 1 && result.segments.every(s => s.kind === 'word')) {
    // Judge a compound by its parts: consonant runs across a word boundary
    // (health+pilot) are not a pronunciation problem.
    const levels = result.segments.map(s => pronounceability(s.text));
    const worst = levels.find(l => l.level === 'unpronounceable') || levels.find(l => l.level === 'difficult') || levels[0];
    result.pronounceability = { level: worst.level === 'difficult' && result.segments.some(s => s.acronym) ? 'pronounceable' : worst.level, reasons: worst.reasons, basis: 'judged per word' };
  }
  knownWords.length = 0; knownWords.push(...knownWordsNow);
  result.segments.forEach((s, i) => {
    if (s.kind !== 'connector') return;
    const before = result.segments[i - 1]?.text, after = result.segments[i + 1]?.text;
    result.interpretations.push(`The single "${s.text}" between "${before}" and "${after}" may be a contraction of "${s.reading}" (as in "rock n roll"); it may also be an abbreviation. This reading is uncertain.`);
  });
  const isSingle = result.segments.length === 1 && knownWords.length === 1;
  const knownLetters = knownWords.reduce((n, s) => n + s.text.length, 0);
  // Words that carry evidence of an intended reading: common words, words in use, translations,
  // places and names. Rare or specialist dictionary entries found inside an otherwise unknown
  // string ("ara", a constellation, in "arafitaho") are more likely coincidences of spelling, so
  // they do not make a name a partial compound on their own.
  const strongWords = knownWords.filter(w => w.common || w.frequency > 0 || w.translation || w.geo || w.given || w.surname || w.multilingual);
  const strongLetters = strongWords.reduce((n, s) => n + s.text.length, 0);
  unknown = result.segments.filter(s => s.kind === 'unknown');
  const acronym = lex.acronyms.get(form);
  const famous = lex.famousMarks.has(form) || lex.knownIdentities.has(form);
  if (acronym && !(whole && (whole.common || whole.wordnet?.f > 0))) {
    result.status = 'acronym';
    result.recognised.push({ type: 'acronym', value: form.toUpperCase(), detail: acronym, source: 'DIVE acronym list' });
  } else if (/^[a-z]+$/.test(form) && form.length <= 3 && !(whole && (whole.common || whole.wordnet))) {
    result.status = 'letter_string';
    result.interpretations.push(`A ${form.length}-letter string; short letter combinations are usually read as initials (${form.toUpperCase()}).`);
  } else if (isSingle && whole) {
    if (whole.geo) result.status = 'geographic';
    else if ((whole.given || whole.surname) && !(whole.wordnet?.f > 0)) result.status = 'personal_name';
    else if (whole.wordnet || whole.common) result.status = 'dictionary_word';
    else if (whole.extended) result.status = 'rare_word';
    else if (whole.multilingual) result.status = 'multilingual_word';
    else result.status = 'dictionary_word';
  } else if (knownWords.length >= 2 && unknown.length === 0) {
    const allNames = knownWords.every(s => s.given || s.surname);
    const anyGeo = knownWords.some(s => s.geo);
    result.status = allNames ? 'personal_name' : anyGeo ? 'geographic_compound' : 'compound';
  } else if (knownWords.length >= 1 && unknown.length >= 1 && strongLetters * 2 >= form.replace(/[^a-z]/g, '').length && strongWords.some(w => w.text.length >= 3)) {
    result.status = 'partial_compound';
  } else if (knownWords.length >= 1 && unknown.length >= 1) {
    result.status = result.pronounceability.level === 'pronounceable' ? 'invented_pronounceable' : 'unpronounceable_string';
    result.interpretations.push(`Mostly an invented string; embedded word(s): ${knownWords.map(w => `"${w.text}"`).join(', ')}.`);
  } else if (numbers.length && knownWords.length) {
    result.status = 'alphanumeric';
  } else if (numbers.length && unknown.length) {
    result.status = 'alphanumeric';
  } else {
    const p = result.pronounceability.level;
    if (form.length <= 4 && p !== 'pronounceable') {
      result.status = 'letter_string';
      result.interpretations.push(`A ${form.length}-letter string that is not a recognised word; it may be read as initials (${form.toUpperCase()}).`);
    } else if (p === 'pronounceable') {
      result.status = 'invented_pronounceable';
    } else {
      result.status = 'unpronounceable_string';
    }
  }
  // A brand match never changes how the name is analysed or scored: the structural reading is
  // kept in structuralStatus and later modules score from it. Only a name with no independent
  // ordinary dictionary sense is presented primarily as a mark. Absence from the dictionary alone
  // is not enough to call a name distinctive: current words ("meta") are recognised through the
  // modern-vocabulary list, and the common-English frequency list is not used for this because it
  // also contains brand names.
  result.structuralStatus = result.status;
  const ordinaryWhole = ordinaryWordEntry(whole);
  if (famous && !ordinaryWhole && result.status !== 'acronym') {
    result.status = 'recognised_mark';
    result.interpretations.push(`"${form}" has no independent ordinary dictionary sense in the bundled sources and is known as the name of an organisation or brand.`);
  }
  if (form.length <= 3 && /^[a-z]+$/.test(form)) {
    result.recognised.push({ type: 'short_name', value: `${form.length}-letter name`, detail: 'Very short names form a distinct market segment', source: 'character analysis' });
  }

  // Register and rarity of the name as a whole (or of its head word).
  const head = isSingle ? knownWords[0] : knownWords[knownWords.length - 1];
  if (isSingle && whole) {
    result.register = registerOf(whole, lex);
    result.rarity = rarityOf(whole);
  } else if (knownWords.length) {
    // The name takes the register of a segment together with that segment's confidence and basis,
    // preferring a segment whose register is stated with high confidence. A segment without a
    // stated confidence counts as low.
    const cands = knownWords.filter(s => (!s.common || s.acronym) && !s.nameLed && s.register && s.register !== 'general');
    const src = cands.find(s => s.registerConfidence === 'high') || cands[0];
    if (src) {
      const confidence = src.registerConfidence === 'high' ? 'high' : 'low';
      result.register = { register: src.register, basis: `segment "${src.text}": ${src.registerBasis || 'basis not recorded'}`, topics: [], confidence, segment: src.text };
      if (confidence === 'low') result.register.lowConfidence = true;
    } else result.register = { register: 'general', basis: 'segments carry no specialist topic', topics: [], confidence: null };
    result.rarity = 'compound';
  } else {
    result.register = { register: null, basis: null, topics: [], confidence: null };
    result.rarity = 'unattested';
  }
  if (!whole?.wordnet && (result.status === 'rare_word' || result.status === 'invented_pronounceable')) {
    const a = affixRegister(form, lex);
    if (a) result.register = { register: a.register, basis: a.basis, topics: [], confidence: 'low', lowConfidence: true };
  }
  if (result.register.register === 'general' && whole?.wordnet && !whole.common) {
    const a = affixRegister(form, lex, true);
    if (a) result.register = { register: a.register, basis: a.basis, topics: [], confidence: 'low', lowConfidence: true };
  }

  // Recognised categories that later modules use.
  for (const s of result.segments) {
    if (s.geo) result.recognised.push({ type: 'geographic', value: s.text, detail: s.geo, source: 'DIVE geography list' });
    if (s.acronym && result.status !== 'acronym' && s.text.length <= 5) result.recognised.push({ type: 'acronym', value: s.text.toUpperCase(), detail: s.acronym, source: 'DIVE acronym list' });
  }
  if (famous) {
    const id = lex.knownIdentities.get(form)?.[0];
    result.recognised.push(id
      ? { type: 'famous_mark', value: form, detail: `matches the commercial identity "${id.label}"`, source: `Wikidata ${id.qid}` }
      : { type: 'famous_mark', value: form, detail: 'matches a widely known commercial mark', source: 'DIVE famous-marks indicator list' });
    const owner = id ? `"${id.label}"` : 'a widely known commercial mark';
    if (result.status !== 'recognised_mark') result.interpretations.push(ordinaryWhole
      ? `"${form}" is an ordinary word and also the name of ${owner}; the match is reported as an indicator and does not change the reading of the word.`
      : `"${form}" is also the name of ${owner}; the match is reported as an indicator and does not change how the name is read or scored.`);
  }

  // Ambiguity: alternative full readings or senses across unrelated categories.
  const readings = [result.segments.map(s => s.text).join(' '), ...result.alternatives.map(a => a.join(' '))];
  const uniq = [...new Set(readings)];
  result.ambiguity = { ambiguous: uniq.length > 1, readings: uniq };
  // Ranked readings: the chosen one first. When phrase context supports it over every listed
  // alternative, the ambiguity is recorded as resolved by context (the alternatives stay listed).
  const shown = altPhrase.slice(0, result.alternatives.length);
  if (result.ambiguity.ambiguous && shown.length && shown.every(Boolean)) {
    result.ambiguity.resolvedBy = 'phrase context';
    result.ambiguity.ranked = uniq.map((r, i) => ({ reading: r, rank: i + 1, basis: i === 0 ? 'forms a phrase (article or pronoun with a word in that language)' : 'no phrase pattern supports it' }));
  }

  // Facts and interpretations.
  if (knownWords.length) {
    result.facts.push({
      fact: `Reads as ${result.segments.map(s => `"${s.text}"`).join(' + ')}`,
      source: [...new Set(knownWords.flatMap(s => s.sources))].join('; ') || 'bundled word lists',
    });
  }
  if (isSingle && whole?.common) result.facts.push({ fact: `"${form}" is in the common-English frequency list`, source: 'common English list (public domain)' });
  if (result.register.register && result.register.register !== 'general') {
    result.interpretations.push(`Specialist ${result.register.register} vocabulary (${result.register.basis}). Specialisation is not the same as rarity.`);
  }
  for (const seg of result.segments.filter(x => x.alternative)) {
    result.interpretations.push(`"${seg.text}" is read as a form of "${seg.lemma}"; it is also listed as a ${seg.alternative.category === 'noun.person' ? 'person' : 'place'} name (${seg.alternative.gloss}).`);
  }
  if (result.chosenByContext) result.interpretations.push(`Read as ${result.chosenByContext.map(t => `"${t}"`).join(' + ')} because it forms a foreign phrase; other near-equal readings are listed as alternatives.`);
  for (const c of result.context || []) {
    result.interpretations.push(`"${c.part}" is read as ${c.reading}: ${c.basis}.${c.setAside ? ` Set aside: ${c.setAside}.` : ''}`);
  }
  if (result.ambiguity.resolvedBy) result.interpretations.push(`Most likely read as "${uniq[0]}"; ${uniq.slice(1).map(r => `"${r}"`).join(' or ')} ${uniq.length > 2 ? 'are' : 'is'} possible but ranked lower because no phrase pattern supports ${uniq.length > 2 ? 'them' : 'it'}.`);
  else if (result.ambiguity.ambiguous) result.interpretations.push(`Can be read more than one way: ${uniq.map(r => `"${r}"`).join(' or ')}.`);
  languageReadings(result, identity, lex);
  result.limitations.push('Word lists are English-centred; recognition in other languages is limited to common French, Spanish, German, Italian and Portuguese words and a short list of common Arabic words in Latin spelling, without language identification.');
  return result;
}

const LANG_NAME = { en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese', de: 'German', ar: 'Arabic', nl: 'Dutch' };
// Readings in other languages, reported beside the chosen reading and never replacing it or
// feeding any score: an English word that is also a word in another language ("pain": French
// for "bread"), and a Latin spelling of an Arabic word, which can stand for different Arabic words
// ("amal": hope or work). Arabic spellings come from a report-only list: the structural reading
// (segments, meanings, scores) is the one the engine would give without it. A country-code
// extension whose country uses the language is a contextual signal about its audience, not
// language identification.
function languageReadings(result, identity, lex) {
  const suffix = String(identity?.suffix || '').toLowerCase();
  const extLangs = lex.cctldLanguages?.get(suffix.split('.').pop()) || [];
  const group = tr => {
    const m = new Map();
    for (const t of tr) { if (!m.has(t.lang)) m.set(t.lang, []); if (!m.get(t.lang).includes(t.english)) m.get(t.lang).push(t.english); }
    return [...m].map(([lang, senses]) => ({ lang, senses, transliterated: tr.some(t => t.lang === lang && t.transliterated) }));
  };
  const quoted = xs => xs.map(x => `"${x}"`);
  const either = xs => xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}` : xs[0];
  const both = xs => xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0];
  const langName = g => `${LANG_NAME[g.lang] || g.lang}${g.transliterated ? ' (Latin spelling)' : ''}`;
  // Languages with the same senses are named together: 'Spanish, Italian and Portuguese for "house"'.
  const say = groups => {
    const bySense = new Map();
    for (const g of groups) { const k = g.senses.join('|'); if (!bySense.has(k)) bySense.set(k, []); bySense.get(k).push(g); }
    return both([...bySense.values()].map(gs => `${both(gs.map(langName))} for ${either(quoted(gs[0].senses))}`));
  };
  const plain = gs => gs.map(g => LANG_NAME[g.lang] || g.lang);
  const context = local => (local.length ? ` On .${suffix}, whose country uses ${both(plain(local))}, the ${either(plain(local))} reading is plausible for the extension's audience; this is a contextual signal, not language identification.` : '');
  const translit = lex.transliterations || new Map();
  const out = [];
  const seen = new Set();
  // A whole name that is one Arabic spelling, even where the structural reading splits it.
  const parts = result.segments.length > 1 && translit.has(result.form) ? [{ text: result.form, whole: true }] : [];
  for (const s of [...parts, ...result.segments]) {
    if (seen.has(s.text)) continue;
    seen.add(s.text);
    const english = !s.whole && !s.translation && (s.wordnet || s.common);
    // A low-confidence spelling variant ("momtaze" for "momtaz") is reported under the listed spelling.
    const variantOf = !translit.has(s.text) && s.lemma && s.lemma !== s.text && translit.has(s.lemma)
      && (s.translation || []).some(t => t.transliterated) ? s.lemma : null;
    const arabic = translit.has(s.text) ? group(translit.get(s.text)) : variantOf ? group(translit.get(variantOf)) : [];
    const plainOther = (s.translationAvailable || []).filter(t => !t.transliterated);
    const other = [...(english && plainOther.length ? group(plainOther) : []), ...(english ? arabic : [])];
    if (other.length) {
      const local = other.filter(g => extLangs.includes(g.lang));
      out.push({ part: s.text, kind: 'cross_language', chosen: 'en', other, extensionLanguages: local.map(g => g.lang) });
      result.interpretations.push(`"${s.text}" is read as English; it is also ${say(other)}. Which reading a buyer takes depends on the audience.${context(local)}`);
      continue;
    }
    for (const g of arabic) {
      const several = g.senses.length > 1;
      const local = extLangs.includes(g.lang) ? [g] : [];
      // Read as Arabic when a sourced spelling became the reading; otherwise reported only.
      const reportOnly = !(s.translation || []).some(t => t.transliterated && t.lang === g.lang);
      out.push({ part: s.text, kind: several ? 'transliteration_ambiguous' : 'transliteration', other: [g], extensionLanguages: local.map(x => x.lang), reportOnly, ...(variantOf ? { variantOf } : {}) });
      const split = s.whole ? ` The structural reading (${result.segments.map(x => `"${x.text}"`).join(' + ')}) is kept for the analysis.` : '';
      const also = reportOnly ? 'also ' : '';
      const variant = variantOf ? ' The variant (an added final letter) is read with low confidence.' : '';
      const what = variantOf ? `${also}a variant of "${variantOf}", ` : also;
      result.interpretations.push((several
        ? `"${s.text}" is ${what}a Latin spelling of Arabic that can stand for different Arabic words: ${either(quoted(g.senses))}. No single sense is chosen.`
        : `"${s.text}" is ${what}a Latin spelling of the Arabic word for "${g.senses[0]}". Arabic has no single Latin spelling, so the same word can be written in other ways.`)
        + `${variant}${reportOnly ? `${split} This reading is reported only and does not change the analysis.` : ''}${context(local)}`);
    }
  }
  result.languageReadings = out;
}

const isElementSense = sense => sense?.lexname === 'noun.substance' && /\belement\b/.test(sense.gloss || '');
const CHEM_GLOSS = /\b(chemical|compound|element|atom|molecule|acid|oxide|electrically charged|metallic)/;
const isChemical = w => w.senses.some(x => x.lexname === 'noun.substance' && (x.topics || []).includes('chemistry'))
  || CHEM_GLOSS.test(w.senses[0]?.gloss || '');
const langText = codes => { const l = codes.map(c => LANG_NAME[c] || c); return l.length > 1 ? `${l.slice(0, -1).join(', ')} or ${l[l.length - 1]}` : l[0]; };
// A foreign function word that can open a phrase: listed, not English, not itself a frequent English word.
const foreignOpener = (fw, info) => fw && !fw.langs.includes('en') && !(info?.frequency >= 5) && !info?.mark;
const foreignAttested = (info, langs) => !!info && (info.multilingual || info.foreignListed
  || [...(info.translation || []), ...(info.translationAvailable || [])].some(t => langs.includes(t.lang)));
// An English article or pronoun before a common English word ("the best") also forms a phrase.
const englishPhrase = (fw, next) => fw?.langs.includes('en') && next?.common && !lexFunctionLike(next);
const lexFunctionLike = info => (info?.word || info?.text || '').length < 2;

// Among the readings the segmenter rates as nearly equal, prefer one in which a foreign function
// word opens a phrase with a word attested in a foreign list ("la vida" over "lav ida").
export function phraseScore(segments, lex) {
  let n = 0;
  segments.forEach((s, i) => {
    const fw = lex.functionWords?.get(s.text);
    const next = segments[i + 1];
    if (next?.info && foreignOpener(fw, s.info) && foreignAttested(next.info, fw.langs)) n++;
    else if (next?.info && englishPhrase(fw, next.info)) n++;
  });
  return n;
}

// Phrase-level context, applied to the chosen reading of a name with several parts. It decides
// between the readings a part can have by looking at its neighbours, with general rules only:
//   * a foreign article or preposition ("la", "el", "der", "de") that opens a phrase with a
//     following recognised word is read as that function word, unless it is itself a frequent
//     English word ("do", "die"). Its English senses (for example "la" as lanthanum) are set
//     aside and reported, not used as the meaning of the name;
//   * a one- or two-letter part that is both a chemical element and a listed place
//     abbreviation ("eu") is read as the place unless another part of the name is chemical;
//     with no competing reading, a chemical symbol keeps its sense;
//   * an English article or pronoun inside a longer name ("the", "us" after a verb) is read
//     as that function word;
//   * a listed geographic abbreviation ("usa", "uk", "nyc") that is a separate part is read
//     as that place.
// Every change is recorded in result.context with its basis, and set-aside readings stay
// visible as alternatives.
function applyPhraseContext(result, lex) {
  const segs = result.segments;
  result.context = [];
  if (segs.length < 2) return;
  const words = segs.filter(s => s.kind === 'word');
  const setAside = (s, reason) => {
    const lead = s.senses[0];
    s.setAside = { reading: lead?.gloss ? `"${s.text}": ${lead.gloss}` : `"${s.text}" (${lead?.lexname || 'dictionary sense'})`, reason };
    s.senses = []; s.posAll = []; s.register = null; s.registerBasis = null; s.registerConfidence = null;
  };
  segs.forEach((s, i) => {
    if (s.kind !== 'word') return;
    const next = segs[i + 1];
    const fw = lex.functionWords?.get(s.text);
    const english = fw?.langs.includes('en');
    // A listed abbreviation ("la" for Los Angeles) yields to the article reading only when the
    // next word is attested in that language, which is stronger evidence of a phrase.
    const opens = next?.kind === 'word' && foreignOpener(fw, s) && (!s.acronym || foreignAttested(next, fw?.langs || []));
    // An object pronoun ("us", "me") is read as such only after another word ("trust us");
    // at the start ("us docks") the existing reading stands.
    const englishFits = english && !(fw.role === 'pron' && i === 0);
    if (fw && (englishFits || opens)) {
      if (s.acronym && !english) { s.setAside = { reading: `"${s.text.toUpperCase()}": ${s.acronym}`, reason: `read instead as the ${langText(fw.langs)} function word before "${next.text}"` }; s.acronym = null; }
      const lt = langText(fw.langs);
      if (s.senses.length) setAside(s, english ? `read instead as the English ${fw.role === 'pron' ? 'pronoun' : 'function word'} "${fw.gloss}"` : `read instead as the ${lt} function word before "${next.text}"`);
      s.functionWord = { gloss: fw.gloss, languages: fw.langs, role: fw.role };
      s.register = null; s.registerConfidence = null; s.posAll = [];
      result.context.push({ part: s.text, reading: english ? `the English ${fw.role === 'pron' ? 'pronoun' : 'word'} "${fw.gloss}"` : `${lt} "${fw.gloss}"`, basis: english ? 'a function word inside a longer name' : `opens a phrase with "${next.text}"`, setAside: s.setAside?.reading || null });
      // The word after a foreign function word is read in that language when a translation in
      // that language is listed, or when it is a common foreign word whose only English sense
      // is a proper name ("der baum": tree, not the writer Baum).
      if (!english && next?.kind === 'word' && !next.functionWord) {
        const tr = (next.translation || []).filter(t => fw.langs.includes(t.lang));
        const properOnly = next.senses.length && next.senses.every(x => ['noun.person', 'noun.location'].includes(x.lexname)) && !(next.frequency > 0);
        if (tr.length || ((next.multilingual || next.foreignListed) && properOnly) || (next.translationAvailable || []).some(t => fw.langs.includes(t.lang))) {
          const avail = tr.length ? tr : (next.translationAvailable || []).filter(t => fw.langs.includes(t.lang));
          if (next.senses.length) setAside(next, `read in ${lt} after "${s.text}"`);
          if (avail.length) next.translation = avail;
          next.contextLanguage = fw.langs;
          result.context.push({ part: next.text, reading: avail.length ? `${langText([...new Set(avail.map(t => t.lang))])} for "${avail[0].english}"` : `a ${lt} word`, basis: `follows "${s.text}"`, setAside: next.setAside?.reading || null });
        }
      }
      return;
    }
    // A chemical-element sense competes with a listed place abbreviation ("eu"): the element
    // reading is kept only when another part of the name is chemical. With no competing
    // reading, a symbol keeps its dictionary sense ("si" in a semiconductor-style name).
    const abbrev = lex.geoAbbreviations?.get(s.text);
    if (abbrev && s.text.length <= 2 && isElementSense(s.senses[0]) && !words.some(w => w !== s && isChemical(w))) {
      setAside(s, `read instead as the abbreviation for ${abbrev}; no other part of the name is chemical`);
      s.geo = `abbreviation for ${abbrev}`; s.acronym = null;
      result.context.push({ part: s.text, reading: `place abbreviation (${abbrev})`, basis: 'a chemical-symbol reading needs a chemical context', setAside: s.setAside.reading });
      return;
    }
    // A short listed abbreviation inside a longer name ("ar" in artopsight, "ai" in aitools) is
    // read as that abbreviation when its dictionary sense is uncommon (argon's symbol, an army
    // agency). The dictionary sense stays visible as the set-aside alternative. A chemical
    // symbol keeps its element reading when another part of the name is chemical ("ar gas").
    // Place abbreviations ("la", "uk") are left to the place rules below.
    if (s.acronym && s.text.length <= 3 && s.senses.length && !s.common && !s.functionWord && !lex.geoAbbreviations?.has(s.text) && !/^[A-Z]/.test(s.acronym)) {
      // A one-to-three letter substance sense is a chemical symbol ("ar": argon).
      const symbol = isElementSense(s.senses[0]) || isChemical(s) || s.senses[0]?.lexname === 'noun.substance';
      const elementInContext = symbol && words.some(w => w !== s && isChemical(w));
      if (elementInContext) {
        s.acronymSetAside = { reading: `"${s.text.toUpperCase()}": ${s.acronym}`, reason: 'another part of the name is chemical, so the element reading is kept' };
        result.context.push({ part: s.text, reading: 'chemical element symbol', basis: 'another part of the name is chemical', setAside: s.acronymSetAside.reading });
        s.acronym = null;
      } else {
        setAside(s, `read instead as the abbreviation ${s.text.toUpperCase()} (${s.acronym}); the dictionary sense is uncommon${symbol ? ' and no other part of the name is chemical' : ''}`);
        result.context.push({ part: s.text, reading: `abbreviation ${s.text.toUpperCase()} (${s.acronym})`, basis: 'a listed abbreviation inside a longer name; the alternative reading is kept', setAside: s.setAside.reading });
      }
      return;
    }
    const abbr = lex.geoAbbreviations?.get(s.text);
    if (abbr && !s.geo) {
      s.geo = `abbreviation for ${abbr}`;
      result.context.push({ part: s.text, reading: `place abbreviation (${abbr})`, basis: 'a separate part of the name that is a listed abbreviation', setAside: null });
    }
  });
}

function describeSegment(s, lex) {
  if (s.kind === 'number') return { text: s.text, kind: 'number', sources: ['character analysis'] };
  const info = s.info;
  if (s.kind === 'connector') {
    return { text: s.text, kind: 'connector', reading: s.connector, sources: [`possibly a contraction of "${s.connector}"`] };
  }
  if (!info) return { text: s.text, kind: 'unknown', sources: [] };
  const reg = registerOf(info, lex);
  return {
    text: s.text, kind: 'word', lemma: info.lemma, alternative: info.alternative || null,
    common: info.common, wordnet: !!info.wordnet, extended: info.extended, multilingual: info.multilingual, mark: info.mark || null,
    inflected: !!info.inflected, translation: info.translation || null, translationAvailable: info.translationAvailable || null, foreignListed: !!info.foreignListed, given: info.given, surname: info.surname, geo: info.geo, acronym: info.acronym,
    frequency: info.frequency, nameLed: nameLed(info, s.text),
    senses: info.wordnet ? info.wordnet.s.map(x => ({ pos: x[0], lexname: x[1], topics: x[2], gloss: x[3] || null })) : [],
    // Every part of speech the word can take (WordNet), not only that of its leading sense.
    posAll: info.wordnet ? [...(info.wordnet.p || [...new Set(info.wordnet.s.map(x => x[0]))].join(''))] : [],
    collocation: info.wordnet?.c || null,
    register: reg.register, registerBasis: reg.basis, registerConfidence: reg.confidence ?? null,
    rarity: rarityOf(info),
    sources: info.sources,
  };
}
