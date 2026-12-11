import test from 'node:test';
import assert from 'node:assert/strict';
import { engine, NOW } from './helpers.mjs';
import { registrationHistory, lifecycleOf } from '../../js/dive/registration.js';

// Neutral synthetic cases: ordinary words, no portfolio or sales data.
const readingsOf = async name => (await (await engine()).analyze(name, { now: NOW }));

test('an English word that is also a word in another language reports both readings', async () => {
  const r = await readingsOf('pain.com');
  assert.equal(r.lexical.status, 'dictionary_word');
  const lr = r.lexical.languageReadings;
  assert.equal(lr.length, 1);
  assert.equal(lr[0].kind, 'cross_language');
  assert.deepEqual(lr[0].other, [{ lang: 'fr', senses: ['bread'], transliterated: false }]);
  assert.deepEqual(lr[0].extensionLanguages, []);
  assert.ok(r.lexical.interpretations.some(t => t.includes('also French for "bread"') && !t.includes('On .com')));
  // The English meaning stays the reading; nothing else moves.
  assert.equal(r.semantic.meanings[0].category, 'noun.state');
});

test("a country extension's language is named only when it matches", async () => {
  const fr = await readingsOf('pain.fr');
  assert.deepEqual(fr.lexical.languageReadings[0].extensionLanguages, ['fr']);
  assert.ok(fr.lexical.interpretations.some(t => t.includes("On .fr, whose country uses French, the French reading is plausible for the extension's audience")));
  const it = await readingsOf('casa.it');
  assert.ok(it.lexical.interpretations.some(t => t.includes('Spanish, Italian and Portuguese for "house"') && t.includes('On .it')));
});

test('the extension language changes no score or valuation', async () => {
  const a = await readingsOf('pain.fr');
  const b = await readingsOf('pain.de');
  assert.deepEqual(a.valuation.intrinsic, b.valuation.intrinsic);
  assert.deepEqual(a.semantic.meanings, b.semantic.meanings);
});

test('a sourced Latin spelling of an Arabic word that is not English is read as that word, not split into English fragments', async () => {
  for (const [name, sense] of [['salam.com', 'peace'], ['nour.com', 'light'], ['noor.com', 'light']]) {
    const r = await readingsOf(name);
    const label = name.split('.')[0];
    assert.deepEqual(r.lexical.segments.map(x => x.text), [label], name);
    const lr = r.lexical.languageReadings.find(x => x.part === label);
    assert.equal(lr.kind, 'transliteration', name);
    assert.equal(lr.reportOnly, false, name);
    assert.deepEqual(lr.other[0].senses, [sense], name);
    assert.equal(r.semantic.meanings[0].gloss, `Arabic (Latin spelling) for "${sense}"`, name);
    assert.ok(r.lexical.interpretations.some(t => t.includes('no single Latin spelling') && !t.includes('reported only')), name);
  }
});

test('every Arabic spelling carries a dictionary source', async () => {
  const { readJson } = await import('./helpers.mjs');
  const tr = readJson('data/dive/lexicon.json').translations;
  for (const word of Object.keys(tr.languages.ar)) {
    const src = tr.transliteration_sources[word] || [];
    assert.ok(src.length && src.every(u => u.startsWith('https://en.wiktionary.org/wiki/')), word);
  }
});

test('a Latin spelling that stands for different Arabic words lists every sense and chooses none', async () => {
  const r = await readingsOf('alam.com');
  const lr = r.lexical.languageReadings.find(x => x.part === 'alam');
  assert.equal(lr.kind, 'transliteration_ambiguous');
  assert.deepEqual(lr.other[0].senses, ['world', 'flag', 'pain']);
  assert.ok(r.lexical.interpretations.some(t => t.includes('"world", "flag" or "pain". No single sense is chosen.')));
  const ma = await readingsOf('amal.ma');
  assert.deepEqual(ma.lexical.languageReadings[0].extensionLanguages, ['ar']);
  assert.ok(ma.lexical.interpretations.some(t => t.includes('contextual signal, not language identification')));
});

