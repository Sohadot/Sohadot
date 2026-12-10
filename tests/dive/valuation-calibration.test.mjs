import test from 'node:test';
import assert from 'node:assert/strict';
import { engine, readJson, fetchJson, NOW } from './helpers.mjs';
import { createEngine } from '../../js/dive/engine.js';
import { activationState } from '../../js/dive/calibration.js';

test('production calibration is inactive and every monetary dimension says why', async () => {
  const e = await engine();
  assert.equal(e.activation.active, false);
  assert.ok(e.activation.reasons.length >= 3);
  for (const name of ['voice.com', 'paint.com', 'zuno.com', 'oncology.org']) {
    const r = await e.analyze(name, { now: NOW });
    for (const id of ['wholesale', 'retail']) {
      const dim = r.valuation.dimensions.find(x => x.id === id);
      assert.equal(dim.state, 'evidence_insufficient');
      assert.ok(dim.reasons.length);
      assert.equal(dim.low, undefined);
    }
    assert.doesNotMatch(JSON.stringify(r.valuation.dimensions), /\$\d/);
  }
});

test('six dimensions are independent and never summed', async () => {
  const r = await (await engine()).analyze('lawyers.com', { now: NOW });
  assert.deepEqual(r.valuation.dimensions.map(x => x.id), ['intrinsic', 'wholesale', 'retail', 'strategic', 'development', 'developed']);
  assert.ok(!('total' in r.valuation) && !('sum' in r.valuation));
  assert.equal(r.valuation.dimensions.find(x => x.id === 'developed').state, 'not_applicable');
});

test('calibration.json mirrors the public holdout status', () => {
  const cal = readJson('data/dive/calibration.json');
  const holdout = readJson('research/valuation-evidence/holdout/status.v1.json');
  assert.equal(cal.holdout_status, holdout.status);
  assert.equal(cal.status, 'INACTIVE');
});

test('an activated method produces a rounded, validated range only with enough A/B evidence (synthetic)', async () => {
  const synth = readJson('tests/fixtures/dive/synthetic-package.json');
  const config = { ...readJson('data/dive/calibration.json'), holdout_status: 'FROZEN', validation_report: { status: 'ACCEPTED', residuals: { all: { n: 100, coverage: 0.8, q_low: -0.2, q_high: 0.2 } } } };
  config.activation = { ...config.activation, min_comparables_per_estimate: 3, min_segment_validation_sample: 50, max_interval_ratio: 10 };
  const e = await createEngine(fetchJson, { evidenceOverride: synth, calibrationOverride: config, evidenceMode: 'test' });
  const act = activationState(config, e.evidence.counts, 'FROZEN');
  assert.equal(act.active, true);
  const r = await e.analyze('solarpoint.net', { now: NOW });
  const retail = r.valuation.dimensions.find(x => x.id === 'retail');
  // .net query against .com evidence: no A/B, so no estimate even when active.
  assert.equal(retail.state, 'evidence_insufficient');
  const r2 = await e.analyze('solarhub.com', { now: NOW });
  const ret2 = r2.valuation.dimensions.find(x => x.id === 'retail');
  assert.equal(ret2.state, 'estimated');
  assert.ok(ret2.low < ret2.high && ret2.high / ret2.low <= 10);
  assert.equal(String(ret2.low).replace(/0+$/, '').length <= 2, true, 'two significant figures');
});

test('liquidity is separate from value and gives no probability', async () => {
  const r = await (await engine()).analyze('voice.com', { now: NOW });
  assert.equal(r.liquidity.matrix.value, 'not established');
  assert.doesNotMatch(JSON.stringify(r.liquidity), /probab(?!ility of sale or time)|%|days to sell/);
});

