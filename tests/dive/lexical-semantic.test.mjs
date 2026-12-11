import test from 'node:test';
import assert from 'node:assert/strict';
import { engine, NOW } from './helpers.mjs';
import { hasStatedRegister } from '../../js/dive/lexical.js';

const analyze = async s => (await engine()).analyze(s);

test('substring keywords never create commercial or industry classifications', async () => {
  for (const [name, banned] of [['flawless.com', 'legal'], ['adsorption.com', 'marketing'], ['betony.com', 'gaming'], ['bioscope.com', 'science'], ['scampi.com', 'finance']]) {
    const r = await analyze(name);
    assert.ok(!r.semantic.industries.some(i => i.id === banned), `${name} must not link to ${banned}`);
  }
  const law = await analyze('lawyers.com');
  assert.ok(law.semantic.industries.some(i => i.id === 'legal'), 'a whole industry word is recognised');
});

test('scientific and medical terms are specialist vocabulary, not "rare heritage" words', async () => {
  for (const name of ['oncology.com', 'hydraulics.com', 'spectrometer.com', 'mitochondria.com', 'adsorption.com']) {
    const r = await analyze(name);
    assert.notEqual(r.lexical.status, 'rare_word', name);
    assert.ok(['scientific', 'medical', 'technical'].includes(r.lexical.register.register), `${name}: ${r.lexical.register.register}`);
  }
  const brain = await analyze('brainstorm.com');
  assert.equal(brain.lexical.register.register, 'general');
});

test('acronyms, letter strings, marks and numbers are distinguished', async () => {
  assert.equal((await analyze('hvac.com')).lexical.status, 'acronym');
  assert.equal((await analyze('cnc.com')).lexical.status, 'acronym');
  assert.equal((await analyze('xqz.com')).lexical.status, 'letter_string');
  assert.equal((await analyze('a.com')).lexical.status, 'letter_string');
  assert.equal((await analyze('ibm.com')).lexical.status, 'recognised_mark');
  assert.equal((await analyze('1234.com')).lexical.status, 'numeric');
  assert.equal((await analyze('zuno.com')).lexical.status, 'invented_pronounceable');
});

test('compounds, names, places and ambiguity', async () => {
  const c = await analyze('quietgarden.com');
  assert.equal(c.lexical.status, 'compound');
  assert.deepEqual(c.lexical.segments.map(s => s.text), ['quiet', 'garden']);
  assert.equal((await analyze('johnsmith.com')).lexical.status, 'personal_name');
  assert.equal((await analyze('newyorkpizza.com')).lexical.status, 'geographic_compound');
  const amb = await analyze('expertsexchange.com');
  assert.equal(amb.lexical.ambiguity.ambiguous, true);
  assert.ok(amb.risk.items.some(i => i.category === 'linguistic'));
});

test('long attested words are analysed (no 5–13 letter window)', async () => {
  assert.equal((await analyze('sesquipedalian.com')).lexical.status, 'dictionary_word');
});

test('meanings are cited facts; industries carry their evidence', async () => {
  const r = await analyze('lawyers.com');
  assert.ok(r.semantic.meanings[0].source.includes('WordNet'));
  for (const ind of r.semantic.industries) assert.ok(ind.evidence.length && ind.evidence.every(e => e.word && e.via));
});

test('extension compatibility distinguishes neutral, aligned and restricted', async () => {
  assert.equal((await analyze('chatbots.ai')).semantic.extensionFit.level, 'aligned');
  assert.equal((await analyze('voice.com')).semantic.extensionFit.level, 'neutral');
  assert.equal((await analyze('acme.bank')).semantic.extensionFit.level, 'restricted');
});

test('strategic summary uses correct articles and shows IDN labels as written', async () => {
  const e = await engine();
  assert.match((await e.analyze('xq7z.net', { now: NOW })).summary, /^xq7z\.net is an alphanumeric name\./);
  assert.match((await e.analyze('4567.com', { now: NOW })).summary, /^4567\.com is a numeric name\./);
  assert.match((await e.analyze('münchen.de', { now: NOW })).summary, /^münchen\.de reads as “münchen”\./);
});

