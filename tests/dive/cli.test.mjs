// Machine invocation: the documented CLI returns a versioned JSON report, abstains on price
// without evidence, keeps facts separate from calculations, and runs no registry check without --lookups.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../../scripts/dive/analyze.mjs', import.meta.url));
// A dead proxy is set so that an offline run cannot reach the network.
const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--now', '2026-12-10T00:00:00Z'], { encoding: 'utf8', env: { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' } });

test('a valid domain gives a versioned report with sources, calculations and abstention', () => {
  const r = run('voice.com');
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.schema, 'dive-report/1');
  assert.equal(out.engine.version, out.report.version);
  assert.equal(out.lookups, 'not_requested');
  assert.equal(out.report.registration.state, 'not_requested');
  assert.ok(out.report.dataVersions.psl);
  assert.ok(out.report.trace.facts.length && out.report.trace.facts.every(f => f.fact && f.source));
  assert.ok(out.report.trace.calculated.every(c => c.item && c.method));
  const dims = Object.fromEntries(out.report.valuation.dimensions.map(d => [d.id, d.state]));
  assert.equal(dims.retail, 'evidence_insufficient');
  assert.equal(dims.wholesale, 'evidence_insufficient');
  assert.ok(out.report.confidence.length);
});

test('invalid input exits 2 with an explicit invalid state', () => {
  const r = run('not a domain');
  assert.equal(r.status, 2);
  const out = JSON.parse(r.stdout);
  assert.equal(out.report.ok, false);
  assert.equal(out.report.identity.status, 'invalid');
});

test('missing arguments print usage and exit 2', () => {
  const r = spawnSync(process.execPath, [CLI], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});
