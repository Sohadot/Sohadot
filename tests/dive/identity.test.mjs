import test from 'node:test';
import assert from 'node:assert/strict';
import { data } from './helpers.mjs';
import { analyzeIdentity, parseInput, punycodeEncode, punycodeDecode } from '../../js/dive/identity.js';

const d = data();
const id = s => analyzeIdentity(s, d);

test('URL, port, query, case and trailing dot normalise to the same domain', async () => {
  for (const input of ['voice.com', 'VOICE.COM.', 'https://Voice.com:8080/path?q=1#x', 'voice.com?ref=a', 'http://user@voice.com/']) {
    const r = await id(input);
    assert.equal(r.registrable.ascii, 'voice.com', input);
    assert.equal(r.status, 'valid', input);
  }
});

test('subdomains are never valued as registrable names', async () => {
  const r = await id('mail.google.com');
  assert.equal(r.status, 'subdomain');
  assert.equal(r.registrable.ascii, 'google.com');
  assert.equal(r.subdomain, 'mail');
  const uk = await id('shop.acme.co.uk');
  assert.equal(uk.registrable.ascii, 'acme.co.uk');
  assert.equal(uk.suffix, 'co.uk');
  assert.equal(uk.label, 'acme');
});

test('private suffixes are reported, not treated as registries', async () => {
  const r = await id('foo.github.io');
  assert.equal(r.status, 'private_suffix');
  assert.equal(r.registrable.ascii, 'github.io');
});

test('invalid and unsupported inputs are rejected with a reason', async () => {
  const cases = { '-bad-.com': 'hyphen_edge', 'ab--cd.com': 'reserved_hyphens', 'user@example.com': 'email', '192.168.1.1': 'ip_address', 'foo': 'no_suffix', 'a..com': 'empty_label', 'ftp://x.com': 'unsupported_scheme', 'xn--zzzz.com': 'invalid_punycode' };
  for (const [input, code] of Object.entries(cases)) assert.equal((await id(input)).error?.code, code, input);
  assert.equal((await id(`${'a'.repeat(64)}.com`)).error.code, 'label_too_long');
  assert.equal((await id('foo.notatld')).status, 'unsupported');
  assert.equal((await id('co.uk')).error.code, 'suffix_only');
  assert.equal((await id('example.test')).status, 'reserved');
  assert.equal((await id('example.com')).status, 'reserved');
});

test('internationalised names: Unicode and Punycode are equivalent', async () => {
  const a = await id('münchen.de'), b = await id('xn--mnchen-3ya.de');
  assert.equal(a.registrable.ascii, 'xn--mnchen-3ya.de');
  assert.equal(b.registrable.unicode, 'münchen.de');
  assert.equal(a.lexicalForm, 'munchen');
  assert.equal(punycodeDecode(punycodeEncode('例え')), '例え');
  assert.equal(punycodeEncode('münchen'), 'mnchen-3ya');
});

test('mixed-script look-alikes are flagged as confusable', async () => {
  const r = await id('pаypal.com'); // Cyrillic "а"
  assert.equal(r.scripts.confusable, true);
  const c = await id('аррӏе.com'); // all-Cyrillic look-alike
  assert.equal(c.scripts.confusable, true);
});

test('parseInput keeps a record of every normalisation step', () => {
  const r = parseInput('HTTPS://Example.com:443/a?b');
  assert.ok(r.notes.some(n => /port 443/.test(n)));
  assert.ok(r.notes.some(n => /lower case/.test(n)));
});