test('a plural is not hidden by an unranked proper-noun entry; the name reading is kept as an alternative', async () => {
  const e = await engine();
  const r = await e.analyze('banks.com', { now: NOW });
  const seg = r.lexical.segments[0];
  assert.equal(seg.lemma, 'bank');
  assert.equal(seg.alternative.category, 'noun.person');
  assert.ok(r.semantic.industries.some(i => i.id === 'finance'));
  assert.ok(!r.semantic.industries.some(i => i.id === 'science'));
  assert.ok(r.lexical.interpretations.some(t => /also listed as a person name/.test(t)));
  // A ranked exact entry is never replaced by a base form.
  const news = await e.analyze('news.com', { now: NOW });
  assert.equal(news.lexical.segments[0].lemma, 'news');
});

test('a word that names a subject field belongs to it; new industry families are linked by whole words only', async () => {
  const e = await engine();
  const field = async (d) => (await e.analyze(d, { now: NOW })).semantic.industries.map(i => i.id);
  assert.ok((await field('medicine.org')).includes('health'));
  assert.ok((await field('law.com')).includes('legal'));
  assert.ok((await field('sapphire.com')).includes('jewelry'));
  assert.ok((await field('shoes.com')).includes('fashion'));
  // Ambiguous words are not forced into a family, and substrings never link.
  assert.ok(!(await field('watch.com')).includes('jewelry'));
  assert.ok(!(await field('ring.com')).includes('jewelry'));
  assert.ok(!(await field('gemini.com')).includes('jewelry'));
});

test('a regular foreign plural is recognised only as a whole label, including umlauts written either way', async () => {
  for (const name of ['bücher.de', 'buecher.de']) {
    const lx = (await analyze(name)).lexical;
    assert.equal(lx.status, 'multilingual_word', name);
    assert.equal(lx.segments.length, 1, name);
    assert.equal(lx.segments[0].lemma, 'buch', name);
    assert.ok(lx.segments[0].inflected && /low confidence/.test(lx.segments[0].sources.join(' ')), name);
  }
  // Inside a split, an inflected foreign form is not accepted: "asili" (an Italian plural)
  // must not break "liaison".
  const mixed = (await analyze('asiliaison.com')).lexical;
  assert.deepEqual(mixed.segments.map(s => s.text), ['asi', 'liaison']);
  // English words and their own inflections keep their English reading.
  assert.equal((await analyze('kinder.com')).lexical.segments[0].multilingual, false);
});

test('an interior "n" between two words is a possible "and", labelled as uncertain and carrying no meaning', async () => {
  // A coined example that is not a known commercial identity, so the result does not depend on the identity list.
  const r = await analyze('rockntech.com');
  assert.deepEqual(r.lexical.segments.map(s => s.text), ['rock', 'n', 'tech']);
  const n = r.lexical.segments[1];
  assert.equal(n.kind, 'connector');
  assert.ok(r.lexical.interpretations.some(t => /may be a contraction of "and".*uncertain/.test(t)));
  assert.ok(!r.semantic.meanings.some(m => m.word === 'n'), 'the connector is not given a dictionary sense');
  // A single letter at the start or end is not a connector.
  const lead = (await analyze('nbot.com')).lexical.segments;
  assert.ok(!lead.some(s => s.kind === 'connector'));
});

test('a listed foreign word gets a curated English equivalent and links to industries through it', async () => {
  const k = await analyze('kaffee.de');
  assert.equal(k.lexical.status, 'multilingual_word');
  const m = k.semantic.meanings.find(x => x.word === 'kaffee');
  assert.equal(m.category, 'translation');
  assert.match(m.gloss, /German for "coffee"/);
  assert.ok(k.semantic.industries.some(i => i.id === 'food' && i.evidence.some(e => /German for "coffee"/.test(e.via))));
  // A regular plural reaches its listed base.
  assert.ok((await analyze('bücher.de')).semantic.industries.some(i => i.id === 'media'));
  // Words in compounds translate the same way.
  const c = await analyze('kaffeehaus.de');
  assert.deepEqual(c.lexical.segments.map(s => s.text), ['kaffee', 'haus']);
  // An English word keeps its English reading even when a language lists the same spelling.
  const v = await analyze('salute.it');
  assert.ok(!v.semantic.meanings.some(x => x.category === 'translation'));
});

