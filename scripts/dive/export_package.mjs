#!/usr/bin/env node
// Controlled export of an evidence package (contract approved-comps.v1, revision 1.3).
//
// Usage:
//   node scripts/dive/export_package.mjs --input <intake.json|intake.csv> --target public|private \
//        --out <path> --package-id <id> --export-version <v> --registry-as-of <YYYY-MM-DD> [--fx <fx.json>]
//
// The intake is a private file prepared from the institutional registry, with columns named
// after contract fields (nested fields as `source_reference.url`, `permissions.public_display`,
// `classification.language`; list fields separated by ";"). It must live OUTSIDE this
// repository, and the tool never reads the registry itself.
//
// Rules:
//   * only contract fields are kept; every other column is dropped;
//   * permissions are fail closed: a missing or unrecognised value is false;
//   * any private document link aborts the export;
//   * public target: only records with display eligibility, public_display and automated_ingestion;
//     links to records that are not exported are removed, so nothing about them is published;
//     the output must be under data/dive/evidence/ and is committed only by pull request;
//   * private target: records cleared for private validation or descriptive analysis, written
//     only OUTSIDE this repository, never committed or deployed;
//   * the output is validated with validatePackage(); any error aborts without writing.
// The summary printed at the end stays on the local console.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validatePackage } from '../../js/dive/evidence.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const RECORD_FIELDS = [
  'tx_id', 'domain', 'domain_unicode', 'domain_original', 'psl_version', 'sale_price', 'currency', 'price_precision',
  'amount_decimal', 'amount_basis', 'price_derivation', 'source_reported_usd', 'sale_date', 'sale_date_precision',
  'sale_date_upper_bound', 'sale_date_lower_bound', 'sale_date_window_start', 'sale_date_window_end', 'reported_date',
  'date_kind', 'marketplace', 'venue_class', 'market_side', 'source_reference', 'transaction_scope', 'evidence_status',
  'license_basis', 'display_eligible', 'calibration_eligible', 'resale_of', 'correction_of', 'notes_public',
  'evidence_class', 'lineage', 'corroborating_lineages', 'evidence_quality', 'evidence_tags', 'transaction_type',
  'permissions', 'classification',
];
export const PERMISSIONS = ['fact_recording', 'descriptive_analysis', 'automated_ingestion', 'calibration', 'public_display', 'private_validation'];
const CLASSIFICATION = ['lexical', 'semantic', 'industry', 'industry_basis', 'commercial_function', 'structure', 'language', 'extension_fit', 'market_context'];
const LISTS = new Set(['corroborating_lineages', 'evidence_tags']);
const NUMBERS = new Set(['sale_price', 'source_reported_usd']);
const BOOLEANS = new Set(['display_eligible', 'calibration_eligible']);
export const PRIVATE_LINK = /(docs|drive|sheets)\.google\.com|\/d\/[A-Za-z0-9_-]{25,}|onedrive\.live\.com|sharepoint\.com|dropbox\.com\/(s|scl)\//i;

const truthy = v => v === true || (typeof v === 'string' && /^(true|yes|y|1)$/i.test(v.trim()));
const blank = v => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

// RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF line ends.
export function parseCsv(text) {
  const rows = []; let row = []; let field = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows.filter(r => r.some(x => x !== ''));
  return body.map(r => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
}

// One intake row (flat or nested) -> one contract record with only allowlisted fields.
export function toRecord(row, dropped = new Set()) {
  const flat = {};
  const walk = (obj, prefix = '') => {
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix + k;
      if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, key + '.'); else flat[key] = v;
    }
  };
  walk(row);
  const rec = {};
  const permissions = Object.fromEntries(PERMISSIONS.map(p => [p, false]));
  const classification = {};
  const source = { title: null, url: null };
  for (const [key, raw] of Object.entries(flat)) {
    const [head, sub] = key.split('.', 2);
    if (head === 'permissions' && PERMISSIONS.includes(sub)) { permissions[sub] = truthy(raw); continue; }
    if (head === 'classification' && CLASSIFICATION.includes(sub)) { if (!blank(raw)) classification[sub] = String(raw).trim(); continue; }
    if (head === 'source_reference' && (sub === 'title' || sub === 'url')) { source[sub] = blank(raw) ? null : String(raw).trim(); continue; }
    if (!RECORD_FIELDS.includes(key) || ['permissions', 'classification', 'source_reference'].includes(key)) { dropped.add(key); continue; }
    if (blank(raw)) { rec[key] = null; continue; }
    if (NUMBERS.has(key)) rec[key] = Number(String(raw).replace(/[, ]/g, ''));
    else if (BOOLEANS.has(key)) rec[key] = truthy(raw);
    else if (LISTS.has(key)) rec[key] = Array.isArray(raw) ? raw.map(String) : String(raw).split(';').map(s => s.trim()).filter(Boolean);
    else rec[key] = typeof raw === 'string' ? raw.trim() : raw;
  }
  if (rec.domain) rec.domain = String(rec.domain).toLowerCase();
  rec.source_reference = source;
  rec.permissions = permissions; // fail closed: every permission defaults to false
  // An eligibility flag never exceeds its permission; a contradiction resolves to the narrower reading.
  if (rec.display_eligible && !permissions.public_display) { rec.display_eligible = false; rec._narrowed = true; }
  if (rec.calibration_eligible && !permissions.calibration) { rec.calibration_eligible = false; rec._narrowed = true; }
  if (Object.keys(classification).length) rec.classification = classification;
  for (const f of ['resale_of', 'correction_of']) if (!(f in rec)) rec[f] = null;
  return rec;
}

