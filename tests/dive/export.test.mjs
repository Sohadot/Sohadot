import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';
import { parseCsv, toRecord, selectRecords, buildPackage, checkPaths, privateLinks, parseAllowlist, privateChecks, syntheticChecks, insideRepo, PRIVATE_FIELDS, writeOwnerOnly, existingOutputErrors, reservedNameErrors, secretMarkers, fieldReport } from '../../scripts/dive/export_package.mjs';
import { validatePackage, normalizePackage } from '../../js/dive/evidence.js';

// SYNTHETIC intake rows: invented names and prices, never market data. Every identity carries SYN.
const row = (n, over = {}) => ({
  tx_id: `SYN-TX-${String(n).padStart(4, '0')}`, domain: `synthetic${n}.com`, sale_price: String(1000 * n), currency: 'USD',
  price_precision: 'exact', sale_date: '2021-05', sale_date_precision: 'month', marketplace: 'synthetic venue', venue_class: 'marketplace',
  'source_reference.title': 'synthetic source', 'source_reference.url': 'https://example.org/synthetic', transaction_scope: 'domain_only',
  evidence_status: 'REPORTED', license_basis: 'public_fact_citation', display_eligible: 'true', calibration_eligible: 'false',
  lineage: 'synthetic-lineage', notes_public: 'synthetic note', 'classification.language': 'en',
  'permissions.public_display': 'true', 'permissions.automated_ingestion': 'true', 'permissions.descriptive_analysis': 'true',
  internal_note: 'never exported', ...over,
});
const SALE = { date_kind: 'closing_date', amount_basis: 'total_consideration', evidence_class: 'closed_spot_domain_only', price_derivation: 'stated', evidence_status: 'VERIFIED', license_basis: 'licensed', 'permissions.private_validation': 'true', 'permissions.public_display': 'false', 'permissions.descriptive_analysis': 'false' };
const META = { packageId: 'synthetic-export', exportVersion: '0.0.1', registryAsOf: '2026-12-09', synthetic: true };
const tmpdir = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const cli = (script, args) => spawnSync(process.execPath, [path.join(ROOT, script), ...args], { encoding: 'utf8' });
const COMMON = ['--package-id', 'synthetic-cli', '--export-version', '0.0.1', '--registry-as-of', '2026-12-09'];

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
  const { kept } = selectRecords(recs, 'public');
  assert.deepEqual(kept.map(r => r.tx_id), ['SYN-TX-0001', 'SYN-TX-0003']);
  assert.equal(kept[1].resale_of, null, 'the link to an unexported record is removed');
  const pkg = buildPackage(kept, { target: 'public', ...META });
  // The synthetic label is preserved, so the package is refused as production evidence for that reason only.
  assert.equal(pkg.synthetic, true);
  assert.deepEqual(validatePackage(pkg, { mode: 'production' }), ['synthetic packages are never accepted as production market evidence']);
  assert.ok(!JSON.stringify(pkg).includes('never exported'));
  assert.equal(pkg.record_count, 2);
  assert.match(pkg.content_sha256, /^[0-9a-f]{64}$/);
});

test('private selection needs the explicit private_validation permission, not descriptive_analysis alone', () => {
  const recs = [
    row(1, SALE),
    row(2, { 'permissions.descriptive_analysis': 'true', 'permissions.public_display': 'false' }),
    row(3, { ...SALE, 'permissions.private_validation': 'false', 'permissions.descriptive_analysis': 'true' }),
  ].map(r => toRecord(r));
  const { kept } = selectRecords(recs, 'private', parseAllowlist('SYN-TX-0001,SYN-TX-0002,SYN-TX-0003'));
  assert.deepEqual(kept.map(r => r.tx_id), ['SYN-TX-0001']);
  const pkg = buildPackage(kept, { target: 'private', ...META, purpose: 'holdout' });
  assert.equal(pkg.purpose, 'private_validation');
  assert.deepEqual(validatePackage(pkg, { mode: 'test' }), []);
  assert.ok(validatePackage(pkg, { mode: 'production' }).length > 0, 'a private package can never pass as a public one');
  assert.equal(normalizePackage(pkg, { context: 'private' }).records[0].usable_for_validation, true);
  assert.equal(normalizePackage(pkg, { context: 'public' }).records[0].usable_for_validation, false);
});