test('the most used sense leads across parts of speech, and an unlinked meaning is not called narrow', async () => {
  // "do" is overwhelmingly a verb in tagged corpora; its rare noun "party" sense must not lead.
  const r = await analyze('goddessdo.com');
  const m = r.semantic.meanings.find(x => x.word === 'do');
  assert.equal(m.gloss, 'engage in');
  assert.doesNotMatch(JSON.stringify(r.semantic.meanings), /uproarious party/);
  // Nouns whose noun sense is the common one keep it.
  assert.match((await analyze('applebox.com')).semantic.meanings.find(x => x.word === 'box').gloss, /container/);
  // No linked industry is not evidence of a narrow market: breadth is undetermined and liquidity treats it as unknown.
  assert.equal(r.commercial.breadth.level, 'undetermined');
  assert.equal(r.liquidity.factors.find(f => f.name === 'Buyer breadth').level, 'unknown');
  // With half or more of the liquidity factors unassessable, no liquidity level is asserted.
  assert.equal(r.liquidity.level, 'not determined');
  assert.match(r.summary, /Liquidity is not determined/);
  assert.ok(r.commercial.useCases.every(u => !/\ba [aeiou]/i.test(u.useCase)), JSON.stringify(r.commercial.useCases));
});

test('phrase coherence uses every part of speech a word can take, not only its leading sense', async () => {
  // "trust" leads with its verb sense but is also a noun, so "trust path" is a modifier + noun phrase.
  const r = await analyze('trustpath.com');
  assert.equal(r.semantic.meanings.find(m => m.word === 'trust').gloss, 'have confidence or faith in');
  assert.equal(r.semantic.coherence.level, 'coherent');
  assert.ok(r.lexical.segments.find(s => s.text === 'trust').posAll.includes('n'));
});

test('phrase context: a foreign article opens a phrase, so "la belle usa" is French plus a place, not lanthanum', async () => {
  const r = await analyze('labelleusa.com');
  assert.deepEqual(r.lexical.segments.map(s => s.text), ['la', 'belle', 'usa']);
  const [la, belle, usa] = r.lexical.segments;
  assert.equal(la.functionWord.gloss, 'the');
  assert.ok(la.functionWord.languages.includes('fr'));
  assert.match(la.setAside.reading, /LA|element/, 'the set-aside reading stays visible');
  assert.ok(belle.translation.some(t => t.lang === 'fr' && t.english === 'beautiful'));
  assert.match(usa.geo, /United States/);
  assert.ok(!r.semantic.industries.some(i => i.id === 'science'), 'no science link from lanthanum');
  assert.ok(!r.semantic.meanings.some(m => /metallic element|Los Angeles/.test(m.gloss)));
  assert.equal(r.lexical.status, 'geographic_compound');
  assert.equal(r.lexical.ambiguity.resolvedBy, 'phrase context', 'the competing "lab elle usa" reading is ranked lower, not hidden');
  assert.deepEqual(r.lexical.ambiguity.ranked.map(x => x.reading), ['la belle usa', 'lab elle usa']);
  assert.equal(r.semantic.coherence.level, 'coherent');
});

