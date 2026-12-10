#!/usr/bin/env node
// Before/after comparison: the retired v2.5 engine (js/valuation-engine.js)
// and DIVE V3 on the same probe names. Prints a Markdown table to stdout.
// Uses only local files; no network access. Comparable sales are printed as
// counts, never names, so the output can be published.
//
// Usage: node scripts/dive/before_after.mjs > docs/dive/BEFORE_AFTER.generated.md

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createEngine } from '../../js/dive/engine.js';
import { privateAwareFetchJson, resolveData } from '../private_evidence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NOW = new Date('2026-12-09T00:00:00Z');
// Probe names from the Phase 0 audit: superficial comparables, substring
// false positives, scientific terms, acronyms, short names, subdomains, IDN,
// cross-extension anchoring and names held by SOHADOT.
const PROBES = [
  'voice.net', 'rainbow.com', 'mitochondria.org', 'spectrometer.com', 'ibm.com', 'xqz.com',
  'healthpilot.io', 'blog.example.com', 'münchen.de', 'zuno.com', 'brain.io', 'allenarly.com', 'gweduc.com',
];

const cache = new Map();
const legacyFetch = async url => {
  const rel = url.replace(/^\//, '').replace(/\?.*$/, '');
  if (!cache.has(rel)) cache.set(rel, JSON.parse(fs.readFileSync(resolveData(rel), 'utf8')));
  return { json: async () => cache.get(rel) };
};
const ctx = vm.createContext({ fetch: legacyFetch, Math, Set, Promise, JSON, Array, Object, String, Number });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/valuation-engine.js'), 'utf8'), ctx);

// The comparable package and the 2.x sales files are private evidence (scripts/private_evidence.mjs).
const engine = await createEngine(privateAwareFetchJson(fs), { includeUnpublished: true });
const money = n => `$${Math.round(n).toLocaleString('en-US')}`;
const cell = s => String(s).replace(/\|/g, '\\|');
const rows = [];
for (const d of PROBES) {
  let legacy;
  try {
    const r = await ctx.evaluateDomain(d);
    const p = r.pricing || {};
    legacy = `${r.classification}; score ${r.score}; retail ${p.retailLow ? `${money(p.retailLow)}–${money(p.retailHigh)}` : 'n/a'}; comps: ${Math.min((r.comparables || []).length, 3) ? `${Math.min(r.comparables.length, 3)} used` : 'none'}`;
  } catch (e) { legacy = `error: ${e.message}`; }
  const v = await engine.analyze(d, { now: NOW });
  let v3;
  if (!v.ok) v3 = `not analysed: ${v.identity.error?.message || v.identity.status}`;
  else {
    const c = v.comparables;
    // Counts by class, not names: comparable names come from the private package.
    const all = [...c.direct, ...c.strong, ...c.context];
    const shown = [...new Set(all.map(x => x.relevance))].map(k => `${all.filter(x => x.relevance === k).length} shown (${k})`);
    const retail = v.valuation.dimensions.find(x => x.id === 'retail');
    v3 = `${v.identity.status === 'valid' ? '' : `${v.identity.status} → ${v.identity.registrable.unicode}; `}${v.lexical.status.replace(/_/g, ' ')}; register ${v.lexical.register?.register}; industries: ${v.semantic.industries.map(i => i.label).join(', ') || 'none'}; retail: ${retail.summary}; comparables: ${shown.join(', ') || `none (${c.state})`}`;
  }
  rows.push(`| ${cell(d)} | ${cell(legacy)} | ${cell(v3)} |`);
}
console.log('| Input | v2.5 (retired) | DIVE 3.0 |');
console.log('|---|---|---|');
console.log(rows.join('\n'));
