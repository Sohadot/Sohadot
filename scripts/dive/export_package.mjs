#!/usr/bin/env node
// Controlled export of an evidence package (contract approved-comps.v1, revision 1.3).
//
// Usage:
//   node scripts/dive/export_package.mjs --input <intake.json|intake.csv> --target public|private \
//        --out <path> --package-id <id> --export-version <v> --registry-as-of <YYYY-MM-DD> \
//        [--allow <ID,ID|@ids.txt>] [--purpose integration|holdout] [--synthetic] [--fx <fx.json>]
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
//   * private target: only allowlisted records (--allow, required) with an explicit
//     private_validation permission; descriptive_analysis alone never qualifies. Each record
//     must carry its source rights (license_basis) and provenance (source reference and
//     lineage), and only the minimum necessary fields are written (PRIVATE_FIELDS).
//     --purpose integration (default) prepares a package for integration-path verification
//     only; --purpose holdout is needed for a financial holdout run. The package is written
//     only OUTSIDE this repository, never committed or deployed;
//   * synthetic data stays labelled: --synthetic marks the package synthetic, every SYN- record
//     needs it, and synthetic and real records are never mixed;
//   * paths are resolved through symbolic links, so a link cannot carry an intake or a
//     private package into the repository, and an existing link is never written through;
//   * the package is written to a new owner-only (0600) file created exclusively beside the
//     target and then renamed over it, so an existing file's wider permissions never carry
//     over; an existing output that is a hard link, a link or not a regular file is refused;
//   * diagnostics come only from the records that are exported: a withheld record is never
//     named or counted, including in link, narrowing and column messages;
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
  'transaction_mechanism', 'permissions', 'classification',
];
export const PERMISSIONS = ['fact_recording', 'descriptive_analysis', 'automated_ingestion', 'calibration', 'public_display', 'private_validation'];
const CLASSIFICATION = ['lexical', 'semantic', 'industry', 'industry_basis', 'commercial_function', 'structure', 'language', 'extension_fit', 'market_context'];
const LISTS = new Set(['corroborating_lineages', 'evidence_tags']);
const NUMBERS = new Set(['sale_price', 'source_reported_usd']);
const BOOLEANS = new Set(['display_eligible', 'calibration_eligible']);
export const PRIVATE_LINK = /(docs|drive|sheets)\.google\.com|\/d\/[A-Za-z0-9_-]{25,}|onedrive\.live\.com|sharepoint\.com|dropbox\.com\/(s|scl)\//i;

// Minimum necessary fields for a private package: identity, amount and its basis, completion,
// mechanism and scope, date kind and bounds, provenance, rights and permission verdicts.
export const PRIVATE_FIELDS = [
  'tx_id', 'domain', 'sale_price', 'currency', 'price_precision', 'amount_decimal', 'amount_basis', 'price_derivation',
  'sale_date', 'sale_date_precision', 'sale_date_upper_bound', 'sale_date_lower_bound', 'sale_date_window_start',
  'sale_date_window_end', 'reported_date', 'date_kind', 'marketplace', 'venue_class', 'transaction_type',
  'transaction_mechanism', 'transaction_scope', 'evidence_status', 'evidence_class', 'evidence_quality', 'source_reference',
  'lineage', 'corroborating_lineages', 'license_basis', 'display_eligible', 'calibration_eligible', 'resale_of',
  'correction_of', 'permissions',
];
const NO_RIGHTS = new Set(['restricted', 'not_established']);
export const isSyntheticId = id => /(^|-)SYN-/.test(String(id || ''));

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

// Credential-like text never leaves the registry in a package, even in a kept field.
// The scanners return field paths only: never a record identifier, a domain or the matched text.
const SECRET_MARKER = /\b(api[_-]?key|password|passwd|secret[_-]?key|private[_-]?key|aws_secret_access_key|bearer\s+[a-z0-9._-]{16,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
export function secretMarkers(rec) {
  const hits = [];
  const scan = (v, where) => {
    if (typeof v === 'string' && SECRET_MARKER.test(v)) hits.push(where);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) scan(x, where ? `${where}.${k}` : k);
  };
  scan(rec, '');
  return hits;
}

// A refusal names only the kind of finding, the field names and how many kept records carry it,
// so the operator can find the rows in the registry without the message repeating their content.
export function fieldReport(perRecord, what) {
  const fields = [...new Set(perRecord.flat())].sort();
  const records = perRecord.filter(h => h.length).length;
  return `${what} in ${records} kept record(s), field(s): ${fields.join(', ')}. Correct them in the registry and export again.`;
}

export function privateLinks(rec) {
  const hits = [];
  const scan = (v, where) => {
    if (typeof v === 'string' && PRIVATE_LINK.test(v)) hits.push(where);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) scan(x, where ? `${where}.${k}` : k);
  };
  scan(rec, '');
  return hits;
}

