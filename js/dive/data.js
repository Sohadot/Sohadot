// SOHADOT Domain Intelligence & Valuation Engine (DIVE) — data access.
//
// Every dataset is loaded lazily through one injected `fetchJson(path)`
// function, so the same modules run in the browser (fetch from the site) and
// in Node tests (read from disk). Results are cached per data source.

export const DIVE_VERSION = '3.0.0';

const PATHS = {
  psl: 'data/dive/psl.json',
  lexicon: 'data/dive/lexicon.json',
  brands: 'data/dive/brands.json',
  tld: 'data/dive/tld_profiles.json',
  rdap: 'data/dive/rdap_bootstrap.json',
  calibration: 'data/dive/calibration.json',
  evidence: 'data/dive/evidence/approved-comps.v1.json',
  aggregates: 'data/dive/evidence/aggregate-stats.v1.json',
  english: 'data/english_words.json',
  extended: 'data/extended_words.json',
  multilingual: 'data/multilingual_words.json',
  names: 'data/names.json',
  config: 'data/dive/config.json',
  wordnetIndex: 'data/dive/wordnet/index.json',
  benchmarkIndex: 'data/dive/benchmarks/namebio.v1.json',
};

export function createDataSource(fetchJson, { evidenceOverride = null, includeUnpublished = false } = {}) {
  const cache = new Map();
  const once = (key, loader) => {
    if (!cache.has(key)) cache.set(key, loader());
    return cache.get(key);
  };
  const load = key => once(key, () => fetchJson(PATHS[key]));

  const source = {
    fetchJson,
    psl: () => once('psl:compiled', async () => compilePsl(await load('psl'))),
    lexicon: () => once('lexicon:compiled', async () => compileLexicon(await load('lexicon'), await load('brands').catch(() => null))),
    tld: () => load('tld'),
    rdap: () => load('rdap'),
    calibration: () => load('calibration'),
    config: () => load('config'),
    // The comparable-sales package is requested only when the configuration says it is published.
    // Private maintenance scripts read a private copy with includeUnpublished (scripts/private_evidence.mjs);
    // the package is not tracked in the repository.
    evidence: () => evidenceOverride ? Promise.resolve(evidenceOverride) : once('evidence:gated', async () => {
      const cfg = await load('config').catch(() => ({}));
      if (!cfg.evidence_package_published && !includeUnpublished) { const e = new Error('evidence package not published'); e.code = 'NOT_PUBLISHED'; throw e; }
      return load('evidence');
    }),
    // Optional aggregate statistics: requested only when the configuration says a file is published.
    aggregates: () => once('aggregates', async () => {
      const cfg = await load('config').catch(() => ({}));
      return cfg.aggregates_published ? fetchJson(PATHS.aggregates).catch(() => null) : null;
    }),
    // Attributed reported-sales benchmark (NameBio free endpoints): requested only when the
    // configuration says it is published. Keyword figures are split into one shard per first letter.
    benchmarkIndex: () => once('benchmark:index', async () => {
      const cfg = await load('config').catch(() => ({}));
      return cfg.benchmarks_published ? fetchJson(PATHS.benchmarkIndex).catch(() => null) : null;
    }),
    benchmarkShard: letter => once(`benchmark:${letter}`, async () => {
      if (!/^[a-z]$/.test(letter)) return {};
      return fetchJson(`data/dive/benchmarks/namebio-keywords/${letter}.json`).catch(() => ({}));
    }),
    english: () => once('english:set', async () => new Set((await load('english')).words)),
    extended: () => once('extended:set', async () => new Set((await load('extended')).words)),
    multilingual: () => once('multilingual:set', async () => {
      const d = await load('multilingual');
      return { words: new Set(d.words), languages: d.languages || [] };
    }),
    names: () => once('names:sets', async () => {
      const d = await load('names');
      return { given: new Set(d.given_names), surnames: new Set(d.surnames) };
    }),
    // Only shards listed in the published index are requested; a prefix with no entries
    // (for example "xq") is known to be empty and costs no request.
    wordnetShard: shard => once(`wn:${shard}`, async () => {
      if (!/^[a-z]{2}$/.test(shard)) return {};
      const index = await once('wn:index', () => fetchJson(PATHS.wordnetIndex).then(d => new Set(d.shards)).catch(() => null));
      if (index && !index.has(shard)) return {};
      return fetchJson(`data/dive/wordnet/${shard}.json`).catch(() => ({}));
    }),
  };
  return source;
}

export function compilePsl(raw) {
  const sets = section => {
    const exact = new Set(), wildcard = new Set(), exception = new Set();
    for (const rule of section) {
      if (rule.startsWith('!')) exception.add(rule.slice(1));
      else if (rule.startsWith('*.')) wildcard.add(rule.slice(2));
      else exact.add(rule);
    }
    return { exact, wildcard, exception };
  };
  return { version: raw.version, commit: raw.commit, icann: sets(raw.icann), private: sets(raw.private) };
}

// Known commercial identities (Wikidata-derived, see scripts/dive/build_brand_indicators.py):
// key -> entries, most widely known first.
function compileIdentities(brands) {
  const index = new Map();
  for (const e of brands?.entries || []) {
    for (const k of e.keys) {
      if (!index.has(k)) index.set(k, []);
      index.get(k).push(e);
    }
  }
  return index;
}