export function privateLinks(rec) {
  const hits = [];
  const scan = (v, where) => {
    if (typeof v === 'string' && PRIVATE_LINK.test(v)) hits.push(where);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) scan(x, `${where}.${k}`);
  };
  scan(rec, rec.tx_id || 'record');
  return hits;
}

export function selectRecords(records, target) {
  for (const r of records) delete r._narrowed;
  const keep = target === 'public'
    ? r => r.display_eligible === true && r.permissions.public_display && r.permissions.automated_ingestion
    : r => r.permissions.private_validation || r.permissions.descriptive_analysis;
  const kept = records.filter(keep);
  const ids = new Set(kept.map(r => r.tx_id));
  // A link to a record that is not exported is removed: the package must not refer to it.
  for (const r of kept) for (const f of ['resale_of', 'correction_of']) if (r[f] && !ids.has(r[f])) r[f] = null;
  return { kept: kept.sort((a, b) => a.tx_id.localeCompare(b.tx_id)), excluded: records.length - kept.length };
}

export function buildPackage(records, { target, packageId, exportVersion, registryAsOf, fx }) {
  const canonical = JSON.stringify(sortKeys(records));
  return {
    schema: 'approved-comps.v1',
    contract_revision: '1.3',
    package_id: packageId,
    export_version: exportVersion,
    registry_as_of: registryAsOf,
    purpose: target === 'public' ? 'approved_public_export' : 'private_validation',
    visibility: target,
    synthetic: false,
    currency_base: 'USD',
    fx: fx || { method: 'annual average', source: null, rates: {} },
    record_count: records.length,
    content_sha256: crypto.createHash('sha256').update(canonical, 'utf8').digest('hex'),
    records,
  };
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])]));
  return v;
}

export function insideRepo(p) {
  const rel = path.relative(ROOT, path.resolve(p));
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function checkPaths({ input, out, target }) {
  const errors = [];
  if (insideRepo(input)) errors.push('the intake file must be outside the repository');
  if (target === 'private' && insideRepo(out)) errors.push('a private package must be written outside the repository');
  if (target === 'public') {
    const rel = path.relative(path.join(ROOT, 'data/dive/evidence'), path.resolve(out));
    if (rel.startsWith('..') || path.isAbsolute(rel) || !rel.endsWith('.json')) errors.push('a public package must be written to data/dive/evidence/*.json');
  }
  return errors;
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : null;
}

async function main() {
  const opts = { input: arg('input'), out: arg('out'), target: arg('target'), packageId: arg('package-id'), exportVersion: arg('export-version'), registryAsOf: arg('registry-as-of'), fx: arg('fx') };
  const missing = ['input', 'out', 'target', 'packageId', 'exportVersion', 'registryAsOf'].filter(k => !opts[k]);
  if (missing.length || !['public', 'private'].includes(opts.target)) {
    console.error('usage: export_package.mjs --input F --target public|private --out F --package-id ID --export-version V --registry-as-of YYYY-MM-DD [--fx F]');
    process.exit(2);
  }
  const pathErrors = checkPaths(opts);
  if (pathErrors.length) { console.error(pathErrors.join('\n')); process.exit(2); }
  const text = fs.readFileSync(opts.input, 'utf8');
  const rows = /\.csv$/i.test(opts.input) ? parseCsv(text) : (JSON.parse(text).records || JSON.parse(text));
  const dropped = new Set();
  const records = rows.map(r => toRecord(r, dropped));
  const leaks = records.flatMap(privateLinks);
  if (leaks.length) { console.error(`aborted: private document links in ${leaks.length} field(s):\n${leaks.join('\n')}`); process.exit(1); }
  const narrowed = records.filter(r => r._narrowed).length;
  for (const r of records) delete r._narrowed;
  const { kept, excluded } = selectRecords(records, opts.target);
  const fx = opts.fx ? JSON.parse(fs.readFileSync(opts.fx, 'utf8')) : null;
  const pkg = buildPackage(kept, { ...opts, fx });
  const errors = validatePackage(pkg, { mode: opts.target === 'public' ? 'production' : 'test' });
  if (errors.length) { console.error(`aborted: ${errors.length} contract error(s):\n${errors.slice(0, 50).join('\n')}`); process.exit(1); }
  fs.writeFileSync(opts.out, JSON.stringify(pkg, null, 1) + '\n');
  console.log(`${opts.target} package written: ${kept.length} record(s) kept, ${excluded} not cleared for this target, ${dropped.size} non-contract column(s) dropped, ${narrowed} eligibility flag(s) narrowed to their permissions.`);
  if (opts.target === 'public') console.log('Commit it only through a pull request; CI validates it again.');
  else console.log('Private package: keep it outside the repository; never commit or deploy it.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