test('phrase context prefers a near-equal reading that forms a foreign phrase, and reads the next word in that language', async () => {
  const vida = await analyze('lavida.com');
  assert.deepEqual(vida.lexical.segments.map(s => s.text), ['la', 'vida']);
  assert.ok(vida.lexical.alternatives.some(a => a.join('+') === 'lav+ida'), 'the other reading stays listed');
  const sol = await analyze('elsol.com');
  assert.ok(sol.semantic.meanings.some(m => m.word === 'sol' && /sun/.test(m.gloss)), 'Spanish "sun" after "el", not the colloid');
  assert.ok(!sol.semantic.industries.some(i => i.id === 'science'));
  const baum = await analyze('derbaum.com');
  assert.ok(baum.semantic.meanings.some(m => m.word === 'baum' && /tree/.test(m.gloss)), 'German "tree" after "der", not the writer Baum');
});

test('English function words: "the" and an object pronoun after a verb; a leading "us" keeps its place reading', async () => {
  const best = await analyze('thebest.com');
  assert.deepEqual(best.lexical.segments.map(s => s.text), ['the', 'best']);
  const trust = await analyze('trustus.com');
  const us = trust.lexical.segments[1];
  assert.equal(us.functionWord?.role, 'pron');
  assert.ok(!trust.semantic.meanings.some(m => /North American republic/.test(m.gloss)));
  const docks = await analyze('usdocks.com');
  assert.ok(!docks.lexical.segments[0].functionWord, 'at the start, "us" is not read as a pronoun');
});

test('controls: frequent English words, genuine chemical symbols and chemical context keep their readings', async () => {
  const gd = await analyze('goddessdo.com');
  assert.equal(gd.lexical.segments[1].functionWord, undefined, '"do" is a frequent English verb, not Portuguese "do"');
  assert.ok(gd.semantic.meanings.some(m => m.word === 'do' && /engage in/.test(m.gloss)));
  // A symbol with no competing reading keeps its sense.
  const si = await analyze('siweaving.com');
  assert.ok(si.semantic.meanings.some(m => m.word === 'si' && /element/.test(m.gloss)));
  // With a chemical neighbour, "la" stays lanthanum.
  const ox = await analyze('laoxide.com');
  assert.ok(ox.semantic.meanings.some(m => m.word === 'la' && /metallic element/.test(m.gloss)));
  // "eu": European Union unless the name is chemical.
  const eu = await analyze('euraplan.com');
  assert.match(eu.lexical.segments[0].geo, /European Union/);
  // A whole word that is also an article plus a word is not split.
  for (const n of ['dealer.com', 'delta.com', 'lamp.com']) {
    const r = await analyze(n);
    assert.equal(r.lexical.segments.length, 1, n);
  }
});

test('dictionary absence alone does not make a name distinctive: current ordinary words are read as words', async () => {
  for (const [name, gloss] of [['meta.com', /self-referential/], ['spam.com', /unsolicited messages/], ['app.com', /software application/]]) {
    const r = await analyze(name);
    assert.equal(r.lexical.status, 'dictionary_word', name);
    assert.ok(r.semantic.meanings.some(m => gloss.test(m.gloss)), `${name} carries its ordinary meaning`);
    assert.notEqual(r.semantic.clarity.level, 'obscure', name);
  }
  // A brand name with no ordinary dictionary sense still reads as a known name.
  assert.equal((await analyze('facebook.com')).lexical.status, 'recognised_mark');
  // The common-English frequency list alone is not used, because it contains brand names.
  assert.equal((await analyze('samsung.com')).lexical.status, 'recognised_mark');
  // An older unranked WordNet sense ("spam" as canned meat) stays listed after the current one.
  const spam = (await analyze('spam.com')).lexical.segments[0];
  assert.ok(spam.senses.some(s => /canned meat/.test(s.gloss || '')) || spam.senses.length > 1);
});

