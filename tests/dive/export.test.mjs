import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';
import { parseCsv, toRecord, selectRecords, buildPackage, checkPaths, privateLinks } from '../../scripts/dive/export_package.mjs';
import { validatePackage, normalizePackage } from '../../js/dive/evidence.js';

// SYNTHETIC intake rows: invented names and prices, never market data.
const row = (n, over = {}) => ({
  tx_id: `SYN-TX-${String(n).padStart(4, '0')}`, domain: `synthetic${n}.com`, sale_price: String(1000 * n), currency: 'USD',
  price_precision: 'exact', sale_date: '2021-05', sale_date_precision: 'month', marketplace: 'synthetic venue', venue_class: 'marketplace',
  'source_reference.title': 'synthetic source', 'source_reference.url': 'https://example.org/synthetic', transaction_scope: 'domain_only',
  evidence_status: 'REPORTED', license_basis: 'public_fact_citation', display_eligible: 'true', calibration_eligible: 'false',
  'permissions.public_display': 'true', 'permissions.automated_ingestion': 'true', 'permissions.descriptive_analysis': 'true',
  internal_note: 'never exported', ...over,
});

test('CSV intake is parsed with quoted fields, and only contract fields survive', () => {
  const rows = parseCsv('tx_id,domain,notes_public,internal_owner\r\nSYN-TX-0001,a.com,"says ""hi"", twice",someone\n');
  assert.equal(rows[0].notes_public, 'says "hi", twice');
  const dropped = new Set();
  const rec = toRecord(rows[0], dropped);
  assert.ok(!('internal_owner' in rec) && dropped.has('internal_owner'));
  // Fail closed: no permission column means every permission is false.
  assert.ok(Object.values(rec.permissions).every(v => v === false));
});

test('public selection keeps only cleared records and removes links to records it does not export', () => {
  const recs = [row(1), row(2, { 'permissions.public_display': '' }), row(3, { resale_of: 'SYN-TX-0002', sale_date: '2023-01' }), row(4, { display_eligible: 'no' })].map(r => toRecord(r));
  const { kept, excluded } = selectRecords(recs, 'public');
  assert.deepEqual(kept.map(r => r.tx_id), ['SYN-TX-0001', 'SYN-TX-0003']);
  assert.equal(excluded, 2);
  assert.equal(kept[1].resale_of, null, 'the link to an unexported record is removed');
  const pkg = buildPackage(kept, { target: 'public', packageId: 'synthetic-export', exportVersion: '0.0.1', registryAsOf: '2026-12-09' });
  assert.deepEqual(validatePackage(pkg, { mode: 'production' }), []);
  assert.ok(!JSON.stringify(pkg).includes('never exported'));
  assert.equal(pkg.record_count, 2);
  assert.match(pkg.content_sha256, /^[0-9a-f]{64}$/);
});

test('private selection is for validation only and normalises as private-validation evidence', () => {
  const sale = { date_kind: 'closing_date', amount_basis: 'gross_venue_display', evidence_class: 'closed_spot_domain_only', price_derivation: 'stated', amount_decimal: '1000', evidence_status: 'VERIFIED', license_basis: 'licensed' };
  const recs = [row(1, { ...sale, 'permissions.private_validation': 'yes', 'permissions.public_display': 'false' }), row(2, { 'permissions.descriptive_analysis': 'false', 'permissions.public_display': 'false' })].map(r => toRecord(r));
  const { kept } = selectRecords(recs, 'private');
  assert.deepEqual(kept.map(r => r.tx_id), ['SYN-TX-0001']);
  const pkg = buildPackage(kept, { target: 'private', packageId: 'synthetic-private', exportVersion: '0.0.1', registryAsOf: '2026-12-09' });
  assert.deepEqual(validatePackage(pkg, { mode: 'test' }), []);
  assert.ok(validatePackage(pkg, { mode: 'production' }).length > 0, 'a private package can never pass as a public one');
  const norm = normalizePackage(pkg, { context: 'private' });
  assert.equal(norm.records[0].usable_for_validation, true);
  assert.equal(normalizePackage(pkg, { context: 'public' }).records[0].usable_for_validation, false);
});