// An explicit allowlist names the approved transaction identities; anything else is left out.
// It is required for a private package, so a private run is always a named, narrow batch.
export function parseAllowlist(value) {
  if (!value) return null;
  const text = value.startsWith('@') ? fs.readFileSync(value.slice(1), 'utf8') : value;
  const ids = text.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
  return ids.length ? new Set(ids) : null;
}

export function selectRecords(records, target, allow = null) {
  for (const r of records) delete r._narrowed;
  // Permissions are not interchangeable: a private package is for private validation only.
  const cleared = target === 'public'
    ? r => r.display_eligible === true && r.permissions.public_display && r.permissions.automated_ingestion
    : r => r.permissions.private_validation === true;
  const keep = r => cleared(r) && (!allow || allow.has(r.tx_id));
  const kept = records.filter(keep);
  const ids = new Set(kept.map(r => r.tx_id));
  // A link to a record that is not exported is removed: the package must not refer to it.
  for (const r of kept) for (const f of ['resale_of', 'correction_of']) if (r[f] && !ids.has(r[f])) r[f] = null;
  return { kept: kept.sort((a, b) => a.tx_id.localeCompare(b.tx_id)), excluded: records.length - kept.length };
}

// Checks that apply to a private batch before anything is written. Returns error strings that
// name only allowlisted identities.
export function privateChecks(records, { synthetic = false } = {}) {
  const errors = [];
  for (const r of records) {
    if (!r.license_basis || NO_RIGHTS.has(r.license_basis)) errors.push(`${r.tx_id}: source rights are not established for this use (license_basis ${r.license_basis || 'missing'})`);
    if (!r.source_reference?.url && !r.source_reference?.title) errors.push(`${r.tx_id}: no source reference`);
    if (!r.lineage) errors.push(`${r.tx_id}: no provenance lineage`);
  }
  errors.push(...syntheticChecks(records, synthetic));
  return errors;
}

export function syntheticChecks(records, synthetic) {
  const syn = records.filter(r => isSyntheticId(r.tx_id));
  if (synthetic && syn.length !== records.length) return ['a synthetic package cannot contain records without a SYN- identity'];
  if (!synthetic && syn.length) return ['SYN- records are synthetic: export them only with --synthetic'];
  return [];
}

export const minimise = rec => Object.fromEntries(PRIVATE_FIELDS.filter(f => f in rec).map(f => [f, rec[f]]));