test('confidence is reported per component with a basis', async () => {
  const r = await (await engine()).analyze('quietgarden.com', { now: NOW });
  const names = r.confidence.map(c => c.component);
  for (const n of ['Input validity', 'Linguistic classification', 'Semantic interpretation', 'Registration evidence', 'Market evidence', 'Comparable relevance', 'Financial estimation']) assert.ok(names.includes(n), n);
  assert.ok(r.confidence.every(c => ['high', 'medium', 'low', 'none'].includes(c.level) && c.basis));
  assert.equal(r.confidence.find(c => c.component === 'Financial estimation').level, 'none');
});

test('risk indicators: famous marks (whole words only), regulated terms, homographs', async () => {
  const e = await engine();
  // A distinctive known name (no independent ordinary dictionary sense) is a high indicator. A
  // dictionary sense that describes the brand itself ("google": a search engine, and the verb
  // derived from it) is not independent ordinary meaning. An ordinary word that is also a company
  // name ("shell") is a caution that depends on use.
  assert.equal((await e.analyze('facebook.com')).risk.items[0].level, 'high');
  assert.equal((await e.analyze('google.com')).risk.items[0].level, 'high');
  assert.equal((await e.analyze('shell.com')).risk.items[0].level, 'caution');
  assert.ok((await e.analyze('googlemaps.com')).risk.items.some(i => i.category === 'trademark'));
  assert.ok(!(await e.analyze('appleton.com')).risk.items.some(i => i.category === 'trademark'), 'no substring trademark hits');
  assert.ok((await e.analyze('bank.dev')).risk.items.some(i => i.category === 'misleading_terminology'));
  assert.ok((await e.analyze('pаypal.com')).risk.items.some(i => i.level === 'high' && /homograph/.test(i.finding)));
  assert.ok((await e.analyze('google.com')).risk.limitations[0].includes('not legal advice'));
});

test('development stage is never asserted without usage evidence', async () => {
  const r = await (await engine()).analyze('lawyers.com', { now: NOW });
  assert.equal(r.development.stage, 'not_assessed');
  assert.ok(r.development.possibilities.length > 0);
});

test('brand indicators separate ordinary meaning, known identities, distinctive marks, conflicts and documented trademarks', async () => {
  // Synthetic identity list (not real Wikidata records) injected in place of data/dive/brands.json.
  const fixture = {
    status: 'built', source: 'Wikidata', license: 'CC0 1.0 (Wikidata data)', retrieved: '2026-12-09', criteria: { min_sitelinks: 30 },
    entries: [
      { keys: ['zentrovax'], label: 'Zentrovax SE', qid: 'Q9000001', sitelinks: 45, website_host: 'zentrovax.example', classes: ['public company'] },
      { keys: ['harbor'], label: 'Harbor Inc.', qid: 'Q9000002', sitelinks: 31, website_host: null, classes: ['business'] },
    ],
  };
  const fj = rel => rel === 'data/dive/brands.json' ? Promise.resolve(fixture) : fetchJson(rel);
  const e = await createEngine(fj);
  const coined = (await e.analyze('zentrovax.com', { now: NOW })).risk;
  assert.equal(coined.brand.ordinaryMeaning, false);
  assert.equal(coined.brand.distinctive.level, 'distinctive');
  assert.equal(coined.brand.conflict.level, 'high');
  assert.equal(coined.brand.identities[0].qid, 'Q9000001');
  assert.ok(coined.items.some(i => i.category === 'trademark' && i.level === 'high' && i.basis === 'Wikidata Q9000001'));
  // An ordinary word that is also a business name: the conflict depends on use.
  const word = (await e.analyze('harbor.com', { now: NOW })).risk.brand;
  assert.equal(word.ordinaryMeaning, true);
  assert.equal(word.conflict.level, 'depends_on_use');
  // A distinctive name inside a longer name is a possible conflict; an ordinary-word identity inside one is not flagged.
  assert.equal((await e.analyze('zentrovaxlabs.com', { now: NOW })).risk.brand.conflict.level, 'possible');
  assert.equal((await e.analyze('harborview.com', { now: NOW })).risk.brand.conflict.level, 'none_found');
  // Documented trademark information is never claimed, and absence is never clearance.
  for (const b of [coined.brand, word]) {
    assert.equal(b.documented.status, 'not_checked');
    assert.match(b.disclaimer, /not trademark clearance/);
  }
  assert.equal((await e.analyze('quillmeadow.com', { now: NOW })).risk.brand.conflict.level, 'none_found');
});

