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
  const cases = { '-bad-.com': 'hyphen_edge', 'ab--cd.com': 'reserved_hyphens', 'user@example.com': 'email', '192.168.1.1': 'ip_address', 'foo': 'no_suffix', 'a..com': 'empty_label', 'ftp://x.com': 'unsupported_scheme', 'xn--zzzz.com': 'invalid_characters' };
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
