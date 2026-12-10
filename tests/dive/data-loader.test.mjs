// The browser loader retries a passing server or network failure, never a missing file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { browserFetchJson } from '../../js/dive/data.js';

const reply = status => ({ ok: status === 200, status, json: async () => ({ loaded: true }) });
const loader = replies => {
  const calls = [];
  const fetchImpl = async url => { calls.push(url); const r = replies.shift(); if (r instanceof Error) throw r; return reply(r); };
  return { calls, load: browserFetchJson('/', 'v1', { fetchImpl, delays: [1, 1], sleep: async () => {} }) };
};

test('a passing 503 or network failure is retried and the data then loads', async () => {
  for (const first of [503, 429, new TypeError('Failed to fetch')]) {
    const { calls, load } = loader([first, 200]);
    assert.deepEqual(await load('data/dive/lexicon.json'), { loaded: true });
    assert.equal(calls.length, 2);
  }
});

test('a missing file is reported at once, and a lasting failure after two retries', async () => {
  const missing = loader([404]);
  await assert.rejects(missing.load('data/dive/optional.json'), /Could not load data\/dive\/optional\.json \(404\)/);
  assert.equal(missing.calls.length, 1);
  const down = loader([503, 503, 503]);
  await assert.rejects(down.load('data/dive/lexicon.json'), /\(503\)/);
  assert.equal(down.calls.length, 3);
});