// Everything that is scored, for comparing the same name with and without a brand match.
const scored = r => JSON.stringify({
  intrinsic: [r.valuation.dimensions[0].detail.level, r.valuation.dimensions[0].detail.factors.map(f => [f.name, f.value, f.effect])],
  liquidity: [r.liquidity.level, r.liquidity.factors.map(f => [f.name, f.effect])],
  breadth: r.commercial.breadth.level,
  suitability: Object.fromEntries(Object.entries(r.commercial.suitability).map(([k, v]) => [k, v.level])),
  wholesale: r.valuation.dimensions.find(d => d.id === 'wholesale').state,
  retail: r.valuation.dimensions.find(d => d.id === 'retail').state,
});

test('a brand match never changes a score: identical structural inputs score identically with and without the match', async () => {
  const fixture = {
    status: 'built', source: 'Wikidata', license: 'CC0 1.0 (Wikidata data)', retrieved: '2026-12-09', criteria: { min_sitelinks: 30 },
    entries: ['zentrovax', 'facebook', 'google', 'shell', 'ford', 'sprite', 'nfl', 'bmw'].map((k, i) =>
      ({ keys: [k], label: `Synthetic ${k}`, qid: `Q900001${i}`, sitelinks: 45, website_host: `${k}.example`, classes: ['public company'] })),
  };
  const lexicon = await readJson('data/dive/lexicon.json');
  const noMarks = { ...lexicon, famous_marks: { ...lexicon.famous_marks, marks: [] } };
  const withMatch = await createEngine(rel => rel === 'data/dive/brands.json' ? Promise.resolve(fixture) : fetchJson(rel));
  const without = await createEngine(rel => rel === 'data/dive/brands.json' ? Promise.resolve({ ...fixture, entries: [] })
    : rel === 'data/dive/lexicon.json' ? Promise.resolve(noMarks) : fetchJson(rel));
  // Coined, ordinary, brand-derived and person-name cases, each with a known-name match in one engine only.
  for (const name of ['zentrovax.com', 'facebook.com', 'google.com', 'shell.com', 'ford.com', 'sprite.com', 'nfl.com', 'bmw.de']) {
    const a = await withMatch.analyze(name, { now: NOW });
    const b = await without.analyze(name, { now: NOW });
    assert.ok(a.lexical.recognised.some(x => x.type === 'famous_mark'), `${name}: matched in the brand engine`);
    assert.ok(!b.lexical.recognised.some(x => x.type === 'famous_mark'), `${name}: not matched in the plain engine`);
    assert.equal(scored(a), scored(b), `${name}: scores must not depend on the brand match`);
  }
});

test('ordinary senses are separated from proper names and brand-derived senses', async () => {
  const e = await engine();
  // Ordinary person and place nouns count as ordinary meaning; named individuals do not.
  for (const [name, status] of [['sprite.com', 'dictionary_word'], ['oracle.com', 'dictionary_word'], ['shell.com', 'dictionary_word'],
    ['ford.com', 'recognised_mark'], ['google.com', 'recognised_mark']]) {
    assert.equal((await e.analyze(name, { now: NOW })).lexical.status, status, name);
  }
  // A name that is not presented as a mark is called an ordinary word only when it has one.
  const g = await e.analyze('google.com', { now: NOW });
  assert.ok(!g.lexical.interpretations.some(t => /is an ordinary word/.test(t)));
  assert.equal(g.lexical.structuralStatus, 'dictionary_word');
});