test('a private package carries only the minimum necessary fields', () => {
  const [rec] = selectRecords([toRecord(row(1, SALE))], 'private', parseAllowlist('SYN-TX-0001')).kept;
  const pkg = buildPackage([rec], { target: 'private', ...META });
  const keys = Object.keys(pkg.records[0]);
  assert.ok(keys.every(k => PRIVATE_FIELDS.includes(k)), keys.join(','));
  for (const k of ['notes_public', 'classification', 'evidence_tags', 'domain_unicode']) assert.ok(!keys.includes(k), `${k} is not necessary`);
  assert.equal(pkg.purpose, 'private_integration_check', 'integration is the default purpose');
});

test('source rights, provenance and synthetic labelling are enforced before a private package is written', () => {
  const ok = toRecord(row(1, SALE));
  assert.deepEqual(privateChecks([ok], { synthetic: true }), []);
  const restricted = toRecord(row(2, { ...SALE, license_basis: 'restricted' }));
  const unknownRights = toRecord(row(3, { ...SALE, license_basis: '' }));
  const noSource = toRecord(row(4, { ...SALE, 'source_reference.title': '', 'source_reference.url': '' }));
  const noLineage = toRecord(row(5, { ...SALE, lineage: '' }));
  const errs = privateChecks([restricted, unknownRights, noSource, noLineage], { synthetic: true });
  assert.ok(errs.some(e => /SYN-TX-0002: source rights/.test(e)));
  assert.ok(errs.some(e => /SYN-TX-0003: source rights/.test(e)));
  assert.ok(errs.some(e => /SYN-TX-0004: no source reference/.test(e)));
  assert.ok(errs.some(e => /SYN-TX-0005: no provenance lineage/.test(e)));
  // Synthetic records are exported only as a synthetic package, and never mixed with real ones.
  assert.ok(syntheticChecks([ok], false).some(e => /synthetic/.test(e)));
  assert.ok(syntheticChecks([ok, { tx_id: 'REAL-TX-0001' }], true).some(e => /cannot contain records without a SYN- identity/.test(e)));
  assert.deepEqual(syntheticChecks([{ tx_id: 'TX-SYN-20261209-A01' }], true), []);
});

