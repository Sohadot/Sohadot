#!/usr/bin/env node
// Machine-callable DIVE analysis: prints one versioned JSON report to stdout.
//
//   node scripts/dive/analyze.mjs <domain> [--lookups] [--now 2026-12-10T00:00:00Z]
//
// It runs the same engine modules as https://sohadot.com/valuation.html on the
// reference data in this repository. Without --lookups nothing is sent over the
// network. With --lookups the opt-in registry (RDAP), DNS-over-HTTPS and
// Internet Archive checks run, exactly as when a visitor presses the button.
// Exit codes: 0 report printed (including evidence-insufficient states),
// 2 invalid or unsupported input, 1 unexpected error.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeFetchJson, DIVE_VERSION } from '../../js/dive/data.js';
import { createEngine } from '../../js/dive/engine.js';

export const REPORT_SCHEMA = 'dive-report/1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function parseArgs(argv) {
  const out = { domain: null, lookups: false, now: new Date() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--lookups') out.lookups = true;
    else if (a === '--now') out.now = new Date(argv[++i]);
    else if (!out.domain) out.domain = a;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.domain || Number.isNaN(args.now.getTime())) {
    process.stderr.write('usage: node scripts/dive/analyze.mjs <domain> [--lookups] [--now ISO-8601]\n');
    process.exit(2);
  }
  const engine = await createEngine(nodeFetchJson(ROOT, fs, path));
  let report = await engine.analyze(args.domain, { now: args.now });
  if (report.ok && args.lookups) report = await engine.lookups(report, { now: args.now });
  const envelope = {
    schema: REPORT_SCHEMA,
    engine: { name: 'SOHADOT Domain Intelligence & Valuation Engine', version: DIVE_VERSION },
    query: args.domain,
    lookups: args.lookups ? 'requested' : 'not_requested',
    report,
  };
  process.stdout.write(JSON.stringify(envelope, null, 1) + '\n');
  process.exit(report.ok ? 0 : 2);
}

main().catch(err => { process.stderr.write(`error: ${err?.message || err}\n`); process.exit(1); });