test('brand indicators degrade gracefully when the identity list is missing or not built', async () => {
  const missing = rel => rel === 'data/dive/brands.json' ? Promise.reject(new Error('404')) : fetchJson(rel);
  const placeholder = await readJson('data/dive/brands.json');
  // A missing file is always reported as unavailable; the shipped file is available only once built.
  for (const [fj, expected] of [[missing, 'unavailable'], [fetchJson, placeholder.status === 'built' && placeholder.entries.length ? 'available' : 'unavailable']]) {
    const r = await (await createEngine(fj)).analyze('quillmeadow.com', { now: NOW });
    assert.equal(r.risk.brand.identityList.status, expected);
    assert.equal(r.risk.brand.documented.status, 'not_checked');
    assert.match(r.risk.brand.disclaimer, /not trademark clearance/);
  }
  // The curated list still works without the identity list.
  const g = (await (await createEngine(missing)).analyze('facebook.com', { now: NOW })).risk.brand;
  assert.equal(g.identityList.status, 'unavailable');
  assert.equal(g.conflict.level, 'high');
});

test('the production identity list contains no synthetic fixtures and states the notability heuristic', async () => {
  const b = await readJson('data/dive/brands.json');
  assert.ok(['built', 'not_built'].includes(b.status));
  if (b.status === 'not_built') assert.equal(b.entries.length, 0);
  for (const e of b.entries) {
    assert.match(e.qid, /^Q\d+$/);
    assert.ok(!/^Q9\d{6}$/.test(e.qid) && !/\.example$/.test(e.website_host || ''), `synthetic fixture in production data: ${e.qid}`);
    assert.ok(e.sitelinks >= b.criteria.min_sitelinks);
  }
  if (b.status === 'built') assert.match(b.criteria.note, /not evidence of trademark rights, commercial importance or legal risk/);
  // Website host labels that name a page rather than the identity are never keys.
  const keys = new Set(b.entries.flatMap(e => e.keys));
  for (const generic of ['about', 'global', 'open', 'shop', 'web', 'corporate', 'group', 'holdings', 'media', 'play', 'corp', 'world'])
    assert.ok(!keys.has(generic), `generic host key "${generic}" in production data`);
});

test('the intrinsic profile rates four characteristics separately and is not saturated', async () => {
  const e = await engine();
  const prof = async n => (await e.analyze(n, { now: NOW })).valuation.dimensions[0].detail;
  const v = await prof('voice.com');
  assert.deepEqual(v.dimensions.map(d => d.id), ['linguistic', 'structural', 'commercial', 'extension']);
  assert.equal(v.level, 'strong');
  // Controls from practical review: none of these reads as strongly as a category word.
  for (const n of ['payotis.com', 'goddessdo.com', 'quillmeadow.com', 'texasroofing.com']) assert.notEqual((await prof(n)).level, 'strong', n);
  // A coined name is not assumed weaker than a dictionary word, and a letter–digit code is limited.
  assert.equal((await prof('zuno.com')).level, 'strong');
  assert.equal((await prof('xq7k2.net')).level, 'limited');
  // Held-out names of different kinds spread across the levels.
  const held = ['oncology.org', 'münchen.de', 'kaffee.de', 'sanjoseplumbing.com', 'quantumdots.io', 'dubaiyachts.com', 'photonicicon.com', 'blue-widgets-online.net', 'ctatop.com', 'zyntrova.com'];
  const levels = new Set(); for (const n of held) levels.add((await prof(n)).level);
  assert.ok(levels.size >= 3, [...levels].join(','));
  // A name with no fixed industry is open, which is not rated against it.
  assert.equal((await prof('zuno.com')).dimensions.find(d => d.id === 'commercial').rating, 'open');
});