test('a known commercial identity is an independent indicator: it never lowers liquidity, buyer reach or suitability', async () => {
  for (const name of ['biontech.com', 'facebook.com', 'meta.com', 'google.com']) {
    const r = await analyze(name);
    assert.ok(r.risk.brand.identities.length || r.risk.brand.curatedMark, `${name}: the match is still reported`);
    assert.ok(!r.liquidity.factors.some(f => f.level === 'limits' && /mark|known/i.test(f.basis)), `${name}: no liquidity penalty for the match`);
    assert.notEqual(r.commercial.suitability.business.level, 'not suitable', name);
    assert.ok(!r.commercial.suitability.product.reasons.some(x => /recognised mark/.test(x)), name);
    assert.match(r.commercial.suitability.business.rightsNote, /indicator only/);
    assert.ok(r.commercial.buyers.length >= 2, `${name}: buyer categories are not reduced to the known owner`);
    assert.match(r.risk.brand.disclaimer, /do not change any price or score/);
  }
  // Same structure, no known match: identical liquidity reading.
  const coined = await analyze('zentrovax.com');
  const known = await analyze('biontech.com');
  assert.equal(known.liquidity.factors.find(f => f.name === 'Naming flexibility').level === 'limits', false);
  assert.ok(['supports', 'neutral'].includes(coined.liquidity.factors.find(f => f.name === 'Naming flexibility').level));
});

test('a short listed abbreviation inside a longer name is read by context, with the alternative kept', async () => {
  const e = await engine();
  const ar = await e.analyze('artopsight.com');
  assert.equal(ar.semantic.meanings.find(m => m.word === 'ar').gloss, 'augmented reality');
  assert.deepEqual(ar.semantic.industries.map(i => i.id), ['immersive'], 'no Science & research from the argon symbol');
  assert.ok(ar.lexical.context.some(c => c.part === 'ar' && /inert gas/.test(c.setAside)), 'the argon reading stays visible');
  assert.ok(ar.commercial.buyers.some(b => /AR\/VR/.test(b.category)) && !ar.commercial.buyers.some(b => /biotech|laboratory/.test(b.category)));
  assert.ok(!ar.development.possibilities.some(p => ['knowledge', 'research'].includes(p.id)));
  // Genuine chemical context keeps the element reading, and the abbreviation is the alternative.
  const ne = await e.analyze('arneon.com');
  assert.match(ne.semantic.meanings.find(m => m.word === 'ar').gloss, /inert gas/);
  // The element reading is a dictionary fact, but its scientific register rests only on a WordNet
  // category (low confidence), so it does not create a Science & research link by itself.
  assert.deepEqual(ne.semantic.industries.map(i => i.id), []);
  assert.equal(ne.lexical.register.confidence, 'low');
  assert.ok(ne.lexical.context.some(c => c.part === 'ar' && /augmented reality/.test(c.setAside)));
  // Other established abbreviations in context.
  const cases = { 'aitools.com': ['ai', 'artificial intelligence', 'ai'], 'evcharging.com': ['ev', 'electric vehicle', 'auto'], 'pvgalaxy.com': ['pv', 'photovoltaic', 'energy'], 'otadapt.com': ['ot', 'operational technology', 'industrial'], 'vrtopsight.com': ['vr', 'virtual reality', 'immersive'], 'accountccy.com': ['ccy', 'currency (forex abbreviation)', 'finance'] };
  for (const [d, [part, gloss, ind]] of Object.entries(cases)) {
    const r = await e.analyze(d);
    assert.equal(r.semantic.meanings.find(m => m.word === part)?.gloss, gloss, d);
    assert.ok(r.semantic.industries.some(i => i.id === ind), `${d} -> ${ind}`);
  }
  // An ambiguous abbreviation keeps both expansions; a place abbreviation keeps the place rules.
  assert.match((await e.analyze('buycta.com')).semantic.meanings.find(m => m.word === 'cta').gloss, /call to action or commodity trading advisor/);
  const la = await e.analyze('dakhlacommodities.com');
  assert.notEqual(la.semantic.meanings.find(m => m.word === 'la')?.gloss, 'Los Angeles');
});