// Host integrity: the analysed identity must be the name the visitor typed.
// Browsers silently delete some invisible characters during host parsing, which
// would turn one name into another (for example a two-letter name).
test('invisible characters that host parsing would delete are rejected, not removed', async () => {
  const hidden = ['​', '­', '⁠', '️', '͏', '᠎', '‎', '‮', '⁦', '؜'];
  for (const ch of hidden) {
    for (const input of [`a${ch}b.com`, `https://a${ch}b.com/`, `a${ch}b.com:8080`, `qz${ch}vx.co.uk`]) {
      const r = parseInput(input);
      assert.equal(r.ok, false, JSON.stringify(input));
      assert.equal(r.error.code, 'hidden_characters', JSON.stringify(input));
      assert.match(r.error.message, /invisible character \(U\+[0-9A-F]{4}/);
      const a = await id(input);
      assert.equal(a.status, 'invalid', JSON.stringify(input));
      assert.equal(a.registrable, undefined, 'no substituted identity is produced');
    }
  }
  // Byte order mark inside the name is rejected; outside it is ordinary surrounding whitespace.
  assert.equal(parseInput('a﻿b.com').ok, false);
  assert.equal(parseInput('﻿ab.com').ascii, 'ab.com');
});

test('zero-width joiners are rejected unless IDNA keeps them in a permitted context', () => {
  for (const input of ['a‌b.com', 'a‍b.com', 'ab‍.com']) {
    const r = parseInput(input);
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.ok(['invalid_characters', 'hidden_characters'].includes(r.error.code), JSON.stringify(input));
  }
  // Persian: ZWNJ after HEH is a permitted CONTEXTJ position and is preserved.
  const fa = parseInput('نامه‌ای.ir');
  assert.equal(fa.ok, true);
  assert.ok(fa.unicode.includes('‌'));
});

test('malformed A-labels are rejected as invalid Punycode on every runtime', () => {
  for (const input of ['xn--zzzz.com', 'XN--ZZZZ.com', 'xn--a.com', 'xn--abc-.com', 'xn--.com', 'shop.xn--zzzz']) {
    const r = parseInput(input);
    assert.equal(r.ok, false, input);
    assert.equal(r.error.code, 'invalid_punycode', input);
  }
  for (const input of ['xn--mnchen-3ya.de', 'XN--MNCHEN-3YA.DE', 'xn--e1afmkfd.xn--p1ai', 'xn--caf-dma.fr']) assert.equal(parseInput(input).ok, true, input);
});

test('legitimate Unicode names keep their identity and an accurate conversion note', () => {
  const cases = { 'münchen.de': 'xn--mnchen-3ya.de', 'MÜNCHEN.DE': 'xn--mnchen-3ya.de', 'café.fr': 'xn--caf-dma.fr', 'пример.рф': 'xn--e1afmkfd.xn--p1ai' };
  for (const [input, ascii] of Object.entries(cases)) {
    const r = parseInput(input);
    assert.equal(r.ascii, ascii, input);
    assert.ok(r.notes.some(n => /Punycode/.test(n)), input);
  }
  // Full-width letters are a documented IDNA mapping: the note says so, and does not claim Punycode.
  const fw = parseInput('ａｂ.com');
  assert.equal(fw.ascii, 'ab.com');
  assert.ok(fw.notes.some(n => /full-width or compatibility/.test(n)));
  assert.ok(!fw.notes.some(n => /Punycode/.test(n)));
  // ASCII input gets no conversion note.
  assert.ok(!parseInput('ab.com').notes.some(n => /Punycode|full-width/.test(n)));
});

// A percent-encoded host would be decoded by the URL parser after the integrity checks,
// so it is refused; percent-encoding in a path, query or user information is unaffected.
test('percent-encoded hosts are refused before any decoding', async () => {
  const encoded = ['a%E2%80%8Bb.com', 'https://a%E2%80%8Bb.com/', 'https://a%C2%ADb.com', 'a%EF%B8%8Fb.com', 'https://a%CD%8Fb.com',
    'x%6e--a.com', '%78%6e--a.com', 'a%62.com', 'a%2Eb.com', 'a%2eb.com', 'a%252Eb.com', 'a%zz.com', 'a%.com', 'caf%C3%A9.fr', 'caf%c3%a9.fr', 'https://caf%C3%A9.fr:443/x'];
  for (const input of encoded) {
    const r = parseInput(input);
    assert.equal(r.ok, false, input);
    assert.equal(r.error.code, 'percent_encoded', input);
    assert.match(r.error.message, /plain letters/);
    assert.equal((await id(input)).registrable, undefined, `${input}: no substituted identity`);
  }
  // The plain forms are accepted, with an accurate note.
  assert.equal(parseInput('café.fr').ascii, 'xn--caf-dma.fr');
  for (const input of ['https://example.com/p%E2%80%8Bq?x=%41', 'https://example.com/caf%C3%A9#%2E', 'https://user%40x:pw@example.com/']) {
    assert.equal(parseInput(input).ascii, 'example.com', input);
  }
});

test('ideographic and full-width full stops are read as dots, visibly, before every check', () => {
  const r = parseInput('a。b.com');
  assert.equal(r.ascii, 'a.b.com');
  assert.ok(r.notes.some(n => /full stops as dots/.test(n)));
  assert.equal(parseInput('ａ．com').ascii, 'a.com');
  assert.equal(parseInput('ab｡com').ascii, 'ab.com');
  for (const input of ['xn--a。com', 'xn--zzzz．com', 'shop｡xn--zzzz']) assert.equal(parseInput(input).error?.code, 'invalid_punycode', input);
  assert.equal(parseInput('a。。com').error?.code, 'empty_label');
});

// A backslash ends the host of a web address under the URL standard, so text after it is
// path, not user information: "https://foo.com\@ab.com/" names foo.com. A backslash before
// the first "/", "?" or "#" is refused so no other host can be valued or looked up.
test('host identity table: backslashes, user information, paths, ports, IDNs and A-labels', async () => {
  const B = '\\';
  const table = [
    [`https://foo.com${B}@ab.com/`, 'ambiguous_separator'],
    [`https://foo.com${B}path@ab.com`, 'ambiguous_separator'],
    [`https://foo.com:443${B}@ab.com/`, 'ambiguous_separator'],
    [`http://foo.com${B}${B}@ab.com`, 'ambiguous_separator'],
    [`ab.com${B}other.com`, 'ambiguous_separator'],
    [`ab.com${B}`, 'ambiguous_separator'],
    [`https://foo.com${B}bar`, 'ambiguous_separator'],
    [`${B}${B}foo.com`, 'ambiguous_separator'],
    [`https://foo.com/path${B}@ab.com`, 'foo.com'],
    [`https://foo.com/a${B}b?q=${B}#${B}`, 'foo.com'],
    ['https://user:pw@foo.com/', 'foo.com'],
    ['https://user@foo.com:8080/x?y#z', 'foo.com'],
    ['https://foo.com:65535/', 'foo.com'],
    ['https://foo.com:1/', 'foo.com'],
    ['foo.com:0', 'foo.com'],
    ['https://foo.com:65536/', 'invalid_port'],
    ['https://foo.com:99999/', 'invalid_port'],
    ['foo.com:70000', 'invalid_port'],
    ['münchen.de', 'xn--mnchen-3ya.de'],
    ['https://MÜNCHEN.de/x', 'xn--mnchen-3ya.de'],
    ['a。b.com', 'a.b.com'],
    ['xn--a.com', 'invalid_punycode'],
    ['https://xn--zzzz.com/', 'invalid_punycode'],
    ['a%2Eb.com', 'percent_encoded'],
    ['a​b.com', 'hidden_characters'],
  ];
  for (const [input, expected] of table) {
    const r = parseInput(input);
    if (expected.includes('.')) {
      assert.equal(r.ok, true, input);
      assert.equal(r.ascii, expected, input);
    } else {
      assert.equal(r.ok, false, input);
      assert.equal(r.error.code, expected, input);
      assert.equal((await id(input)).registrable, undefined, `${input}: no substituted identity`);
    }
  }
});
