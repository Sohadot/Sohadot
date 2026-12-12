import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { engine, ROOT, NOW } from './helpers.mjs';
import { parseList, analyzePortfolio, portfolioCsv, portfolioJson, MAX_PORTFOLIO } from '../../js/dive/portfolio.js';

test('list parsing deduplicates, ignores headers and caps size', () => {
  const p = parseList('domain\nVoice.com, voice.com; paint.com\n"zuno.com"\nnot-a-domain');
  assert.deepEqual(p.items, ['Voice.com', 'paint.com', 'zuno.com']);
  assert.equal(p.duplicates, 1);
  assert.equal(parseList(Array.from({ length: MAX_PORTFOLIO + 5 }, (_, i) => `n${i}.com`).join('\n')).truncated, true);
});

test('portfolio analysis is local, aggregated and exportable', async () => {
  const e = await engine();
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('no network'); };
  try {
    const r = await analyzePortfolio(e, 'paint.com\nlawyers.com\nfacebook.com\nzuno.com\n-bad-.com', { now: NOW });
    assert.equal(r.total, 4);
    assert.equal(r.invalid.length, 1);
    assert.ok(r.distributions.lexical.length && r.distributions.extension[0].key === '.com');
    assert.equal(r.rows.find(x => x.domain === 'facebook.com').priority, 'Review first (risk)');
    assert.match(r.privacy, /not sent/);
    const csv = portfolioCsv(r);
    assert.match(csv.split('\n')[0], /^domain,ascii,extension/);
    assert.doesNotThrow(() => JSON.parse(portfolioJson(r, e.version)));
  } finally { globalThis.fetch = realFetch; }
});

test('CSV export neutralises spreadsheet formulas', () => {
  const csv = portfolioCsv({ rows: [{ domain: '=HYPERLINK("x")', ascii: '+1', extension: '.com', length: 1, lexical: '-', register: '@', industries: [], clarity: '', intrinsic: '', liquidity: '', comparables: '', development: [], risks: [], priority: '', priorityReason: '' }] });
  assert.doesNotMatch(csv.split('\n')[1], /^=|,\+|,-|,@/);
});

test('no DIVE module reads SOHADOT portfolio or meaning-layer data', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'js/dive'))) {
    const src = fs.readFileSync(path.join(ROOT, 'js/dive', f), 'utf8');
    assert.doesNotMatch(src, /portfolio\.html|asset-meanings|conceptual-inventory|acronym-glossary|rare_words\.json|lexical_words\.json/, f);
  }
});

test('evidence labels: every kind has a label and an explanation, and the page module uses them', async () => {
  const fs = await import('node:fs');
  const ui = fs.readFileSync(new URL('../../js/dive/ui.js', import.meta.url), 'utf8');
  for (const k of ['fact', 'reported', 'interpretation', 'context', 'unknown', 'insufficient']) {
    assert.ok(ui.includes(`kind('${k}')`) || ui.includes(`'${k}'`), `${k} is used`);
  }
  const { EVIDENCE_KINDS } = await import('../../js/dive/ui.js').catch(() => ({}));
  if (EVIDENCE_KINDS) for (const [label, why] of Object.values(EVIDENCE_KINDS)) assert.ok(label && why.length > 20);
});

test('portfolio entries with invisible characters are listed as invalid, never valued as another name', async () => {
  const e = await engine();
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('no network'); };
  try {
    const r = await analyzePortfolio(e, 'a​b.com\nq­z.com\npaint.com', { now: NOW });
    assert.equal(r.total, 1);
    assert.deepEqual(r.rows.map(x => x.ascii), ['paint.com']);
    assert.equal(r.invalid.length, 2);
    for (const x of r.invalid) assert.match(x.reason, /invisible character/);
    assert.ok(!portfolioCsv(r).includes('ab.com') && !portfolioCsv(r).includes('qz.com'));
  } finally { globalThis.fetch = realFetch; }
});

test('percent-encoded portfolio entries are listed as invalid', async () => {
  const e = await engine();
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('no network'); };
  try {
    const r = await analyzePortfolio(e, 'a%E2%80%8Bb.com\nx%6e--a.com\npaint.com', { now: NOW });
    assert.deepEqual(r.rows.map(x => x.ascii), ['paint.com']);
    assert.equal(r.invalid.length, 2);
    for (const x of r.invalid) assert.match(x.reason, /percent-encoded/);
  } finally { globalThis.fetch = realFetch; }
});

test('a host hidden behind a backslash is never analysed or looked up', async () => {
  const e = await engine();
  const realFetch = globalThis.fetch;
  const contacted = [];
  globalThis.fetch = url => { contacted.push(String(url)); throw new Error('no network'); };
  try {
    const single = await e.analyze('https://foo.com\\@ab.com/', { now: NOW });
    assert.equal(single.ok, false);
    assert.equal(single.identity.error.code, 'ambiguous_separator');
    const r = await analyzePortfolio(e, 'https://foo.com\\@ab.com/\npaint.com', { now: NOW });
    assert.deepEqual(r.rows.map(x => x.ascii), ['paint.com']);
    assert.equal(r.invalid.length, 1);
    assert.match(r.invalid[0].reason, /backslash/);
    assert.ok(!contacted.some(u => u.includes('ab.com') || u.includes('foo.com')), 'no lookup of either host');
  } finally { globalThis.fetch = realFetch; }
});