test('contextual classification: proper-name parts, fragment splits and weak development paths', async () => {
  const e = await engine();
  const pay = await e.analyze('payotis.com', { now: NOW });
  assert.equal(pay.semantic.clarity.level, 'partial');
  assert.ok(pay.lexical.segments.find(s => s.text === 'otis').nameLed);
  assert.ok(!pay.semantic.industries.some(i => i.id === 'science'), 'a proper-name part adds no industry');
  // "roof + ing" only splits a word into a fragment: not a competing reading. Real alternatives stay.
  const tr = await e.analyze('texasroofing.com', { now: NOW });
  assert.equal(tr.lexical.ambiguity.ambiguous, false);
  assert.equal(tr.semantic.clarity.level, 'clear');
  assert.equal((await e.analyze('penisland.com', { now: NOW })).lexical.ambiguity.ambiguous, true);
  // A tool suggested only by a verb is a weak indication listed after better-supported paths.
  const gd = await e.analyze('goddessdo.com', { now: NOW });
  const util = gd.development.possibilities.find(p => p.id === 'utility');
  assert.equal(util.support, 'weak');
  assert.equal(gd.development.possibilities.at(-1).id, 'utility');
  assert.ok(gd.semantic.coherence.viaSecondary);
  assert.equal((await e.analyze('photonicsoftware.com', { now: NOW })).development.possibilities.find(p => p.id === 'utility')?.support ?? 'meaning', 'meaning');
  // A part that is an industry term ("pay") does not by itself make its industry's buyers direct.
  assert.ok(pay.commercial.buyers.every(b => b.strength !== 'direct'), 'payotis: no direct industry buyers');
  // A place joined to a trade names a local service: local businesses first, industry-wide buyers related.
  assert.match(tr.commercial.buyers[0].category, /^local businesses in the "roofing" field/);
  assert.equal(tr.commercial.buyers[0].strength, 'direct');
  assert.ok(tr.commercial.buyers.slice(1).every(b => b.strength !== 'direct'));
  const roof = await e.analyze('roofing.com', { now: NOW });
  assert.ok(roof.commercial.buyers.some(b => b.strength === 'direct') && !roof.commercial.buyers.some(b => /^local businesses/.test(b.category)));
  // Development paths for a known commercial identity carry a rights note; ordinary names do not.
  assert.match((await e.analyze('google.com', { now: NOW })).development.rightsNote, /only for the rights holder or with its consent/);
  assert.equal((await e.analyze('quillmeadow.com', { now: NOW })).development.rightsNote, null);
});

test('eponymous specialist terms keep their field; plain proper names do not gain one', async () => {
  const e = await engine();
  // "for whom the Pitot tube was named", "developed the Geiger counter": the word is a direct term.
  for (const name of ['smartpitot.com', 'pitot.com', 'geiger.com', 'dopplerradar.com']) {
    const r = await e.analyze(name, { now: NOW });
    assert.ok(r.lexical.segments.every(s => !s.nameLed), `${name}: not read as a mere proper name`);
    assert.ok(r.semantic.industries.some(i => i.id === 'science'), `${name}: keeps its science link`);
  }
  // A person not known for a term of their own stays a proper name, and adds no field.
  for (const [name, part] of [['payotis.com', 'otis'], ['hoover.com', 'hoover']]) {
    const r = await e.analyze(name, { now: NOW });
    assert.ok(r.lexical.segments.find(s => s.text === part).nameLed, `${name}: "${part}" is a proper name`);
    assert.ok(!r.semantic.industries.some(i => i.id === 'science'), name);
  }
});

test('short initialisms, numbers and letter–digit codes are rated by form, not by pronounceability', async () => {
  const e = await engine();
  const dims = async n => Object.fromEntries(
    (await e.analyze(n, { now: NOW })).valuation.dimensions.find(d => d.id === 'intrinsic').detail.dimensions.map(d => [d.id, d.rating]));
  // Spelled letter by letter or digit by digit: neither penalised as unpronounceable nor rewarded.
  for (const n of ['nfl.com', 'cnn.com', 'bmw.de', 'qxz.com', '888.com', '3m.com', 'x7.com']) {
    const d = await dims(n);
    assert.equal(d.linguistic, 'medium', n);
    assert.equal(d.structural, 'high', n);
  }
  // A short pronounceable dictionary word is still read as a word; longer codes still read as codes.
  assert.equal((await dims('abc.com')).linguistic, 'high');
  assert.equal((await dims('xq7k2.net')).linguistic, 'low');
  assert.equal((await dims('xq7k2.net')).structural, 'low');
});