test('an English word that is also an Arabic spelling keeps the English reading', async () => {
  const r = await readingsOf('salaam.ma');
  assert.equal(r.lexical.languageReadings[0].kind, 'cross_language');
  assert.ok(r.lexical.interpretations.some(t => t.includes('also Arabic (Latin spelling) for "peace"') && t.includes('On .ma, whose country uses Arabic, the Arabic reading is plausible')));
});

// Regression cases for segmentation (illustrative names, not domain-specific rules): Arabic
// transliteration and its variants, compounds, ambiguity, and invented names.
test('an Arabic transliteration and its common variants are read as one word, not English fragments', async () => {
  for (const label of ['mumtaz', 'momtaz']) {
    const r = await readingsOf(`${label}.com`);
    assert.deepEqual(r.lexical.segments.map(x => x.text), [label], label);
    assert.equal(r.lexical.status, 'multilingual_word', label);
    const lr = r.lexical.languageReadings.find(x => x.part === label);
    assert.deepEqual(lr.other[0].senses, ['excellent'], label);
    assert.equal(lr.variantOf, undefined, label);
  }
  // An added final letter is a general low-confidence variant rule, not an entry of its own.
  const v = await readingsOf('momtaze.com');
  assert.deepEqual(v.lexical.segments.map(x => x.text), ['momtaze']);
  assert.equal(v.lexical.status, 'multilingual_word');
  const lr = v.lexical.languageReadings.find(x => x.part === 'momtaze');
  assert.equal(lr.variantOf, 'momtaz');
  assert.deepEqual(lr.other[0].senses, ['excellent']);
  assert.ok(v.lexical.interpretations.some(t => t.includes('a variant of "momtaz"') && t.includes('low confidence')));
  const { readJson } = await import('./helpers.mjs');
  assert.equal(readJson('data/dive/lexicon.json').translations.languages.ar.momtaze, undefined, 'no hardcoded entry for the variant');
  // A transliteration inside a compound keeps both parts.
  assert.deepEqual((await readingsOf('momtazcars.com')).lexical.segments.map(x => x.text), ['momtaz', 'cars']);
});

test('an invented pronounceable name is not called a compound because of rare or specialist fragments', async () => {
  for (const name of ['arafitaho.com', 'zolavexa.com', 'kitorami.com']) {
    const r = await readingsOf(name);
    assert.equal(r.lexical.status, 'invented_pronounceable', name);
    assert.ok(r.lexical.interpretations.some(t => t.startsWith('Mostly an invented string; embedded word(s):')), name);
  }
  // A common word with an unknown remainder is still a partial compound.
  assert.equal((await readingsOf('mortgagezz.com')).lexical.status, 'partial_compound');
  assert.equal((await readingsOf('healthpilotx.com')).lexical.status, 'partial_compound');
});

test('an invented name is summarised as coined; industry links of embedded words are kept apart and not used', async () => {
  const r = await readingsOf('arafitaho.com');
  assert.match(r.summary, /^arafitaho\.com is a coined, pronounceable name with no fixed meaning \(embedded words: “ara”, “fit”\)\./);
  assert.doesNotMatch(r.summary, /meaning points to/);
  assert.deepEqual(r.semantic.industries, []);
  assert.ok(r.semantic.embeddedIndustries.length > 0);
  assert.ok(r.semantic.interpretations.some(t => t.includes('not a reading of the name')));
  // A recognised word with an unknown remainder still states its industry.
  const m = await readingsOf('mortgagezz.com');
  assert.match(m.summary, /meaning points to Finance/);
  assert.deepEqual(m.semantic.embeddedIndustries, []);
});

test('compounds keep their parts and a dictionary word is not split into its own parts', async () => {
  for (const [name, parts] of [['payotis.com', ['pay', 'otis']], ['goddessdo.com', ['goddess', 'do']], ['quietgarden.com', ['quiet', 'garden']]]) {
    const r = await readingsOf(name);
    assert.equal(r.lexical.status, 'compound', name);
    assert.deepEqual(r.lexical.segments.map(x => x.text), parts, name);
  }
  const sun = await readingsOf('sunflower.com');
  assert.equal(sun.lexical.status, 'dictionary_word');
  assert.deepEqual(sun.lexical.ambiguity.readings, ['sunflower'], 'the closed compound is the same word, not a second reading');
  assert.equal((await readingsOf('lantern.com')).lexical.status, 'dictionary_word');
  assert.equal((await readingsOf('qzvxkt.com')).lexical.status, 'unpronounceable_string');
});

