import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchJson, NOW } from './helpers.mjs';
import { createEngine } from '../../js/dive/engine.js';
import { createDataSource } from '../../js/dive/data.js';
import { analyzeBenchmark, benchmarkWords, placementOf, MIN_BENCHMARK_SALES } from '../../js/dive/benchmark.js';

const BENCH = 'data/dive/benchmarks/';

// The real snapshot is private (its redistribution rights are not established), so tests read a
// synthetic fixture in the same format. The switch is forced on or off; requests are recorded.
const FIXTURE = 'tests/fixtures/dive/benchmark/';
function gated(enabled, requested = []) {
  return async rel => {
    requested.push(rel);
    if (rel.startsWith(BENCH)) return fetchJson(FIXTURE + rel.slice(BENCH.length));
    const body = await fetchJson(rel);
    return rel === 'data/dive/config.json' ? { ...body, benchmarks_published: enabled } : body;
  };
}

// Everything except the benchmark itself.
const strip = r => JSON.parse(JSON.stringify({ ...r, benchmark: undefined, generatedAt: undefined }));

test('placement follows the position of the word in the name', () => {
  assert.equal(placementOf(0, 1), 'exact');
  assert.equal(placementOf(0, 3), 'start');
  assert.equal(placementOf(1, 3), 'middle');
  assert.equal(placementOf(2, 3), 'end');
  assert.deepEqual(benchmarkWords([{ text: 'Cloud' }, { text: '24' }, { text: 'cloud' }, { text: 'hosting' }]),
    [{ word: 'cloud', placement: 'start' }, { word: 'hosting', placement: 'end' }]);
});

test('the benchmark never changes the valuation, indicative or market output', async () => {
  const on = await createEngine(gated(true));
  const off = await createEngine(gated(false));
  for (const name of ['cloud.com', 'cloudhosting.com', 'mycloudhosting.ai', 'bücher.de', 'example.co.uk']) {
    const a = await on.analyze(name, { now: NOW });
    const b = await off.analyze(name, { now: NOW });
    assert.equal(a.benchmark.state, 'loaded', name);
    assert.equal(b.benchmark.state, 'not_published', name);
    assert.deepEqual(strip(a), strip(b), name);
  }
});

test('nothing is requested from the benchmark when it is not published', async () => {
  const requested = [];
  const e = await createEngine(gated(false, requested));
  await e.analyze('cloud.com', { now: NOW });
  assert.equal(requested.filter(p => p.startsWith(BENCH)).length, 0);
});

test('a loaded benchmark carries the source, attribution and retrieval date, and keeps segments separate', async () => {
  const data = createDataSource(gated(true));
  const b = await analyzeBenchmark({ suffix: 'com' }, { segments: [{ text: 'cloud' }, { text: 'hosting' }] }, data);
  assert.equal(b.use, 'benchmark_only');
  assert.match(b.attribution, /Synthetic/);
  assert.match(b.source_url, /^https:\/\//);
  assert.match(b.retrieved_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(b.limitations.length > 0);
  assert.equal(b.extension.retail.state, 'shown');
  assert.deepEqual(b.extension.pastYear, { state: 'too_few', n: 9 });
  assert.deepEqual(b.keywords.map(k => [k.word, k.placement]), [['cloud', 'start'], ['hosting', 'end']]);
  for (const k of b.keywords) assert.ok(!('estimate' in k) && !('range' in k));
  assert.ok(!('estimate' in b) && !('combined' in b));
});

test('segments with fewer than the minimum reported sales show no figure', async () => {
  const data = {
    benchmarkIndex: async () => ({ source: 'NameBio', attribution: 'x', retrieved_at: '2026-01-01T00:00:00Z', limitations: [],
      extensions: { test: { all_time_retail: { n: MIN_BENCHMARK_SALES - 1, avg_usd: 999, max_usd: 999 } } }, keyword_shards: ['w'] }),
    benchmarkShard: async () => ({ word: { exact: { n: MIN_BENCHMARK_SALES, avg_usd: 100, max_usd: 200 } } }),
  };
  const b = await analyzeBenchmark({ suffix: 'test' }, { segments: [{ text: 'word' }] }, data);
  assert.deepEqual(b.extension.retail, { state: 'too_few', n: MIN_BENCHMARK_SALES - 1 });
  assert.equal(b.extension.wholesale.state, 'none');
  assert.equal(b.keywords[0].state, 'shown');
});


test('the published configuration keeps the benchmark off and the snapshot out of the repository', async () => {
  const fs = await import('node:fs');
  const cfg = await fetchJson('data/dive/config.json');
  assert.equal(cfg.benchmarks_published, false);
  assert.equal(MIN_BENCHMARK_SALES, 10);
  assert.ok(!fs.existsSync(new URL('../../data/dive/benchmarks/namebio.v1.json', import.meta.url)));
});