test('a partly recognised name gets only tentative industry paths and use cases, and no comparable from that part alone', async () => {
  const e = await engine();
  const r = await e.analyze('payotis.com');
  assert.equal(r.semantic.clarity.level, 'partial');
  const paths = Object.fromEntries(r.development.possibilities.map(p => [p.id, p.support]));
  assert.equal(paths.intelligence, 'weak', 'industry paths from "pay" alone are tentative, not removed');
  assert.ok(r.development.possibilities.filter(p => p.support === 'weak' && ['intelligence', 'information', 'service'].includes(p.id)).every(p => /only part of the name/.test(p.rationale)));
  for (const [id, support] of Object.entries(paths)) if (!['brand', 'product', 'local', 'personal'].includes(id)) assert.equal(support, 'weak', id);
  assert.ok(r.commercial.useCases.length && r.commercial.useCases.every(u => u.tentative && !/business or product named/.test(u.useCase)));
  assert.ok(!r.commercial.buyers.some(b => b.strength === 'direct'));
  const shown = [...r.comparables.direct, ...r.comparables.strong, ...r.comparables.context];
  assert.ok(!shown.some(x => x.reasons.some(t => /same industry/.test(t))), 'no sale matched on an industry read from part of the name');

  // Controls: names whose whole meaning is recognised keep their meaning-based paths and use cases.
  for (const [d, path] of [['texasroofing.com', 'information'], ['smartpitot.com', 'knowledge'], ['roofing.com', 'intelligence']]) {
    const c = await e.analyze(d);
    assert.notEqual(c.semantic.clarity.level, 'partial', d);
    assert.equal(c.development.possibilities.find(p => p.id === path)?.support, 'meaning', `${d} keeps ${path}`);
    assert.ok(c.commercial.useCases.some(u => !u.tentative), d);
  }
});

test('summaries match the detailed analysis: every part shown, local trade first, specific object buyers', async () => {
  const e = await engine();
  const ab7 = await e.analyze('ab7.com');
  assert.match(ab7.summary, /reads as “ab” \+ “7”/, 'the digit is not dropped');

  const tx = await e.analyze('texasroofing.com');
  assert.match(tx.summary, /local "roofing" trade in the U\.S\. state named/);
  assert.equal(tx.development.possibilities[0].id, 'local', 'the local path leads for a place + trade name');
  assert.match(tx.summary, /Most defensible development path: local or regional platform/);
  const roofing = await e.analyze('roofing.com');
  assert.notEqual(roofing.development.possibilities[0].id, 'local', 'control: no place, no local lead');

  const sp = await e.analyze('smartpitot.com');
  assert.match(sp.semantic.meanings.find(m => m.word === 'pitot').gloss, /measuring instrument/, 'the eponym is read as the instrument named after the person');
  assert.equal(sp.commercial.buyers[0].category, 'makers, suppliers and users of the measuring instrument "pitot" names');
  assert.equal(sp.commercial.buyers[0].strength, 'direct');
  assert.ok(sp.commercial.buyers.filter(b => b.category === 'biotech companies').every(b => b.strength !== 'direct'));
  // Controls: common words do not produce object buyers.
  for (const d of ['roofing.com', 'cellsstore.com', 'arganhub.com']) {
    const c = await e.analyze(d);
    assert.ok(!c.commercial.buyers.some(b => /^makers, suppliers and users of the /.test(b.category)), d);
  }
});