// Register confidence and provenance. A specialist register inferred with low confidence (an
// anatomy or substance category, a secondary sense, a word-formation element) is reported, but it
// never creates an industry link, in a single word or inside a compound.
test('register confidence is explicit on each segment and carried to the whole name with its provenance', async () => {
  const e = await engine();
  const one = await e.analyze('alae.com', { now: NOW });
  assert.equal(one.lexical.register.register, 'medical');
  assert.equal(one.lexical.register.confidence, 'low');
  const comp = await e.analyze('sockalae.com', { now: NOW });
  const alae = comp.lexical.segments.find(s => s.text === 'alae');
  assert.equal(alae.registerConfidence, 'low');
  assert.match(alae.registerBasis, /body/);
  assert.equal(comp.lexical.segments.find(s => s.text === 'sock').registerConfidence, null, 'a general word states no register confidence');
  assert.equal(comp.lexical.register.register, 'medical', 'the register is still reported');
  assert.equal(comp.lexical.register.confidence, 'low');
  assert.equal(comp.lexical.register.lowConfidence, true);
  assert.equal(comp.lexical.register.segment, 'alae');
  assert.match(comp.lexical.register.basis, /segment "alae": .*body/);
  // A stated register keeps high confidence, in a single word and through a compound.
  const field = await e.analyze('osteologyhub.com', { now: NOW });
  assert.equal(field.lexical.register.confidence, 'high');
  assert.equal(field.lexical.register.segment, 'osteology');
  assert.equal((await e.analyze('biochemistry.com', { now: NOW })).lexical.register.confidence, 'high');
});

test('unknown or low register confidence is never positive evidence', () => {
  assert.equal(hasStatedRegister({ register: 'medical' }), false, 'missing confidence');
  assert.equal(hasStatedRegister({ register: 'medical', confidence: undefined }), false);
  assert.equal(hasStatedRegister({ register: 'medical', confidence: 'low' }), false);
  assert.equal(hasStatedRegister({ register: 'general', confidence: 'high' }), false);
  assert.equal(hasStatedRegister(null), false);
  assert.equal(hasStatedRegister({ register: 'scientific', confidence: 'high' }), true);
});

test('a low-confidence register alone creates no industry link, buyers or commercial uplift, in a single word or a compound', async () => {
  const e = await engine();
  // Fragments whose only specialist reading is a low-confidence register: anatomy ("alae", "ulna",
  // "spleen", "tarsus") and substance ("tusk", "si").
  for (const n of ['alae.com', 'sockalae.com', 'ulnapillow.com', 'spleenlamp.com', 'tarsusfork.com', 'tuskbidet.com', 'siweaving.com']) {
    const r = await e.analyze(n, { now: NOW });
    const viaRegister = r.semantic.industries.filter(i => i.evidence.some(x => /^specialist .* vocabulary/.test(x.via)));
    assert.deepEqual(viaRegister, [], `${n}: no industry from a low-confidence register`);
    assert.ok(!r.commercial.buyers.some(b => /^(Health|Science)/.test(b.basis)), `${n}: no sector buyers`);
    const p = r.valuation.provisional;
    assert.equal(p.factors.find(f => f.id === 'commercial').rating, 'open', `${n}: no commercial uplift`);
    // The dictionary meanings themselves are kept.
    assert.ok(r.semantic.meanings.length >= 1, `${n}: meanings kept`);
  }
  const sock = await e.analyze('sockalae.com', { now: NOW });
  assert.ok(sock.semantic.meanings.some(m => m.word === 'alae' && /wing/.test(m.gloss)));
  // Every register-derived link that remains anywhere rests on a stated register.
  for (const n of ['osteologyhub.com', 'mycologyhub.com', 'genomics.com', 'bonsaicardiology.com', 'sockalae.com', 'arneon.com']) {
    const r = await e.analyze(n, { now: NOW });
    if (r.semantic.industries.some(i => i.evidence.some(x => /^specialist .* vocabulary/.test(x.via)))) assert.ok(hasStatedRegister(r.lexical.register), n);
  }
});