export function buildPackage(records, { target, packageId, exportVersion, registryAsOf, fx, purpose = 'integration', synthetic = false }) {
  if (target === 'private') records = records.map(minimise);
  const canonical = JSON.stringify(sortKeys(records));
  return {
    schema: 'approved-comps.v1',
    contract_revision: '1.4',
    package_id: packageId,
    export_version: exportVersion,
    registry_as_of: registryAsOf,
    purpose: target === 'public' ? 'approved_public_export' : (purpose === 'holdout' ? 'private_validation' : 'private_integration_check'),
    visibility: target,
    synthetic: !!synthetic,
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

// Resolves a path through every symbolic link in its existing part, so "..", links and
// relative forms cannot hide where a file really is.
export function realPath(p) {
  let cur = path.resolve(p);
  const rest = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    rest.unshift(path.basename(cur));
    cur = parent;
  }
  return path.join(fs.realpathSync(cur), ...rest);
}
const ROOT_REAL = fs.realpathSync(ROOT);
const within = (p, dir) => { const rel = path.relative(dir, p); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

export function insideRepo(p) {
  return within(realPath(p), ROOT_REAL) || within(path.resolve(p), ROOT);
}

const isLink = p => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };

// Windows reserved device names (CON, NUL, COM1 … with or without an extension) open a device
// instead of a file on that system, so they are refused in any part of a path on every system.
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;
export function reservedNameErrors(p) {
  if (!p) return [];
  const bad = path.resolve(p).split(/[\\/]+/).filter(part => WINDOWS_RESERVED.test(part) || /[. ]$/.test(part) && part !== '.' && part !== '..');
  return bad.length ? [`the path uses a reserved or trailing-dot/space name (${bad.join(', ')}), which Windows maps to a device or rewrites`] : [];
}

export function checkPaths({ input, out, target }) {
  const errors = [...reservedNameErrors(input), ...reservedNameErrors(out)];
  if (insideRepo(input)) errors.push('the intake file must be outside the repository');
  if (target === 'private' && insideRepo(out)) errors.push('a private package must be written outside the repository');
  if (target === 'public') {
    const dir = path.join(ROOT_REAL, 'data/dive/evidence');
    const real = realPath(out);
    if (!within(real, dir) || real === dir || !real.endsWith('.json') || path.dirname(real) !== dir) errors.push('a public package must be written to data/dive/evidence/*.json');
  }
  if (out && isLink(out)) errors.push('the output path is a symbolic link; refusing to write through it');
  else if (out) errors.push(...existingOutputErrors(out));
  return errors;
}

// An existing output must be a plain file with one name: writing to a hard link would change
// every other name for the same data, and a device or directory is never a package.
export function existingOutputErrors(out) {
  let st;
  try { st = fs.lstatSync(out); } catch { return []; }
  if (st.isSymbolicLink()) return ['the output path is a symbolic link; refusing to write through it'];
  if (!st.isFile()) return ['the output path exists and is not a regular file'];
  if (st.nlink > 1) return ['the output path is a hard link to another file; refusing to write to it'];
  return [];
}

// Writes the text to a new file created exclusively (O_EXCL, O_NOFOLLOW) with mode 0600 in the
// target's directory, forces the mode (umask can only narrow it), syncs it, then renames it over
// the target. The rename replaces the directory entry, so the previous file's permissions and
// any other names it had are never reused.
export function writeOwnerOnly(out, text) {
  const errs = existingOutputErrors(out);
  if (errs.length) throw new Error(errs[0]);
  const dir = path.dirname(path.resolve(out));
  const tmp = path.join(dir, `.${path.basename(out)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(tmp, flags, 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } catch (e) {
    fs.closeSync(fd); fs.rmSync(tmp, { force: true }); throw e;
  }
  fs.closeSync(fd);
  try {
    const again = existingOutputErrors(out); // re-check just before replacing
    if (again.length) throw new Error(again[0]);
    fs.renameSync(tmp, out);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  const st = fs.lstatSync(out);
  if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077)) throw new Error('the written package is not an owner-only regular file');
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : null;
}

async function main() {
  const opts = { input: arg('input'), out: arg('out'), target: arg('target'), packageId: arg('package-id'), exportVersion: arg('export-version'), registryAsOf: arg('registry-as-of'), fx: arg('fx'), allow: arg('allow'), purpose: arg('purpose') || 'integration', synthetic: process.argv.includes('--synthetic') };
  const missing = ['input', 'out', 'target', 'packageId', 'exportVersion', 'registryAsOf'].filter(k => !opts[k]);
  if (missing.length || !['public', 'private'].includes(opts.target)) {
    console.error('usage: export_package.mjs --input F --target public|private --out F --package-id ID --export-version V --registry-as-of YYYY-MM-DD [--allow ID,ID|@file] [--fx F]');
    process.exit(2);
  }
  if (!['integration', 'holdout'].includes(opts.purpose)) { console.error('--purpose must be integration or holdout'); process.exit(2); }
  const allow = parseAllowlist(opts.allow);
  if (opts.target === 'private' && !allow) { console.error('a private package needs --allow with the approved transaction identities'); process.exit(2); }
  const pathErrors = checkPaths(opts);
  if (pathErrors.length) { console.error(pathErrors.join('\n')); process.exit(2); }
  const text = fs.readFileSync(opts.input, 'utf8');
  const rows = /\.csv$/i.test(opts.input) ? parseCsv(text) : (JSON.parse(text).records || JSON.parse(text));
  // Every row is converted so selection can see its permissions, but nothing is reported about a
  // row until it is selected: links, narrowing and dropped columns are counted on kept rows only.
  const converted = rows.map(r => { const d = new Set(); return { rec: toRecord(r, d), dropped: d }; });
  const records = converted.map(c => c.rec);
  const narrowedSet = new Set(records.filter(r => r._narrowed));
  const { kept } = selectRecords(records, opts.target, allow);
  const keptSet = new Set(kept);
  const dropped = new Set(converted.filter(c => keptSet.has(c.rec)).flatMap(c => [...c.dropped]));
  const narrowed = kept.filter(r => narrowedSet.has(r)).length;
  const leaks = kept.map(privateLinks);
  if (leaks.some(h => h.length)) { console.error(`aborted: ${fieldReport(leaks, 'private document links')}`); process.exit(1); }
  const secrets = kept.map(secretMarkers);
  if (secrets.some(h => h.length)) { console.error(`aborted: ${fieldReport(secrets, 'credential-like text')}`); process.exit(1); }
  const batchErrors = opts.target === 'private' ? privateChecks(kept, opts) : syntheticChecks(kept, opts.synthetic);
  if (batchErrors.length) { console.error(`aborted:\n${batchErrors.join('\n')}`); process.exit(1); }
  const fx = opts.fx ? JSON.parse(fs.readFileSync(opts.fx, 'utf8')) : null;
  const pkg = buildPackage(kept, { ...opts, fx });
  const errors = validatePackage(pkg, { mode: opts.target === 'public' ? 'production' : 'test' });
  if (errors.length) { console.error(`aborted: ${errors.length} contract error(s):\n${errors.slice(0, 50).join('\n')}`); process.exit(1); }
  try { writeOwnerOnly(opts.out, JSON.stringify(pkg, null, 1) + '\n'); } catch (e) { console.error(`aborted: ${e.message}`); process.exit(1); }
  // The message names no withheld record and does not count them.
  console.log(`${opts.target} package written: ${kept.length} record(s), ${dropped.size} non-contract column(s) dropped, ${narrowed} eligibility flag(s) narrowed to their permissions.`);
  if (opts.target === 'public') console.log('Commit it only through a pull request; CI validates it again.');
  else console.log('Private package: keep it outside the repository; never commit or deploy it.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