test('private document links and paths inside the repository are refused', () => {
  assert.ok(privateLinks(toRecord(row(1, { notes_public: 'see https://docs.google.com/spreadsheets/d/abc' }))).length);
  const tmp = os.tmpdir();
  assert.ok(checkPaths({ input: path.join(ROOT, 'intake.csv'), out: path.join(tmp, 'x.json'), target: 'private' }).some(e => /intake/.test(e)));
  assert.ok(checkPaths({ input: path.join(tmp, 'i.csv'), out: path.join(ROOT, 'p.json'), target: 'private' }).some(e => /outside/.test(e)));
  assert.ok(checkPaths({ input: path.join(tmp, 'i.csv'), out: path.join(tmp, 'p.json'), target: 'public' }).some(e => /data\/dive\/evidence/.test(e)));
  assert.deepEqual(checkPaths({ input: path.join(tmp, 'i.csv'), out: path.join(ROOT, 'data/dive/evidence/x.json'), target: 'public' }), []);
});

test('the command line aborts on a private link and writes a private package only outside the repository', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dive-export-'));
  const cli = args => spawnSync(process.execPath, [path.join(ROOT, 'scripts/dive/export_package.mjs'), ...args], { encoding: 'utf8' });
  const common = ['--package-id', 'synthetic-cli', '--export-version', '0.0.1', '--registry-as-of', '2026-12-09'];
  const leak = path.join(dir, 'leak.json');
  fs.writeFileSync(leak, JSON.stringify([row(1, { notes_public: 'https://drive.google.com/file/d/abcdefghijklmnopqrstuvwxyz123/view' })]));
  const r1 = cli(['--input', leak, '--target', 'private', '--out', path.join(dir, 'out.json'), ...common]);
  assert.equal(r1.status, 1);
  assert.ok(!fs.existsSync(path.join(dir, 'out.json')));
  const ok = path.join(dir, 'ok.json');
  fs.writeFileSync(ok, JSON.stringify([row(1, { 'permissions.private_validation': 'true' })]));
  const r2 = cli(['--input', ok, '--target', 'private', '--out', path.join(dir, 'out.json'), ...common]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8')).visibility, 'private');
  const r3 = cli(['--input', ok, '--target', 'private', '--out', path.join(ROOT, 'private-out.json'), ...common]);
  assert.equal(r3.status, 2);
  assert.ok(!fs.existsSync(path.join(ROOT, 'private-out.json')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a private package runs as a holdout only from outside the repository and yields aggregate metrics only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dive-holdout-'));
  const sale = { date_kind: 'closing_date', amount_basis: 'gross_venue_display', evidence_class: 'closed_spot_domain_only', price_derivation: 'stated', evidence_status: 'VERIFIED', license_basis: 'licensed', 'permissions.private_validation': 'true', 'permissions.public_display': 'false' };
  const recs = [1, 2, 3].map(n => toRecord(row(n, { ...sale, amount_decimal: String(1000 * n) })));
  const pkg = buildPackage(selectRecords(recs, 'private').kept, { target: 'private', packageId: 'synthetic-holdout', exportVersion: '0.0.1', registryAsOf: '2026-12-09' });
  const pkgPath = path.join(dir, 'pkg.json'); fs.writeFileSync(pkgPath, JSON.stringify(pkg));
  const run = out => spawnSync(process.execPath, [path.join(ROOT, 'scripts/dive/validate.mjs'), '--private-package', pkgPath, '--private-out', out], { encoding: 'utf8' });
  const inside = run(path.join(ROOT, 'holdout.json'));
  assert.notEqual(inside.status, 0);
  assert.ok(!fs.existsSync(path.join(ROOT, 'holdout.json')));
  const outPath = path.join(dir, 'report.json');
  const ok = run(outPath);
  assert.equal(ok.status, 0, ok.stderr);
  const rep = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  assert.equal(rep.holdout_records, 3);
  assert.ok(!JSON.stringify(rep).includes('synthetic1.com'), 'no record-level data in the report');
  fs.rmSync(dir, { recursive: true, force: true });
});