test('a split that reads differently stays listed as ambiguity', async () => {
  const r = await readingsOf('penisland.com');
  assert.equal(r.lexical.ambiguity.ambiguous, true);
  assert.deepEqual(r.lexical.ambiguity.readings, ['pen island', 'penis land']);
});

test('a word with no other-language reading reports none', async () => {
  assert.deepEqual((await readingsOf('chat.com')).lexical.languageReadings, []);
});

const reg = (over = {}) => ({ state: 'registered', created: '2015-03-01T00:00:00Z', lifecycle: lifecycleOf([], '2030-01-01T00:00:00Z', NOW), ...over });

test('expiry is not a drop', () => {
  const life = lifecycleOf([], '2026-11-01T00:00:00Z', NOW);
  assert.equal(life.stage, 'past_expiry');
  assert.match(life.meaning, /still holds a record, so the name has not dropped/);
  for (const status of [['auto renew period'], ['redemption period'], ['pending delete']]) {
    const h = registrationHistory(reg({ lifecycle: lifecycleOf(status, '2026-11-01T00:00:00Z', NOW) }));
    assert.equal(h.drop.state, 'not_dropped', status[0]);
    assert.ok(h.interpretations.some(t => t.includes('it has not dropped')), status[0]);
  }
});

test('a registry re-registration event documents a drop', () => {
  const h = registrationHistory(reg({ reregistered: '2015-03-01T00:00:00Z' }));
  assert.equal(h.drop.state, 'documented');
  assert.ok(h.interpretations.some(t => t.startsWith('The name dropped before 2015-03-01')));
});

test('earlier evidence before the current record makes a drop possible, never established by dates alone', () => {
  const h = registrationHistory(reg(), [], { state: 'found', date: '2004-06-01', url: null, source: 'Internet Archive Wayback Machine' });
  assert.equal(h.relation, 'evidence_predates_current_registration');
  assert.equal(h.drop.state, 'possible');
  assert.ok(h.interpretations.some(t => t.includes('reset its creation date') && t.includes('a drop is possible, not established')));
  assert.ok(!h.interpretations.some(t => /\bdropped\b/.test(t)));
  assert.equal(h.firstRegistration.established, false);
});

test('an active registration with no earlier evidence documents no drop and rules none out', () => {
  const h = registrationHistory(reg(), [], { state: 'none', source: 'Internet Archive Wayback Machine' });
  assert.equal(h.drop.state, 'none_documented');
  assert.ok(h.gaps.some(t => t.includes('an earlier drop cannot be ruled out')));
  assert.equal(registrationHistory(null).drop.state, 'unknown');
});

test('the Arabic list changes only the names it reads; English words and other names are unchanged', async () => {
  const { createEngine } = await import('../../js/dive/engine.js');
  const { fetchJson } = await import('./helpers.mjs');
  const without = await createEngine(async rel => {
    const body = await fetchJson(rel);
    if (rel !== 'data/dive/lexicon.json') return body;
    const { ar, ...languages } = body.translations.languages;
    return { ...body, translations: { ...body.translations, languages } };
  }, { includeUnpublished: true });
  const view = r => JSON.stringify({ segments: r.lexical.segments.map(s => s.text), status: r.lexical.status, meanings: r.semantic.meanings,
    industries: r.semantic.industries, valuation: r.valuation, liquidity: r.liquidity, risk: r.risk, commercial: r.commercial });
  // English words with an Arabic reading, and unrelated names, are analysed exactly as before.
  for (const name of ['salaam.ma', 'pain.fr', 'casa.it', 'chat.com', 'lantern.com', 'mycloudhosting.ai', 'example.co.uk']) {
    assert.equal(view(await readingsOf(name)), view(await without.analyze(name, { now: NOW })), name);
  }
  // A sourced Arabic word that is not English is read as one word instead of an English split.
  const before = await without.analyze('salam.com', { now: NOW });
  assert.deepEqual(before.lexical.segments.map(s => s.text), ['sa', 'lam']);
  assert.deepEqual((await readingsOf('salam.com')).lexical.segments.map(s => s.text), ['salam']);
});