test('controls: stated specialist, direct industry and geographic links are unchanged', async () => {
  const e = await engine();
  const ids = async n => (await e.analyze(n, { now: NOW })).semantic.industries.map(i => `${i.id}:${i.strength}`);
  assert.deepEqual(await ids('osteologyhub.com'), ['science:related'], 'stated register through a compound');
  assert.ok((await ids('genomics.com')).includes('science:related'));
  assert.ok((await ids('biochemistry.com')).includes('science:direct'));
  assert.ok((await ids('heartcare.com')).includes('health:direct'));
  assert.ok((await ids('radiologylab.com')).includes('health:direct'));
  assert.ok((await ids('woklab.com')).includes('science:direct'));
  const tx = await e.analyze('texasroofing.com', { now: NOW });
  assert.equal(tx.lexical.status, 'geographic_compound');
  assert.ok(tx.semantic.industries.some(i => i.id === 'industrial' && i.strength === 'direct'));
  assert.equal(tx.valuation.provisional.factors.find(f => f.id === 'commercial').rating, 'high');
});

test('a compound mixing a low- and a high-confidence register keeps each segment\'s provenance and selects the stated one in either order', async () => {
  const e = await engine();
  // Development examples: an anatomy fragment (low confidence, WordNet category "body") joined
  // to a field-of-study name (high confidence), in both orders.
  const pairs = [['spleenosteology.com', 'osteologyspleen.com', 'spleen', 'osteology'], ['alaemycology.com', 'mycologyalae.com', 'alae', 'mycology']];
  for (const [lowFirst, highFirst, low, high] of pairs) {
    for (const n of [lowFirst, highFirst]) {
      const r = await e.analyze(n, { now: NOW });
      const seg = t => r.lexical.segments.find(s => s.text === t);
      // Segment provenance: each part keeps its own register, confidence and basis.
      assert.equal(seg(low).register, 'medical', `${n}: ${low}`);
      assert.equal(seg(low).registerConfidence, 'low', `${n}: ${low}`);
      assert.match(seg(low).registerBasis, /body/, `${n}: ${low}`);
      assert.equal(seg(high).register, 'scientific', `${n}: ${high}`);
      assert.equal(seg(high).registerConfidence, 'high', `${n}: ${high}`);
      assert.match(seg(high).registerBasis, /field of study/, `${n}: ${high}`);
      // Selected register: the stated segment, whatever the order.
      assert.equal(r.lexical.register.register, 'scientific', n);
      assert.equal(r.lexical.register.confidence, 'high', n);
      assert.equal(r.lexical.register.segment, high, n);
      assert.match(r.lexical.register.basis, new RegExp(`segment "${high}"`), n);
      assert.ok(hasStatedRegister(r.lexical.register), n);
      // Require a positive Science link as well as order invariance; two empty arrays must not pass.
      assert.ok(r.semantic.industries.some(i => i.id === 'science' && i.strength === 'related'), `${n}: stated scientific register retains Science`);
      // The low-confidence segment contributes no industry link.
      assert.ok(!r.semantic.industries.some(i => i.id === 'health'), `${n}: no Health link from "${low}"`);
      assert.ok(!r.semantic.industries.some(i => i.evidence.some(x => x.via.includes(`segment "${low}"`))), `${n}: no evidence cites "${low}"`);
    }
    const [a, b] = await Promise.all([lowFirst, highFirst].map(n => e.analyze(n, { now: NOW })));
    assert.deepEqual(a.semantic.industries.map(i => i.id), b.semantic.industries.map(i => i.id), `${lowFirst} / ${highFirst}: order does not change the industry`);
  }
  // Direct keyword and WordNet subject-field routes are unchanged by the confidence gate.
  const direct = await e.analyze('heartcare.com', { now: NOW });
  assert.ok(direct.semantic.industries.some(i => i.id === 'health' && i.strength === 'direct' && i.evidence.some(x => /industry term/.test(x.via))));
  const topic = await e.analyze('biochemistry.com', { now: NOW });
  assert.ok(topic.semantic.industries.some(i => i.id === 'science' && i.strength === 'direct' && i.evidence.some(x => /subject field/.test(x.via))));
});
