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
  assert.ok(fr.lexical.interpretations.some(t => t.includes('On .fr, whose country uses French, the French reading is at least as likely')));
  const it = await readingsOf('casa.it');
  assert.ok(it.lexical.interpretations.some(t => t.includes('Spanish, Italian and Portuguese for "house"') && t.includes('On .it')));
});

test('the extension language changes no score or valuation', async () => {
  const a = await readingsOf('pain.fr');
  const b = await readingsOf('pain.de');
  assert.deepEqual(a.valuation.intrinsic, b.valuation.intrinsic);
  assert.deepEqual(a.semantic.meanings, b.semantic.meanings);
});

test('a Latin spelling of an Arabic word is read as Arabic, with spelling variation noted', async () => {
  for (const [name, sense] of [['salam.com', 'peace'], ['nour.com', 'light'], ['noor.com', 'light']]) {
    const r = await readingsOf(name);
    assert.equal(r.lexical.segments.length, 1, name);
    assert.equal(r.lexical.languageReadings[0].kind, 'transliteration', name);
    assert.equal(r.semantic.meanings[0].gloss, `Arabic (Latin spelling) for "${sense}"`, name);
    assert.ok(r.lexical.interpretations.some(t => t.includes('no single Latin spelling')), name);
  }
});

test('a Latin spelling that stands for different Arabic words lists every sense and chooses none', async () => {
  const r = await readingsOf('alam.com');
  assert.equal(r.lexical.languageReadings[0].kind, 'transliteration_ambiguous');
  assert.deepEqual(r.lexical.languageReadings[0].other[0].senses, ['world', 'flag', 'pain']);
  assert.equal(r.semantic.meanings[0].gloss, 'Arabic (Latin spelling) for "world" or "flag" or "pain"');
  assert.ok(r.lexical.interpretations.some(t => t.includes('"world", "flag" or "pain". No single sense is chosen.')));
  const ma = await readingsOf('amal.ma');
  assert.deepEqual(ma.lexical.languageReadings[0].extensionLanguages, ['ar']);
});

test('an English word that is also an Arabic spelling keeps the English reading', async () => {
  const r = await readingsOf('salaam.ma');
  assert.equal(r.lexical.languageReadings[0].kind, 'cross_language');
  assert.ok(r.lexical.interpretations.some(t => t.includes('also Arabic (Latin spelling) for "peace"') && t.includes('On .ma, whose country uses Arabic, the Arabic reading')));
});

test('a word with no other-language reading reports none', async () => {
  assert.deepEqual((await readingsOf('chat.com')).lexical.languageReadings, []);
});

const reg = (over = {}) => ({ state: 'registered', created: '2015-03-01T00:00:00Z', lifecycle: lifecycleOf([], '2030-01-01T00:00:00Z', NOW), ...over });

test('expiry is not a drop', () => {
  const life = lifecycleOf([], '2026-11-01T00:00:00Z', NOW);
  assert.equal(life.stage, 'past_expiry');
  assert.match(life.meaning, /has not dropped/);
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

test('earlier evidence before the current record indicates a drop without documenting it', () => {
  const h = registrationHistory(reg(), [], { state: 'found', date: '2004-06-01', url: null, source: 'Internet Archive Wayback Machine' });
  assert.equal(h.relation, 'evidence_predates_current_registration');
  assert.equal(h.drop.state, 'indicated');
  assert.ok(h.interpretations.some(t => t.includes('a drop is indicated, not documented')));
  assert.equal(h.firstRegistration.established, false);
});

test('an active registration with no earlier evidence documents no drop and rules none out', () => {
  const h = registrationHistory(reg(), [], { state: 'none', source: 'Internet Archive Wayback Machine' });
  assert.equal(h.drop.state, 'none_documented');
  assert.ok(h.gaps.some(t => t.includes('an earlier drop cannot be ruled out')));
  assert.equal(registrationHistory(null).drop.state, 'unknown');
});