test('private document links, traversal and symbolic links cannot cross the repository boundary', () => {
  assert.ok(privateLinks(toRecord(row(1, { notes_public: 'see https://docs.google.com/spreadsheets/d/abc' }))).length);
  const tmp = tmpdir('dive-paths-');
  assert.ok(checkPaths({ input: path.join(ROOT, 'intake.csv'), out: path.join(tmp, 'x.json'), target: 'private' }).some(e => /intake/.test(e)));
  assert.ok(checkPaths({ input: path.join(tmp, 'i.csv'), out: path.join(ROOT, 'p.json'), target: 'private' }).some(e => /outside/.test(e)));
  // Traversal: a path that climbs out of the temporary folder and back into the repository.
  const climb = path.join(tmp, path.relative(tmp, ROOT), 'p.json');
  assert.ok(insideRepo(climb));
  assert.ok(checkPaths({ input: path.join(tmp, 'i.csv'), out: path.join(tmp, '..', path.relative(path.dirname(tmp), ROOT), 'evil.json'), target: 'private' }).some(e => /outside/.test(e)));
  // A directory link outside the repository that points into it is followed.
  const link = path.join(tmp, 'repo-link');
  fs.symlinkSync(ROOT, link, 'dir');
  assert.ok(insideRepo(path.join(link, 'p.json')));
  assert.ok(checkPaths({ input: path.join(tmp, 'i.csv'), out: path.join(link, 'p.json'), target: 'private' }).some(e => /outside/.test(e)));
  assert.ok(checkPaths({ input: path.join(link, 'intake.csv'), out: path.join(tmp, 'p.json'), target: 'private' }).some(e => /intake/.test(e)));
  // An existing output link is never written through, wherever it points.
  const outLink = path.join(tmp, 'out-link.json');
  fs.symlinkSync(path.join(tmp, 'elsewhere.json'), outLink);
  assert.ok(checkPaths({ input: path.join(tmp, 'i.csv'), out: outLink, target: 'private' }).some(e => /symbolic link/.test(e)));
  // Public packages go only directly into data/dive/evidence/.
  assert.ok(checkPaths({ input: path.join(tmp, 'i.csv'), out: path.join(tmp, 'p.json'), target: 'public' }).some(e => /data\/dive\/evidence/.test(e)));
  assert.ok(checkPaths({ input: path.join(tmp, 'i.csv'), out: path.join(ROOT, 'data/dive/evidence/../x.json'), target: 'public' }).some(e => /data\/dive\/evidence/.test(e)));
  assert.deepEqual(checkPaths({ input: path.join(tmp, 'i.csv'), out: path.join(ROOT, 'data/dive/evidence/x.json'), target: 'public' }), []);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the command line requires an allowlist, a synthetic label for synthetic rows, and a path outside the repository', () => {
  const dir = tmpdir('dive-export-');
  const run = args => cli('scripts/dive/export_package.mjs', args);
  const out = path.join(dir, 'out.json');
  const allow = ['--allow', 'SYN-TX-0001'];
  const leak = path.join(dir, 'leak.json');
  fs.writeFileSync(leak, JSON.stringify([row(1, { ...SALE, notes_public: 'https://drive.google.com/file/d/abcdefghijklmnopqrstuvwxyz123/view' })]));
  assert.equal(run(['--input', leak, '--target', 'private', '--out', out, ...allow, '--synthetic', ...COMMON]).status, 1);
  assert.ok(!fs.existsSync(out));
  const ok = path.join(dir, 'ok.json');
  fs.writeFileSync(ok, JSON.stringify([row(1, SALE)]));
  assert.equal(run(['--input', ok, '--target', 'private', '--out', out, '--synthetic', ...COMMON]).status, 2, 'no allowlist');
  assert.equal(run(['--input', ok, '--target', 'private', '--out', out, ...allow, ...COMMON]).status, 1, 'synthetic rows without --synthetic');
  assert.ok(!fs.existsSync(out));
  const good = run(['--input', ok, '--target', 'private', '--out', out, ...allow, '--synthetic', ...COMMON]);
  assert.equal(good.status, 0, good.stderr);
  const pkg = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual([pkg.visibility, pkg.synthetic, pkg.purpose, pkg.contract_revision], ['private', true, 'private_integration_check', '1.4']);
  assert.equal(fs.statSync(out).mode & 0o077, 0, 'the private package is readable by its owner only');
  assert.doesNotMatch(good.stdout, /not cleared|excluded|withheld/, 'the console does not count withheld records');
  assert.equal(run(['--input', ok, '--target', 'private', '--out', path.join(ROOT, 'private-out.json'), ...allow, '--synthetic', ...COMMON]).status, 2);
  assert.ok(!fs.existsSync(path.join(ROOT, 'private-out.json')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a narrow private pilot: only allowlisted, cleared records leave, and nothing reveals the withheld ones', () => {
  const ids = ['TX-SYN-20261209-A01', 'TX-SYN-20261209-A02', 'TX-SYN-20261209-A03', 'TX-SYN-20261209-A04'];
  const intake = [
    row(1, { ...SALE, tx_id: ids[0], transaction_mechanism: 'direct_private' }),
    row(2, { ...SALE, tx_id: ids[1], transaction_mechanism: 'auction' }),
    row(3, { ...SALE, tx_id: ids[2], domain: 'withheldname.com' }),                                            // cleared but not allowlisted
    row(4, { tx_id: ids[3], 'permissions.descriptive_analysis': 'true', 'permissions.public_display': 'false' }), // descriptive only
  ].map(r => toRecord(r));
  const { kept } = selectRecords(intake, 'private', parseAllowlist(`${ids[0]}, ${ids[1]} ${ids[3]}`));
  assert.deepEqual(kept.map(r => r.tx_id), [ids[0], ids[1]]);
  assert.deepEqual(privateChecks(kept, { synthetic: true }), []);
  const pkg = buildPackage(kept, { target: 'private', ...META });
  const text = JSON.stringify(pkg);
  assert.ok(!text.includes(ids[2]) && !text.includes(ids[3]) && !text.includes('withheldname'), 'no withheld identity in the package');
  assert.equal(pkg.record_count, 2, 'the count covers exported records only');
  assert.ok(!/excluded|withheld/i.test(Object.keys(pkg).join(' ')), 'no field counts withheld records');
  assert.equal(pkg.records[0].transaction_mechanism, 'direct_private');
  assert.deepEqual(validatePackage(pkg, { mode: 'test' }), []);
  for (const r of normalizePackage(pkg, { context: 'public' }).records) assert.equal(r.usable_for_validation, false);
});

test('in a private pilot, duplicate, conflicting, unresolved, non-closing and unpermitted records fail as expected', () => {
  const recs = [
    row(1, { ...SALE, domain: 'pilotdup.com' }),
    row(2, { ...SALE, domain: 'pilotdup.com', sale_price: '1000', lineage: 'synthetic-lineage-b', 'source_reference.url': 'https://example.org/synthetic-b' }),                                                  // same name, period and price: duplicate
    row(3, { ...SALE, domain: 'pilotclash.com', sale_price: '5000', sale_date: '2022-03' }),
    row(4, { ...SALE, domain: 'pilotclash.com', sale_price: '9000', sale_date: '2022-03' }),                           // same period, different price: conflict
    row(5, { ...SALE, domain: 'pilotdate.com', sale_date: '', date_kind: 'agreement_date', sale_date_precision: 'unknown' }), // no closing date
    row(6, { ...SALE, domain: 'pilotchain.com', sale_date: '2023-02', resale_of: 'SYN-TX-0099' }),                    // link to a record outside the batch
    row(7, { domain: 'pilotnoperm.com' }),                                                                            // no private-validation permission
  ].map(r => toRecord(r));
  const { kept } = selectRecords(recs, 'private', parseAllowlist(recs.map(r => r.tx_id).join(',')));
  assert.ok(!kept.some(r => r.tx_id === 'SYN-TX-0007'), 'a record without permission never leaves');
  assert.equal(kept.find(r => r.tx_id === 'SYN-TX-0006').resale_of, null, 'no link through a withheld record');
  const pkg = buildPackage(kept, { target: 'private', ...META });
  const usable = Object.fromEntries(normalizePackage(pkg, { context: 'private' }).records.map(r => [r.tx_id, r.usable_for_validation]));
  // An exact duplicate keeps one representative; the copy, both conflicting reports and the
  // record without a closing date are not usable.
  assert.equal(usable['SYN-TX-0001'], true, 'the representative of an exact duplicate pair');
  for (const id of ['SYN-TX-0002', 'SYN-TX-0003', 'SYN-TX-0004', 'SYN-TX-0005']) assert.equal(usable[id], false, `${id} must not be usable`);
  assert.equal(usable['SYN-TX-0006'], true, 'a standalone record with its unresolved link removed is still a single sale');
});

test('integration-path verification is separate from the financial holdout and reports no prices or metrics', () => {
  const dir = tmpdir('dive-private-');
  const recs = [1, 2, 3].map(n => toRecord(row(n, { ...SALE, sale_date: `202${n}-05` })));
  const kept = selectRecords(recs, 'private', parseAllowlist('SYN-TX-0001,SYN-TX-0002,SYN-TX-0003')).kept;
  const write = (name, pkg) => { const p = path.join(dir, name); fs.writeFileSync(p, JSON.stringify(pkg)); return p; };
  const integ = write('integ.json', buildPackage(kept, { target: 'private', ...META }));
  const run = args => cli('scripts/dive/validate.mjs', args);
  const report = path.join(dir, 'integration.json');
  assert.notEqual(run(['--private-integration', integ, '--private-out', path.join(ROOT, 'integration.json')]).status, 0);
  assert.ok(!fs.existsSync(path.join(ROOT, 'integration.json')));
  const ok = run(['--private-integration', integ, '--private-out', report]);
  assert.equal(ok.status, 0, ok.stderr);
  const rep = JSON.parse(fs.readFileSync(report, 'utf8'));
  assert.equal(rep.kind, 'private integration-path verification');
  assert.equal(rep.passed, true);
  assert.deepEqual([rep.records, rep.usable_for_validation, rep.package.synthetic], [3, 3, true]);
  assert.ok(!('metrics' in rep) && !/price|estimate|1000|2000|3000|synthetic1\.com|SYN-TX/.test(JSON.stringify({ ...rep, note: '' })), 'no prices, metrics or record identities');
  // The financial holdout refuses an integration-only package and any synthetic package.
  const holdout = args => run(['--private-package', ...args]);
  const r1 = holdout([integ, '--private-out', path.join(dir, 'h1.json')]);
  assert.notEqual(r1.status, 0);
  assert.match(r1.stderr, /synthetic|--purpose holdout/);
  const syntheticHoldout = write('syn-holdout.json', buildPackage(kept, { target: 'private', ...META, purpose: 'holdout' }));
  const r2 = holdout([syntheticHoldout, '--private-out', path.join(dir, 'h2.json')]);
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /synthetic packages are not real holdout evidence/);
  assert.ok(!fs.existsSync(path.join(dir, 'h1.json')) && !fs.existsSync(path.join(dir, 'h2.json')));
  // A link in place of the report is never written through.
  const linkOut = path.join(dir, 'report-link.json');
  fs.symlinkSync(path.join(dir, 'target.json'), linkOut);
  assert.notEqual(run(['--private-integration', integ, '--private-out', linkOut]).status, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'target.json')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an existing output never keeps wider permissions, and a hard-linked or non-regular output is refused', () => {
  const dir = tmpdir('dive-export-perm-');
  const out = path.join(dir, 'pkg.json');
  // An existing world-readable file: the 0600 creation mode alone would not narrow it.
  fs.writeFileSync(out, 'old'); fs.chmodSync(out, 0o644);
  writeOwnerOnly(out, '{"ok":true}\n');
  assert.equal(fs.readFileSync(out, 'utf8'), '{"ok":true}\n');
  assert.equal(fs.statSync(out).mode & 0o777, 0o600, 'replaced with an owner-only file');
  assert.deepEqual(fs.readdirSync(dir), ['pkg.json'], 'no temporary file is left behind');
  // A hard link: writing would change the other name too.
  const other = path.join(dir, 'other.json');
  fs.linkSync(out, other);
  assert.ok(existingOutputErrors(out).some(e => /hard link/.test(e)));
  assert.throws(() => writeOwnerOnly(out, 'x'), /hard link/);
  assert.equal(fs.readFileSync(other, 'utf8'), '{"ok":true}\n', 'the linked file is untouched');
  assert.ok(checkPaths({ input: path.join(dir, 'i.csv'), out, target: 'private' }).some(e => /hard link/.test(e)));
  // A directory is not a package.
  const sub = path.join(dir, 'sub'); fs.mkdirSync(sub);
  assert.ok(existingOutputErrors(sub).some(e => /not a regular file/.test(e)));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the command line replaces an existing wide file with an owner-only one and refuses a hard-linked output', () => {
  const dir = tmpdir('dive-export-cli-perm-');
  const run = args => cli('scripts/dive/export_package.mjs', args);
  const ok = path.join(dir, 'ok.json');
  fs.writeFileSync(ok, JSON.stringify([row(1, SALE)]));
  const out = path.join(dir, 'out.json');
  fs.writeFileSync(out, 'stale'); fs.chmodSync(out, 0o666);
  const res = run(['--input', ok, '--target', 'private', '--out', out, '--allow', 'SYN-TX-0001', '--synthetic', ...COMMON]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  const twin = path.join(dir, 'twin.json');
  fs.linkSync(out, twin);
  const before = fs.readFileSync(twin, 'utf8');
  assert.equal(run(['--input', ok, '--target', 'private', '--out', out, '--allow', 'SYN-TX-0001', '--synthetic', ...COMMON]).status, 2);
  assert.equal(fs.readFileSync(twin, 'utf8'), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('diagnostics never name or count a withheld record: links, narrowing and columns come from kept rows only', () => {
  const dir = tmpdir('dive-export-diag-');
  const run = args => cli('scripts/dive/export_package.mjs', args);
  const input = path.join(dir, 'in.json');
  fs.writeFileSync(input, JSON.stringify([
    row(1, { ...SALE, display_eligible: 'false' }), // kept: nothing to narrow
    // Withheld (not allowlisted): carries a private link, a contradictory flag and an extra column.
    row(2, { ...SALE, domain: 'withheldname.com', notes_public: 'https://docs.google.com/document/d/abcdefghijklmnopqrstuvwxyz123/edit', calibration_eligible: 'true', secret_column: 'x' }),
    // Withheld (no private_validation permission).
    row(3, { 'permissions.private_validation': 'false', notes_public: 'https://drive.google.com/file/d/abcdefghijklmnopqrstuvwxyz456/view' }),
  ]));
  const out = path.join(dir, 'out.json');
  const res = run(['--input', input, '--target', 'private', '--out', out, '--allow', 'SYN-TX-0001', '--synthetic', ...COMMON]);
  assert.equal(res.status, 0, res.stderr);
  const said = res.stdout + res.stderr;
  assert.doesNotMatch(said, /SYN-TX-0002|SYN-TX-0003|withheldname|google/);
  assert.match(res.stdout, /1 record\(s\), 1 non-contract column\(s\) dropped, 0 eligibility flag\(s\) narrowed/, 'counts cover the kept row only');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Windows reserved device names and trailing dots or spaces are refused in paths on every system', () => {
  for (const p of ['/tmp/x/CON', '/tmp/nul.json', '/tmp/COM1/pkg.json', '/tmp/lpt9.txt', '/tmp/dir./pkg.json', '/tmp/pkg.json ']) {
    assert.ok(reservedNameErrors(p).length, p);
  }
  for (const p of ['/tmp/console/pkg.json', '/tmp/nullable.json', '/tmp/com10x/pkg.json', '/tmp/v1.0/pkg.json']) {
    assert.deepEqual(reservedNameErrors(p), [], p);
  }
  const out = path.join(os.tmpdir(), 'NUL');
  assert.ok(checkPaths({ input: path.join(os.tmpdir(), 'in.csv'), out, target: 'private' }).some(e => /reserved/.test(e)));
});

test('credential-like text in a kept record stops the export', () => {
  assert.deepEqual(secretMarkers({ tx_id: 'SYN-1', source_reference: 'Reported sale, page 4', notes: 'password reset page for the marketplace' }).length, 1);
  assert.deepEqual(secretMarkers({ tx_id: 'SYN-2', notes: '-----BEGIN RSA PRIVATE KEY-----' }), ['notes']);
  assert.deepEqual(secretMarkers({ tx_id: 'SYN-3', notes: 'api_key=abc', evidence: { quote: 'password: x' } }), ['notes', 'evidence.quote']);
  assert.equal(fieldReport([['notes'], [], ['notes', 'evidence.quote']], 'credential-like text'),
    'credential-like text in 2 kept record(s), field(s): evidence.quote, notes. Correct them in the registry and export again.');
  assert.deepEqual(secretMarkers({ tx_id: 'SYN-4', domain: 'keypass.com', notes: 'secretary of state filing; private sale' }), []);
});

test('the command refuses credential-like text and private links without repeating identifiers, domains or values', () => {
  const dir = tmpdir('dive-export-secret-');
  const out = path.join(dir, 'out.json');
  for (const [extra, kind] of [
    [{ notes_public: 'api_key=SYNTHETICVALUE123' }, /credential-like text in 1 kept record\(s\), field\(s\): notes_public\./],
    [{ notes_public: 'see https://docs.google.com/document/d/abcdefghijklmnopqrstuvwxyz789/edit' }, /private document links in 1 kept record\(s\), field\(s\): notes_public\./],
  ]) {
    const input = path.join(dir, 'in.json');
    fs.writeFileSync(input, JSON.stringify([row(1, { ...SALE, domain: 'diagnosticname.com', ...extra })]));
    const res = cli('scripts/dive/export_package.mjs', ['--input', input, '--target', 'private', '--out', out, '--allow', 'SYN-TX-0001', '--synthetic', ...COMMON]);
    assert.equal(res.status, 1, 'the export is refused');
    assert.match(res.stderr, kind);
    assert.doesNotMatch(res.stdout + res.stderr, /SYN-TX-0001|diagnosticname|SYNTHETICVALUE123|abcdefghijklmnopqrstuvwxyz789|docs\.google/);
    assert.equal(fs.existsSync(out), false, 'no package is written');
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