export function compileLexicon(raw, brands = null) {
  const industries = raw.industries.map(i => ({ ...i, keywordSet: new Set(i.keywords), topicSet: new Set(i.topics) }));
  const keywordIndex = new Map();
  for (const ind of industries) {
    for (const k of ind.keywords) {
      if (!keywordIndex.has(k)) keywordIndex.set(k, []);
      keywordIndex.get(k).push(ind.id);
    }
  }
  const topicIndex = new Map();
  for (const ind of industries) {
    for (const t of ind.topics) {
      if (!topicIndex.has(t)) topicIndex.set(t, []);
      topicIndex.get(t).push(ind.id);
    }
  }
  const registerOfTopic = new Map();
  for (const [register, topics] of Object.entries(raw.registers)) {
    for (const t of topics) if (!registerOfTopic.has(t)) registerOfTopic.set(t, register);
  }
  const geo = new Map();
  for (const c of raw.geography.countries) geo.set(c, 'country');
  for (const s of raw.geography.us_states) if (!geo.has(s)) geo.set(s, 'U.S. state');
  for (const c of raw.geography.cities) if (!geo.has(c)) geo.set(c, 'city');
  // Abbreviations are applied only to a separate part of a longer name (see lexical.js).
  const geoAbbreviations = new Map(Object.entries(raw.geography.abbreviations || {}));
  // Function words: word -> { gloss, langs, role }.
  const functionWords = new Map(Object.entries(raw.function_words?.words || {}).map(([w, [gloss, langs, role]]) => [w, { gloss, langs, role: role || 'det' }]));
  // Translation index: foreign headword -> [{ lang, english }], several languages may share a word.
  const translations = new Map();
  // Transliterated languages (Arabic in Latin letters) are kept in their own map for reporting.
  // A spelling with a recorded dictionary source is also a translation, so a word that is not
  // English is read as that word instead of being split into English fragments; a spelling
  // without a source is report-only. One Latin spelling can stand for different words of the
  // source language, so an entry can list several senses.
  const transliterated = new Set(raw.translations?.transliterated_languages || []);
  const sources = raw.translations?.transliteration_sources || {};
  const transliterations = new Map();
  const push = (map, word, entry) => { if (!map.has(word)) map.set(word, []); map.get(word).push(entry); };
  for (const [lang, words] of Object.entries(raw.translations?.languages || {})) {
    for (const [word, value] of Object.entries(words)) {
      for (const english of Array.isArray(value) ? value : [value]) {
        if (!transliterated.has(lang)) { push(translations, word, { lang, english }); continue; }
        const entry = { lang, english, transliterated: true, sources: sources[word] || [] };
        push(transliterations, word, entry);
        if (entry.sources.length) push(translations, word, entry);
      }
    }
  }
  return {
    version: raw.version,
    raw,
    translations,
    translationSource: raw.translations?.source || null,
    transliterations,
    cctldLanguages: new Map(Object.entries(raw.translations?.cctld_languages || {})),
    industries,
    industryById: new Map(industries.map(i => [i.id, i])),
    keywordIndex,
    topicIndex,
    registerOfTopic,
    affixRegisters: raw.affix_registers,
    acronyms: new Map(Object.entries(raw.acronyms.terms)),
    famousMarks: new Set(raw.famous_marks.marks),
    knownIdentities: compileIdentities(brands?.status === 'built' ? brands : null),
    // The identity list is optional: a missing file, an unbuilt placeholder or an empty list
    // leaves only the curated marks in use, and the report says so.
    identitySource: brands?.status === 'built' && brands.entries?.length ? { source: brands.source, license: brands.license, retrieved: brands.retrieved, criteria: brands.criteria } : null,
    // Current ordinary and technical words that WordNet 3.0 lacks: word -> { pos, lexname, gloss }.
    modernTerms: new Map(Object.entries(raw.modern_terms?.terms || {}).map(([w, [pos, lexname, gloss]]) => [w, { pos, lexname, gloss }])),
    regulated: new Set(raw.regulated_terms.terms),
    trend: new Set(raw.trend_terms.terms),
    geo,
    geoAbbreviations,
    functionWords,
    parkingNs: raw.parking_nameservers.suffixes,
  };
}

// Node helper: build a fetchJson that reads files under a repository root.
export function nodeFetchJson(root, fs, path) {
  return async rel => JSON.parse(await fs.promises.readFile(path.join(root, rel), 'utf8'));
}

// Browser helper: fetch JSON relative to the site root.
// A temporary server or network failure (a 5xx or 429 reply, or no reply) is retried twice with
// a short pause, so a first visit does not fail on a passing error. A missing file (404) and other
// client errors are not retried: they are reported at once.
export function browserFetchJson(base = '/', version = DIVE_VERSION, { fetchImpl = (...a) => fetch(...a), delays = [400, 1200], sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  return async rel => {
    for (let attempt = 0; ; attempt++) {
      let res = null, failure = null;
      try { res = await fetchImpl(`${base}${rel}?v=${encodeURIComponent(version)}`, { credentials: 'omit' }); } catch (e) { failure = e; }
      if (res?.ok) return res.json();
      const transient = !res || res.status >= 500 || res.status === 429;
      if (!transient || attempt >= delays.length) throw new Error(`Could not load ${rel} (${res ? res.status : failure?.message || 'network error'})`);
      await sleep(delays[attempt]);
    }
  };
}
